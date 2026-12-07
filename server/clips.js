// Clips: o agente (Grok) acha vídeos que já existem do produto (orgânicos, de uso, institucionais, demonstração…),
// uns 5 por produto. O gestor aprova ou recusa cada um; recusou, o agente acha outro. Aprovado → o AGENTE baixa,
// deixa no modelo do clip do ML (vertical 9:16, até 1 min, MP4) e manda o arquivo; o sistema confere e salva na pasta do
// SKU no Drive do cliente (subpasta "Clips"). O servidor não baixa de YouTube/Instagram nem converte vídeo (pesa demais).
import { pool, broadcast } from './db.js';
import { salvarArquivoDeVideo, TMP_CLIPS, baixarVideo, conferirModeloML, ML_CLIP } from './drive.js';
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

async function marcar(itemId, k, drive, what) {
  await pool.query(`UPDATE gc_items SET data = jsonb_set(data, $2::text[], $3::jsonb), history = history || $4::jsonb, updated_at=now() WHERE id=$1`,
    [itemId, ['videos', String(k), 'drive'], JSON.stringify(drive), what ? hist('Sistema', what) : '[]']);
}
// o que o agente precisa fazer com cada vídeo aprovado
export const MODELO_ML = `vertical 9:16 (${ML_CLIP.largura}x${ML_CLIP.altura}), de ${ML_CLIP.min_s} s a ${ML_CLIP.max_s} s, MP4 (H.264 + AAC), até ${ML_CLIP.max_mb} MB; vídeo horizontal: não cortar o produto — centralizar com o próprio vídeo desfocado no fundo`;
const enviarEm = (it, k) => `/api/agente/itens/${it.id}/videos/${k}/arquivo?cliente_id=${it.business_id}`;
// pede ao agente para baixar o vídeo aprovado, deixar no modelo do ML e mandar o arquivo (ou refazer um que está fora do modelo)
export async function pedirAoAgente(itemId, k, motivo = 'baixar') {
  const it = await one('SELECT id, company_id, business_id, sku, data FROM gc_items WHERE id=$1', [itemId]).catch(() => null);
  const v = it?.data?.videos?.[k];
  if (!v || st(v) !== 'aprovado') return false;
  if (motivo === 'baixar' && v.drive?.status === 'salvo') return false;
  await marcar(it.id, k, { ...(v.drive || {}), status: v.drive?.status === 'salvo' ? 'salvo' : 'aguardando_agente', pedido_ao_agente: { motivo, em: new Date().toISOString() }, erro: null },
    motivo === 'ajustar' ? 'Pedi ao agente para refazer o vídeo no modelo do clip do ML' : 'Pedi ao agente para baixar o vídeo, deixar no modelo do clip do ML e enviar o arquivo');
  broadcast(it.company_id, { type: 'gc' });
  const { avisarAgente } = await import('./agentapi.js');
  avisarAgente(it.company_id, 'clips', { baixar_e_ajustar: 1, motivo, cliente_id: it.business_id, item: it.id, sku: it.sku, video: k, url: v.url, trecho: v.trecho || null,
    modelo: MODELO_ML, enviar_em: enviarEm(it, k) }).catch(() => {});
  return true;
}
// nomes antigos (rotas e boot): agora tudo vira pedido ao agente
export const enfileirarDrive = (itemId, k) => pedirAoAgente(itemId, k, 'baixar');
export const enfileirarAjuste = (itemId, k) => pedirAoAgente(itemId, k, 'ajustar');
// aprovados que ficaram sem arquivo (ex.: o servidor reiniciou no meio de um download antigo): voltam para o agente
export async function retomarDownloads() {
  const rows = (await pool.query(`SELECT id, data FROM gc_items WHERE tab='clip' AND data ? 'videos'`)).rows;
  for (const it of rows) for (const [k, v] of (it.data.videos || []).entries()) {
    if (st(v) !== 'aprovado') continue;
    if (!v.drive || ['baixando', 'aguardando_drive', 'erro'].includes(v.drive.status)) await pedirAoAgente(it.id, k, 'baixar').catch(() => {});
    else if (v.drive.status === 'ajustando') await marcar(it.id, k, { ...v.drive, status: 'salvo' }).catch(() => {});
  }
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

// recebe o arquivo do vídeo (do agente ou do gestor), confere o modelo do ML e salva no Drive do cliente.
// Do agente: só aceita no modelo do ML (senão devolve o que corrigir). Do gestor: aceita e, se estiver fora do modelo,
// pede ao agente a versão no modelo.
export async function receberArquivoDeVideo(it, k, { stream, url, mime }, quem, { doAgente = false } = {}) {
  const v = it.data?.videos?.[k];
  if (!v) throw Object.assign(new Error('Vídeo não encontrado'), { status: 404 });
  if (!['aprovado', 'autorizado'].includes(v.status)) throw Object.assign(new Error('O vídeo precisa estar aprovado pelo gestor'), { status: 409 });
  fs.mkdirSync(TMP_CLIPS, { recursive: true });
  let arquivo, ext, tipo = mime;
  if (url) {
    if (!/^https:\/\//i.test(url)) throw Object.assign(new Error('Mande um link https do arquivo do vídeo'), { status: 400 });
    try { const b = await baixarVideo(url, `ag-${it.id}-${k}-${Date.now()}`); arquivo = b.arquivo; ext = b.ext; tipo = b.mime; }
    catch (e) { throw Object.assign(new Error(e.message), { status: 400 }); }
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
  const conferido = await conferirModeloML(arquivo, tipo).catch(() => ({ no_modelo: false, lido: false, problemas: [], final: '' }));
  if (doAgente && conferido.lido && !conferido.no_modelo) {
    fs.rmSync(arquivo, { force: true });
    throw Object.assign(new Error(`O vídeo não está no modelo do clip do ML: ${conferido.problemas.join('; ')}. Modelo: ${MODELO_ML}. Nada foi salvo.`), { status: 422 });
  }
  const anterior = v.drive || {};
  await marcar(it.id, k, { ...anterior, status: 'baixando', em: new Date().toISOString() });
  broadcast(it.company_id, { type: 'gc' });
  try {
    const r = await salvarArquivoDeVideo({ companyId: it.company_id, businessId: it.business_id, sku: it.sku, video: v, arquivo, mime: tipo, ext, conferido });
    const ajuste = conferido.no_modelo ? { final: conferido.final, feito_por: quem } : null;
    await marcar(it.id, k, { status: 'salvo', ...r, ajuste, fora_do_modelo: conferido.no_modelo ? null : (conferido.problemas.length ? conferido.problemas : ['não consegui conferir o formato']), enviado_por: quem, em: new Date().toISOString() },
      `${quem} enviou o arquivo do vídeo; salvo no Drive: ${r.arquivo}${conferido.no_modelo ? ' — no modelo do clip do ML' : ` — fora do modelo do ML (${conferido.problemas.join('; ') || 'formato não conferido'})`}`);
    broadcast(it.company_id, { type: 'gc' });
    if (!conferido.no_modelo && !doAgente) pedirAoAgente(it.id, k, 'ajustar').catch(() => {});
    return { ...r, no_modelo_ml: conferido.no_modelo, conferido };
  } catch (e) {
    const msg = erroAmigavel(e.message);
    await marcar(it.id, k, { ...anterior, status: anterior.status === 'salvo' ? 'salvo' : 'erro', erro: msg, em: new Date().toISOString() });
    broadcast(it.company_id, { type: 'gc' });
    throw Object.assign(new Error(msg), { status: 502 });
  }
}
