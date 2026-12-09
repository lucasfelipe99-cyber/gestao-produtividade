// Ligação com o Relatório de Vendas: lá estão as APIs dos marketplaces (Mercado Livre, Shopee, Magalu).
// O Gestão lê os anúncios de cada conta e, nesta etapa, só SIMULA o envio (modo teste) — nada muda na plataforma.
// Variáveis no Render do Gestão: RELATORIOS_URL e RELATORIOS_TOKEN (o token cadastrado em AGENTES_TOKENS do Relatório).
import { SO_ASSESSORIA } from './tipos.js';
import { pool, broadcast } from './db.js';

class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const Q = async (sql, p) => (await pool.query(sql, p)).rows;
const one = async (sql, p) => (await pool.query(sql, p)).rows[0];
const BASE = () => (process.env.RELATORIOS_URL || 'https://relatorios-vendas-np0v.onrender.com').replace(/\/+$/, '');
export const rvEnabled = () => (process.env.RELATORIOS_TOKEN || '').trim().length >= 32;
const norm = (t) => String(t || '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');

// canal do Gestão → canal do Relatório
export function rvCanal(name) {
  const n = norm(name);
  if (n.includes('mercado') || n === 'ml' || n.includes('meli')) return 'mercadolivre';
  if (n.includes('shopee')) return 'shopee';
  if (n.includes('magalu') || n.includes('magazine')) return 'magalu';
  if (n.includes('tiktok')) return 'tiktokshop';
  if (n.includes('amazon')) return 'amazon';
  if (n.includes('casasbahia') || n.includes('viavarejo')) return 'viavarejo';
  if (n.includes('madeira')) return 'madeiramadeira';
  if (n.includes('temu')) return 'temu';
  return null;
}
export const COM_API = ['mercadolivre', 'shopee', 'magalu', 'tiktokshop', 'amazon']; // ler e alterar anúncio existente
export const COM_CRIACAO = ['mercadolivre', 'shopee', 'magalu', 'tiktokshop', 'amazon']; // criar anúncio novo, buscar categoria e atributos

async function rv(method, path, body, timeout = 300000) {
  if (!rvEnabled()) throw new HttpError(400, 'A ligação com o Relatório de Vendas não está configurada (RELATORIOS_TOKEN no Render).');
  let res;
  try {
    res = await fetch(`${BASE()}/api/agente/v1${path}`, {
      method, headers: { Authorization: `Bearer ${process.env.RELATORIOS_TOKEN.trim()}`, 'content-type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(timeout),
    });
  } catch (e) { throw new HttpError(502, `Relatório de Vendas sem resposta (${e.message})`); }
  const j = await res.json().catch(() => ({}));
  if (res.status === 401) throw new HttpError(502, 'O Relatório de Vendas recusou o token (confira RELATORIOS_TOKEN e AGENTES_TOKENS).');
  if (!res.ok && !j.erro) throw new HttpError(502, `Relatório de Vendas respondeu ${res.status}`);
  return j;
}

// avaliação automática do que está na plataforma
export function avaliar(l, canal) {
  const p = [];
  if ((l.fotos || []).length < 6) p.push(`${(l.fotos || []).length} foto(s) — o ideal é 6 ou mais`);
  if (!l.video) p.push('Sem vídeo/clip');
  if (canal === 'mercadolivre' && (l.titulo || '').length > 60) p.push('Título acima de 60 caracteres');
  if ((l.titulo || '').length < 25) p.push('Título curto');
  if (!l.sku) p.push('Sem SKU');
  if (l.status && !['active', 'NORMAL', 'ativo'].includes(l.status)) p.push(`Status: ${l.status}`);
  return { problemas: p, nota: Math.max(0, 100 - p.length * 15) };
}

let catCache = null;
async function catalogo(force) {
  if (!force && catCache && Date.now() - catCache.at < 10 * 60000) return catCache.data;
  const j = await rv('POST', '/catalogo', {});
  catCache = { at: Date.now(), data: j };
  return j;
}

export async function syncAccount(acc) {
  const j = await rv('POST', '/anuncios', { cliente: acc.rv_cliente, conta: acc.rv_conta, canal: acc.rv_canal, atualizar: true }, 20 * 60000); // conta grande demora
  if (!j.ok) {
    await pool.query('UPDATE mkt_accounts SET rv_sync_at=now(), rv_sync_error=$2 WHERE id=$1', [acc.id, String(j.erro || 'erro').slice(0, 500)]);
    return { ok: false, erro: j.erro };
  }
  const seen = [];
  for (const l of j.itens || []) {
    if (!l.id) continue;
    seen.push(String(l.id));
    await pool.query(`INSERT INTO platform_listings (company_id, account_id, business_id, channel_id, item_id, sku, title, price, status, photos, photo_urls, has_video, link, data, avaliacao, last_seen, removed_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,now(),NULL)
      ON CONFLICT (account_id, item_id) DO UPDATE SET sku=EXCLUDED.sku, title=EXCLUDED.title, price=EXCLUDED.price, status=EXCLUDED.status, photos=EXCLUDED.photos,
        photo_urls=EXCLUDED.photo_urls, has_video=EXCLUDED.has_video, link=EXCLUDED.link, data=EXCLUDED.data, avaliacao=EXCLUDED.avaliacao, last_seen=now(), removed_at=NULL`,
    [acc.company_id, acc.id, acc.business_id, acc.channel_id, String(l.id), l.sku || null, l.titulo || null, Number.isFinite(Number(l.preco)) ? Number(l.preco) : null, l.status || null,
      (l.fotos || []).length, JSON.stringify((l.fotos || []).slice(0, 20)), !!l.video, l.link || null,
      JSON.stringify({ estoque: l.estoque, vendidos: l.vendidos, tipo: l.tipo, catalogo: l.catalogo, categoria: l.categoria, variacoes: l.variacoes }), JSON.stringify(avaliar(l, acc.rv_canal))]);
  }
  // o que sumiu da plataforma fica marcado (não é apagado)
  await pool.query('UPDATE platform_listings SET removed_at=now() WHERE account_id=$1 AND removed_at IS NULL AND NOT (item_id = ANY($2::text[]))', [acc.id, seen]);
  // a lista da plataforma também é o cadastro dos anúncios (ID, título, link, SKU); as vendas continuam vindo do Dashboard
  const { cadastrarDaApi } = await import('./cadastro.js');
  const cad = await cadastrarDaApi(acc, j.itens || []).catch((e) => { console.error('[cadastro pela API]', e.message); return null; });
  if (cad && (cad.novos || cad.sku_corrigido || cad.sku_diferente)) console.log(`[cadastro pela API] conta ${acc.id}: ${cad.novos} novo(s), ${cad.atualizados} atualizado(s), ${cad.sku_corrigido} SKU corrigido(s), ${cad.sku_diferente} SKU diferente(s) para conferir`);
  const { statusDaLista } = await import('./status.js');
  await statusDaLista(acc.id, j.itens || []).catch((e) => console.error('[status anúncios]', e.message));
  await pool.query('UPDATE mkt_accounts SET rv_sync_at=now(), rv_sync_error=NULL, rv_count=$2 WHERE id=$1', [acc.id, seen.length]);
  return { ok: true, total: seen.length, cadastro: cad };
}

export async function syncCompany(companyId, accountId) {
  const accs = await Q(`SELECT * FROM mkt_accounts WHERE company_id=$1 AND active AND rv_conta IS NOT NULL AND rv_canal = ANY($2) AND ${SO_ASSESSORIA('business_id')} ${accountId ? 'AND id=$3' : ''} ORDER BY id`,
    accountId ? [companyId, COM_API, accountId] : [companyId, COM_API]);
  const out = [];
  for (const a of accs) {
    try { out.push({ account_id: a.id, ...(await syncAccount(a)) }); } catch (e) {
      await pool.query('UPDATE mkt_accounts SET rv_sync_at=now(), rv_sync_error=$2 WHERE id=$1', [a.id, e.message.slice(0, 500)]);
      out.push({ account_id: a.id, ok: false, erro: e.message });
    }
  }
  broadcast(companyId, { type: 'gc' });
  broadcast(companyId, { type: 'ads' });
  // os anúncios que não vieram na lista (inativos, em revisão, excluídos): confere um por um em segundo plano
  import('./status.js').then(({ conferirForaDaLista }) => conferirForaDaLista(companyId)).then((n) => { if (n) { console.log(`[status anúncios] empresa ${companyId}: ${n} conferido(s) fora da lista`); broadcast(companyId, { type: 'ads' }); } }).catch(() => {});
  return out;
}

// um anúncio ao vivo na plataforma (só leitura): título, fotos, vídeo, preço, status, descrição, ficha técnica e categoria
export async function detalheAnuncio(ad) {
  const acc = await one('SELECT m.*, c.name AS channel_name FROM mkt_accounts m JOIN channels c ON c.id=m.channel_id WHERE m.id=$1', [ad.account_id]);
  if (!acc) return { ok: false, erro: 'Anúncio sem conta' };
  const canal = acc.rv_canal || rvCanal(acc.channel_name);
  if (!COM_API.includes(canal)) return { ok: false, sem_api: true, erro: `${acc.channel_name} ainda não tem API de anúncios` };
  if (!acc.rv_conta) return { ok: false, erro: `A conta "${acc.name}" (${acc.channel_name}) ainda não está ligada ao Relatório de Vendas — Configurações → Integrações` };
  if (!ad.ad_code) return { ok: false, erro: 'Anúncio sem ID na planilha' };
  const r = await rv('POST', '/anuncios/detalhe', { cliente: acc.rv_cliente, conta: acc.rv_conta, canal, item_id: ad.ad_code }, 120000);
  const { gravarStatus, naoExiste, normalizarStatus } = await import('./status.js');
  if (!r.ok && naoExiste(r.erro) && ad.id) await gravarStatus(ad.id, 'nao_encontrado');
  if (r.ok && ad.id) await gravarStatus(ad.id, r.status, r.sub_status, r.situacao);
  // link que a plataforma devolveu: fica no anúncio quando ele ainda não tem (TikTok e Amazon não têm link montável pelo código)
  if (r.ok && ad.id && /^https:\/\//.test(r.link || '')) await pool.query(`UPDATE ads SET link=$2 WHERE id=$1 AND coalesce(link,'')=''`, [ad.id, r.link]).catch(() => {});
  const visivel = r.ok && ['ativo', 'pausado'].includes(normalizarStatus(r.status, r.sub_status, r.situacao));
  if (r.ok) {
    await pool.query(`INSERT INTO platform_listings (company_id, account_id, business_id, channel_id, item_id, sku, title, price, status, photos, photo_urls, has_video, link, data, avaliacao, last_seen, removed_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,now(),$16)
      ON CONFLICT (account_id, item_id) DO UPDATE SET sku=EXCLUDED.sku, title=EXCLUDED.title, price=EXCLUDED.price, status=EXCLUDED.status, photos=EXCLUDED.photos,
        photo_urls=EXCLUDED.photo_urls, has_video=EXCLUDED.has_video, link=EXCLUDED.link, data=platform_listings.data || EXCLUDED.data, avaliacao=EXCLUDED.avaliacao, last_seen=now(), removed_at=EXCLUDED.removed_at`,
    [acc.company_id, acc.id, acc.business_id, acc.channel_id, String(r.id || ad.ad_code), r.sku || null, r.titulo || null, Number.isFinite(Number(r.preco)) ? Number(r.preco) : null, r.status || null,
      (r.fotos || []).length, JSON.stringify((r.fotos || []).slice(0, 20)), !!r.video, r.link || null,
      JSON.stringify({ categoria: r.categoria, ficha_qtd: (r.ficha || []).length, descricao_tamanho: (r.descricao || '').length, vendidos: r.vendidos, estoque: r.estoque, sub_status: r.sub_status || [] }), JSON.stringify(avaliar(r, canal)),
      visivel ? null : new Date()]);
  }
  return r;
}

// ---- anúncio novo pela API (contrato anuncio-novo-gestao.md do Relatório de Vendas) ----
// conta de destino do anúncio novo: a escolhida ao duplicar; senão a primeira conta ligada do cliente naquele canal
export async function contaDoNovo(it, novo = {}) {
  const id = Number(novo.conta_id || it?.data?.duplicar?.conta_id || it?.data?.envio_partes?.anuncio_novo?.conta_id) || null;
  const acc = id ? await one('SELECT m.*, c.name AS channel_name FROM mkt_accounts m JOIN channels c ON c.id=m.channel_id WHERE m.id=$1', [id])
    : await one('SELECT m.*, c.name AS channel_name FROM mkt_accounts m JOIN channels c ON c.id=m.channel_id WHERE m.business_id=$1 AND m.channel_id=$2 AND m.active ORDER BY (m.rv_conta IS NOT NULL) DESC, m.position, m.id LIMIT 1', [it.business_id, it.channel_id]);
  if (!acc) return { erro: 'O cliente não tem conta neste canal' };
  const canal = acc.rv_canal || rvCanal(acc.channel_name);
  if (!rvEnabled()) return { acc, canal, erro: 'Ligação com o Relatório de Vendas não configurada' };
  if (!COM_CRIACAO.includes(canal)) return { acc, canal, sem_api: true, erro: `${acc.channel_name} ainda não tem criação de anúncio pela API — sobe na mão` };
  if (!acc.rv_conta) return { acc, canal, erro: `A conta "${acc.name}" (${acc.channel_name}) ainda não está ligada ao Relatório de Vendas — Configurações → Integrações` };
  return { acc, canal };
}
export async function buscarCategorias(acc, canal, texto, titulo) {
  return rv('POST', '/categorias/buscar', { cliente: acc.rv_cliente, conta: acc.rv_conta, canal, texto: String(texto || '').slice(0, 200), titulo: titulo ? String(titulo).slice(0, 200) : undefined }, 60000);
}
export async function atributosCategoria(acc, canal, categoriaId) {
  return rv('POST', '/categorias/atributos', { cliente: acc.rv_cliente, conta: acc.rv_conta, canal, categoria_id: String(categoriaId || '') }, 60000);
}
// fotos para a plataforma: id de foto aprovada vira link https (Drive ou link assinado do sistema)
async function fotosHttps(companyId, fotos, previa) {
  const { linkFotoDoDrive } = await import('./drive.js');
  const out = [];
  for (const f of fotos || []) out.push(typeof f === 'number' ? (previa ? `gestao://foto/${f}` : ((await linkFotoDoDrive(companyId, f).catch(() => null)) || linkPublicoFoto(f))) : f);
  return out;
}
const limpaNovo = (n) => { const { conta, conta_id, logistica, duplicado_de, ...resto } = n || {}; return resto; };
// prévia (não publica nada): o que a plataforma recusaria, campo por campo
export async function simularCriacao(it, novo) {
  const c = await contaDoNovo(it, novo);
  // sem criação pela API (canal sem API, conta não ligada, ligação desligada): o anúncio sobe na mão, com o motivo
  if (c.erro) return { teste: true, ok: false, criar: true, manual: true, erro: c.erro, canal: c.canal || null, mudaria: [], avisos: [] };
  const dados = { ...limpaNovo(novo), sku: novo.sku || it.sku, fotos: await fotosHttps(it.company_id, novo.fotos, false) };
  let r;
  try { r = await rv('POST', '/anuncios/simular', { cliente: c.acc.rv_cliente, conta: c.acc.rv_conta, canal: c.canal, acao: 'criar', dados: { anuncio_novo: dados } }, 120000); }
  catch (e) { r = { ok: false, erro: e.message }; }
  const pode = r.pode_criar !== undefined ? !!r.pode_criar : !!r.ok;
  return { teste: true, criar: true, em: new Date().toISOString(), canal: c.canal, conta: c.acc.name, ok: !!r.ok && pode, pode_criar: pode,
    erro: r.erro || (!pode && (r.erros || []).length ? (r.erros || []).join(' · ') : null), erros: r.erros || [], mudaria: r.mudaria || [], avisos: r.avisos || [] };
}
// CRIA de verdade (só depois da aprovação do gestor). A chave (id do envio) garante que o mesmo pedido não cria dois anúncios.
export async function criarAnuncioDeVerdade(it, novo, chave) {
  const c = await contaDoNovo(it, novo);
  if (c.erro) return { ok: false, sem_api: !!c.sem_api, erro: c.erro };
  const dados = { ...limpaNovo(novo), sku: novo.sku || it.sku, fotos: await fotosHttps(it.company_id, novo.fotos, false) };
  try {
    const r = await rv('POST', '/anuncios/criar', { cliente: c.acc.rv_cliente, conta: c.acc.rv_conta, canal: c.canal, sku: dados.sku, chave: String(chave), confirmar: true, dados: { anuncio_novo: dados } }, 300000);
    return { ...r, conta_id: c.acc.id, canal: c.canal };
  } catch (e) { return { ok: false, erro: e.message }; }
}

// modo teste: o que mudaria na plataforma com o que foi aprovado
// simulação de envio de um anúncio (existente ou novo) com os dados aprovados — modo teste: nada muda na plataforma
export async function simularAnuncio(base, dados) {
  const acc = base.account_id ? await one('SELECT * FROM mkt_accounts WHERE id=$1', [base.account_id])
    : await one('SELECT * FROM mkt_accounts WHERE business_id=$1 AND channel_id=$2 AND active AND rv_conta IS NOT NULL ORDER BY position, id LIMIT 1', [base.business_id, base.channel_id]);
  let r;
  if (!rvEnabled()) r = { ok: false, erro: 'Ligação com o Relatório de Vendas não configurada' };
  else if (!acc?.rv_conta) r = { ok: false, erro: 'A conta deste canal ainda não está ligada ao Relatório de Vendas (Configurações → Integrações)' };
  else if (!COM_API.includes(acc.rv_canal)) r = { ok: false, sem_api: true, erro: 'Este canal ainda não tem API de anúncios — subir fica manual' };
  else {
    try { r = await rv('POST', '/anuncios/simular', { cliente: acc.rv_cliente, conta: acc.rv_conta, canal: acc.rv_canal, item_id: base.ad_code || null, acao: base.ad_code ? 'alterar' : 'criar', dados }, 120000); }
    catch (e) { r = { ok: false, erro: e.message }; }
  }
  return { teste: true, em: new Date().toISOString(), ok: !!r.ok, erro: r.erro || null, mudaria: r.mudaria || [], avisos: r.avisos || [], link: r.link || null };
}

// link público e assinado de uma foto aprovada (a plataforma precisa baixar a imagem); vale 7 dias
import crypto from 'node:crypto';
const assinarFoto = (id, exp) => crypto.createHmac('sha256', process.env.JWT_SECRET || 'gd').update(`foto:${id}:${exp}`).digest('base64url').slice(0, 32);
export function linkPublicoFoto(id) {
  const base = (process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL || 'https://gestao-produtividade.onrender.com').replace(/\/$/, '');
  const exp = Math.floor(Date.now() / 1000) + 7 * 86400;
  return `${base}/api/public/foto/${id}?e=${exp}&s=${assinarFoto(id, exp)}`;
}
export function registerFotoPublica(app) {
  app.get('/api/public/foto/:id', async (req, res) => {
    const id = parseInt(req.params.id, 10); const exp = parseInt(req.query.e, 10);
    if (!id || !exp || exp < Date.now() / 1000 || req.query.s !== assinarFoto(id, exp)) return res.status(403).send('Link inválido ou expirado');
    const f = await one(`SELECT company_id, mime, data, drive_id, drive_link FROM gc_files WHERE id=$1 AND status IN ('aprovada','antes_envio')`, [id]).catch(() => null);
    if (!f) return res.status(404).send('Foto não encontrada');
    const { conteudoDaFoto } = await import('./drive.js');
    const buf = await conteudoDaFoto(f).catch(() => null);
    if (!buf) return res.status(502).send('Foto não disponível agora');
    res.set('Content-Type', f.mime || 'image/jpeg').set('Cache-Control', 'private, max-age=3600').send(buf);
  });
}

// ENVIO DE VERDADE: aplica na plataforma o que o gestor aprovou (só com a subida ligada em Configurações)
export async function enviarAnuncioDeVerdade(base, dados) {
  const acc = base.account_id ? await one('SELECT * FROM mkt_accounts WHERE id=$1', [base.account_id])
    : await one('SELECT * FROM mkt_accounts WHERE business_id=$1 AND channel_id=$2 AND active AND rv_conta IS NOT NULL ORDER BY position, id LIMIT 1', [base.business_id, base.channel_id]);
  if (!rvEnabled()) return { ok: false, erro: 'Ligação com o Relatório de Vendas não configurada' };
  if (!acc?.rv_conta) return { ok: false, erro: 'A conta deste canal ainda não está ligada ao Relatório de Vendas' };
  if (!COM_API.includes(acc.rv_canal)) return { ok: false, sem_api: true, erro: 'Este canal ainda não tem API de anúncios — subir fica manual' };
  if (!base.ad_code) return { ok: false, erro: 'Anúncio novo: a criação pela API ainda não está ligada (só alteração de anúncio existente)' };
  const d = { ...dados };
  // antes de trocar a galeria: guarda as fotos que saem (Drive, Fotos/antes do envio) e a galeria antiga, para "Restaurar galeria anterior"
  // (só na primeira tentativa: numa nova tentativa a galeria no ar pode já ter mudado)
  if (Array.isArray(d.fotos) && base.envio_item_id && !base.data?.galeria_anterior) {
    try {
      const { guardarAntesDoEnvio } = await import('./galeria.js');
      const ant = await guardarAntesDoEnvio({ id: base.envio_item_id, company_id: base.company_id, ad_id: base.ad_id }, d.fotos);
      if (ant) await pool.query(`UPDATE gc_items SET data = data || $2::jsonb WHERE id=$1`, [base.envio_item_id, JSON.stringify({ galeria_anterior: ant })]);
    } catch (e) { return { teste: false, ok: false, erro: `Não consegui guardar a galeria atual antes de trocar (nada foi enviado): ${e.message}`, mudaria: [] }; }
  }
  if (Array.isArray(d.fotos)) {
    // fotos aprovadas: link do Drive (a plataforma baixa do Google); sem Drive, o link assinado do sistema
    const { linkFotoDoDrive } = await import('./drive.js');
    const fotos = [];
    for (const f of d.fotos) fotos.push(typeof f === 'number' ? ((await linkFotoDoDrive(base.company_id, f).catch(() => null)) || linkPublicoFoto(f)) : f);
    d.fotos = fotos;
  }
  try {
    const r = await rv('POST', '/anuncios/enviar', { cliente: acc.rv_cliente, conta: acc.rv_conta, canal: acc.rv_canal, item_id: base.ad_code, dados: d, confirmar: true }, 300000);
    return { teste: false, em: new Date().toISOString(), ok: !!r.ok, erro: r.erro || null, aplicado: r.aplicado || [], mudaria: (r.aplicado || []).map((x) => ({ campo: x.campo, de: x.de, para: x.para, ok: x.ok, erro: x.erro })), avisos: r.avisos || [], link: r.link || null };
  } catch (e) { return { teste: false, ok: false, erro: e.message, mudaria: [] }; }
}

export async function simulateItem(itemId) {
  const it = await one(`SELECT i.*, a.ad_code, a.account_id FROM gc_items i LEFT JOIN ads a ON a.id=i.ad_id WHERE i.id=$1`, [itemId]);
  if (!it) return null;
  const d = it.data || {};
  const dados = {};
  for (const [k, p] of Object.entries(d.partes || {})) if (p.s === 'aprovado' && p.valor != null) dados[k] = p.valor;
  for (const [k, v] of Object.entries(d.envio_partes || {})) dados[k] = v;
  if (!d.partes && !d.envio_partes && d.draft?.titulo) dados.titulo = d.draft.titulo;
  if (!d.partes && !d.envio_partes && d.draft?.descricao) dados.descricao = d.draft.descricao;
  if (Array.isArray(dados.fotos)) dados.fotos = dados.fotos.map((f) => (typeof f === 'number' ? `gestao://foto/${f}` : f));
  const envio = await simularAnuncio(it, dados);
  const hist = JSON.stringify([{ at: new Date().toISOString(), by: 'Sistema (envio em teste)', what: envio.ok ? `Teste de envio: mudaria ${envio.mudaria.map((m) => m.campo).join(', ') || 'nada'} (nada foi enviado)` : `Teste de envio não rodou: ${envio.erro}` }]);
  await pool.query('UPDATE gc_items SET data = data || $2::jsonb, history = history || $3::jsonb, updated_at=now() WHERE id=$1', [it.id, JSON.stringify({ envio }), hist]);
  broadcast(it.company_id, { type: 'gc' });
  return envio;
}

export function registerRelatorios(app, { adminOnly }) {
  app.get('/api/rv/status', adminOnly, wrap(async (req, res) => {
    const accs = await Q(`SELECT m.id, m.business_id, b.name AS business_name, m.channel_id, c.name AS channel_name, m.name, m.rv_cliente, m.rv_conta, m.rv_canal,
        m.rv_sync_at, m.rv_sync_error, m.rv_count, m.rv_envio_real
      FROM mkt_accounts m JOIN businesses b ON b.id=m.business_id AND NOT b.archived JOIN channels c ON c.id=m.channel_id
      WHERE m.company_id=$1 AND m.active ORDER BY b.name, c.name, m.position, m.name`, [req.user.company_id]);
    let cat = null, erro = null;
    if (rvEnabled()) { try { cat = await catalogo(req.query.atualizar === '1'); } catch (e) { erro = e.message; } }
    res.json({ enabled: rvEnabled(), url: BASE(), erro, catalogo: cat, com_api: COM_API, contas: accs.map((a) => ({ ...a, canal_rv: rvCanal(a.channel_name) })) });
  }));
  // liga uma conta do Gestão a uma conta do Relatório
  app.put('/api/rv/link/:id', adminOnly, wrap(async (req, res) => {
    const acc = await one('SELECT m.*, c.name AS channel_name FROM mkt_accounts m JOIN channels c ON c.id=m.channel_id WHERE m.id=$1 AND m.company_id=$2', [parseInt(req.params.id, 10) || 0, req.user.company_id]);
    if (!acc) throw new HttpError(404, 'Conta não encontrada');
    const b = req.body || {};
    const cliente = b.rv_cliente ? String(b.rv_cliente).slice(0, 120) : null;
    const conta = cliente && b.rv_conta ? String(b.rv_conta).slice(0, 120) : null;
    await pool.query('UPDATE mkt_accounts SET rv_cliente=$2, rv_conta=$3, rv_canal=$4 WHERE id=$1', [acc.id, cliente, conta, conta ? rvCanal(acc.channel_name) : null]);
    res.json({ ok: true });
  }));
  // liga sozinho pelo nome (cliente e conta iguais nos dois sistemas); não mexe no que já está ligado
  app.post('/api/rv/auto-link', adminOnly, wrap(async (req, res) => {
    const cat = await catalogo(true);
    const accs = await Q(`SELECT m.*, b.name AS business_name, c.name AS channel_name FROM mkt_accounts m JOIN businesses b ON b.id=m.business_id JOIN channels c ON c.id=m.channel_id
      WHERE m.company_id=$1 AND m.active AND m.rv_conta IS NULL`, [req.user.company_id]);
    let n = 0;
    for (const a of accs) {
      const canal = rvCanal(a.channel_name); if (!canal) continue;
      const cli = (cat.clientes || []).find((c) => norm(c.nome) === norm(a.business_name) || norm(c.id) === norm(a.business_name));
      if (!cli) continue;
      const contas = (cli.contas || []).filter((x) => (x.canais || []).includes(canal));
      const conta = contas.find((x) => norm(x.nome) === norm(a.name)) || (contas.length === 1 ? contas[0] : null);
      if (!conta) continue;
      await pool.query('UPDATE mkt_accounts SET rv_cliente=$2, rv_conta=$3, rv_canal=$4 WHERE id=$1', [a.id, cli.id, conta.id, canal]); n++;
    }
    res.json({ ok: true, ligadas: n });
  }));
  app.post('/api/rv/sync', adminOnly, wrap(async (req, res) => {
    const accountId = parseInt(req.body?.account_id, 10) || null;
    res.json({ ok: true, resultado: await syncCompany(req.user.company_id, accountId) });
  }));
  app.post('/api/rv/simular/:itemId', adminOnly, wrap(async (req, res) => {
    const it = await one('SELECT id FROM gc_items WHERE id=$1 AND company_id=$2', [parseInt(req.params.itemId, 10) || 0, req.user.company_id]);
    if (!it) throw new HttpError(404, 'Item não encontrado');
    res.json({ ok: true, envio: await simulateItem(it.id) });
  }));
  // anúncios lidos da plataforma (para a tela e para conferir)
  app.get('/api/rv/listings', wrap(async (req, res) => {
    const u = req.user;
    const bid = parseInt(req.query.business, 10) || null;
    const rows = await Q(`SELECT l.id, l.account_id, m.name AS account_name, l.business_id, l.channel_id, c.name AS channel_name, l.item_id, l.sku, l.title, l.price, l.status,
        l.photos, l.has_video, l.link, l.avaliacao, l.last_seen, l.removed_at
      FROM platform_listings l JOIN mkt_accounts m ON m.id=l.account_id JOIN channels c ON c.id=l.channel_id
      WHERE l.company_id=$1 ${bid ? 'AND l.business_id=$2' : ''} ORDER BY l.business_id, c.name, l.title LIMIT 5000`, bid ? [u.company_id, bid] : [u.company_id]);
    res.json(rows.filter((r) => !u.scope || u.scope.includes(r.business_id)));
  }));
}

// leitura automática: toda madrugada (3h) relê os anúncios das contas ligadas
// leitura de recuperação: depois de subir, relê as contas ligadas que estão há mais de 20h sem leitura (o link, o status e o
// cadastro de cada anúncio vêm da API da plataforma) e mostra no log quantos anúncios ficaram com e sem link, por conta
export async function lerContasAtrasadas() {
  if (!rvEnabled()) return;
  const accs = await Q(`SELECT m.id, m.company_id, m.name, c.name AS canal, b.name AS cliente FROM mkt_accounts m JOIN channels c ON c.id=m.channel_id JOIN businesses b ON b.id=m.business_id AND NOT b.archived
    WHERE m.active AND m.rv_conta IS NOT NULL AND m.rv_canal = ANY($1) AND (m.rv_sync_at IS NULL OR m.rv_sync_at < now() - interval '20 hours') ORDER BY m.id`, [COM_API]);
  for (const a of accs) {
    try { const r = await syncCompany(a.company_id, a.id); console.log(`[leitura de recuperação] ${a.cliente} · ${a.canal} · ${a.name}: ${r[0]?.ok ? `${r[0].total} anúncio(s) lidos` : `erro: ${r[0]?.erro}`}`); }
    catch (e) { console.error('[leitura de recuperação]', a.id, e.message); }
  }
  for (const l of await Q(`SELECT b.name AS cliente, c.name AS canal, m.name AS conta, (m.rv_conta IS NOT NULL) AS ligada,
      count(*) FILTER (WHERE coalesce(a.link,'') ~ '^https?://')::int AS com_link, count(*) FILTER (WHERE coalesce(a.link,'') !~ '^https?://' AND coalesce(a.ad_code,'') <> '')::int AS sem_link
    FROM ads a JOIN mkt_accounts m ON m.id=a.account_id JOIN channels c ON c.id=a.channel_id JOIN businesses b ON b.id=a.business_id AND NOT b.archived
    WHERE NOT a.archived AND m.active GROUP BY 1,2,3,4 ORDER BY 1,2,3`)) {
    console.log(`[links] ${l.cliente} · ${l.canal} · ${l.conta}: ${l.com_link} com link, ${l.sem_link} sem link${l.ligada ? '' : ' (conta NÃO ligada ao Relatório de Vendas: sem API, sem link)'}`);
  }
}

let lastDay = null;
export async function rvTick() {
  if (!rvEnabled()) return;
  const now = new Date(new Date().toLocaleString('en-US', { timeZone: 'America/Sao_Paulo' }));
  const day = now.toISOString().slice(0, 10);
  if (now.getHours() !== 3 || lastDay === day) return;
  lastDay = day;
  for (const c of await Q('SELECT DISTINCT company_id FROM mkt_accounts WHERE rv_conta IS NOT NULL')) {
    try { const r = await syncCompany(c.company_id); console.log('[relatorios] anúncios lidos:', r.map((x) => `${x.account_id}:${x.ok ? x.total : 'erro'}`).join(' ')); }
    catch (e) { console.error('[relatorios]', e.message); }
  }
}
