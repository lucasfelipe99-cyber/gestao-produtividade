// API para os agentes externos (Claude e Grok já treinados para cada função).
// O administrador gera uma chave por agente e função; ela aparece uma única vez. O banco guarda só o hash (HMAC-SHA256),
// então nem quem tem acesso ao banco consegue usar a chave. O agente só pega a fila da função dele e devolve o resultado:
// nunca aprova nada — a aprovação continua sendo do gestor.
import { aplicarPlano, marcaDaImagem } from './galeria.js';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pool, broadcast } from './db.js';
import { CHECK_KEYS } from './ads.js';
import { enc, dec, claudeParaAgente, settings, hasKey } from './gestao.js';
import { detalheAnuncio } from './relatorios.js';
import { aplicarTravas, situacao } from './partes.js';
import { channelPairs, seesPair } from './scope.js';
import { juntarVideos, etapaClip, situacaoClip, receberArquivoDeVideo, MODELO_ML } from './clips.js';
import { LIBERADO_SQL, PRECISA_FICHA, temFicha, fichaDoSku, pedirFichas } from './fichas.js';

class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const Q = async (sql, p) => (await pool.query(sql, p)).rows;
const one = async (sql, p) => (await pool.query(sql, p)).rows[0];
const PEPPER = () => process.env.JWT_SECRET || 'dev';
const hashKey = (k) => crypto.createHmac('sha256', PEPPER()).update(String(k)).digest('hex');
const hist = (who, what) => JSON.stringify([{ at: new Date().toISOString(), by: who, what }]);

export const FUNCS = { avaliacao: [], ficha: ['ficha'], ficha_revisor: ['ficha'], texto: ['texto'], anuncios: ['anuncio'], promocoes: ['promo'], ads: ['ads'], fotos: ['foto'], clips: ['clip'], funil: ['oportunidade'], todas: ['ficha', 'texto', 'anuncio', 'promo', 'ads', 'foto', 'clip', 'oportunidade'] };
export const FUNC_LABEL = { avaliacao: 'Avaliar anúncios', ficha: 'Ficha técnica do produto (Grok aciona o Claude e avalia)', ficha_revisor: 'Revisor da ficha (Grok)', texto: 'Título e descrição (Grok aciona o Claude e avalia)', anuncios: 'Criar anúncio', promocoes: 'Promoções e cupons', ads: 'Ads', fotos: 'Fotos (Grok Imagine)', clips: 'Clips (vídeos do produto)', funil: 'Pesquisa + Funil', todas: 'Todas as funções' };
const WAIT = ['aguardando_aprovacao', 'aprovar_capa', 'aprovar_fotos', 'liberar_pausado']; // liberar_pausado: anúncio pausado, espera o gestor liberar
const FINAL = ['aprovado', 'no_ar', 'descartado', 'aplicado', 'recusada', 'aprovada', 'nao_escolhida', 'fora_margem', 'concluido'];
const APPROVED = ['aprovado', 'aplicado', 'aprovada'];

// ---- pedidos de avaliação: o gestor escolhe cliente/anúncios (ou todos); o agente só avalia o que foi pedido ----
const reqScope = (e) => ({ sql: `a.company_id=$1 AND NOT a.archived AND coalesce(a.plat_status, '') NOT IN ('excluido','nao_encontrado') ${e.business_id ? 'AND a.business_id=$2' : ''} ${e.ad_ids?.length ? `AND a.id = ANY($${e.business_id ? 3 : 2}::int[])` : ''}`,
  p: [e.company_id, ...(e.business_id ? [e.business_id] : []), ...(e.ad_ids?.length ? [e.ad_ids] : [])] });
// anúncios do pedido que ainda não foram avaliados depois que o pedido foi feito
async function pendentesDoPedido(e, lim = 500) {
  const { sql, p } = reqScope(e);
  return Q(`SELECT a.id, a.business_id, b.name AS cliente FROM ads a JOIN businesses b ON b.id=a.business_id AND NOT b.archived WHERE ${sql}
    AND NOT EXISTS (SELECT 1 FROM ad_evaluations v WHERE v.ad_id=a.id AND v.created_at >= $${p.length + 1} AND v.undone_at IS NULL) ORDER BY ${e.ad_ids?.length ? `array_position($${e.business_id ? 3 : 2}::int[], a.id)` : 'a.id'} LIMIT ${lim}`, [...p, e.created_at]);
}
async function progresso(e) {
  const { sql, p } = reqScope(e);
  const n = p.length + 1;
  const r = await one(`SELECT count(*)::int AS total, count(*) FILTER (WHERE EXISTS (SELECT 1 FROM ad_evaluations v WHERE v.ad_id=a.id AND v.created_at >= $${n} AND v.undone_at IS NULL))::int AS feitos,
    (SELECT count(*)::int FROM demand_suggestions d WHERE d.ad_id = ANY(array_agg(a.id)) AND d.created_at >= $${n}) AS melhorias,
    (SELECT count(*)::int FROM demand_suggestions d WHERE d.ad_id = ANY(array_agg(a.id)) AND d.created_at >= $${n} AND d.status='aguardando') AS melhorias_aguardando
    FROM ads a JOIN businesses b ON b.id=a.business_id AND NOT b.archived WHERE ${sql}`, [...p, e.created_at]);
  return r;
}
async function fecharPedidos(companyId) {
  for (const e of await Q(`SELECT * FROM eval_requests WHERE company_id=$1 AND status IN ('pendente','em_andamento')`, [companyId])) {
    const pr = await progresso(e);
    const st = pr.feitos >= pr.total ? 'concluido' : pr.feitos > 0 ? 'em_andamento' : 'pendente';
    if (st !== e.status) await pool.query(`UPDATE eval_requests SET status=$2, finished_at=${st === 'concluido' ? 'now()' : 'NULL'} WHERE id=$1`, [e.id, st]);
  }
}

// ---- guia (.md) de cada agente: o que está salvo no sistema; se ninguém editou, o arquivo padrão (docs/AGENTE_<FUNÇÃO>.md) ----
const DOCS = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'docs');
const GUIA_ARQ = { padrao: 'PADRAO_ANUNCIO_ALTA_PERFORMANCE.md', avaliacao: 'AGENTE_AVALIAR_ANUNCIOS.md', ficha: 'AGENTE_FICHA_TECNICA.md', ficha_revisor: 'AGENTE_REVISOR_FICHA.md', texto: 'AGENTE_TITULO_DESCRICAO.md', anuncios: 'AGENTE_CRIAR_ANUNCIO.md', promocoes: 'AGENTE_PROMOCOES.md', ads: 'AGENTE_ADS.md', fotos: 'AGENTE_FOTOS.md', clips: 'AGENTE_CLIPS.md', funil: 'AGENTE_PESQUISA_FUNIL.md' };
function guiaPadrao(func) { try { return fs.readFileSync(path.join(DOCS, GUIA_ARQ[func] || '-'), 'utf8'); } catch { return null; } }
export async function guiaDoAgente(companyId, func) {
  const g = await one('SELECT g.content, g.updated_at, u.name AS updated_name FROM agent_guides g LEFT JOIN users u ON u.id=g.updated_by WHERE g.company_id=$1 AND g.func=$2', [companyId, func]);
  if (g) return { conteudo: g.content, origem: 'editado', atualizado_em: g.updated_at, atualizado_por: g.updated_name };
  const p = guiaPadrao(func);
  return p ? { conteudo: p, origem: 'padrao' } : { conteudo: null, origem: 'sem_guia' };
}

// ---- revisão da ficha: o Claude faz, o Grok (analista) confere antes de ir para o gestor ----
export const REVISAO = 'revisao_grok';
export const COM_CLAUDE = ['ficha', 'texto'];
function normParecer(b, rodada, quem, aprovadoPadrao) {
  const problemas = (Array.isArray(b.problemas) ? b.problemas : []).slice(0, 80).map((p) => ({
    campo: String(p?.campo || '').slice(0, 80), problema: String(p?.problema || '').slice(0, 800), correcao: p?.correcao ? String(p.correcao).slice(0, 800) : null,
    gravidade: ['grave', 'media', 'leve'].includes(p?.gravidade) ? p.gravidade : 'media' }));
  const nota = Number.isFinite(Number(b.nota)) ? Math.max(0, Math.min(100, Number(b.nota))) : null;
  return { rodada, aprovado: typeof b.aprovado === 'boolean' ? b.aprovado : aprovadoPadrao, nota, problemas, resumo: b.resumo ? String(b.resumo).slice(0, 1500) : null,
    rodadas_claude: parseInt(b.rodadas_claude, 10) || null, por: quem, em: new Date().toISOString() };
}
export const MAX_REVISOES = 3;
export async function temRevisor(companyId) {
  return !!(await one(`SELECT 1 FROM agent_keys WHERE company_id=$1 AND func='ficha_revisor' AND revoked_at IS NULL LIMIT 1`, [companyId]));
}

// ---- demandas: o que o avaliador sugere vira trabalho do agente certo quando o gestor aprova ----
const TAB_DE = (k) => (['capa', 'ambientada', 'beneficios', 'objecao', 'como_usar', 'extra'].includes(k) ? 'foto' : k === 'video' ? 'clip' : ['ads', 'afiliados'].includes(k) ? 'ads'
  : ['promocao', 'cupom', 'relampago'].includes(k) ? 'promo' : ['titulo', 'descricao', 'ficha'].includes(k) ? 'texto' : k === 'categoria' ? 'ficha' : 'anuncio');
const DESTINO_NOME = { ficha: 'Ficha técnica do produto', texto: 'Título e descrição', anuncio: 'Criar anúncio', foto: 'Fotos', clip: 'Clips', ads: 'Ads', promo: 'Promoções e cupons' };
const FUNC_DA_TAB = { ficha: 'ficha', texto: 'texto', anuncio: 'anuncios', foto: 'fotos', clip: 'clips', promo: 'promocoes', ads: 'ads' };
export async function criarDemanda(sg, quem) {
  const ad = await one('SELECT * FROM ads WHERE id=$1', [sg.ad_id]);
  if (!ad) throw new HttpError(404, 'Anúncio não existe mais');
  const tab = sg.destino;
  if (tab === 'ficha') {
    // ficha é do SKU: pede (ou reaproveita a que já está aberta) e junta o ponto de melhoria
    const { pedirFichas } = await import('./fichas.js');
    await pedirFichas(ad.company_id, [ad.id], quem);
    const fi = await one(`SELECT id, data FROM gc_items WHERE company_id=$1 AND tab='ficha' AND business_id=$2 AND lower(sku)=lower(trim($3)) AND stage IN ('a_escrever','aguardando_aprovacao') ORDER BY id DESC LIMIT 1`, [ad.company_id, ad.business_id, ad.sku || '']);
    if (!fi) throw new HttpError(400, 'Anúncio sem SKU: a ficha técnica do produto precisa do SKU');
    const melhorias = [...(fi.data?.melhorias || []), { item: sg.item, o_que_melhorar: sg.o_que_melhorar, prioridade: sg.prioridade, palavras_chave: sg.palavras_chave }];
    await pool.query('UPDATE gc_items SET data = data || $2::jsonb, history = history || $3::jsonb, updated_at=now() WHERE id=$1', [fi.id, JSON.stringify({ melhorias }), hist(quem, `Demanda aprovada: ${sg.item}: ${sg.o_que_melhorar.slice(0, 200)}`)]);
    avisarAgente(ad.company_id, 'ficha', { novos_na_fila: 1, cliente_id: ad.business_id, item: fi.id }).catch(() => {});
    return fi.id;
  }
  const STAGE = { texto: 'a_escrever', anuncio: 'a_escrever', foto: 'roteiro', clip: 'pesquisa', ads: 'analisar', promo: 'calcular' };
  const m = { item: sg.item, o_que_melhorar: sg.o_que_melhorar, prioridade: sg.prioridade, palavras_chave: sg.palavras_chave };
  // fotos e clips são do SKU: o pedido entra no trabalho aberto do mesmo produto, de qualquer canal
  const aberto = (tab === 'clip' || tab === 'foto') && ad.sku
    ? await one(`SELECT id, data FROM gc_items WHERE company_id=$1 AND tab=$4 AND business_id=$2 AND lower(trim(sku))=lower(trim($3)) AND stage <> ALL($5::text[]) ORDER BY id LIMIT 1`, [ad.company_id, ad.business_id, ad.sku, tab, FINAL])
    : await one(`SELECT id, data FROM gc_items WHERE ad_id=$1 AND tab=$2 AND stage <> ALL($3::text[]) ORDER BY id DESC LIMIT 1`, [ad.id, tab, FINAL]);
  const h = hist(quem, `Demanda aprovada (sugerida por ${sg.agent_name || 'Avaliar anúncios'}): ${sg.item}: ${sg.o_que_melhorar.slice(0, 200)}`);
  let id;
  if (aberto) {
    const d = aberto.data || {};
    const melhorias = [...(d.melhorias || []), m];
    const dados = { melhorias, fonte: 'Avaliar anúncios', usar_joompulse: true, contexto: melhorias.map((x) => `${x.item}: ${x.o_que_melhorar}`).join(' | ').slice(0, 1500) };
    if (tab === 'foto') dados.faltam = [...(d.faltam || []).filter((x) => (x.k || x) !== sg.item), { k: sg.item, l: sg.item }];
    if (tab === 'anuncio' || tab === 'texto') dados.faltam = [...(d.faltam || []), { k: sg.item, l: sg.item }];
    if (tab === 'texto' && !dados.faltam.some((x) => x.k === 'ficha')) dados.faltam.push({ k: 'ficha', l: 'Ficha técnica da plataforma' });
    await pool.query('UPDATE gc_items SET data = data || $2::jsonb, history = history || $3::jsonb, updated_at=now() WHERE id=$1', [aberto.id, JSON.stringify(dados), h]);
    id = aberto.id;
  } else {
    const dados = { melhorias: [m], fonte: 'Avaliar anúncios', usar_joompulse: true, contexto: `${m.item}: ${m.o_que_melhorar}`, faltam: [{ k: sg.item, l: sg.item }, ...(tab === 'texto' && sg.item !== 'ficha' ? [{ k: 'ficha', l: 'Ficha técnica da plataforma' }] : [])] };
    id = (await one(`INSERT INTO gc_items (company_id, tab, kind, business_id, channel_id, ad_id, sku, title, stage, data, history) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
      [ad.company_id, tab, tab === 'texto' ? 'texto' : tab === 'anuncio' ? 'melhorar' : tab === 'foto' ? 'fotos' : tab === 'clip' ? 'clip' : tab === 'promo' ? 'promocao' : 'ads', ad.business_id, ad.channel_id, ad.id, ad.sku, ad.title || ad.sku || '', STAGE[tab], JSON.stringify(dados), h])).id;
  }
  avisarAgente(ad.company_id, FUNC_DA_TAB[tab], { novos_na_fila: 1, cliente_id: ad.business_id, item: id }).catch(() => {});
  return id;
}

// ---- aviso para o agente (webhook): quando entra trabalho, o sistema chama o endereço dele ----
// Título, Criar anúncio, Fotos e Clips só trabalham com a ficha do produto aprovada: sem trabalho liberado, não há aviso
// (o pedido fica esperando; quando a ficha é aprovada, o aviso sai na hora para os agentes daquele SKU).
const AVISO_PRECISA_FICHA = { texto: ['texto'], anuncios: ['anuncio'], fotos: ['foto'], clips: ['clip'] };
async function temTrabalhoLiberado(companyId, func, corpo) {
  const tabs = AVISO_PRECISA_FICHA[func];
  if (!tabs || corpo.teste) return { ok: true };
  if (corpo.item) return { ok: !!(await one(`SELECT 1 FROM gc_items i WHERE i.id=$1 AND ${LIBERADO_SQL('i')}`, [corpo.item])) };
  const p = [companyId, tabs, [...FINAL, ...WAIT]]; let extra = '';
  if (corpo.cliente_id) { p.push(corpo.cliente_id); extra += ` AND i.business_id=$${p.length}`; }
  if (corpo.ficha_aprovada) { p.push(corpo.ficha_aprovada); extra += ` AND lower(regexp_replace(coalesce(i.sku,''),'\\s','','g')) = lower(regexp_replace($${p.length},'\\s','','g'))`; }
  const n = (await one(`SELECT count(*)::int AS n FROM gc_items i WHERE i.company_id=$1 AND i.tab = ANY($2::text[]) AND i.stage <> ALL($3::text[]) ${extra} AND ${LIBERADO_SQL('i')}`, p))?.n || 0;
  return { ok: n > 0, n };
}
export async function avisarAgente(companyId, func, corpo) {
  const lib = await temTrabalhoLiberado(companyId, func, corpo).catch(() => ({ ok: true }));
  if (!lib.ok) return { enviado: false, motivo: 'nada liberado: esperando a ficha do produto' };
  if (lib.n != null) corpo = { ...corpo, itens_liberados: lib.n };
  const w = await one('SELECT * FROM agent_webhooks WHERE company_id=$1 AND func=$2 AND active', [companyId, func]);
  if (!w) return { enviado: false, motivo: 'sem aviso cadastrado' };
  let status = 0, erro = null;
  try {
    const secret = w.secret_enc ? dec(w.secret_enc) : null;
    const r = await fetch(w.url, { method: 'POST', headers: { 'content-type': 'application/json', ...(secret ? { Authorization: `Bearer ${secret}` } : {}) },
      body: JSON.stringify({ agente: func, ...corpo, enviado_em: new Date().toISOString() }), signal: AbortSignal.timeout(15000) });
    status = r.status; if (!r.ok) erro = (await r.text().catch(() => '')).slice(0, 300) || `HTTP ${r.status}`;
  } catch (e) { erro = e.message.slice(0, 300); }
  await pool.query('UPDATE agent_webhooks SET last_at=now(), last_status=$3, last_error=$4, sent=sent+1 WHERE company_id=$1 AND func=$2', [companyId, func, status || null, erro]);
  if (erro) console.error(`[aviso ${func}]`, erro);
  return { enviado: !erro, status, erro };
}

// limite simples por chave: 120 chamadas por minuto
const hits = new Map();
function rate(id) {
  const now = Date.now(), w = hits.get(id) || [];
  const recent = w.filter((t) => now - t < 60000); recent.push(now); hits.set(id, recent);
  if (recent.length > 120) throw new HttpError(429, 'Muitas chamadas — espere um minuto');
}

async function agentAuth(req, _res, next) {
  try {
    const h = req.get('authorization') || '';
    const k = h.startsWith('Bearer ') ? h.slice(7).trim() : (req.get('x-api-key') || '').trim();
    if (!k.startsWith('gd_') || k.length < 30) throw new HttpError(401, 'Chave ausente ou inválida');
    const row = await one('SELECT * FROM agent_keys WHERE key_hash=$1', [hashKey(k)]);
    if (!row || row.revoked_at) throw new HttpError(401, 'Chave inválida ou revogada');
    rate(row.id);
    pool.query('UPDATE agent_keys SET last_used_at=now(), uses=uses+1 WHERE id=$1', [row.id]).catch(() => {});
    req.agent = { ...row, tabs: FUNCS[row.func] || [], who: row.name };
    next();
  } catch (e) { next(e); }
}
// cada cliente é um: toda escrita precisa dizer de qual cliente é, e tem que bater com o item (trava contra misturar clientes)
function confereCliente(req, businessId) {
  const c = parseInt(req.body?.cliente_id, 10);
  if (!c) throw new HttpError(400, 'Informe cliente_id (o id do cliente do item) — é a trava para não misturar clientes');
  if (c !== Number(businessId)) throw new HttpError(409, `cliente_id ${c} não é o cliente deste item (${businessId}). Nada foi gravado: confira se não misturou clientes.`);
}
async function loadItem(req, escrita = false) {
  const it = await one('SELECT * FROM gc_items WHERE id=$1 AND company_id=$2', [parseInt(req.params.id, 10) || 0, req.agent.company_id]);
  if (!it || !req.agent.tabs.includes(it.tab)) throw new HttpError(404, 'Item não encontrado para esta função');
  if (escrita) confereCliente(req, it.business_id);
  return it;
}
const ITEM_SQL = `SELECT i.id, i.tab, i.kind, i.stage, i.data->'refazer' AS refazer_so, i.ad_id AS anuncio_id, i.sku, i.title, i.data, i.business_id, i.business_id AS cliente_id, b.name AS cliente, i.channel_id, c.name AS canal,
    a.ad_code, a.title AS anuncio_titulo, a.checks AS checklist, i.locked_until, i.decided_at, i.updated_at,
    (SELECT ps.conteudo FROM product_sheets ps WHERE ps.business_id=i.business_id AND ps.sku_norm=lower(trim(i.sku))) AS ficha_produto
  FROM gc_items i LEFT JOIN businesses b ON b.id=i.business_id LEFT JOIN channels c ON c.id=i.channel_id LEFT JOIN ads a ON a.id=i.ad_id`;

export function registerAgentApi(app) {
  const r = '/api/agente';
  app.use(r, agentAuth);
  app.get(`${r}/eu`, wrap(async (req, res) => res.json({ nome: req.agent.name, provedor: req.agent.provider, funcao: req.agent.func, abas: req.agent.tabs, guia: `${r}/guia`, padrao: `${r}/padrao`,
    claude: { disponivel: hasKey(await settings(req.agent.company_id), 'claude'), endpoint: `${r}/claude` } })));
  // Claude do sistema para qualquer agente: a chave fica no Render, o agente usa pela chave dele; custo por agente e por cliente
  app.post(`${r}/claude`, wrap(async (req, res) => {
    const c = parseInt(req.body?.cliente_id, 10);
    if (!c) throw new HttpError(400, 'Informe cliente_id: cada chamada ao Claude é de um cliente só (não misture clientes no mesmo pedido)');
    if (!(await one('SELECT 1 FROM businesses WHERE id=$1 AND company_id=$2', [c, req.agent.company_id]))) throw new HttpError(404, 'Cliente não encontrado');
    const itemId = parseInt(req.body?.item_id, 10) || null;
    let it = null;
    if (itemId) {
      it = await one('SELECT * FROM gc_items WHERE id=$1 AND company_id=$2', [itemId, req.agent.company_id]);
      if (!it || !req.agent.tabs.includes(it.tab)) throw new HttpError(404, 'item_id não encontrado para esta função');
      if (Number(it.business_id) !== c) throw new HttpError(409, `cliente_id ${c} não é o cliente do item ${itemId}. Nada foi feito: confira se não misturou clientes.`);
    }
    const out = await claudeParaAgente({ company_id: req.agent.company_id, id: null }, `agente:${req.agent.func}`, req.body || {}, { business_id: c });
    if (it) {
      const ex = { em: new Date().toISOString(), modelo: out.modelo, tokens: out.uso.entrada + out.uso.saida, custo_usd: out.uso.custo_usd, pedido_por: req.agent.name };
      const n = (it.data?.execucoes_claude || []).length;
      await pool.query(`UPDATE gc_items SET data = jsonb_set(COALESCE(data,'{}'::jsonb), '{execucoes_claude}', COALESCE(data->'execucoes_claude','[]'::jsonb) || $2::jsonb), history = history || $3::jsonb, updated_at=now() WHERE id=$1`,
        [it.id, JSON.stringify([ex]), hist(req.agent.who, n ? `Pediu correção ao Claude (rodada ${n + 1})` : 'Acionou o Claude para fazer')]);
      broadcast(it.company_id, { type: 'gc' });
    }
    res.json(out);
  }));
  // categoria e atributos do CANAL DE DESTINO de um anúncio novo (Relatório de Vendas, cinco canais) — para montar a categoria e a ficha da plataforma
  const itemNovo = async (req) => {
    const id = parseInt(req.body?.item_id, 10);
    const it = id ? await one('SELECT * FROM gc_items WHERE id=$1 AND company_id=$2', [id, req.agent.company_id]) : null;
    if (!it || !req.agent.tabs.includes(it.tab)) throw new HttpError(404, 'item_id não encontrado para esta função');
    const c = parseInt(req.body?.cliente_id, 10);
    if (c && Number(it.business_id) !== c) throw new HttpError(409, `cliente_id ${c} não é o cliente do item ${id}. Nada foi feito: confira se não misturou clientes.`);
    const { contaDoNovo } = await import('./relatorios.js');
    const conta = await contaDoNovo(it, it.data?.envio_partes?.anuncio_novo || {});
    if (conta.erro) throw new HttpError(409, conta.erro);
    return { it, conta };
  };
  app.post(`${r}/categorias/buscar`, wrap(async (req, res) => {
    const { it, conta } = await itemNovo(req);
    const { buscarCategorias } = await import('./relatorios.js');
    res.json({ ...(await buscarCategorias(conta.acc, conta.canal, req.body?.texto || it.title, req.body?.titulo)), conta: conta.acc.name });
  }));
  app.post(`${r}/categorias/atributos`, wrap(async (req, res) => {
    const { conta } = await itemNovo(req);
    if (!req.body?.categoria_id) throw new HttpError(400, 'Informe categoria_id (o id que veio em /categorias/buscar)');
    const { atributosCategoria } = await import('./relatorios.js');
    res.json(await atributosCategoria(conta.acc, conta.canal, req.body.categoria_id));
  }));
  // o padrão iComm de anúncio de alta performance (base de todos os agentes)
  app.get(`${r}/padrao`, wrap(async (req, res) => {
    const g = await guiaDoAgente(req.agent.company_id, 'padrao');
    if (req.query.formato === 'json') return res.json(g);
    res.type('text/markdown; charset=utf-8').send(g.conteudo || '');
  }));
  // o guia (.md) da função deste agente — leia antes de trabalhar; ?formato=json traz também quem editou e quando
  app.get(`${r}/guia`, wrap(async (req, res) => {
    const g = await guiaDoAgente(req.agent.company_id, req.agent.func);
    if (!g.conteudo) throw new HttpError(404, 'Esta função ainda não tem guia');
    if (req.query.formato === 'json') return res.json({ funcao: req.agent.func, ...g });
    res.type('text/markdown; charset=utf-8').send(g.conteudo);
  }));
  // fila: o que está esperando o agente trabalhar (não inclui o que já está com o gestor ou terminado)
  app.get(`${r}/fila`, wrap(async (req, res) => {
    if (req.agent.func === 'avaliacao') { // a fila do avaliador são os anúncios dos pedidos em aberto
      const out = [];
      for (const e of await Q(`SELECT * FROM eval_requests WHERE company_id=$1 AND status IN ('pendente','em_andamento') ORDER BY id`, [req.agent.company_id])) {
        const porCli = {};
        for (const x of await pendentesDoPedido(e)) (porCli[x.business_id] = porCli[x.business_id] || { pedido: e.id, cliente_id: x.business_id, cliente: x.cliente, anuncios: [] }).anuncios.push(x.id);
        out.push(...Object.values(porCli).filter((g) => !req.query.cliente || g.cliente_id === Number(req.query.cliente)));
      }
      return res.json({ pedidos: out, como: `Um cliente de cada vez: GET ${r}/anuncios?ids=… e POST ${r}/anuncios/:id/avaliacao com cliente_id` });
    }
    // antes de entregar trabalho: anúncio excluído/inativo é recusado e pausado espera o gestor liberar (não gasta à toa)
    await import('./travas.js').then((m) => m.travarPorStatus(req.agent.company_id)).catch((e) => console.error('[trava por status]', e.message));
    const lim = Math.min(200, parseInt(req.query.limite, 10) || 50);
    const cli = parseInt(req.query.cliente, 10) || null;
    if (req.agent.func === 'ficha_revisor') return res.json(await Q(`${ITEM_SQL} WHERE i.company_id=$1 AND i.tab='ficha' AND i.stage=$2 ${cli ? 'AND i.business_id=$4' : ''} ORDER BY i.business_id, i.id LIMIT $3`,
      [req.agent.company_id, REVISAO, lim, ...(cli ? [cli] : [])]));
    res.json(await Q(`${ITEM_SQL} WHERE i.company_id=$1 AND i.tab = ANY($2) AND NOT (i.stage = ANY($3)) AND NOT (i.stage = ANY($4)) AND ${LIBERADO_SQL('i')} ${cli ? 'AND i.business_id=$6' : ''} ORDER BY i.business_id, i.id LIMIT $5`,
      [req.agent.company_id, req.agent.tabs, [...WAIT, REVISAO], FINAL, lim, ...(cli ? [cli] : [])]));
  }));
  // clientes com trabalho para este agente (para trabalhar um de cada vez)
  app.get(`${r}/clientes`, wrap(async (req, res) => {
    if (req.agent.func === 'avaliacao') {
      const cont = {};
      for (const e of await Q(`SELECT * FROM eval_requests WHERE company_id=$1 AND status IN ('pendente','em_andamento')`, [req.agent.company_id]))
        for (const x of await pendentesDoPedido(e, 20000)) (cont[x.business_id] = cont[x.business_id] || { cliente_id: x.business_id, cliente: x.cliente, ids: new Set() }).ids.add(x.id);
      return res.json(Object.values(cont).map(({ ids, ...c }) => ({ ...c, pendentes: ids.size })));
    }
    if (req.agent.func === 'ficha_revisor') return res.json(await Q(`SELECT i.business_id AS cliente_id, b.name AS cliente, count(*)::int AS pendentes FROM gc_items i JOIN businesses b ON b.id=i.business_id
      WHERE i.company_id=$1 AND i.tab='ficha' AND i.stage=$2 GROUP BY 1, 2 ORDER BY 2`, [req.agent.company_id, REVISAO]));
    res.json(await Q(`SELECT i.business_id AS cliente_id, b.name AS cliente, count(*)::int AS pendentes FROM gc_items i JOIN businesses b ON b.id=i.business_id
      WHERE i.company_id=$1 AND i.tab = ANY($2) AND NOT (i.stage = ANY($3)) AND NOT (i.stage = ANY($4)) AND ${LIBERADO_SQL('i')} GROUP BY 1, 2 ORDER BY 2`, [req.agent.company_id, req.agent.tabs, [...WAIT, REVISAO], FINAL]));
  }));
  // aprovados pelo gestor e ainda não colocados no ar: o agente executa e avisa em /no-ar
  app.get(`${r}/aprovados`, wrap(async (req, res) => {
    res.json(await Q(`${ITEM_SQL} WHERE i.company_id=$1 AND i.tab = ANY($2) AND i.stage = ANY($3) ORDER BY i.decided_at NULLS LAST, i.id LIMIT 200`,
      [req.agent.company_id, req.agent.tabs, APPROVED]));
  }));
  app.get(`${r}/itens/:id`, wrap(async (req, res) => {
    const it = await loadItem(req);
    res.json(await one(`${ITEM_SQL} WHERE i.id=$1`, [it.id]));
  }));
  // resultado do trabalho: vai para a aprovação do gestor
  app.post(`${r}/itens/:id/resultado`, wrap(async (req, res) => {
    const it = await loadItem(req, true); const b = req.body || {};
    if (req.agent.func === 'ficha_revisor') throw new HttpError(403, 'O revisor não entrega ficha: use POST /itens/:id/revisao');
    if (WAIT.includes(it.stage) || FINAL.includes(it.stage) || it.stage === REVISAO) throw new HttpError(409, 'Este item não está esperando o agente');
    if (PRECISA_FICHA.includes(it.tab) && !(await temFicha(it.business_id, it.sku))) throw new HttpError(409, `O SKU ${it.sku || '(sem SKU)'} ainda não tem ficha do produto aprovada no sistema. Sem a ficha, isto não pode ser gerado: espere a ficha ser aprovada.`);
    // clips: o agente manda os links dos vídeos que achou (até completar 5); o gestor aprova um a um
    if (it.tab === 'clip') {
      if (!Array.isArray(b.videos) || !b.videos.length) throw new HttpError(400, 'Mande os vídeos em "videos": [{ url, tipo, titulo, dono, plataforma, ... }]');
      const { data, aceitos, ignorados } = juntarVideos(it.data || {}, b.videos, req.agent.name);
      if (b.produto_resumo) data.produto_resumo = String(b.produto_resumo).slice(0, 1000);
      const stage = aceitos.length ? etapaClip(data) : it.stage;
      await pool.query('UPDATE gc_items SET data=$2, stage=$3, history = history || $4::jsonb, updated_at=now() WHERE id=$1',
        [it.id, JSON.stringify(data), stage, hist(req.agent.who, `Sugeriu ${aceitos.length} vídeo(s)${ignorados.length ? ` (${ignorados.length} ignorado(s))` : ''}${b.resumo ? ': ' + String(b.resumo).slice(0, 300) : ''}`)]);
      broadcast(it.company_id, { type: 'gc' });
      return res.json({ ok: true, etapa: stage, aceitos: aceitos.length, ignorados, ...situacaoClip(data) });
    }
    let data = { ...(it.data || {}), resultado: b.resultado ?? null, alerta: null, motivo_reprova: null };
    if (b.draft && typeof b.draft === 'object') data.draft = { ...(it.data?.draft || {}), ...b.draft };
    let avaliada = false;
    if (it.tab === 'ficha') { if (!b.ficha || typeof b.ficha !== 'object' || Array.isArray(b.ficha)) throw new HttpError(400, 'Mande a ficha do produto em "ficha" (objeto com os campos)'); data.ficha = b.ficha; }
    // ficha e título/descrição: o agente (Grok) aciona o Claude, avalia o que ele fez e entrega com a avaliação
    if (COM_CLAUDE.includes(it.tab) || it.tab === 'foto') {
      if (it.tab !== 'foto') data.feita_por = (it.data?.execucoes_claude || []).length ? 'Claude' : req.agent.name;
      const av = b.avaliacao || b.parecer;
      if (av && typeof av === 'object') {
        if (av.nota == null) throw new HttpError(400, 'Na "avaliacao", informe a "nota" (0 a 100) que você deu ao que o Claude fez');
        const parecer = normParecer(av, (it.data?.revisoes || []).length + 1, req.agent.name, true);
        data.revisoes = [...(it.data?.revisoes || []), parecer]; data.parecer_grok = parecer; avaliada = true;
      }
      if (it.tab !== 'foto' && !(it.data?.execucoes_claude || []).length) data.alerta = 'Entregue sem acionar o Claude do sistema';
    }
    if (it.tab === 'anuncio' || it.tab === 'texto') data = aplicarTravas(data); // partes já aprovadas não mudam; reprovadas voltam a aguardar
    const imgs = Array.isArray(b.imagens) ? b.imagens.slice(0, 12) : [];
    const slotDe = (im, k) => { const s = String(im?.slot || k + 1).trim().toLowerCase(); return s === 'capa' ? '1' : s; };
    let etapaFoto = null;
    if (it.tab === 'foto') {
      if (!imgs.length) throw new HttpError(400, 'Mande as fotos em "imagens": [{ slot, url ou base64 }]');
      const slots = imgs.map(slotDe);
      const precisaCapa = (it.data?.faltam || []).some((x) => x.k === 'capa') && it.stage !== 'outras';
      if (precisaCapa && !slots.includes('1')) throw new HttpError(400, 'Primeiro a capa: mande só a foto de slot "capa" (o gestor aprova a capa antes das outras)');
      if (precisaCapa && slots.length > 1) throw new HttpError(400, 'Primeiro só a capa: as outras fotos vêm depois que o gestor aprovar a capa');
      // revisão foto a foto: só as reprovadas voltam — o agente manda só elas (as aprovadas ficam como estão)
      const refazer = (it.data?.refazer_fotos || []).map((r) => String(r.slot));
      if (!precisaCapa && refazer.length) {
        const fora = slots.filter((sl) => !refazer.includes(sl));
        if (fora.length) throw new HttpError(400, `Refaça só as fotos reprovadas (slots ${refazer.join(', ')}); as outras já foram aprovadas. Não mande: ${fora.join(', ')}`);
        const faltam = refazer.filter((sl) => !slots.includes(sl));
        if (faltam.length) throw new HttpError(400, `Faltou refazer: ${faltam.join(', ')} (mande todas as reprovadas juntas)`);
        data.refazer_fotos = null;
      }
      // galeria completa (a API da plataforma troca a galeria inteira): na entrega das outras fotos de um anúncio que já existe,
      // o agente manda o plano de TODAS as posições — o que fica, o que troca, o que cria e o que sai
      if (!precisaCapa && !refazer.length && it.ad_id && !Array.isArray(b.galeria))
        throw new HttpError(400, 'Mande a "galeria" completa: para cada posição, a "acao" (manter, trocar ou criar). A plataforma troca a galeria inteira pela lista enviada — sem o plano, as fotos que já estão no anúncio seriam apagadas. Veja o guia, item 5.');
      if (precisaCapa && Array.isArray(b.galeria)) throw new HttpError(400, 'Na etapa da capa, mande só a capa (sem a "galeria"); o plano da galeria vem com as outras fotos');
      etapaFoto = precisaCapa ? 'aprovar_capa' : 'aprovar_fotos';
      if (Array.isArray(b.roteiro)) data.roteiro = { ...(it.data?.roteiro || {}), fotos: b.roteiro.slice(0, 12).map((f) => ({ slot: String(f.slot || ''), titulo: String(f.titulo || f.slot || '').slice(0, 120), prompt: String(f.prompt || '').slice(0, 2000) })) };
    }
    // baixa/valida todas as imagens antes de gravar qualquer coisa (se uma falhar, nada muda)
    const prontas = [];
    for (const [k, im] of imgs.entries()) {
      let buf, mime = im.mime || 'image/jpeg';
      if (im.url && /^https:\/\//.test(im.url)) {
        const r = await fetch(im.url, { signal: AbortSignal.timeout(60000) }).catch(() => null);
        if (!r?.ok) throw new HttpError(400, `Não consegui baixar a imagem ${k + 1} (${im.url.slice(0, 80)}): mande em base64`);
        mime = (r.headers.get('content-type') || mime).split(';')[0];
        if (!mime.startsWith('image/')) throw new HttpError(400, `O link da imagem ${k + 1} não é uma imagem`);
        buf = Buffer.from(await r.arrayBuffer());
      } else buf = Buffer.from(String(im.base64 || im.b64_json || (typeof im === 'string' ? im : '')).replace(/^data:[^,]+,/, ''), 'base64');
      if (!buf.length || buf.length > 8 * 1024 * 1024) throw new HttpError(400, `Imagem ${k + 1} vazia ou acima de 8 MB`);
      prontas.push({ slot: slotDe(im, k), mime, buf });
    }
    let plano = null;
    if (it.tab === 'foto' && Array.isArray(b.galeria)) {
      await pool.query(`UPDATE gc_files SET status='descartada' WHERE item_id=$1 AND origem='plataforma' AND status='gerada'`, [it.id]); // plano anterior que não foi decidido
      plano = await aplicarPlano(it, b, prontas.map((x) => x.slot));
      data.galeria = plano;
    }
    for (const x of prontas) {
      const m = it.tab === 'foto' ? await marcaDaImagem(it, plano || it.data?.galeria, x.slot) : {};
      await pool.query('INSERT INTO gc_files (company_id, item_id, slot, mime, data, posicao, funcao, acao) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
        [it.company_id, it.id, x.slot, x.mime, x.buf, m.posicao ?? null, m.funcao ?? null, m.acao ?? null]);
    }
    const revisar = it.tab === 'ficha' && !avaliada && await temRevisor(it.company_id);
    const stage = it.tab === 'foto' ? etapaFoto : revisar ? REVISAO : 'aguardando_aprovacao';
    await pool.query('UPDATE gc_items SET data=$2, stage=$3, history = history || $4::jsonb, updated_at=now() WHERE id=$1',
      [it.id, JSON.stringify(data), stage, hist(req.agent.who, String(b.resumo || 'Entregou o resultado').slice(0, 500) + (avaliada ? ` — avaliou o que o Claude fez: nota ${data.parecer_grok.nota}` : '') + (revisar ? ' — com o Grok para revisão' : ' — aguardando o gestor'))]);
    if (revisar) avisarAgente(it.company_id, 'ficha_revisor', { para_revisar: 1, cliente_id: it.business_id, item: it.id }).catch(() => {});
    broadcast(it.company_id, { type: 'gc' });
    import('./agents.js').then((m) => m.autoAprovar(it.company_id)).catch(() => {});
    res.json({ ok: true, etapa: stage });
  }));
  // clips: vídeos aprovados que o agente precisa baixar, deixar no modelo do clip do ML e mandar o arquivo
  // (o servidor não baixa nem converte vídeo); inclui os que já estão no Drive fora do modelo
  app.get(`${r}/videos-para-baixar`, wrap(async (req, res) => {
    if (!['clips', 'todas'].includes(req.agent.func)) throw new HttpError(403, 'Só o agente de Clips');
    const cli = parseInt(req.query.cliente, 10) || null;
    const rows = await Q(`SELECT id, business_id, sku, data FROM gc_items WHERE company_id=$1 AND tab='clip' AND stage <> 'descartado' AND data ? 'videos' ${cli ? 'AND business_id=$2' : ''}`, [req.agent.company_id, ...(cli ? [cli] : [])]);
    const out = [];
    for (const it of rows) (it.data.videos || []).forEach((v, k) => {
      const ajustar = v.drive?.status === 'salvo' && !v.drive.ajuste;
      if (['aprovado', 'autorizado'].includes(v.status) && (v.drive?.status === 'aguardando_agente' || ajustar))
        out.push({ item: it.id, cliente_id: it.business_id, sku: it.sku, video: k, url: v.url, tipo: v.tipo, titulo: v.titulo, trecho: v.trecho || null,
          motivo: ajustar ? 'ajustar' : 'baixar', fora_do_modelo: v.drive?.fora_do_modelo || null, erro: v.drive?.erro || null, modelo: MODELO_ML,
          enviar_em: `${r}/itens/${it.id}/videos/${k}/arquivo?cliente_id=${it.business_id}` });
    });
    res.json(out);
  }));
  app.post(`${r}/itens/:id/videos/:k/arquivo`, wrap(async (req, res) => {
    if (!['clips', 'todas'].includes(req.agent.func)) throw new HttpError(403, 'Só o agente de Clips');
    const it = await one('SELECT * FROM gc_items WHERE id=$1 AND company_id=$2 AND tab=$3', [parseInt(req.params.id, 10) || 0, req.agent.company_id, 'clip']);
    if (!it) throw new HttpError(404, 'Item não encontrado');
    const mime = String(req.headers['content-type'] || '').split(';')[0];
    const cli = parseInt(req.query.cliente_id ?? req.body?.cliente_id, 10);
    if (!cli) throw new HttpError(400, 'Informe cliente_id (na URL: ?cliente_id=…) — é a trava para não misturar clientes');
    if (cli !== Number(it.business_id)) throw new HttpError(409, `cliente_id ${cli} não é o cliente deste item. Nada foi gravado.`);
    if (Number(req.headers['content-length'] || 0) > 400 * 1024 * 1024) throw new HttpError(400, 'Vídeo acima de 400 MB');
    const fonte = mime === 'application/json' ? { url: String(req.body?.url_arquivo || '') } : { stream: req, mime };
    try { res.json({ ok: true, ...(await receberArquivoDeVideo(it, parseInt(req.params.k, 10), fonte, req.agent.name, { doAgente: true })) }); }
    catch (e) { throw new HttpError(e.status || 500, e.message); }
  }));
  // quando o item não precisa ser feito (ex.: o produto já existe no canal)
  app.post(`${r}/itens/:id/descartar`, wrap(async (req, res) => {
    const it = await loadItem(req, true);
    if (FINAL.includes(it.stage)) throw new HttpError(409, 'Item já finalizado');
    await pool.query("UPDATE gc_items SET stage='descartado', history = history || $2::jsonb, updated_at=now() WHERE id=$1", [it.id, hist(req.agent.who, 'Descartou: ' + String(req.body?.motivo || '').slice(0, 500))]);
    broadcast(it.company_id, { type: 'gc' });
    res.json({ ok: true });
  }));
  // depois de aprovado, o agente coloca no ar e avisa
  app.post(`${r}/itens/:id/no-ar`, wrap(async (req, res) => {
    const it = await loadItem(req, true);
    if (!APPROVED.includes(it.stage)) throw new HttpError(409, 'Só dá para colocar no ar o que o gestor aprovou');
    const data = { ...(it.data || {}), no_ar: { em: new Date().toISOString(), por: req.agent.who, detalhe: String(req.body?.detalhe || '').slice(0, 1000) } };
    await pool.query("UPDATE gc_items SET stage='no_ar', live_at=now(), data=$2, history = history || $3::jsonb, updated_at=now() WHERE id=$1", [it.id, JSON.stringify(data), hist(req.agent.who, 'Colocou no ar' + (req.body?.detalhe ? ': ' + String(req.body.detalhe).slice(0, 300) : ''))]);
    broadcast(it.company_id, { type: 'gc' });
    res.json({ ok: true });
  }));
  // sugestão nova (ex.: oportunidade de produto achada na pesquisa) — entra direto para o gestor aprovar
  app.post(`${r}/sugestoes`, wrap(async (req, res) => {
    const b = req.body || {}; const tab = req.agent.tabs.includes(b.aba) ? b.aba : req.agent.tabs[0];
    const bid = parseInt(b.cliente_id ?? b.business_id, 10);
    if (!bid || !(await one('SELECT 1 FROM businesses WHERE id=$1 AND company_id=$2', [bid, req.agent.company_id]))) throw new HttpError(400, 'Informe um business_id válido');
    const cid = parseInt(b.channel_id, 10) || null;
    if (cid && !(await one('SELECT 1 FROM channels WHERE id=$1 AND company_id=$2', [cid, req.agent.company_id]))) throw new HttpError(400, 'channel_id inválido');
    const t = String(b.titulo || '').trim().slice(0, 300); if (!t) throw new HttpError(400, 'Informe o título');
    const row = await one(`INSERT INTO gc_items (company_id, tab, kind, business_id, channel_id, sku, title, stage, data, history) VALUES ($1,$2,$3,$4,$5,$6,$7,'aguardando_aprovacao',$8,$9) RETURNING id`,
      [req.agent.company_id, tab, tab === 'oportunidade' ? 'pesquisa' : 'sugestao', bid, cid, b.sku ? String(b.sku).slice(0, 80) : null, t, JSON.stringify({ resultado: b.resultado ?? null }), hist(req.agent.who, 'Sugeriu')]);
    broadcast(req.agent.company_id, { type: 'gc' });
    res.json({ ok: true, id: row.id });
  }));
  // ---- agente "Avaliar anúncios": lê a planilha de anúncios (com o que está na plataforma) e marca o checklist ----
  const soAvaliacao = (req) => { if (!['avaliacao', 'todas'].includes(req.agent.func)) throw new HttpError(403, 'Esta chave não é do agente Avaliar anúncios'); };
  app.get(`${r}/anuncios`, wrap(async (req, res) => {
    soAvaliacao(req);
    const lim = Math.min(500, parseInt(req.query.limite, 10) || 100), off = Math.max(0, parseInt(req.query.offset, 10) || 0);
    const bid = parseInt(req.query.cliente, 10) || null;
    const ids = String(req.query.ids || '').split(',').map((x) => parseInt(x, 10)).filter(Boolean).slice(0, 500);
    const rows = await Q(`SELECT a.id, a.business_id, a.business_id AS cliente_id, b.name AS cliente, a.channel_id, c.name AS canal, m.name AS conta, a.sku, a.ad_code, a.link, a.title, a.checks, a.updated_at,
        (SELECT json_build_object('qtd', sum(sd.qty), 'faturamento', sum(sd.gross + sd.cancel), 'visitas', sum(sd.visits), 'investimento_ads', -sum(sd.ads_cost), 'faturamento_ads', sum(sd.ads_rev),
           'comissao_afiliados', -sum(sd.affiliate_fee), 'rebate_desconto', sum(sd.rebate), 'dias_com_venda', count(DISTINCT sd.day)) FROM sales_daily sd WHERE sd.ad_id=a.id AND sd.day > now()::date - 30) AS vendas_30d,
        l.title AS plat_titulo, l.photos AS plat_fotos, l.photo_urls AS plat_fotos_urls, l.has_video AS plat_video, l.price AS plat_preco, l.status AS plat_status, l.link AS plat_link, l.avaliacao AS plat_avaliacao, l.data AS plat_dados, l.last_seen AS plat_lido_em
      FROM ads a JOIN businesses b ON b.id=a.business_id AND NOT b.archived JOIN channels c ON c.id=a.channel_id LEFT JOIN mkt_accounts m ON m.id=a.account_id
      LEFT JOIN LATERAL (SELECT * FROM platform_listings l WHERE l.account_id=a.account_id AND l.removed_at IS NULL AND (lower(regexp_replace(l.item_id,'[^A-Za-z0-9]','','g')) = lower(regexp_replace(a.ad_code,'[^A-Za-z0-9]','','g'))
        OR (regexp_replace(a.ad_code,'\\D','','g') <> '' AND regexp_replace(l.item_id,'\\D','','g') = regexp_replace(a.ad_code,'\\D','','g'))) ORDER BY l.last_seen DESC LIMIT 1) l ON TRUE
      WHERE a.company_id=$1 AND NOT a.archived ${bid ? 'AND a.business_id=$4' : ''} ${ids.length ? `AND a.id = ANY($${bid ? 5 : 4}::int[])` : ''} ORDER BY a.id LIMIT $2 OFFSET $3`,
      [req.agent.company_id, lim, off, ...(bid ? [bid] : []), ...(ids.length ? [ids] : [])]);
    res.json({ itens_do_checklist: CHECK_KEYS, estados: { ok: 'feito', m: 'tem, mas precisa melhorar', na: 'não se aplica', pendente: 'falta' }, anuncios: rows });
  }));
  // parecer do Grok sobre a ficha que o Claude fez: aprovada segue para o gestor; reprovada volta para o Claude com as correções
  app.post(`${r}/itens/:id/revisao`, wrap(async (req, res) => {
    if (!['ficha_revisor', 'todas'].includes(req.agent.func)) throw new HttpError(403, 'Só o revisor da ficha dá parecer');
    const it = await loadItem(req, true); const b = req.body || {};
    if (it.stage !== REVISAO) throw new HttpError(409, 'Esta ficha não está esperando revisão');
    if (typeof b.aprovado !== 'boolean') throw new HttpError(400, 'Informe "aprovado": true ou false');
    const rodada = (it.data?.revisoes || []).length + 1;
    const parecer = normParecer(b, rodada, req.agent.name, b.aprovado); const { problemas, nota } = parecer;
    if (!b.aprovado && !problemas.length) throw new HttpError(400, 'Reprovou: diga em "problemas" o que está errado e como corrigir');
    const data = { ...(it.data || {}), revisoes: [...(it.data?.revisoes || []), parecer], parecer_grok: parecer };
    let stage, what;
    if (b.aprovado) { stage = 'aguardando_aprovacao'; what = `Grok aprovou a ficha${nota != null ? ` (nota ${nota})` : ''}${problemas.length ? ` com ${problemas.length} observação(ões)` : ''} — aguardando o gestor`; }
    else if (rodada >= MAX_REVISOES) { stage = 'aguardando_aprovacao'; data.alerta = `O Grok reprovou ${rodada} vezes — decida você`; what = `Grok reprovou de novo (${problemas.length} problema(s)); depois de ${rodada} rodadas vai para o gestor decidir`; }
    else {
      stage = 'a_escrever';
      data.motivo_reprova = `O revisor (Grok) reprovou a ficha: ${problemas.map((p) => `${p.campo}: ${p.problema}${p.correcao ? ` → ${p.correcao}` : ''}`).join(' | ')}`.slice(0, 4000);
      what = `Grok reprovou: ${problemas.length} problema(s) — volta para o Claude corrigir (rodada ${rodada} de ${MAX_REVISOES})`;
    }
    await pool.query('UPDATE gc_items SET data=$2, stage=$3, history = history || $4::jsonb, updated_at=now() WHERE id=$1', [it.id, JSON.stringify(data), stage, hist(req.agent.who, what)]);
    broadcast(it.company_id, { type: 'gc' });
    if (stage === 'a_escrever') avisarAgente(it.company_id, 'ficha', { correcoes: 1, cliente_id: it.business_id, item: it.id }).catch(() => {});
    else import('./agents.js').then((m) => m.autoAprovar(it.company_id)).catch(() => {});
    res.json({ ok: true, etapa: stage, rodada });
  }));
  // ficha do produto de um SKU (a mesma para todos os anúncios desse SKU do cliente)
  app.get(`${r}/ficha`, wrap(async (req, res) => {
    if (!['avaliacao', 'ficha', 'ficha_revisor', 'texto', 'anuncios', 'fotos', 'clips', 'todas'].includes(req.agent.func)) throw new HttpError(403, 'Esta chave não lê fichas');
    const bid = parseInt(req.query.cliente_id, 10); const sku = String(req.query.sku || '').trim();
    if (!bid || !sku) throw new HttpError(400, 'Informe cliente_id e sku');
    const f = await one('SELECT sku, conteudo, versao, aprovada_por, aprovada_em FROM product_sheets WHERE company_id=$1 AND business_id=$2 AND sku_norm=lower($3)', [req.agent.company_id, bid, sku]);
    if (!f) throw new HttpError(404, 'Este SKU ainda não tem ficha aprovada');
    res.json({ cliente_id: bid, ...f });
  }));
  // um anúncio ao vivo na plataforma (só leitura): descrição, ficha técnica, categoria, fotos, vídeo, preço e status
  app.get(`${r}/anuncios/:id/plataforma`, wrap(async (req, res) => {
    if (!['avaliacao', 'ficha', 'ficha_revisor', 'texto', 'anuncios', 'fotos', 'clips', 'todas'].includes(req.agent.func)) throw new HttpError(403, 'Esta chave não lê anúncios da plataforma');
    const ad = await one('SELECT * FROM ads WHERE id=$1 AND company_id=$2 AND NOT archived', [parseInt(req.params.id, 10) || 0, req.agent.company_id]);
    if (!ad) throw new HttpError(404, 'Anúncio não encontrado');
    const d = await detalheAnuncio(ad);
    res.json({ ...d, anuncio_id: ad.id, cliente_id: ad.business_id });
  }));
  app.post(`${r}/anuncios/:id/avaliacao`, wrap(async (req, res) => {
    soAvaliacao(req);
    const ad = await one('SELECT * FROM ads WHERE id=$1 AND company_id=$2 AND NOT archived', [parseInt(req.params.id, 10) || 0, req.agent.company_id]);
    if (!ad) throw new HttpError(404, 'Anúncio não encontrado');
    confereCliente(req, ad.business_id);
    const pedido = req.body?.checks && typeof req.body.checks === 'object' ? req.body.checks : {};
    const checks = { ...(ad.checks || {}) }, changes = [], skipped = [];
    for (const [k, v] of Object.entries(pedido)) {
      if (!CHECK_KEYS.includes(k)) continue;
      const st = v === 'pendente' || v === null ? null : ['ok', 'm', 'na'].includes(v) ? v : undefined;
      if (st === undefined) continue;
      const cur = checks[k];
      if (cur && !cur.agent) { skipped.push({ k, motivo: 'marcado por uma pessoa' }); continue; } // marcação de gente nunca é trocada
      if ((cur?.s || null) === st) continue;
      changes.push({ k, de: cur || null, para: st });
      if (st) checks[k] = { s: st, by: null, name: req.agent.name, agent: true, at: new Date().toISOString() }; else delete checks[k];
    }
    if (changes.length) await pool.query('UPDATE ads SET checks=$2, updated_at=now() WHERE id=$1', [ad.id, JSON.stringify(checks)]);
    const notas = [req.body?.notas, ...(Array.isArray(req.body?.melhorias) ? req.body.melhorias.slice(0, 30).map((m) => m?.item && (m.o_que_melhorar || m.melhoria) ? `${m.item}: ${m.o_que_melhorar || m.melhoria}` : null) : [])].filter(Boolean).join(' · ').slice(0, 4000) || null;
    const ev = await one('INSERT INTO ad_evaluations (company_id, ad_id, key_id, agent_name, changes, notes, skipped) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id',
      [ad.company_id, ad.id, req.agent.id, req.agent.name, JSON.stringify(changes), notas, JSON.stringify(skipped)]);
    // pontos de melhoria viram SUGESTÕES de demanda: só entram na fila dos outros agentes depois que o gestor aprova
    let filas = 0;
    for (const m of (Array.isArray(req.body?.melhorias) ? req.body.melhorias.slice(0, 30) : [])) {
      const k = String(m?.item || '').trim(); const txt = String(m?.o_que_melhorar || m?.melhoria || '').trim().slice(0, 1000);
      if (!k || !txt) continue;
      await pool.query(`INSERT INTO demand_suggestions (company_id, ad_id, business_id, channel_id, evaluation_id, item, destino, o_que_melhorar, prioridade, palavras_chave, agent_name)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`, [ad.company_id, ad.id, ad.business_id, ad.channel_id, ev.id, k, TAB_DE(k), txt,
        ['alta', 'media', 'baixa'].includes(m.prioridade) ? m.prioridade : 'media', m.palavras_chave ? String(m.palavras_chave).slice(0, 500) : null, req.agent.name]);
      filas++;
    }
    let ficha_pedida = false, sem_sku = false;
    if (!String(ad.sku || '').trim()) sem_sku = true;
    else if (!(await fichaDoSku(ad.business_id, ad.sku))) {
      const pf = await pedirFichas(ad.company_id, [ad.id], `${req.agent.name} (SKU sem ficha no sistema)`);
      ficha_pedida = pf.criados > 0 || pf.ja_abertos > 0;
      if (pf.criados) avisarAgente(ad.company_id, 'ficha', { fichas_pedidas: pf.criados, cliente_id: ad.business_id }).catch(() => {});
    }
    await fecharPedidos(ad.company_id);
    broadcast(ad.company_id, { type: changes.length ? 'ads' : 'gc' });
    if (filas) import('./agents.js').then((m) => m.autoAprovar(ad.company_id)).catch(() => {});
    res.json({ ok: true, avaliacao: ev.id, demandas_sugeridas: filas, ficha_do_produto: sem_sku ? 'anúncio sem SKU: não dá para ter ficha' : ficha_pedida ? 'o SKU não tinha ficha no sistema: a ficha foi pedida' : 'já existe', aviso: filas ? 'As demandas sugeridas aguardam a aprovação do gestor antes de ir para os outros agentes' : undefined, mudou: changes.map((c) => ({ item: c.k, para: c.para || 'pendente' })), ignorados: skipped });
  }));
  app.use(r, (err, _req, res, _next) => res.status(err.status || 500).json({ erro: err.status ? err.message : 'Erro interno' }));
}

// Gestão das chaves (só administrador), usada pela tela "Conexão dos agentes"
export function registerAgentKeys(app, { adminOnly }) {
  app.get('/api/agent-keys', adminOnly, wrap(async (req, res) => {
    res.json({ funcs: FUNC_LABEL, keys: await Q(`SELECT k.id, k.name, k.provider, k.func, k.key_prefix, k.created_at, k.last_used_at, k.uses, k.revoked_at, u.name AS created_name
      FROM agent_keys k LEFT JOIN users u ON u.id=k.created_by WHERE k.company_id=$1 ORDER BY k.revoked_at NULLS FIRST, k.id DESC`, [req.user.company_id]) });
  }));
  app.post('/api/agent-keys', adminOnly, wrap(async (req, res) => {
    const b = req.body || {};
    const func = FUNCS[b.func] ? b.func : null; if (!func) throw new HttpError(400, 'Escolha a função do agente');
    const provider = ['claude', 'grok', 'outro', 'agente'].includes(b.provider) ? b.provider : 'agente';
    const name = String(b.name || '').trim().slice(0, 80) || `Agente ${FUNC_LABEL[func]}`;
    const key = 'gd_' + crypto.randomBytes(32).toString('base64url');
    // cada agente (função) tem uma chave só: a nova substitui a anterior (que para de funcionar na hora)
    await pool.query('UPDATE agent_keys SET revoked_at=now(), revoked_by=$3 WHERE company_id=$1 AND func=$2 AND revoked_at IS NULL', [req.user.company_id, func, req.user.id]);
    await pool.query('INSERT INTO agent_keys (company_id, name, provider, func, key_prefix, key_hash, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7)',
      [req.user.company_id, name, provider, func, key.slice(0, 9) + '…' + key.slice(-4), hashKey(key), req.user.id]);
    res.json({ key }); // única vez em que a chave aparece
  }));
  app.get('/api/eval-requests', wrap(async (req, res) => {
    const u = req.user;
    await fecharPedidos(u.company_id);
    const rows = await Q(`SELECT e.*, b.name AS business_name, us.name AS requested_name FROM eval_requests e LEFT JOIN businesses b ON b.id=e.business_id
      LEFT JOIN users us ON us.id=e.requested_by WHERE e.company_id=$1 ORDER BY e.id DESC LIMIT 100`, [u.company_id]);
    const vis = rows.filter((r) => !u.scope || (r.business_id && u.scope.includes(r.business_id)));
    for (const e of vis) Object.assign(e, await progresso(e));
    const k = await one(`SELECT max(last_used_at) AS last FROM agent_keys WHERE company_id=$1 AND func IN ('avaliacao','todas') AND revoked_at IS NULL`, [u.company_id]);
    res.json({ pedidos: vis, agente_ultimo_contato: k?.last || null });
  }));
  // filtro do pedido: marketplaces, curvas (A+, A-, B+, B-, C+, C-, sem curva), status na plataforma e pular os avaliados há pouco.
  // Devolve os anúncios na ordem de faturamento (quem fatura mais é avaliado primeiro).
  const CURVAS_OK = ['A+', 'A-', 'B+', 'B-', 'C+', 'C-', 'S'];
  const STATUS_OK = ['ativo', 'pausado', 'em_revisao', 'inativo'];
  const normFiltro = (f = {}) => ({
    canais: [...new Set((f.canais || []).map((x) => parseInt(x, 10)).filter(Boolean))],
    curvas: (f.curvas || []).filter((c) => CURVAS_OK.includes(c)),
    status: (f.status?.length ? f.status : ['ativo', 'pausado']).filter((x) => STATUS_OK.includes(x)),
    pular_dias: Math.max(0, Math.min(365, parseInt(f.pular_dias ?? 15, 10) || 0)),
  });
  async function selecionar(u, bid, f) {
    const { curvaDosItens } = await import('./agents.js');
    const p = [u.company_id, bid, f.status];
    let sql = `SELECT a.id FROM ads a WHERE a.company_id=$1 AND a.business_id=$2 AND NOT a.archived
      AND coalesce(a.plat_status, '') NOT IN ('excluido','nao_encontrado') AND (a.plat_status IS NULL OR a.plat_status = ANY($3::text[]))`;
    if (f.canais.length) { p.push(f.canais); sql += ` AND a.channel_id = ANY($${p.length}::int[])`; }
    if (f.pular_dias) { p.push(f.pular_dias); sql += ` AND NOT EXISTS (SELECT 1 FROM ad_evaluations v WHERE v.ad_id=a.id AND v.undone_at IS NULL AND v.created_at > now() - ($${p.length} || ' days')::interval)`; }
    const ids = (await Q(sql, p)).map((r) => r.id);
    const fat = new Map((await Q(`SELECT ad_id, sum(gross+cancel)::float AS fat FROM sales_daily WHERE company_id=$1 AND business_id=$2 AND day > now()::date - 30 GROUP BY ad_id`, [u.company_id, bid])).map((r) => [r.ad_id, r.fat || 0]));
    const cv = f.curvas.length ? await curvaDosItens(u.company_id) : null;
    return ids.filter((id) => !cv || f.curvas.includes(cv.get(id) || 'S')).sort((x, y) => (fat.get(y) || 0) - (fat.get(x) || 0) || x - y);
  }
  app.post('/api/eval-requests/contar', adminOnly, wrap(async (req, res) => {
    const bid = parseInt(req.body?.business_id, 10) || null;
    if (!bid || !(await one('SELECT 1 FROM businesses WHERE id=$1 AND company_id=$2', [bid, req.user.company_id]))) throw new HttpError(400, 'Escolha um cliente no seletor lá em cima');
    const f = normFiltro(req.body?.filtro);
    const total = (await selecionar(req.user, bid, f)).length;
    // quantos o filtro pega antes de pular os avaliados há pouco (o resumo mostra: no filtro, pulados, vão para a fila)
    const no_filtro = f.pular_dias ? (await selecionar(req.user, bid, { ...f, pular_dias: 0 })).length : total;
    res.json({ total, no_filtro, pulados: no_filtro - total });
  }));
  // um pedido é sempre de UM cliente: anúncios de vários clientes viram um pedido por cliente
  app.post('/api/eval-requests', adminOnly, wrap(async (req, res) => {
    const u = req.user; const b = req.body || {};
    let bid = parseInt(b.business_id, 10) || null;
    if (bid && !(await one('SELECT 1 FROM businesses WHERE id=$1 AND company_id=$2', [bid, u.company_id]))) throw new HttpError(400, 'Cliente inválido');
    const filtro = b.filtro && bid && !b.ad_ids?.length ? normFiltro(b.filtro) : null;
    if (filtro) b.ad_ids = await selecionar(u, bid, filtro);
    if (filtro && !b.ad_ids.length) throw new HttpError(400, 'Nenhum anúncio com esse filtro');
    const ids = Array.isArray(b.ad_ids) ? [...new Set(b.ad_ids.map((x) => parseInt(x, 10)).filter(Boolean))].slice(0, 20000) : [];
    if (!bid && !ids.length) throw new HttpError(400, 'Escolha um cliente no seletor lá em cima');
    const grupos = {};
    if (ids.length) {
      const ordem = new Map(ids.map((id, n) => [id, n])); // mantém a ordem (no filtro: quem fatura mais primeiro)
      for (const r of (await Q(`SELECT id, business_id FROM ads WHERE company_id=$1 AND id = ANY($2::int[]) AND NOT archived ${bid ? 'AND business_id=$3' : ''}`, bid ? [u.company_id, ids, bid] : [u.company_id, ids])).sort((x, y) => ordem.get(x.id) - ordem.get(y.id)))
        (grupos[r.business_id] = grupos[r.business_id] || []).push(r.id);
    } else grupos[bid] = null;
    const criados = [];
    for (const [cli, adIds] of Object.entries(grupos)) {
      const e = { company_id: u.company_id, business_id: Number(cli), ad_ids: adIds, created_at: new Date() };
      const { total } = await progresso(e);
      if (!total) continue;
      const row = await one('INSERT INTO eval_requests (company_id, business_id, ad_ids, total, requested_by, filtro) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id', [u.company_id, e.business_id, adIds, total, u.id, filtro ? JSON.stringify(filtro) : null]);
      const nome = (await one('SELECT name FROM businesses WHERE id=$1', [e.business_id]))?.name;
      avisarAgente(u.company_id, 'avaliacao', { pedido: row.id, cliente_id: e.business_id, cliente: nome, anuncios: total, pedido_por: u.name }).catch(() => {});
      criados.push({ id: row.id, cliente: nome, total });
    }
    if (!criados.length) throw new HttpError(400, 'Nenhum anúncio para avaliar com essa escolha');
    broadcast(u.company_id, { type: 'gc' });
    res.json({ ok: true, id: criados[0].id, total: criados.reduce((a, c) => a + c.total, 0), pedidos: criados });
  }));
  app.post('/api/eval-requests/:id/cancel', adminOnly, wrap(async (req, res) => {
    await pool.query(`UPDATE eval_requests SET status='cancelado', cancelled_by=$3, finished_at=now() WHERE id=$1 AND company_id=$2 AND status IN ('pendente','em_andamento')`,
      [parseInt(req.params.id, 10) || 0, req.user.company_id, req.user.id]);
    broadcast(req.user.company_id, { type: 'gc' });
    res.json({ ok: true });
  }));
  // guias (.md) — todos da equipe leem; só administrador edita
  app.get('/api/agent-guides/:func', wrap(async (req, res) => {
    if (req.user.role === 'client') throw new HttpError(403, 'Sem permissão');
    if (!FUNCS[req.params.func] && req.params.func !== 'padrao') throw new HttpError(404, 'Agente inválido');
    res.json({ funcao: req.params.func, nome: req.params.func === 'padrao' ? 'Padrão de anúncio de alta performance' : FUNC_LABEL[req.params.func], ...(await guiaDoAgente(req.user.company_id, req.params.func)), tem_padrao: !!guiaPadrao(req.params.func) });
  }));
  app.put('/api/agent-guides/:func', adminOnly, wrap(async (req, res) => {
    const func = FUNCS[req.params.func] || req.params.func === 'padrao' ? req.params.func : null; if (!func) throw new HttpError(400, 'Agente inválido');
    if (req.body?.voltar_padrao) { await pool.query('DELETE FROM agent_guides WHERE company_id=$1 AND func=$2', [req.user.company_id, func]); return res.json({ ok: true }); }
    const c = String(req.body?.conteudo || '').trim(); if (!c) throw new HttpError(400, 'O guia está vazio');
    await pool.query(`INSERT INTO agent_guides (company_id, func, content, updated_by, updated_at) VALUES ($1,$2,$3,$4,now())
      ON CONFLICT (company_id, func) DO UPDATE SET content=EXCLUDED.content, updated_by=EXCLUDED.updated_by, updated_at=now()`, [req.user.company_id, func, c.slice(0, 200000), req.user.id]);
    res.json({ ok: true });
  }));
  app.get('/api/demand-suggestions', wrap(async (req, res) => {
    const u = req.user; const pairs = await channelPairs(u);
    const st = ['aguardando', 'aprovada', 'recusada'].includes(req.query.status) ? req.query.status : 'aguardando';
    const rows = await Q(`SELECT s.*, a.sku, a.ad_code, a.title, b.name AS business_name, c.name AS channel_name, c.color AS channel_color, us.name AS decided_name
      FROM demand_suggestions s JOIN ads a ON a.id=s.ad_id JOIN businesses b ON b.id=s.business_id LEFT JOIN channels c ON c.id=s.channel_id LEFT JOIN users us ON us.id=s.decided_by
      WHERE s.company_id=$1 AND s.status=$2 ORDER BY CASE s.prioridade WHEN 'alta' THEN 0 WHEN 'media' THEN 1 ELSE 2 END, s.id DESC LIMIT 1000`, [u.company_id, st]);
    res.json(rows.filter((r) => seesPair(pairs, u, r.business_id, r.channel_id)).map((r) => ({ ...r, destino_nome: DESTINO_NOME[r.destino] || r.destino })));
  }));
  app.post('/api/demand-suggestions/decide', wrap(async (req, res) => {
    const u = req.user; if (u.role === 'client') throw new HttpError(403, 'Sem permissão');
    const pairs = await channelPairs(u);
    const pedidos = [...new Set((req.body?.ids || []).map((x) => parseInt(x, 10)).filter(Boolean))].slice(0, 500);
    const ok = !!req.body?.ok; const motivo = req.body?.motivo ? String(req.body.motivo).slice(0, 500) : null;
    // fotos e clips são do SKU: os pedidos do mesmo produto (outras fotos do checklist, outros canais) são decididos juntos
    const irmaos = pedidos.length ? await Q(`SELECT DISTINCT d2.id FROM demand_suggestions d JOIN ads a ON a.id=d.ad_id
      JOIN ads a2 ON a2.business_id=a.business_id AND lower(trim(a2.sku))=lower(trim(a.sku)) AND coalesce(trim(a.sku),'') <> ''
      JOIN demand_suggestions d2 ON d2.ad_id=a2.id AND d2.destino=d.destino AND d2.status='aguardando'
      WHERE d.id = ANY($1::int[]) AND d.company_id=$2 AND d.destino IN ('foto','clip')`, [pedidos, u.company_id]) : [];
    const ids = [...new Set([...pedidos, ...irmaos.map((r) => r.id)])];
    let n = 0;
    for (const id of ids) {
      const sg = await one(`SELECT * FROM demand_suggestions WHERE id=$1 AND company_id=$2 AND status='aguardando'`, [id, u.company_id]);
      if (!sg || !seesPair(pairs, u, sg.business_id, sg.channel_id)) continue;
      const gid = ok ? await criarDemanda(sg, u.name) : null;
      await pool.query('UPDATE demand_suggestions SET status=$2, motivo=$3, decided_by=$4, decided_at=now(), gc_item_id=$5 WHERE id=$1', [id, ok ? 'aprovada' : 'recusada', motivo, u.id, gid]);
      n++;
    }
    broadcast(u.company_id, { type: 'gc' });
    res.json({ ok: true, decididas: n, juntos_do_sku: Math.max(0, n - pedidos.length) });
  }));
  app.get('/api/ad-evaluations', wrap(async (req, res) => {
    const u = req.user;
    // só a última vistoria de cada anúncio, com o checklist atual e tudo o que foi pedido nela
    const rows = await Q(`SELECT * FROM (SELECT DISTINCT ON (e.ad_id) e.id, e.ad_id, e.agent_name, e.changes, e.skipped, e.created_at, e.undone_at,
        a.sku, a.ad_code, a.title, a.link, a.checks, a.business_id, a.channel_id, a.account_id, m.name AS account_name, b.name AS business_name, c.name AS channel_name, c.color AS channel_color,
        (SELECT count(*) FROM ad_evaluations x WHERE x.ad_id=e.ad_id)::int AS vistorias,
        (SELECT coalesce(json_agg(json_build_object('id', d.id, 'item', d.item, 'o_que_melhorar', d.o_que_melhorar, 'prioridade', d.prioridade, 'destino', d.destino, 'status', d.status, 'motivo', d.motivo,
           'juntos', CASE WHEN d.destino IN ('foto','clip') AND d.status='aguardando' AND coalesce(trim(a.sku),'') <> '' THEN (SELECT count(*) FROM demand_suggestions d2 JOIN ads a2 ON a2.id=d2.ad_id
             WHERE a2.business_id=a.business_id AND lower(trim(a2.sku))=lower(trim(a.sku)) AND d2.destino=d.destino AND d2.status='aguardando')::int ELSE 1 END) ORDER BY d.id), '[]')
           FROM demand_suggestions d WHERE d.evaluation_id=e.id) AS pedidos
      FROM ad_evaluations e JOIN ads a ON a.id=e.ad_id AND NOT a.archived JOIN businesses b ON b.id=a.business_id JOIN channels c ON c.id=a.channel_id LEFT JOIN mkt_accounts m ON m.id=a.account_id
      WHERE e.company_id=$1 ORDER BY e.ad_id, e.id DESC) t ORDER BY created_at DESC LIMIT 400`, [u.company_id]);
    const pairs = await channelPairs(u);
    res.json(rows.filter((r) => seesPair(pairs, u, r.business_id, r.channel_id)).map((r) => ({ ...r, pedidos: r.pedidos.map((d) => ({ ...d, destino_nome: DESTINO_NOME[d.destino] || d.destino })) })));
  }));
  // desfazer uma avaliação: volta cada item ao que era, se ninguém mexeu nele depois
  app.post('/api/ad-evaluations/:id/undo', adminOnly, wrap(async (req, res) => {
    const e = await one('SELECT * FROM ad_evaluations WHERE id=$1 AND company_id=$2', [parseInt(req.params.id, 10) || 0, req.user.company_id]);
    if (!e || e.undone_at) throw new HttpError(404, 'Avaliação não encontrada ou já desfeita');
    const ad = await one('SELECT * FROM ads WHERE id=$1', [e.ad_id]);
    const checks = { ...(ad.checks || {}) };
    let n = 0;
    for (const c of e.changes || []) {
      const cur = checks[c.k];
      if ((cur?.s || null) !== (c.para || null) || (cur && !cur.agent)) continue;
      if (c.de) checks[c.k] = c.de; else delete checks[c.k];
      n++;
    }
    await pool.query('UPDATE ads SET checks=$2, updated_at=now() WHERE id=$1', [ad.id, JSON.stringify(checks)]);
    await pool.query('UPDATE ad_evaluations SET undone_at=now(), undone_by=$2 WHERE id=$1', [e.id, req.user.id]);
    broadcast(req.user.company_id, { type: 'ads' });
    res.json({ ok: true, desfeitos: n });
  }));
  // aviso (webhook) de cada agente
  app.get('/api/agent-webhooks', adminOnly, wrap(async (req, res) => {
    res.json(await Q('SELECT func, url, active, last_at, last_status, last_error, sent, (secret_enc IS NOT NULL) AS tem_chave, updated_at FROM agent_webhooks WHERE company_id=$1', [req.user.company_id]));
  }));
  app.put('/api/agent-webhooks/:func', adminOnly, wrap(async (req, res) => {
    const func = FUNCS[req.params.func] ? req.params.func : null; if (!func) throw new HttpError(400, 'Agente inválido');
    const b = req.body || {};
    if (b.remover) { await pool.query('DELETE FROM agent_webhooks WHERE company_id=$1 AND func=$2', [req.user.company_id, func]); return res.json({ ok: true }); }
    const url = String(b.url || '').trim();
    let u; try { u = new URL(url); } catch { throw new HttpError(400, 'Endereço inválido'); }
    if (u.protocol !== 'https:') throw new HttpError(400, 'O endereço precisa começar com https://');
    const cur = await one('SELECT secret_enc FROM agent_webhooks WHERE company_id=$1 AND func=$2', [req.user.company_id, func]);
    const secret = b.chave === undefined || b.chave === '' ? cur?.secret_enc || null : enc(String(b.chave).trim());
    await pool.query(`INSERT INTO agent_webhooks (company_id, func, url, secret_enc, active, updated_by, updated_at) VALUES ($1,$2,$3,$4,$5,$6,now())
      ON CONFLICT (company_id, func) DO UPDATE SET url=EXCLUDED.url, secret_enc=EXCLUDED.secret_enc, active=EXCLUDED.active, updated_by=EXCLUDED.updated_by, updated_at=now()`,
    [req.user.company_id, func, url.slice(0, 500), secret, b.active !== false, req.user.id]);
    res.json({ ok: true });
  }));
  app.post('/api/agent-webhooks/:func/test', adminOnly, wrap(async (req, res) => {
    res.json(await avisarAgente(req.user.company_id, req.params.func, { teste: true, mensagem: 'Teste do Gestão de Demandas — nada para fazer' }));
  }));
  app.delete('/api/agent-keys/:id', adminOnly, wrap(async (req, res) => {
    await pool.query('UPDATE agent_keys SET revoked_at=now(), revoked_by=$3 WHERE id=$1 AND company_id=$2 AND revoked_at IS NULL', [parseInt(req.params.id, 10) || 0, req.user.company_id, req.user.id]);
    res.json({ ok: true });
  }));
}
