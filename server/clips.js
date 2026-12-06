// Clips: o agente (Grok) acha vídeos que já existem do produto (orgânicos, de uso, institucionais, demonstração…),
// uns 5 por produto. O gestor aprova ou recusa cada um; recusou, o agente acha outro. Aprovado → o sistema baixa
// e salva na pasta do SKU no Drive do cliente (subpasta "Clips").
import { pool, broadcast } from './db.js';
import { salvarVideoNoDrive, salvarArquivoDeVideo, TMP_CLIPS, baixarVideo, ajustarVideoDoDrive } from './drive.js';
import fs from 'node:fs';
import path from 'node:path';

// erro do baixador → mensagem curta para o gestor
export function erroAmigavel(msg) {
  const m = String(msg || '');
  if (/sign in to confirm|not a bot|cookies/i.test(m) && /youtube/i.test(m)) return 'O YouTube bloqueou o download pelo servidor. Baixe o vídeo no seu computador e use "Enviar arquivo".';
  if (/instagram/i.test(m) && /login|cookies|rate/i.test(m)) return 'O Instagram exige login para baixar. Baixe o vídeo no seu computador e use "Enviar arquivo".';
  if (/tiktok/i.test(m) && /(blocked|403|cookies|login)/i.test(m)) return 'O TikTok bloqueou o download pelo servidor. Baixe o vídeo no seu computador e use "Enviar arquivo".';
  if (/private|unavailable|removed|not available/i.test(m)) return 'O vídeo está privado ou foi removido.';
  return m.replace(/\s*See https?:\/\/\S+.*/s, '').slice(0, 240);
}

export const META_VIDEOS = 5;
export const MAX_VIDEOS = 20;   // limite de sugestões por produto, para não ficar procurando para sempre
export const TIPOS_VIDEO = ['organico', 'uso', 'institucional', 'demonstracao', 'unboxing', 'review', 'tutorial', 'resultado', 'outro'];
const one = async (sql, p) => (await pool.query(sql, p)).rows[0];
const hist = (who, what) => JSON.stringify([{ at: new Date().toISOString(), by: who, what }]);

// status antigos (autorização) → novos
const st = (v) => (v.status === 'autorizado' ? 'aprovado' : v.status === 'pedir_autorizacao' ? 'pendente' : v.status || 'pendente');
export function normUrl(u) {
  try {
    const x = new URL(String(u).trim());
    const host = x.hostname.replace(/^www\.|^m\./, '');
    if (/youtube\.com$/.test(host) && x.searchParams.get('v')) return `youtube:${x.searchParams.get('v')}`;
    if (host === 'youtu.be') return `youtube:${x.pathname.slice(1)}`;
    if (/youtube\.com$/.test(host) && x.pathname.startsWith('/shorts/')) return `youtube:${x.pathname.split('/')[2]}`;
    return `${host}${x.pathname.replace(/\/$/, '')}`.toLowerCase();
  } catch { return String(u || '').trim().toLowerCase(); }
}
export function situacaoClip(data) {
  const vids = (data?.videos || []).map((v) => ({ ...v, status: st(v) }));
  const meta = Number(data?.meta_videos) || META_VIDEOS;
  const pendentes = vids.filter((v) => v.status === 'pendente').length;
  const aprovados = vids.filter((v) => v.status === 'aprovado').length;
  const recusados = vids.filter((v) => v.status === 'recusado').length;
  return { meta, pendentes, aprovados, recusados, total: vids.length, faltam: Math.max(0, meta - pendentes - aprovados), esgotou: vids.length >= MAX_VIDEOS };
}
// em que etapa o item fica depois de uma entrega ou decisão
export function etapaClip(data) {
  const s = situacaoClip(data);
  if (s.pendentes) return 'aguardando_aprovacao';
  if (s.aprovados >= s.meta) return 'aprovado';
  if (s.esgotou) return s.aprovados ? 'aprovado' : 'descartado';
  return 'pesquisa';
}

// o agente manda vídeos: entra só o que falta para chegar a 5, sem repetir nem voltar com recusado
export function juntarVideos(data, videos, quem) {
  const atuais = (data?.videos || []).map((v) => ({ ...v, status: st(v) }));
  const vistos = new Set(atuais.map((v) => normUrl(v.url)));
  let vaga = situacaoClip({ ...data, videos: atuais }).faltam;
  const aceitos = [], ignorados = [];
  for (const v of (Array.isArray(videos) ? videos : []).slice(0, 20)) {
    const url = String(v?.url || '').trim();
    if (!/^https:\/\//i.test(url)) { ignorados.push({ url, motivo: 'link inválido (precisa começar com https://)' }); continue; }
    const n = normUrl(url);
    if (vistos.has(n)) { const ant = atuais.find((x) => normUrl(x.url) === n); ignorados.push({ url, motivo: ant?.status === 'recusado' ? 'já foi recusado pelo gestor' : 'já está na lista' }); continue; }
    if (atuais.length + aceitos.length >= MAX_VIDEOS) { ignorados.push({ url, motivo: `limite de ${MAX_VIDEOS} vídeos por produto` }); continue; }
    if (vaga <= 0) { ignorados.push({ url, motivo: `já há ${META_VIDEOS} vídeos aguardando ou aprovados` }); continue; }
    vistos.add(n); vaga--;
    aceitos.push({
      url, tipo: TIPOS_VIDEO.includes(v.tipo) ? v.tipo : 'outro', titulo: String(v.titulo || '').slice(0, 200), dono: String(v.dono || v.canal || '').slice(0, 160),
      plataforma: String(v.plataforma || '').slice(0, 40), duracao_s: Number(v.duracao_s) || null, formato: ['vertical', 'horizontal', 'quadrado'].includes(v.formato) ? v.formato : null,
      idioma: String(v.idioma || '').slice(0, 20) || null, publicado_em: v.publicado_em ? String(v.publicado_em).slice(0, 20) : null,
      motivo: String(v.motivo || '').slice(0, 600), nota: Number.isFinite(Number(v.nota)) ? Math.max(0, Math.min(100, Number(v.nota))) : null,
      direitos: String(v.direitos || '').slice(0, 300) || null, status: 'pendente', sugerido_em: new Date().toISOString(), sugerido_por: quem,
    });
  }
  return { data: { ...data, videos: [...atuais, ...aceitos] }, aceitos, ignorados };
}

// fila de downloads (um de cada vez, para não pesar o servidor)
const fila = []; let rodando = false;
export function enfileirarDrive(itemId, k) { fila.push([itemId, k]); if (!rodando) rodar(); }
export function enfileirarAjuste(itemId, k) { fila.push([itemId, k, 'ajuste']); if (!rodando) rodar(); }
async function marcar(itemId, k, drive, what) {
  await pool.query(`UPDATE gc_items SET data = jsonb_set(data, $2::text[], $3::jsonb), history = history || $4::jsonb, updated_at=now() WHERE id=$1`,
    [itemId, ['videos', String(k), 'drive'], JSON.stringify(drive), what ? hist('Sistema', what) : '[]']);
}
async function rodar() {
  rodando = true;
  while (fila.length) {
    const [itemId, k, tipo] = fila.shift();
    const it = await one('SELECT * FROM gc_items WHERE id=$1', [itemId]).catch(() => null);
    const v = it?.data?.videos?.[k];
    if (!v || st(v) !== 'aprovado') continue;
    if (tipo === 'ajuste') {
      if (v.drive?.status !== 'salvo' || v.drive?.ajuste) continue;
      await marcar(itemId, k, { ...v.drive, status: 'ajustando' });
      broadcast(it.company_id, { type: 'gc' });
      try {
        const r = await ajustarVideoDoDrive({ companyId: it.company_id, video: v, itemId, k });
        await marcar(itemId, k, { ...v.drive, ...r, status: 'salvo', em: new Date().toISOString() }, `Vídeo colocado no modelo do clip do ML: ${r.ajuste.final}`);
      } catch (e) {
        await marcar(itemId, k, { ...v.drive, status: 'salvo', erro_ajuste: erroAmigavel(e.message) }, `Não consegui colocar no modelo do ML: ${erroAmigavel(e.message)}`);
      }
      broadcast(it.company_id, { type: 'gc' });
      continue;
    }
    await marcar(itemId, k, { status: 'baixando', em: new Date().toISOString() });
    broadcast(it.company_id, { type: 'gc' });
    try {
      const r = await salvarVideoNoDrive({ companyId: it.company_id, businessId: it.business_id, sku: it.sku, video: v, itemId, k });
      await marcar(itemId, k, { status: 'salvo', ...r, em: new Date().toISOString() }, `Vídeo salvo no Drive do cliente: ${r.arquivo}`);
    } catch (e) {
      if (e.semDrive) { await marcar(itemId, k, { status: 'aguardando_drive', erro: e.message, em: new Date().toISOString() }); broadcast(it.company_id, { type: 'gc' }); fila.length = 0; break; }
      const msg = erroAmigavel(e.message);
      // download bloqueado pela plataforma: avisa o agente para ele baixar do lado dele e mandar o arquivo
      const bloqueado = /bloqueou|exige login/i.test(msg);
      await marcar(itemId, k, { status: bloqueado ? 'aguardando_agente' : 'erro', erro: msg, em: new Date().toISOString() },
        bloqueado ? `O servidor não conseguiu baixar (${msg.split('.')[0]}) — avisei o agente para baixar e enviar o arquivo` : `Não consegui salvar o vídeo no Drive: ${msg}`);
      if (bloqueado) import('./agentapi.js').then((m) => m.avisarAgente(it.company_id, 'clips', { download_falhou: 1, cliente_id: it.business_id, item: it.id, video: k, url: v.url, enviar_em: `/api/agente/itens/${it.id}/videos/${k}/arquivo` })).catch(() => {});
    }
    broadcast(it.company_id, { type: 'gc' });
  }
  rodando = false;
}
// aprovados que ficaram sem salvar (ex.: o servidor reiniciou no meio)
export async function retomarDownloads() {
  const rows = (await pool.query(`SELECT id, company_id, business_id, data FROM gc_items WHERE tab='clip' AND data ? 'videos'`)).rows;
  for (const it of rows) (it.data.videos || []).forEach((v, k) => {
    if (st(v) === 'aprovado' && (!v.drive || ['baixando', 'aguardando_drive'].includes(v.drive.status))) enfileirarDrive(it.id, k);
    // erros antigos de bloqueio da plataforma: passa para o agente baixar
    if (st(v) === 'aprovado' && v.drive?.status === 'erro' && /not a bot|sign in to confirm|bloqueou|exige login/i.test(v.drive.erro || '')) {
      const msg = erroAmigavel(v.drive.erro);
      marcar(it.id, k, { ...v.drive, status: 'aguardando_agente', erro: msg }, 'O servidor não conseguiu baixar — avisei o agente para baixar e enviar o arquivo')
        .then(() => import('./agentapi.js')).then((m) => m.avisarAgente(it.company_id, 'clips', { download_falhou: 1, cliente_id: it.business_id, item: it.id, video: k, url: v.url })).catch(() => {});
    }
  });
}

// pedidos de clips antigos eram por anúncio: junta os do mesmo SKU num só (os vídeos de todos ficam no que sobra)
export async function unificarPorSku() {
  const grupos = (await pool.query(`SELECT company_id, business_id, lower(trim(sku)) AS sku, array_agg(id ORDER BY id) AS ids FROM gc_items
    WHERE tab='clip' AND sku IS NOT NULL AND stage NOT IN ('aprovado','descartado','no_ar','concluido') GROUP BY 1,2,3 HAVING count(*) > 1`)).rows;
  for (const g of grupos) {
    const itens = (await pool.query('SELECT id, data FROM gc_items WHERE id = ANY($1) ORDER BY id', [g.ids])).rows;
    const fica = itens.reduce((a, b) => ((b.data?.videos || []).length > (a.data?.videos || []).length ? b : a));
    let data = fica.data || {};
    for (const o of itens) if (o.id !== fica.id) {
      const vistos = new Set((data.videos || []).map((v) => normUrl(v.url)));
      data = { ...data, videos: [...(data.videos || []), ...(o.data?.videos || []).filter((v) => !vistos.has(normUrl(v.url)))] };
      await pool.query(`UPDATE gc_items SET stage='descartado', history = history || $2::jsonb, updated_at=now() WHERE id=$1`, [o.id, hist('Sistema', `Unificado no pedido de vídeos #${fica.id} (um por SKU)`)]);
    }
    await pool.query(`UPDATE gc_items SET data=$2, stage=$3, history = history || $4::jsonb, updated_at=now() WHERE id=$1`,
      [fica.id, JSON.stringify(data), etapaClip(data), hist('Sistema', `Recebeu os pedidos de vídeos do mesmo SKU (${g.ids.filter((x) => x !== fica.id).map((x) => '#' + x).join(', ')})`)]);
  }
  return grupos.length;
}

// recebe o arquivo do vídeo (do gestor ou do agente) e salva no Drive do cliente
export async function receberArquivoDeVideo(it, k, { stream, url, mime }, quem) {
  const v = it.data?.videos?.[k];
  if (!v) throw Object.assign(new Error('Vídeo não encontrado'), { status: 404 });
  if (!['aprovado', 'autorizado'].includes(v.status)) throw Object.assign(new Error('O vídeo precisa estar aprovado pelo gestor'), { status: 409 });
  fs.mkdirSync(TMP_CLIPS, { recursive: true });
  let arquivo, ext, tipo = mime;
  if (url) {
    if (!/^https:\/\//i.test(url)) throw Object.assign(new Error('Mande um link https do arquivo do vídeo'), { status: 400 });
    const b = await baixarVideo(url, `ag-${it.id}-${k}-${Date.now()}`);
    arquivo = b.arquivo; ext = b.ext; tipo = b.mime;
  } else {
    if (!String(mime || '').startsWith('video/')) throw Object.assign(new Error('Envie um arquivo de vídeo (mp4, mov ou webm)'), { status: 400 });
    ext = /webm/.test(mime) ? 'webm' : /quicktime/.test(mime) ? 'mov' : 'mp4';
    arquivo = path.join(TMP_CLIPS, `up-${it.id}-${k}-${Date.now()}.${ext}`);
    let tam = 0;
    await new Promise((ok, falha) => {
      const w = fs.createWriteStream(arquivo);
      stream.on('data', (c) => { tam += c.length; if (tam > 400 * 1024 * 1024) { stream.destroy(); w.destroy(); falha(Object.assign(new Error('Vídeo acima de 400 MB'), { status: 400 })); } });
      stream.pipe(w); w.on('finish', ok); w.on('error', falha); stream.on('error', falha);
    });
    if (!tam) { fs.rmSync(arquivo, { force: true }); throw Object.assign(new Error('Arquivo vazio'), { status: 400 }); }
  }
  await marcar(it.id, k, { status: 'baixando', em: new Date().toISOString() });
  broadcast(it.company_id, { type: 'gc' });
  try {
    const r = await salvarArquivoDeVideo({ companyId: it.company_id, businessId: it.business_id, sku: it.sku, video: v, arquivo, mime: tipo, ext });
    await marcar(it.id, k, { status: 'salvo', ...r, enviado_por: quem, em: new Date().toISOString() }, `${quem} enviou o arquivo do vídeo; salvo no Drive: ${r.arquivo}`);
    broadcast(it.company_id, { type: 'gc' });
    return r;
  } catch (e) {
    const msg = erroAmigavel(e.message);
    await marcar(it.id, k, { status: 'erro', erro: msg, em: new Date().toISOString() });
    broadcast(it.company_id, { type: 'gc' });
    throw Object.assign(new Error(msg), { status: 502 });
  }
}
