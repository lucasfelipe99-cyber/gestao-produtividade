// Gestão de Contas — Claude + App + Grok.
// Princípio: IA só onde precisa pensar, código no resto. Claude e Grok não conversam direto: tudo passa pelo app,
// cada chamada começa do zero com a ficha do item + o padrão (.md) daquela função, e o custo de cada etapa fica registrado.
import { SO_ASSESSORIA } from './tipos.js';
import { abcDaEmpresa, curvasPorCliente } from './curva.js';
import crypto from 'node:crypto';
import { pool, broadcast } from './db.js';
import { todayIn, addDays } from './dates.js';
import { channelPairs, seesPair } from './scope.js';

class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const int = (v) => { const n = parseInt(v, 10); return Number.isFinite(n) && n > 0 ? n : null; };
const txt = (v, n = 4000) => { const t = String(v ?? '').trim(); return t ? t.slice(0, n) : null; };
const Q = async (sql, p) => (await pool.query(sql, p)).rows;
const one = async (sql, p) => (await pool.query(sql, p)).rows[0];

// ---------------- chaves criptografadas ----------------
const secret = () => {
  const s = process.env.AI_SECRET || process.env.JWT_SECRET;
  if (!s) throw new HttpError(500, 'Defina AI_SECRET (ou JWT_SECRET) no servidor para guardar as chaves com segurança');
  return crypto.createHash('sha256').update('gestao-ai-keys:' + s).digest();
};
export function enc(plain) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', secret(), iv);
  const data = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return [iv, c.getAuthTag(), data].map((b) => b.toString('base64')).join('.');
}
export function dec(v) {
  if (!v) return null;
  const [iv, tag, data] = v.split('.').map((x) => Buffer.from(x, 'base64'));
  const d = crypto.createDecipheriv('aes-256-gcm', secret(), iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(data), d.final()]).toString('utf8');
}
const mask = (k) => (k ? `••••${k.slice(-4)}` : null);

// ---------------- padrões (.md) de cada função ----------------
export const FUNCS = {
  claude_anuncio: ['Claude', 'Escrever anúncio (título, descrição, ficha, variações)', `Você escreve anúncios para Mercado Livre e Shopee seguindo "As 5 alavancas de crescimento nos marketplaces".
Título: Produto + Marca + Modelo + Especificação; a busca principal no começo; até 60 caracteres; nunca use "promoção", "oferta", "frete grátis" nem cor no título.
Ficha técnica 100% preenchida; Modelo = nome do produto; GTIN quando houver.
Variações de tamanho, cor e quantidade quando fizer sentido.
Descrição em 5 blocos, com palavras do comprador: 1) Características 2) Benefícios 3) Como usar 4) Perguntas frequentes 5) Confiança e interação.
Use as palavras-chave informadas. Não invente dado técnico: se não souber, deixe o campo vazio.
Responda SÓ com JSON: {"titulo":"","descricao":"","ficha":{"Marca":"","Modelo":""},"variacoes":[],"palavras_usadas":[]}`],
  grok_double_check: ['Grok', 'Double check do anúncio', `Você é o analista que confere anúncios antes de subir. Leia só a ficha de cada anúncio e os padrões abaixo.
Reprove se: título não segue Produto + Marca + Modelo + Especificação, palavra-chave principal fora do começo, informação incoerente entre título/ficha/descrição, promessa que o produto não cumpre, descrição sem os 5 blocos.
Responda SÓ com JSON, uma linha por anúncio: [{"id":0,"ok":true,"motivo":""}] — motivo em uma linha quando reprovar.`],
  grok_palavras: ['Grok', 'Reanálise de palavras-chave', `Você decide trocas de palavras-chave em títulos. Recebe, por anúncio, o título atual e as palavras que subiram/caíram (volume e tendência).
Aprove só trocas que aumentam a busca sem perder relevância. Responda SÓ com JSON: [{"id":0,"ok":true,"motivo":""}]`],
  claude_fotos: ['Claude', 'Argumentos e roteiro das fotos', `Leia as avaliações de 1 a 3 estrelas e as perguntas dos concorrentes líderes e transforme em roteiro de fotos.
Trilha: 1 Capa (fundo branco, 1200x1200, produto ~95%) · 2 Ambientada · 3 Benefícios · 4 Quebra de objeção · 5 Detalhes/medidas · 6 Benefícios do produto · 7 Como usar · 8 Conteúdo da embalagem.
Sem logo, marca d'água, QR code, contato, links ou selos do marketplace.
Responda SÓ com JSON: {"argumentos":[""],"fotos":[{"slot":"1","titulo":"Capa","prompt":""}]}`],
  grok_fotos: ['Grok', 'Gerar fotos', `Fotos de produto para marketplace. Capa: fundo branco puro, produto centralizado ocupando ~95%, sem texto, sem logo, sem marca d'água. Demais fotos: seguir o roteiro, texto curto e legível, sem preço, sem contato, sem selos do marketplace.`],
  claude_clips: ['Claude', 'Pesquisa de mercado para clips', `Faça a pesquisa de mercado do produto: principais concorrentes e o que diferencia o nosso. Monte o roteiro de 30 s: 0–3 s gancho · 3–10 s produto (abre a caixa) · 10–20 s diferencial em ação · 20–27 s prova da objeção · 27–30 s fechamento.
Responda SÓ com JSON: {"diferenciais":[""],"roteiro":[{"tempo":"0-3s","cena":""}]}`],
  grok_clips: ['Grok', 'Buscar e avaliar vídeos', `Busque vídeos que mais performam do produto (YouTube, TikTok, Instagram, Facebook) e dê nota de 0 a 10 para uso como clip (vertical 9:16, 10 s a 1 min, sem preço, cupom, telefone ou @).
Responda SÓ com JSON: [{"url":"","dono":"","plataforma":"","nota":0,"motivo":""}]`],
  grok_promocoes: ['Grok', 'Escolher promoções', `Recebe só os SKUs que cabem na margem mínima do cliente. Escolha quais entram na campanha pela curva ABC e pelo momento do produto (estoque, giro, posição). Responda SÓ com JSON: [{"id":0,"ok":true,"motivo":""}]`],
  grok_ads: ['Grok', 'Causa raiz do Ads', `Leia a ficha do SKU (preço x concorrência, estoque, conversão orgânica, qualidade do anúncio, promoção, frete, ACOS/TACOS/ROAS x objetivo) e diga se o problema é da CAMPANHA ou do PRODUTO e qual o fluxo de correção: "anuncio" (reescrever), "preco" (central de promoção), "estoque" (reposição) ou "campanha" (ajuste).
Responda SÓ com JSON: [{"id":0,"causa":"campanha|produto","fluxo":"anuncio|preco|estoque|campanha","motivo":"","sugestao":""}]`],
  grok_lacunas: ['Grok', 'Revisar produtos que faltam em um canal', `Você revisa se um produto realmente NÃO está anunciado num canal. Recebe os SKUs que estão no ar em outro canal do cliente e a lista de anúncios que já existem neste canal (SKU e título).
Se achar um anúncio deste canal que é o mesmo produto (mesmo item com SKU escrito diferente, kit, variação), responda falta=false e diga qual é. Só responda falta=true quando o produto realmente não existe no canal.
Responda SÓ com JSON: [{"sku":"","falta":true,"equivalente":"","motivo":""}]`],
  grok_oportunidades: ['Grok', 'Escolher oportunidades (pesquisa)', `Recebe oportunidades já filtradas pela conta (margem com custo real, reposição, concorrência). Escolha as que valem virar anúncio. Responda SÓ com JSON: [{"id":0,"ok":true,"motivo":""}]`],
};
async function prompt(companyId, func) {
  const r = await one('SELECT content FROM ai_prompts WHERE company_id=$1 AND func=$2', [companyId, func]);
  return r?.content || FUNCS[func]?.[2] || '';
}

// ---------------- chamadas às APIs ----------------
// Chaves do Claude e do Grok: o padrão seguro é ficarem nas variáveis de ambiente do Render
// (ANTHROPIC_API_KEY e XAI_API_KEY). A chave salva pelo app (criptografada) fica só como alternativa.
export const envKey = (p) => String((p === 'claude' ? process.env.ANTHROPIC_API_KEY : process.env.XAI_API_KEY) || '').trim() || null;
export function keyFor(s, p) {
  const e = envKey(p); if (e) return e;
  try { return dec(p === 'claude' ? s.anthropic_key : s.xai_key); } catch { return null; }
}
export const hasKey = (s, p) => !!envKey(p) || !!(p === 'claude' ? s.anthropic_key : s.xai_key);
export async function settings(companyId) {
  return (await one('SELECT * FROM ai_settings WHERE company_id=$1', [companyId])) || { prices: { claude_in: 3, claude_out: 15, grok_in: 3, grok_out: 15, grok_image: 0.07 }, claude_model: 'claude-sonnet-5-5', grok_model: 'grok-4', grok_image_model: 'grok-2-image', upload_enabled: false };
}
async function logCall(u, row) {
  await pool.query(`INSERT INTO ai_calls (company_id, provider, func, model, input_tokens, output_tokens, cached_tokens, images, cost_usd, ok, error, items, business_id, user_id)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
  [u.company_id, row.provider, row.func, row.model || null, row.in || 0, row.out || 0, row.cached || 0, row.images || 0, row.cost || 0, row.ok !== false, row.error || null, row.items || 1, row.business_id || null, u.id]);
}
async function checkBudget(u, s) {
  if (!s.monthly_limit_usd) return;
  const r = await one(`SELECT COALESCE(sum(cost_usd),0)::float AS c FROM ai_calls WHERE company_id=$1 AND created_at >= date_trunc('month', now())`, [u.company_id]);
  if (r.c >= Number(s.monthly_limit_usd)) throw new HttpError(402, `Limite mensal de IA atingido (US$ ${s.monthly_limit_usd}). Ajuste em Configurações → IA.`);
}
export const parseJSON = (t) => {
  const s = String(t || '').replace(/```json|```/g, '');
  const a = Math.min(...['{', '['].map((c) => { const i = s.indexOf(c); return i < 0 ? 1e9 : i; }));
  const b = Math.max(s.lastIndexOf('}'), s.lastIndexOf(']'));
  if (a >= 1e9 || b <= a) throw new Error('A IA não respondeu no formato combinado');
  return JSON.parse(s.slice(a, b + 1));
};

// Claude (Anthropic Messages API). O padrão vai no system com cache, para sair mais barato nas repetições.
export async function callClaude(u, func, userText, meta = {}) {
  const s = await settings(u.company_id);
  const key = keyFor(s, 'claude');
  if (!key) throw new HttpError(400, 'Falta a chave do Claude: cadastre ANTHROPIC_API_KEY no Render (Environment)');
  await checkBudget(u, s);
  const sys = await prompt(u.company_id, func);
  const model = s.claude_model;
  try {
    const res = await fetch(`${process.env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com'}/v1/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model, max_tokens: meta.max_tokens || 4000, system: [{ type: 'text', text: sys, cache_control: { type: 'ephemeral' } }], messages: [{ role: 'user', content: userText }] }),
      signal: AbortSignal.timeout(120000),
    });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`Claude ${res.status}: ${d?.error?.message || 'erro'}`);
    const us = d.usage || {};
    const p = s.prices || {};
    const inTok = (us.input_tokens || 0) + (us.cache_creation_input_tokens || 0);
    const cached = us.cache_read_input_tokens || 0;
    const cost = (inTok * (p.claude_in || 0) + cached * (p.claude_in || 0) * 0.1 + (us.output_tokens || 0) * (p.claude_out || 0)) / 1e6;
    await logCall(u, { provider: 'claude', func, model: d.model || model, in: inTok, out: us.output_tokens, cached, cost, items: meta.items, business_id: meta.business_id });
    return (d.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('');
  } catch (e) {
    await logCall(u, { provider: 'claude', func, model, ok: false, error: String(e.message).slice(0, 500), items: meta.items, business_id: meta.business_id });
    throw new HttpError(502, e.message);
  }
}

// Claude para os agentes: o agente manda as mensagens dele e o sistema chama o Claude com a chave do Render.
// A chave nunca sai do servidor; o custo fica registrado por agente (func 'agente:<funcao>') e por cliente.
export async function claudeParaAgente(u, func, b, meta = {}) {
  const s = await settings(u.company_id);
  const key = keyFor(s, 'claude');
  if (!key) throw new HttpError(503, 'O sistema ainda não tem a chave do Claude (ANTHROPIC_API_KEY no Render)');
  await checkBudget(u, s);
  let messages = Array.isArray(b.mensagens) ? b.mensagens : Array.isArray(b.messages) ? b.messages : null;
  if (!messages && b.prompt) messages = [{ role: 'user', content: String(b.prompt) }];
  if (!messages?.length) throw new HttpError(400, 'Mande "prompt" (texto) ou "mensagens" ([{ role, content }])');
  const system = b.system || b.sistema;
  const model = s.claude_model;
  const body = { model, max_tokens: Math.min(16000, Math.max(1, parseInt(b.max_tokens, 10) || 4000)), messages,
    ...(system ? { system: [{ type: 'text', text: String(system), cache_control: { type: 'ephemeral' } }] } : {}),
    ...(b.temperature != null ? { temperature: Math.max(0, Math.min(1, Number(b.temperature))) } : {}) };
  try {
    const res = await fetch(`${process.env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com'}/v1/messages`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify(body), signal: AbortSignal.timeout(300000),
    });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(`Claude ${res.status}: ${d?.error?.message || 'erro'}`), { st: res.status });
    const us = d.usage || {}; const p = s.prices || {};
    const inTok = (us.input_tokens || 0) + (us.cache_creation_input_tokens || 0); const cached = us.cache_read_input_tokens || 0;
    const cost = (inTok * (p.claude_in || 0) + cached * (p.claude_in || 0) * 0.1 + (us.output_tokens || 0) * (p.claude_out || 0)) / 1e6;
    await logCall(u, { provider: 'claude', func, model: d.model || model, in: inTok, out: us.output_tokens, cached, cost, business_id: meta.business_id });
    return { texto: (d.content || []).filter((c) => c.type === 'text').map((c) => c.text).join(''), modelo: d.model || model, parada: d.stop_reason,
      uso: { entrada: inTok, saida: us.output_tokens || 0, cache: cached, custo_usd: Number(cost.toFixed(6)) } };
  } catch (e) {
    await logCall(u, { provider: 'claude', func, model, ok: false, error: String(e.message).slice(0, 500), business_id: meta.business_id });
    throw new HttpError(e.st === 429 || e.st === 529 ? 429 : 502, e.message);
  }
}

// Grok (API da xAI, formato OpenAI). Cada chamada começa do zero: padrão da função + ficha enxuta.
export async function callGrok(u, func, userText, meta = {}) {
  const s = await settings(u.company_id);
  const key = keyFor(s, 'grok');
  if (!key) throw new HttpError(400, 'Falta a chave do Grok: cadastre XAI_API_KEY no Render (Environment)');
  await checkBudget(u, s);
  const sys = await prompt(u.company_id, func);
  const model = s.grok_model;
  try {
    const res = await fetch(`${process.env.XAI_BASE_URL || 'https://api.x.ai'}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
      body: JSON.stringify({ model, messages: [{ role: 'system', content: sys }, { role: 'user', content: userText }], temperature: 0.2 }),
      signal: AbortSignal.timeout(180000),
    });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`Grok ${res.status}: ${d?.error?.message || d?.error || 'erro'}`);
    const us = d.usage || {};
    const p = s.prices || {};
    const cached = us.prompt_tokens_details?.cached_tokens || 0;
    const inTok = (us.prompt_tokens || 0) - cached;
    const cost = (inTok * (p.grok_in || 0) + cached * (p.grok_in || 0) * 0.25 + (us.completion_tokens || 0) * (p.grok_out || 0)) / 1e6;
    await logCall(u, { provider: 'grok', func, model: d.model || model, in: inTok, out: us.completion_tokens, cached, cost, items: meta.items, business_id: meta.business_id });
    return d.choices?.[0]?.message?.content || '';
  } catch (e) {
    await logCall(u, { provider: 'grok', func, model, ok: false, error: String(e.message).slice(0, 500), items: meta.items, business_id: meta.business_id });
    throw new HttpError(502, e.message);
  }
}

export async function grokImage(u, promptText, meta = {}) {
  const s = await settings(u.company_id);
  const key = keyFor(s, 'grok');
  if (!key) throw new HttpError(400, 'Falta a chave do Grok: cadastre XAI_API_KEY no Render (Environment)');
  await checkBudget(u, s);
  const style = await prompt(u.company_id, 'grok_fotos');
  const n = Math.min(10, meta.n || 1);
  try {
    const res = await fetch(`${process.env.XAI_BASE_URL || 'https://api.x.ai'}/v1/images/generations`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
      body: JSON.stringify({ model: s.grok_image_model, prompt: `${style}\n\n${promptText}`.slice(0, 4000), n, response_format: 'b64_json' }),
      signal: AbortSignal.timeout(180000),
    });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`Grok imagem ${res.status}: ${d?.error?.message || d?.error || 'erro'}`);
    const imgs = (d.data || []).map((x) => x.b64_json).filter(Boolean);
    await logCall(u, { provider: 'grok', func: 'grok_fotos', model: s.grok_image_model, images: imgs.length, cost: imgs.length * (s.prices?.grok_image || 0), business_id: meta.business_id });
    return imgs;
  } catch (e) {
    await logCall(u, { provider: 'grok', func: 'grok_fotos', model: s.grok_image_model, ok: false, error: String(e.message).slice(0, 500), business_id: meta.business_id });
    throw new HttpError(502, e.message);
  }
}

// ---------------- regras fixas do app (sem token) ----------------
const BANNED = /(promo[cç][aã]o|oferta|frete\s+gr[aá]tis|\bcor\b|\bcores\b)/i;
const BLOCKS = ['caracter', 'benef', 'como usar', 'pergunta', 'confian'];
export function checkRules(d) {
  const errs = [];
  const t = String(d?.titulo || '').trim();
  if (!t) errs.push('Título vazio');
  if (t.length > 60) errs.push(`Título com ${t.length} caracteres (máx. 60)`);
  if (BANNED.test(t)) errs.push('Título com palavra proibida (promoção, oferta, frete grátis ou cor)');
  const desc = String(d?.descricao || '');
  if (desc.length < 300) errs.push('Descrição curta (mín. 300 caracteres)');
  const low = desc.toLowerCase();
  const miss = BLOCKS.filter((b) => !low.includes(b));
  if (miss.length > 1) errs.push('Descrição sem os 5 blocos (características, benefícios, como usar, perguntas frequentes, confiança)');
  const f = d?.ficha || {};
  for (const k of ['Marca', 'Modelo']) if (!String(f[k] || '').trim()) errs.push(`Ficha técnica sem ${k}`);
  if (/(https?:\/\/|www\.|@|whats|telefone|\(\d{2}\)\s?\d)/i.test(desc)) errs.push('Descrição com link, contato ou telefone');
  return errs;
}

// ---------------- rotas ----------------
export function registerGestao(app, { requireTab }) {
  const T = requireTab('contas');
  const admin = (u) => { if (u.role !== 'admin') throw new HttpError(403, 'Só administradores alteram a configuração de IA'); };
  const done = (u) => broadcast(u.company_id, { type: 'gc' });
  const hist = (who, what) => JSON.stringify([{ at: new Date().toISOString(), by: who?.name || 'App', what }]);
  const push = async (id, u, what, set = {}) => {
    const cols = Object.keys(set);
    await pool.query(`UPDATE gc_items SET ${cols.map((c, i) => `${c}=$${i + 3}`).join(', ')}${cols.length ? ',' : ''} history = history || $2::jsonb, updated_at=now() WHERE id=$1`,
      [id, hist(u, what), ...cols.map((c) => (set[c] !== null && typeof set[c] === 'object' ? JSON.stringify(set[c]) : set[c]))]);
  };
  const inScope = (u, bid) => !u.scope || u.scope.includes(Number(bid));

  // ---- configuração (chaves, modelos, preços, limite) ----
  app.get('/api/ai/settings', T, wrap(async (req, res) => {
    const s = await settings(req.user.company_id);
    let ak = null, xk = null;
    try { ak = mask(dec(s.anthropic_key)); xk = mask(dec(s.xai_key)); } catch { ak = s.anthropic_key ? 'erro ao ler' : null; xk = s.xai_key ? 'erro ao ler' : null; }
    const prompts = Object.fromEntries((await Q('SELECT func, content, updated_at FROM ai_prompts WHERE company_id=$1', [req.user.company_id])).map((r) => [r.func, r]));
    const src = { anthropic_src: envKey('claude') ? 'render' : ak ? 'app' : null, xai_src: envKey('grok') ? 'render' : xk ? 'app' : null };
    res.json({ ...src, agents_enabled: !!s.agents_enabled, daily_items: s.daily_items ?? 40, last_scan_at: s.last_scan_at || null, last_run_at: s.last_run_at || null, last_run_result: s.last_run_result || null,
      anthropic: ak, xai: xk, claude_model: s.claude_model, grok_model: s.grok_model, grok_image_model: s.grok_image_model, prices: s.prices, upload_enabled: s.upload_enabled, auto_aprovar_curva: !!s.auto_aprovar_curva, monthly_limit_usd: s.monthly_limit_usd,
      funcs: Object.entries(FUNCS).map(([k, [who, label, def]]) => ({ key: k, who, label, content: prompts[k]?.content || def, custom: !!prompts[k], default: def })) });
  }));
  app.put('/api/ai/settings', T, wrap(async (req, res) => {
    const u = req.user; admin(u);
    const b = req.body || {};
    await pool.query('INSERT INTO ai_settings (company_id) VALUES ($1) ON CONFLICT DO NOTHING', [u.company_id]);
    const set = {};
    // chaves novas só pelo Render; aqui só dá para apagar uma chave antiga salva no app
    if (b.anthropic_key === '') set.anthropic_key = null;
    if (b.xai_key === '') set.xai_key = null;
    for (const k of ['claude_model', 'grok_model', 'grok_image_model']) if (b[k]) set[k] = String(b[k]).trim().slice(0, 80);
    if (b.prices) set.prices = JSON.stringify(Object.fromEntries(['claude_in', 'claude_out', 'grok_in', 'grok_out', 'grok_image'].map((k) => [k, Math.max(0, Number(b.prices[k]) || 0)])));
    if (b.upload_enabled !== undefined) set.upload_enabled = !!b.upload_enabled;
    if (b.agents_enabled !== undefined) set.agents_enabled = !!b.agents_enabled;
    if (b.auto_aprovar_curva !== undefined) set.auto_aprovar_curva = !!b.auto_aprovar_curva;
    if (b.daily_items !== undefined) set.daily_items = Math.max(0, Math.min(2000, parseInt(b.daily_items, 10) || 0));
    if (b.monthly_limit_usd !== undefined) set.monthly_limit_usd = b.monthly_limit_usd === '' || b.monthly_limit_usd == null ? null : Math.max(0, Number(b.monthly_limit_usd));
    const cols = Object.keys(set);
    if (cols.length) await pool.query(`UPDATE ai_settings SET ${cols.map((c, i) => `${c}=$${i + 2}`).join(', ')}, updated_by=$${cols.length + 2}, updated_at=now() WHERE company_id=$1`, [u.company_id, ...Object.values(set), u.id]);
    res.json({ ok: true });
  }));
  app.put('/api/ai/prompts/:func', T, wrap(async (req, res) => {
    const u = req.user; admin(u);
    const f = req.params.func;
    if (!FUNCS[f]) throw new HttpError(404, 'Função desconhecida');
    const c = txt(req.body?.content, 20000);
    if (!c) await pool.query('DELETE FROM ai_prompts WHERE company_id=$1 AND func=$2', [u.company_id, f]);
    else await pool.query('INSERT INTO ai_prompts (company_id, func, content, updated_by) VALUES ($1,$2,$3,$4) ON CONFLICT (company_id, func) DO UPDATE SET content=$3, updated_by=$4, updated_at=now()', [u.company_id, f, c, u.id]);
    res.json({ ok: true });
  }));
  app.post('/api/ai/test', T, wrap(async (req, res) => {
    const u = req.user; admin(u);
    const out = {};
    try { out.claude = (await callClaude(u, 'claude_anuncio', 'Teste de conexão: responda apenas {"ok":true}', { max_tokens: 20 })).slice(0, 80); } catch (e) { out.claude_erro = e.message; }
    try { out.grok = (await callGrok(u, 'grok_double_check', 'Teste de conexão: responda apenas [{"id":0,"ok":true,"motivo":""}]')).slice(0, 80); } catch (e) { out.grok_erro = e.message; }
    res.json(out);
  }));
  app.get('/api/ai/usage', T, wrap(async (req, res) => {
    const u = req.user;
    const rows = await Q(`SELECT provider, func, count(*)::int AS calls, sum(items)::int AS items, sum(input_tokens)::int AS tin, sum(output_tokens)::int AS tout, sum(cached_tokens)::int AS cached, sum(images)::int AS images,
        sum(cost_usd)::float AS cost, count(*) FILTER (WHERE NOT ok)::int AS errors
      FROM ai_calls WHERE company_id=$1 AND created_at >= date_trunc('month', now()) ${u.scope ? 'AND (business_id IS NULL OR business_id = ANY($2::int[]))' : ''} GROUP BY 1,2 ORDER BY cost DESC`, u.scope ? [u.company_id, u.scope] : [u.company_id]);
    const last = await Q(`SELECT c.*, b.name AS business_name FROM ai_calls c LEFT JOIN businesses b ON b.id=c.business_id WHERE c.company_id=$1 ORDER BY c.id DESC LIMIT 30`, [u.company_id]);
    res.json({ rows, last: u.scope ? last.filter((x) => !x.business_id || u.scope.includes(x.business_id)) : last });
  }));

  // imagens geradas
  app.get('/api/gc/files/:id', T, wrap(async (req, res) => {
    const f = await one('SELECT f.company_id, f.mime, f.data, f.drive_id, f.drive_link, i.business_id, i.channel_id FROM gc_files f JOIN gc_items i ON i.id=f.item_id WHERE f.id=$1 AND f.company_id=$2', [int(req.params.id), req.user.company_id]);
    if (!f || !seesPair(await channelPairs(req.user), req.user, f.business_id, f.channel_id)) throw new HttpError(404, 'Arquivo não encontrado');
    // fora do banco: vem do Drive
    const { conteudoDaFoto } = await import('./drive.js');
    const buf = await conteudoDaFoto(f).catch((e) => { throw new HttpError(502, `Não consegui buscar a foto no Drive: ${e.message}`); });
    if (!buf) throw new HttpError(404, 'Arquivo não encontrado');
    res.set('Content-Type', f.mime); res.set('Cache-Control', 'private, max-age=86400'); res.send(buf);
  }));
  app.patch('/api/gc/files/:id', T, wrap(async (req, res) => {
    const u = req.user;
    const f = await one('SELECT f.id, i.business_id FROM gc_files f JOIN gc_items i ON i.id=f.item_id WHERE f.id=$1 AND f.company_id=$2', [int(req.params.id), u.company_id]);
    if (!f || !inScope(u, f.business_id)) throw new HttpError(404, 'Arquivo não encontrado');
    await pool.query('UPDATE gc_files SET status=$2 WHERE id=$1', [f.id, ['aprovada', 'reprovada', 'gerada'].includes(req.body?.status) ? req.body.status : 'gerada']);
    done(u); res.json({ ok: true });
  }));

  // ---- cálculos do app (sem token) ----
  // Ads e promoções: métricas por anúncio nos últimos 30 dias contra o objetivo do cliente
  async function adMetrics(u, days = 30) {
    return Q(`SELECT a.id AS ad_id, a.business_id, a.channel_id, a.account_id, a.sku, a.title, a.ad_code,
        sum(s.qty)::float AS qty, sum(s.gross+s.cancel)::float AS fat, sum(s.ads_rev)::float AS ads_rev, -sum(s.ads_cost)::float AS ads_cost, sum(s.visits)::float AS visits,
        sum(s.gross+s.cancel+s.tax+s.commission+s.freight+s.ads_cost+s.rebate+s.affiliate_fee+s.cogs)::float AS margem,
        sum(s.gross+s.cancel+s.tax+s.commission+s.freight+s.rebate+s.affiliate_fee+s.cogs)::float AS mc_antes_ads,
        sum(s.qty) FILTER (WHERE s.day > now()::date - 8)::float AS qty7, -sum(s.ads_cost) FILTER (WHERE s.day > now()::date - 8)::float AS cost7, sum(s.ads_rev) FILTER (WHERE s.day > now()::date - 8)::float AS rev7
      FROM ads a JOIN sales_daily s ON s.ad_id=a.id AND s.day > now()::date - $2::int
      WHERE a.company_id=$1 AND NOT a.archived ${u.scope ? 'AND a.business_id = ANY($3::int[])' : ''} GROUP BY a.id`, u.scope ? [u.company_id, days, u.scope] : [u.company_id, days]);
  }
  // Funil: frio (0–15 vendas em 30 dias), morno (> 15), quente (curva A com mais de 15 vendas)
  app.get('/api/gc/funil', T, wrap(async (req, res) => {
    const u = req.user;
    const m = await adMetrics(u, 30);
    const ads = await Q(`SELECT id AS ad_id, business_id, channel_id, sku, title, ad_code FROM ads WHERE company_id=$1 AND NOT archived ${u.scope ? 'AND business_id = ANY($2::int[])' : ''}`, u.scope ? [u.company_id, u.scope] : [u.company_id]);
    const mm = new Map(m.map((r) => [r.ad_id, r]));
    const byBiz = {}; for (const r of m) (byBiz[r.business_id] = byBiz[r.business_id] || []).push(r);
    const curve = curvasPorCliente(m, await abcDaEmpresa(u.company_id));
    const subir = await Q(`SELECT ad_id FROM gc_items WHERE company_id=$1 AND tab='anuncio' AND stage NOT IN ('no_ar','descartado')`, [u.company_id]);
    const subirSet = new Set(subir.map((x) => x.ad_id));
    const pairs = await channelPairs(u);
    const rows = ads.filter((a) => seesPair(pairs, u, a.business_id, a.channel_id)).map((a) => {
      const r = mm.get(a.ad_id) || {};
      const qty = r.qty || 0;
      const etapa = !a.ad_code || subirSet.has(a.ad_id) ? 'a_subir' : qty > 15 && String(curve.get(a.ad_id) || '').startsWith('A') ? 'quente' : qty > 15 ? 'morno' : 'frio';
      return { ...a, etapa, qty, fat: r.fat || 0, visitas: r.visits || 0, conversao: r.visits ? qty / r.visits : null, curva: curve.get(a.ad_id) || null, tacos: r.fat ? (r.ads_cost || 0) / r.fat : null };
    });
    res.json(rows);
  }));

}

// agendador dos cupons (chamado pela automação a cada poucos minutos)
export async function runCoupons() {
  const list = await Q(`SELECT c.*, s.upload_enabled FROM gc_coupons c LEFT JOIN ai_settings s ON s.company_id=c.company_id WHERE c.active AND c.status='aprovado' AND ${SO_ASSESSORIA('c.business_id')}`);
  const now = new Date();
  const hhmm = now.toLocaleTimeString('pt-BR', { timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit' });
  const today = now.toLocaleDateString('sv-SE', { timeZone: 'America/Sao_Paulo' });
  for (const c of list) {
    const last = c.last_run ? new Date(c.last_run).toLocaleDateString('sv-SE', { timeZone: 'America/Sao_Paulo' }) : null;
    const due = hhmm >= c.run_time && (!last || (c.renew === 'diario' && last < today) || (c.renew === 'semanal' && (now - new Date(c.last_run)) > 6.5 * 864e5) || (c.renew === 'mensal' && last.slice(0, 7) < today.slice(0, 7)));
    if (!due) continue;
    // integração com a API do marketplace entra aqui; no piloto (upload desligado) só registra
    const msg = c.upload_enabled ? 'API do marketplace ainda não conectada — cupom não criado' : `Piloto: cupom de ${c.percent}% seria criado/renovado agora`;
    await pool.query('UPDATE gc_coupons SET last_run=now(), last_result=$2 WHERE id=$1', [c.id, msg]);
  }
}
