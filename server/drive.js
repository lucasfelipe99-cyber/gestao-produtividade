// Google Drive dos clientes: o sistema baixa o vídeo aprovado e salva na pasta do SKU.
// Acesso por conta de serviço do Google (GOOGLE_SERVICE_ACCOUNT_JSON no Render). Cada pasta de cliente/SKU
// precisa estar compartilhada com o e-mail dessa conta (como Editor). A chave nunca sai do servidor.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { pool } from './db.js';
import { enc, dec } from './gestao.js';

const one = async (sql, p) => (await pool.query(sql, p)).rows[0];
const TMP = path.join(process.env.TMPDIR || '/tmp', 'gd-clips');
const MAX_BYTES = 400 * 1024 * 1024;

function contaServico() {
  const raw = String(process.env.GOOGLE_SERVICE_ACCOUNT_JSON || '').trim();
  if (!raw) return null;
  try { return JSON.parse(raw.startsWith('{') ? raw : Buffer.from(raw, 'base64').toString('utf8')); } catch { return null; }
}
// ---- conexão pela conta Google da agência (OAuth): o jeito principal ----
const OAUTH_ID = () => String(process.env.GOOGLE_OAUTH_CLIENT_ID || '').trim();
const OAUTH_SECRET = () => String(process.env.GOOGLE_OAUTH_CLIENT_SECRET || '').trim();
const conexao = (companyId) => one('SELECT * FROM google_drive_conn WHERE company_id=$1', [companyId]);
export async function driveStatus(companyId) {
  const cx = companyId ? await conexao(companyId).catch(() => null) : null;
  const c = contaServico();
  if (cx) return { configurado: true, modo: 'conta_google', email: cx.email, conectado_em: cx.connected_at, erro: cx.last_error, oauth_disponivel: !!OAUTH_ID() };
  if (c?.client_email && c?.private_key) return { configurado: true, modo: 'conta_servico', email: c.client_email, oauth_disponivel: !!OAUTH_ID() };
  return { configurado: false, oauth_disponivel: !!(OAUTH_ID() && OAUTH_SECRET()) };
}
const cacheOauth = new Map();
async function tokenOauth(companyId) {
  const hit = cacheOauth.get(companyId);
  if (hit && hit.exp > Date.now() + 60_000) return hit.token;
  const cx = await conexao(companyId);
  if (!cx) return null;
  const r = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: dec(cx.refresh_token_enc), client_id: OAUTH_ID(), client_secret: OAUTH_SECRET() }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) {
    const msg = j.error === 'invalid_grant' ? 'A conexão com o Google Drive expirou ou foi revogada: conecte de novo em Configurações → IA e chaves' : `Google recusou a conexão: ${j.error_description || j.error || r.status}`;
    await pool.query('UPDATE google_drive_conn SET last_error=$2 WHERE company_id=$1', [companyId, msg]).catch(() => {});
    throw new Error(msg);
  }
  if (cx.last_error) await pool.query('UPDATE google_drive_conn SET last_error=NULL WHERE company_id=$1', [companyId]).catch(() => {});
  cacheOauth.set(companyId, { token: j.access_token, exp: Date.now() + (j.expires_in || 3600) * 1000 });
  return j.access_token;
}

let cache = { token: null, exp: 0 };
async function token(companyId) {
  if (companyId) { const t = await tokenOauth(companyId); if (t) return t; }
  if (cache.token && cache.exp > Date.now() + 60_000) return cache.token;
  const c = contaServico();
  if (!c?.client_email || !c?.private_key) throw new Error('O Google Drive ainda não está conectado: conecte em Configurações → IA e chaves');
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const corpo = `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64({ iss: c.client_email, scope: 'https://www.googleapis.com/auth/drive', aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 })}`;
  const sig = crypto.createSign('RSA-SHA256').update(corpo).sign(c.private_key).toString('base64url');
  const r = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${corpo}.${sig}` }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) throw new Error(`Google recusou a conta de serviço: ${j.error_description || j.error || r.status}`);
  cache = { token: j.access_token, exp: Date.now() + (j.expires_in || 3600) * 1000 };
  return cache.token;
}

export function pastaDoLink(link) {
  const s = String(link || '');
  return (s.match(/\/folders\/([\w-]{10,})/) || s.match(/[?&]id=([\w-]{10,})/) || [])[1] || null;
}

// a pasta do SKU: o link cadastrado no SKU (Produtos/Anúncios) ou, se não houver, o das tarefas em grupo do cliente
export async function pastaDoSku(businessId, sku) {
  const s = String(sku || '').trim();
  if (!s) return { erro: 'Item sem SKU' };
  const a = await one(`SELECT drive_link FROM sku_info WHERE business_id=$1 AND lower(sku)=lower($2) AND drive_link IS NOT NULL AND NOT archived ORDER BY id DESC LIMIT 1`, [businessId, s]);
  const b = a || await one(`SELECT gi.drive_link FROM group_items gi JOIN group_tasks gt ON gt.id=gi.group_id WHERE gt.business_id=$1 AND lower(gi.sku)=lower($2) AND gi.drive_link IS NOT NULL ORDER BY gi.id DESC LIMIT 1`, [businessId, s]);
  const id = pastaDoLink(b?.drive_link);
  if (!id) return { erro: `O SKU ${s} não tem pasta do Drive cadastrada (cadastre o link da pasta no SKU, em Anúncios)` };
  return { id, link: b.drive_link };
}

async function gapi(companyId, url, opts = {}) {
  return fetch(url, { ...opts, headers: { authorization: `Bearer ${await token(companyId)}`, ...(opts.headers || {}) } });
}
async function subpasta(companyId, paiId, nome) {
  const q = encodeURIComponent(`'${paiId}' in parents and name='${nome.replace(/'/g, "\\'")}' and mimeType='application/vnd.google-apps.folder' and trashed=false`);
  const r = await gapi(companyId, `https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id)&supportsAllDrives=true&includeItemsFromAllDrives=true`);
  const j = await r.json().catch(() => ({}));
  if (r.status === 404 || r.status === 403) throw new Error('A conta do Google conectada não tem acesso à pasta do SKU: confira o link da pasta e se essa conta pode editar nela');
  if (j.files?.[0]?.id) return j.files[0].id;
  const c = await gapi(companyId, 'https://www.googleapis.com/drive/v3/files?supportsAllDrives=true&fields=id', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: nome, mimeType: 'application/vnd.google-apps.folder', parents: [paiId] }) });
  const cj = await c.json().catch(() => ({}));
  if (!c.ok) throw new Error(`Não consegui criar a pasta "${nome}" no Drive: ${cj.error?.message || c.status}`);
  return cj.id;
}

async function enviarArquivo(companyId, pastaId, nome, mime, arquivo) {
  const tam = fs.statSync(arquivo).size;
  const ini = await gapi(companyId, 'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&supportsAllDrives=true&fields=id,webViewLink', {
    method: 'POST', headers: { 'content-type': 'application/json; charset=UTF-8', 'x-upload-content-type': mime, 'x-upload-content-length': String(tam) },
    body: JSON.stringify({ name: nome, parents: [pastaId] }) });
  if (!ini.ok) { const j = await ini.json().catch(() => ({})); throw new Error(`O Drive recusou o envio: ${j.error?.message || ini.status}`); }
  const loc = ini.headers.get('location');
  const up = await fetch(loc, { method: 'PUT', headers: { 'content-type': mime, 'content-length': String(tam) }, body: fs.createReadStream(arquivo), duplex: 'half' });
  const j = await up.json().catch(() => ({}));
  if (!up.ok || !j.id) throw new Error(`Falha ao enviar o vídeo ao Drive: ${j.error?.message || up.status}`);
  return j;
}

// ---- baixar o vídeo: link direto (mp4) ou página de vídeo (YouTube, Instagram, TikTok…) com o yt-dlp ----
let ytdlp = null;
async function binYtdlp() {
  if (ytdlp && fs.existsSync(ytdlp)) return ytdlp;
  const p = path.join(TMP, 'yt-dlp');
  if (!fs.existsSync(p)) {
    fs.mkdirSync(TMP, { recursive: true });
    const r = await fetch('https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_linux');
    if (!r.ok) throw new Error('Não consegui obter o baixador de vídeos (yt-dlp)');
    fs.writeFileSync(p, Buffer.from(await r.arrayBuffer()), { mode: 0o755 });
  }
  ytdlp = p; return p;
}
function rodar(cmd, args, ms) {
  return new Promise((ok, falha) => {
    const pr = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let err = ''; pr.stderr.on('data', (d) => { err = (err + d).slice(-2000); });
    const t = setTimeout(() => { pr.kill('SIGKILL'); falha(new Error('O download demorou demais')); }, ms);
    pr.on('close', (c) => { clearTimeout(t); c === 0 ? ok() : falha(new Error((err.match(/ERROR:[^\n]*/) || [err.trim().split('\n').pop() || `saiu com ${c}`])[0].slice(0, 300))); });
    pr.on('error', (e) => { clearTimeout(t); falha(e); });
  });
}
export async function baixarVideo(url, base) {
  fs.mkdirSync(TMP, { recursive: true });
  // link direto de vídeo
  const h = await fetch(url, { method: 'HEAD', redirect: 'follow' }).catch(() => null);
  const ct = h?.headers.get('content-type') || '';
  if (h?.ok && ct.startsWith('video/')) {
    const r = await fetch(url);
    const ext = ct.includes('webm') ? 'webm' : ct.includes('quicktime') ? 'mov' : 'mp4';
    const arq = path.join(TMP, `${base}.${ext}`);
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.length > MAX_BYTES) throw new Error('Vídeo acima de 400 MB');
    fs.writeFileSync(arq, buf);
    return { arquivo: arq, mime: ct.split(';')[0], ext };
  }
  const bin = await binYtdlp();
  const molde = path.join(TMP, `${base}.%(ext)s`);
  await rodar(bin, ['--no-playlist', '--no-warnings', '-f', 'mp4/bestvideo[ext=mp4]+bestaudio[ext=m4a]/best', '--max-filesize', '400M', '-o', molde, url], 10 * 60_000);
  const nome = fs.readdirSync(TMP).find((f) => f.startsWith(`${base}.`) && !f.endsWith('.part'));
  if (!nome) throw new Error('O vídeo não foi baixado');
  const ext = nome.split('.').pop();
  return { arquivo: path.join(TMP, nome), mime: ext === 'webm' ? 'video/webm' : ext === 'mov' ? 'video/quicktime' : 'video/mp4', ext };
}

const limpo = (s) => String(s || '').replace(/[\\/:*?"<>|\n\r]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);

// baixa o vídeo e salva na pasta do SKU (subpasta "Clips"); devolve { arquivo, id, link }
export async function salvarVideoNoDrive({ companyId, businessId, sku, video, itemId, k }) {
  const pasta = await pastaDoSku(businessId, sku);
  if (pasta.erro) throw new Error(pasta.erro);
  await token(companyId);
  const destino = await subpasta(companyId, pasta.id, 'Clips');
  const base = `item${itemId}-v${k}-${Date.now()}`;
  const v = await baixarVideo(video.url, base);
  try {
    const nome = `${limpo(sku)} - ${limpo(video.tipo || 'video')} - ${limpo(video.titulo || video.dono || 'clip')}.${v.ext}`;
    const f = await enviarArquivo(companyId, destino, nome, v.mime, v.arquivo);
    return { arquivo: nome, id: f.id, link: f.webViewLink || `https://drive.google.com/file/d/${f.id}/view`, pasta: pasta.link };
  } finally { fs.rmSync(v.arquivo, { force: true }); }
}

// ---- rotas: conectar / desconectar a conta Google da agência ----
const ESCOPOS = 'openid email https://www.googleapis.com/auth/drive';
const assinar = (txt) => crypto.createHmac('sha256', process.env.JWT_SECRET || 'gd').update(txt).digest('base64url');
const redirectUri = (req) => `${process.env.PUBLIC_URL || `${req.protocol === 'http' && !/localhost|127\.0\.0\.1/.test(req.get('host')) ? 'https' : req.protocol}://${req.get('host')}`}/api/google/callback`;
export function registerDrive(app, { adminOnly, wrap }) {
  app.get('/api/drive/conexao', wrap(async (req, res) => res.json({ ...(await driveStatus(req.user.company_id)), redirect_uri: redirectUri(req) })));
  app.get('/api/google/connect', adminOnly, wrap(async (req, res) => {
    if (!OAUTH_ID() || !OAUTH_SECRET()) return res.status(400).send('Falta GOOGLE_OAUTH_CLIENT_ID e GOOGLE_OAUTH_CLIENT_SECRET no Render.');
    const st = `${req.user.company_id}.${req.user.id}.${Date.now()}`;
    const q = new URLSearchParams({ client_id: OAUTH_ID(), redirect_uri: redirectUri(req), response_type: 'code', scope: ESCOPOS, access_type: 'offline', prompt: 'consent', include_granted_scopes: 'true', state: `${st}.${assinar(st)}` });
    res.redirect(`https://accounts.google.com/o/oauth2/v2/auth?${q}`);
  }));
  app.get('/api/google/callback', adminOnly, wrap(async (req, res) => {
    const volta = (m) => res.redirect(`/configuracoes?aba=ia&drive=${encodeURIComponent(m)}`);
    if (req.query.error) return volta(`erro: ${req.query.error}`);
    const [cid, uid, ts, sig] = String(req.query.state || '').split('.');
    if (!sig || sig !== assinar(`${cid}.${uid}.${ts}`) || Number(cid) !== req.user.company_id || Date.now() - Number(ts) > 15 * 60_000) return volta('erro: pedido de conexão inválido ou expirado, tente de novo');
    const r = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ code: String(req.query.code || ''), client_id: OAUTH_ID(), client_secret: OAUTH_SECRET(), redirect_uri: redirectUri(req), grant_type: 'authorization_code' }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.access_token) return volta(`erro: ${j.error_description || j.error || r.status}`);
    if (!j.refresh_token) return volta('erro: o Google não devolveu a autorização permanente; remova o acesso do app na conta Google e conecte de novo');
    if (!String(j.scope || '').includes('auth/drive')) return volta('erro: a permissão do Google Drive não foi marcada; conecte de novo e marque o acesso ao Drive');
    const me = await fetch('https://openidconnect.googleapis.com/v1/userinfo', { headers: { authorization: `Bearer ${j.access_token}` } }).then((x) => x.json()).catch(() => ({}));
    await pool.query(`INSERT INTO google_drive_conn (company_id, email, refresh_token_enc, connected_by, connected_at, last_error) VALUES ($1,$2,$3,$4,now(),NULL)
      ON CONFLICT (company_id) DO UPDATE SET email=EXCLUDED.email, refresh_token_enc=EXCLUDED.refresh_token_enc, connected_by=EXCLUDED.connected_by, connected_at=now(), last_error=NULL`,
    [req.user.company_id, me.email || null, enc(j.refresh_token), req.user.id]);
    cacheOauth.delete(req.user.company_id);
    volta('ok');
  }));
  app.delete('/api/google/connection', adminOnly, wrap(async (req, res) => {
    const cx = await conexao(req.user.company_id);
    if (cx) {
      fetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(dec(cx.refresh_token_enc))}`, { method: 'POST' }).catch(() => {});
      await pool.query('DELETE FROM google_drive_conn WHERE company_id=$1', [req.user.company_id]);
      cacheOauth.delete(req.user.company_id);
    }
    res.json({ ok: true });
  }));
}
