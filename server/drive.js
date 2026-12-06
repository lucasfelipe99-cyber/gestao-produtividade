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
export const SEM_DRIVE = 'O Google Drive ainda não está conectado: conecte em Configurações → IA e chaves';
// limpa o que às vezes vem junto ao colar (http://, aspas, espaços, barra no fim)
const limparChave = (v) => String(v || '').trim().replace(/^["']|["']$/g, '').replace(/^https?:\/\//i, '').replace(/\/+$/, '').trim();
const OAUTH_ID = () => limparChave(process.env.GOOGLE_OAUTH_CLIENT_ID);
const OAUTH_SECRET = () => limparChave(process.env.GOOGLE_OAUTH_CLIENT_SECRET);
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
  if (!c?.client_email || !c?.private_key) throw Object.assign(new Error(SEM_DRIVE), { semDrive: true });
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

// ---- Drive organizado: pasta raiz → uma pasta por cliente → uma pasta por SKU → Fotos / Clips ----
// Nunca duas pastas para o mesmo cliente nem para o mesmo SKU: o sistema guarda o id de cada uma, procura pelo nome
// antes de criar e faz uma coisa de cada vez (trava por pasta).
const travas = new Map();
function comTrava(chave, fn) {
  const ant = travas.get(chave) || Promise.resolve();
  const p = ant.catch(() => {}).then(fn);
  const fim = p.catch(() => {}).finally(() => { if (travas.get(chave) === fim) travas.delete(chave); });
  travas.set(chave, fim);
  return p;
}
async function existe(companyId, id) {
  const r = await gapi(companyId, `https://www.googleapis.com/drive/v3/files/${id}?fields=id,trashed&supportsAllDrives=true`);
  if (!r.ok) return false;
  const j = await r.json().catch(() => ({}));
  return !!j.id && !j.trashed;
}
async function pastaRaiz(companyId) {
  return comTrava(`raiz:${companyId}`, async () => {
    const cfg = await one('SELECT * FROM drive_settings WHERE company_id=$1', [companyId]);
    if (cfg?.root_folder_id && await existe(companyId, cfg.root_folder_id)) return cfg.root_folder_id;
    // sem raiz definida: cria "Gestão de Demandas — Clientes" no Drive da conta conectada (uma vez só)
    const q = encodeURIComponent("name='Gestão de Demandas — Clientes' and mimeType='application/vnd.google-apps.folder' and 'root' in parents and trashed=false");
    const r = await gapi(companyId, `https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,webViewLink)`);
    let f = (await r.json().catch(() => ({}))).files?.[0];
    if (!f) {
      const c = await gapi(companyId, 'https://www.googleapis.com/drive/v3/files?fields=id,webViewLink', { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'Gestão de Demandas — Clientes', mimeType: 'application/vnd.google-apps.folder' }) });
      f = await c.json().catch(() => ({}));
      if (!c.ok || !f.id) throw new Error('Não consegui criar a pasta raiz dos clientes no Drive');
    }
    await pool.query(`INSERT INTO drive_settings (company_id, root_folder_id, root_folder_link, updated_at) VALUES ($1,$2,$3,now())
      ON CONFLICT (company_id) DO UPDATE SET root_folder_id=EXCLUDED.root_folder_id, root_folder_link=EXCLUDED.root_folder_link, updated_at=now()`, [companyId, f.id, f.webViewLink || null]);
    return f.id;
  });
}
async function pastaDoCliente(companyId, businessId) {
  return comTrava(`cli:${businessId}`, async () => {
    const b = await one('SELECT id, name, drive_folder_id FROM businesses WHERE id=$1 AND company_id=$2', [businessId, companyId]);
    if (!b) throw new Error('Cliente não encontrado');
    if (b.drive_folder_id && await existe(companyId, b.drive_folder_id)) return b.drive_folder_id;
    const id = await subpasta(companyId, await pastaRaiz(companyId), limpo(b.name) || `Cliente ${b.id}`);
    await pool.query('UPDATE businesses SET drive_folder_id=$2 WHERE id=$1', [b.id, id]);
    return id;
  });
}
// a pasta do SKU: a que já está cadastrada no SKU; se não houver, a pasta com o nome do SKU dentro da pasta do cliente (cria se faltar)
export async function pastaDoSku(companyId, businessId, sku) {
  const s = String(sku || '').trim();
  if (!s) throw new Error('Item sem SKU');
  return comTrava(`sku:${businessId}:${s.toLowerCase()}`, async () => {
    const a = await one(`SELECT drive_link FROM sku_info WHERE business_id=$1 AND lower(sku)=lower($2) AND drive_link IS NOT NULL ORDER BY id DESC LIMIT 1`, [businessId, s]);
    const b = a || await one(`SELECT gi.drive_link FROM group_items gi JOIN group_tasks gt ON gt.id=gi.group_id WHERE gt.business_id=$1 AND lower(gi.sku)=lower($2) AND gi.drive_link IS NOT NULL ORDER BY gi.id DESC LIMIT 1`, [businessId, s]);
    const atual = pastaDoLink(b?.drive_link);
    if (atual) {
      // o SKU já tem pasta: usa ela (nunca cria uma segunda)
      if (!(await existe(companyId, atual))) throw new Error(`O SKU ${s} já tem uma pasta cadastrada que a conta conectada não consegue abrir (sem acesso ou apagada): confira o link da pasta do SKU`);
      if (!a) await gravarLinkSku(companyId, businessId, s, b.drive_link);
      return atual;
    }
    const id = await subpasta(companyId, await pastaDoCliente(companyId, businessId), limpo(s));
    await gravarLinkSku(companyId, businessId, s, `https://drive.google.com/drive/folders/${id}`);
    return id;
  });
}
async function gravarLinkSku(companyId, businessId, sku, link, trocar = false) {
  await pool.query(`INSERT INTO sku_info (company_id, business_id, sku, drive_link, drive_at) VALUES ($1,$2,$3,$4,now())
    ON CONFLICT (business_id, lower(sku)) DO UPDATE SET drive_link = CASE WHEN $5 OR sku_info.drive_link IS NULL THEN EXCLUDED.drive_link ELSE sku_info.drive_link END,
      drive_at = CASE WHEN $5 OR sku_info.drive_link IS NULL THEN now() ELSE sku_info.drive_at END`, [companyId, businessId, sku, link, trocar]);
}
async function pastaDoTipo(companyId, businessId, sku, tipo) {
  const skuId = await pastaDoSku(companyId, businessId, sku);
  return comTrava(`sub:${skuId}:${tipo}`, () => subpasta(companyId, skuId, tipo));
}

async function enviarBuffer(companyId, pastaId, nome, mime, buf) {
  const ini = await gapi(companyId, 'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&supportsAllDrives=true&fields=id,webViewLink', {
    method: 'POST', headers: { 'content-type': 'application/json; charset=UTF-8', 'x-upload-content-type': mime, 'x-upload-content-length': String(buf.length) },
    body: JSON.stringify({ name: nome, parents: [pastaId] }) });
  if (!ini.ok) { const j = await ini.json().catch(() => ({})); throw new Error(`O Drive recusou o envio: ${j.error?.message || ini.status}`); }
  const up = await fetch(ini.headers.get('location'), { method: 'PUT', headers: { 'content-type': mime }, body: buf });
  const j = await up.json().catch(() => ({}));
  if (!up.ok || !j.id) throw new Error(`Falha ao enviar ao Drive: ${j.error?.message || up.status}`);
  return j;
}

async function enviarArquivo(companyId, pastaId, nome, mime, arquivo) {
  const tam = fs.statSync(arquivo).size;
  const ini = await gapi(companyId, 'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&supportsAllDrives=true&fields=id,webViewLink', {
    method: 'POST', headers: { 'content-type': 'application/json; charset=UTF-8', 'x-upload-content-type': mime, 'x-upload-content-length': String(tam) },
    body: JSON.stringify({ name: nome, parents: [pastaId] }) });
  if (!ini.ok) { const j = await ini.json().catch(() => ({})); throw new Error(`O Drive recusou o envio: ${j.error?.message || ini.status}`); }
  const loc = ini.headers.get('location');
  const rs = fs.createReadStream(arquivo); rs.on('error', () => {}); // o arquivo temporário pode ser apagado antes de o stream terminar: nunca derruba o servidor
  const up = await fetch(loc, { method: 'PUT', headers: { 'content-type': mime, 'content-length': String(tam) }, body: rs, duplex: 'half' });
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

// ---- deixa o vídeo no padrão do clip do Mercado Livre: vertical 9:16, de 10 s a 1 min, MP4, até 280 MB ----
// Vídeo horizontal ou quadrado não é cortado: fica inteiro no centro, com o próprio vídeo desfocado preenchendo o fundo.
let binFfmpeg = null;
async function ffmpeg() {
  if (binFfmpeg) return binFfmpeg;
  try { const m = await import('ffmpeg-static'); if (m.default && fs.existsSync(m.default)) return (binFfmpeg = m.default); } catch { /* usa o do sistema */ }
  return (binFfmpeg = 'ffmpeg');
}
function info(arquivo, bin) {
  return new Promise((ok) => {
    const pr = spawn(bin, ['-hide_banner', '-i', arquivo], { stdio: ['ignore', 'ignore', 'pipe'] });
    let err = ''; pr.stderr.on('data', (d) => { err += d; });
    pr.on('close', () => {
      const d = err.match(/Duration: (\d+):(\d+):([\d.]+)/);
      const v = err.match(/Video:[^\n]*?(\d{2,5})x(\d{2,5})/);
      ok({ duracao: d ? (+d[1]) * 3600 + (+d[2]) * 60 + parseFloat(d[3]) : null, largura: v ? +v[1] : null, altura: v ? +v[2] : null, audio: /Audio:/.test(err) });
    });
    pr.on('error', () => ok({}));
  });
}
export async function checarFfmpeg() {
  const bin = await ffmpeg();
  return new Promise((ok) => { const pr = spawn(bin, ['-version'], { stdio: ['ignore', 'pipe', 'ignore'] }); let o = ''; pr.stdout.on('data', (d) => { o += d; }); pr.on('close', (c) => ok(c === 0 ? `${bin} · ${o.split('\n')[0]}` : null)); pr.on('error', () => ok(null)); });
}
export const ML_CLIP = { largura: 1080, altura: 1920, min_s: 10, max_s: 60, max_mb: 280 };
export async function prepararParaML(arquivo, video = {}) {
  const bin = await ffmpeg();
  const i = await info(arquivo, bin);
  if (!i.duracao || !i.largura) throw new Error('Não consegui ler o vídeo (arquivo corrompido ou formato desconhecido)');
  const ini = Math.max(0, Math.min(Number(video.trecho?.inicio_s) || 0, i.duracao - 1));
  const fimPedido = Number(video.trecho?.fim_s) || i.duracao;
  const dur = Math.max(1, Math.min(fimPedido - ini, i.duracao - ini, ML_CLIP.max_s - 0.5));
  const saida = arquivo.replace(/\.[^.]+$/, '') + '-ml.mp4';
  const { largura: W, altura: H } = ML_CLIP;
  const filtro = `[0:v]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},boxblur=20:2[fundo];[0:v]scale=${W}:${H}:force_original_aspect_ratio=decrease[frente];[fundo][frente]overlay=(W-w)/2:(H-h)/2,setsar=1,format=yuv420p[v]`;
  const args = ['-hide_banner', '-y', '-ss', String(ini), '-t', String(dur.toFixed(2)), '-i', arquivo, '-filter_complex', filtro, '-map', '[v]', '-map', '0:a?',
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-maxrate', '8M', '-bufsize', '16M', '-r', '30', '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', saida];
  await rodar(bin, args, 15 * 60_000);
  const mb = fs.statSync(saida).size / 1024 / 1024;
  if (mb > ML_CLIP.max_mb) { fs.rmSync(saida, { force: true }); throw new Error(`O vídeo ajustado ficou com ${mb.toFixed(0)} MB (o Mercado Livre aceita até 280 MB)`); }
  fs.rmSync(arquivo, { force: true });
  const vertical = Math.abs(i.largura / i.altura - 9 / 16) < 0.02;
  return {
    arquivo: saida, mime: 'video/mp4', ext: 'mp4',
    ajuste: { original: `${i.largura}x${i.altura}, ${Math.round(i.duracao)}s`, final: `${W}x${H} (9:16), ${Math.round(dur)}s, ${mb.toFixed(1)} MB`,
      cortado: i.duracao > dur + 0.5 ? `trecho de ${Math.round(ini)}s a ${Math.round(ini + dur)}s` : null, fundo_desfocado: !vertical,
      aviso: dur < ML_CLIP.min_s ? `O vídeo tem só ${Math.round(dur)}s: o Mercado Livre pede no mínimo 10s` : null },
  };
}

const limpo = (s) => String(s || '').replace(/[\\/:*?"<>|\n\r]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);

// vídeo que já está no Drive (salvo antes do ajuste): baixa do Drive, deixa no modelo do clip do ML, salva e manda o antigo para a lixeira
export async function ajustarVideoDoDrive({ companyId, video, itemId, k }) {
  const id = video.drive?.id;
  if (!id) throw new Error('O vídeo não tem arquivo no Drive');
  fs.mkdirSync(TMP, { recursive: true });
  const meta = await (await gapi(companyId, `https://www.googleapis.com/drive/v3/files/${id}?fields=id,name,parents,mimeType&supportsAllDrives=true`)).json().catch(() => ({}));
  if (!meta.id) throw new Error('Não achei o arquivo no Drive (foi apagado ou a conta não tem acesso)');
  const r = await gapi(companyId, `https://www.googleapis.com/drive/v3/files/${id}?alt=media&supportsAllDrives=true`);
  if (!r.ok) throw new Error(`Não consegui baixar o vídeo do Drive (${r.status})`);
  const orig = path.join(TMP, `drv-${itemId}-${k}-${Date.now()}.${(meta.name || '').split('.').pop() || 'mp4'}`);
  fs.writeFileSync(orig, Buffer.from(await r.arrayBuffer()));
  let atual = orig;
  try {
    const ml = await prepararParaML(orig, video); atual = ml.arquivo;
    const nome = `${String(meta.name || 'clip').replace(/\.[^.]+$/, '').replace(/ \(ML 9x16\)$/, '')} (ML 9x16).mp4`;
    const f = await enviarArquivo(companyId, meta.parents?.[0], nome, ml.mime, ml.arquivo);
    await gapi(companyId, `https://www.googleapis.com/drive/v3/files/${id}?supportsAllDrives=true`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ trashed: true }) }).catch(() => {});
    return { arquivo: nome, id: f.id, link: f.webViewLink || `https://drive.google.com/file/d/${f.id}/view`, ajuste: ml.ajuste };
  } finally { fs.rmSync(orig, { force: true }); fs.rmSync(atual, { force: true }); }
}

// o gestor enviou o arquivo do vídeo (baixado no computador dele): salva na pasta do SKU / Clips
export async function salvarArquivoDeVideo({ companyId, businessId, sku, video, arquivo, mime, ext }) {
  let atual = arquivo;
  try {
    await token(companyId);
    const destino = await pastaDoTipo(companyId, businessId, sku, 'Clips');
    const ml = await prepararParaML(arquivo, video); atual = ml.arquivo;
    const nome = `${limpo(sku)} - ${limpo(video.tipo || 'video')} - ${limpo(video.titulo || video.dono || 'clip')} (ML 9x16).mp4`;
    const f = await enviarArquivo(companyId, destino, nome, ml.mime, ml.arquivo);
    return { arquivo: nome, id: f.id, link: f.webViewLink || `https://drive.google.com/file/d/${f.id}/view`, pasta: `https://drive.google.com/drive/folders/${destino}`, enviado_manual: true, ajuste: ml.ajuste };
  } finally { fs.rmSync(arquivo, { force: true }); fs.rmSync(atual, { force: true }); }
}
export const TMP_CLIPS = TMP;

// baixa o vídeo e salva na pasta do SKU (subpasta "Clips"); devolve { arquivo, id, link }
export async function salvarVideoNoDrive({ companyId, businessId, sku, video, itemId, k }) {
  await token(companyId);
  const destino = await pastaDoTipo(companyId, businessId, sku, 'Clips');
  const base = `item${itemId}-v${k}-${Date.now()}`;
  const v = await baixarVideo(video.url, base);
  let atual = v.arquivo;
  try {
    const ml = await prepararParaML(v.arquivo, video); atual = ml.arquivo;
    const nome = `${limpo(sku)} - ${limpo(video.tipo || 'video')} - ${limpo(video.titulo || video.dono || 'clip')} (ML 9x16).mp4`;
    const f = await enviarArquivo(companyId, destino, nome, ml.mime, ml.arquivo);
    return { arquivo: nome, id: f.id, link: f.webViewLink || `https://drive.google.com/file/d/${f.id}/view`, pasta: `https://drive.google.com/drive/folders/${destino}`, ajuste: ml.ajuste };
  } finally { fs.rmSync(v.arquivo, { force: true }); fs.rmSync(atual, { force: true }); }
}

// ---- fotos aprovadas → pasta do SKU / Fotos (uma de cada vez) ----
const filaFotos = []; let rodandoFotos = false;
export function enfileirarFotos(itemId) { if (!filaFotos.includes(itemId)) filaFotos.push(itemId); if (!rodandoFotos) rodarFotos(); }
async function rodarFotos() {
  rodandoFotos = true;
  const { broadcast } = await import('./db.js');
  while (filaFotos.length) {
    const itemId = filaFotos.shift();
    const it = await one('SELECT id, company_id, business_id, sku FROM gc_items WHERE id=$1', [itemId]).catch(() => null);
    if (!it) continue;
    const arqs = (await pool.query(`SELECT id, slot, mime FROM gc_files WHERE item_id=$1 AND status='aprovada' AND coalesce(drive_status,'') <> 'salvo' ORDER BY (slot='1') DESC, id`, [itemId])).rows;
    for (const f of arqs) {
      await pool.query(`UPDATE gc_files SET drive_status='salvando', drive_erro=NULL WHERE id=$1`, [f.id]);
      try {
        const destino = await pastaDoTipo(it.company_id, it.business_id, it.sku, 'Fotos');
        const buf = (await one('SELECT data FROM gc_files WHERE id=$1', [f.id])).data;
        const ext = /png/.test(f.mime) ? 'png' : /webp/.test(f.mime) ? 'webp' : 'jpg';
        const nome = `${limpo(it.sku)} - ${f.slot === '1' ? '01 capa' : `${String(f.id).slice(-4)} ${limpo(f.slot).replace(/_/g, ' ')}`}.${ext}`;
        const r = await enviarBuffer(it.company_id, destino, nome, f.mime || 'image/jpeg', buf);
        await pool.query(`UPDATE gc_files SET drive_status='salvo', drive_link=$2 WHERE id=$1`, [f.id, r.webViewLink || `https://drive.google.com/file/d/${r.id}/view`]);
      } catch (e) {
        if (e.semDrive) { await pool.query(`UPDATE gc_files SET drive_status=NULL WHERE id=$1`, [f.id]); filaFotos.length = 0; break; }
        await pool.query(`UPDATE gc_files SET drive_status='erro', drive_erro=$2 WHERE id=$1`, [f.id, String(e.message).slice(0, 400)]);
      }
    }
    broadcast(it.company_id, { type: 'gc' });
  }
  rodandoFotos = false;
}
export async function retomarFotos() {
  await pool.query(`UPDATE gc_files SET drive_status=NULL, drive_erro=NULL WHERE drive_status='erro' AND drive_erro LIKE 'O Google Drive ainda não está conectado%'`);
  for (const r of (await pool.query(`SELECT DISTINCT item_id FROM gc_files WHERE status='aprovada' AND (drive_status IS NULL OR drive_status='salvando')`)).rows) enfileirarFotos(r.item_id);
}

// ---- rotas: conectar / desconectar a conta Google da agência ----
const ESCOPOS = 'openid email https://www.googleapis.com/auth/drive';
const assinar = (txt) => crypto.createHmac('sha256', process.env.JWT_SECRET || 'gd').update(txt).digest('base64url');
const redirectUri = (req) => `${process.env.PUBLIC_URL || `${req.protocol === 'http' && !/localhost|127\.0\.0\.1/.test(req.get('host')) ? 'https' : req.protocol}://${req.get('host')}`}/api/google/callback`;
export function registerDrive(app, { adminOnly, wrap }) {
  app.get('/api/drive/conexao', wrap(async (req, res) => {
    const cfg = await one('SELECT root_folder_link FROM drive_settings WHERE company_id=$1', [req.user.company_id]);
    res.json({ ...(await driveStatus(req.user.company_id)), redirect_uri: redirectUri(req), pasta_raiz: cfg?.root_folder_link || null });
  }));
  // a pasta onde ficam as pastas dos clientes (se não definir, o sistema cria "Gestão de Demandas — Clientes")
  app.put('/api/drive/raiz', adminOnly, wrap(async (req, res) => {
    const link = String(req.body?.link || '').trim();
    const id = pastaDoLink(link);
    if (!id) return res.status(400).json({ error: 'Cole o link de uma pasta do Google Drive (…/folders/…)' });
    if (!(await existe(req.user.company_id, id))) return res.status(400).json({ error: 'A conta conectada não consegue abrir essa pasta' });
    await pool.query(`INSERT INTO drive_settings (company_id, root_folder_id, root_folder_link, updated_at) VALUES ($1,$2,$3,now())
      ON CONFLICT (company_id) DO UPDATE SET root_folder_id=EXCLUDED.root_folder_id, root_folder_link=EXCLUDED.root_folder_link, updated_at=now()`, [req.user.company_id, id, link]);
    res.json({ ok: true });
  }));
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
    setTimeout(() => { retomarFotos().catch(() => {}); import('./clips.js').then((m) => m.retomarDownloads()).catch(() => {}); }, 1000);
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
