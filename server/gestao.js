// Gestão de Contas — Claude + App + Grok.
// Princípio: IA só onde precisa pensar, código no resto. Claude e Grok não conversam direto: tudo passa pelo app,
// cada chamada começa do zero com a ficha do item + o padrão (.md) daquela função, e o custo de cada etapa fica registrado.
import crypto from 'node:crypto';
import { pool, broadcast } from './db.js';
import { todayIn, addDays } from './dates.js';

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
function enc(plain) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', secret(), iv);
  const data = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return [iv, c.getAuthTag(), data].map((b) => b.toString('base64')).join('.');
}
function dec(v) {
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
  grok_oportunidades: ['Grok', 'Escolher oportunidades (pesquisa)', `Recebe oportunidades já filtradas pela conta (margem com custo real, reposição, concorrência). Escolha as que valem virar anúncio. Responda SÓ com JSON: [{"id":0,"ok":true,"motivo":""}]`],
};
async function prompt(companyId, func) {
  const r = await one('SELECT content FROM ai_prompts WHERE company_id=$1 AND func=$2', [companyId, func]);
  return r?.content || FUNCS[func]?.[2] || '';
}

// ---------------- chamadas às APIs ----------------
async function settings(companyId) {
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
const parseJSON = (t) => {
  const s = String(t || '').replace(/```json|```/g, '');
  const a = Math.min(...['{', '['].map((c) => { const i = s.indexOf(c); return i < 0 ? 1e9 : i; }));
  const b = Math.max(s.lastIndexOf('}'), s.lastIndexOf(']'));
  if (a >= 1e9 || b <= a) throw new Error('A IA não respondeu no formato combinado');
  return JSON.parse(s.slice(a, b + 1));
};

// Claude (Anthropic Messages API). O padrão vai no system com cache, para sair mais barato nas repetições.
export async function callClaude(u, func, userText, meta = {}) {
  const s = await settings(u.company_id);
  const key = dec(s.anthropic_key);
  if (!key) throw new HttpError(400, 'Cadastre a chave da API do Claude em Configurações → IA');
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

// Grok (API da xAI, formato OpenAI). Cada chamada começa do zero: padrão da função + ficha enxuta.
export async function callGrok(u, func, userText, meta = {}) {
  const s = await settings(u.company_id);
  const key = dec(s.xai_key);
  if (!key) throw new HttpError(400, 'Cadastre a chave da API do Grok (xAI) em Configurações → IA');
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
  const key = dec(s.xai_key);
  if (!key) throw new HttpError(400, 'Cadastre a chave da API do Grok (xAI) em Configurações → IA');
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
    res.json({ anthropic: ak, xai: xk, claude_model: s.claude_model, grok_model: s.grok_model, grok_image_model: s.grok_image_model, prices: s.prices, upload_enabled: s.upload_enabled, monthly_limit_usd: s.monthly_limit_usd,
      funcs: Object.entries(FUNCS).map(([k, [who, label, def]]) => ({ key: k, who, label, content: prompts[k]?.content || def, custom: !!prompts[k], default: def })) });
  }));
  app.put('/api/ai/settings', T, wrap(async (req, res) => {
    const u = req.user; admin(u);
    const b = req.body || {};
    await pool.query('INSERT INTO ai_settings (company_id) VALUES ($1) ON CONFLICT DO NOTHING', [u.company_id]);
    const set = {};
    if (b.anthropic_key !== undefined) set.anthropic_key = b.anthropic_key ? enc(String(b.anthropic_key).trim()) : null;
    if (b.xai_key !== undefined) set.xai_key = b.xai_key ? enc(String(b.xai_key).trim()) : null;
    for (const k of ['claude_model', 'grok_model', 'grok_image_model']) if (b[k]) set[k] = String(b[k]).trim().slice(0, 80);
    if (b.prices) set.prices = JSON.stringify(Object.fromEntries(['claude_in', 'claude_out', 'grok_in', 'grok_out', 'grok_image'].map((k) => [k, Math.max(0, Number(b.prices[k]) || 0)])));
    if (b.upload_enabled !== undefined) set.upload_enabled = !!b.upload_enabled;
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

  // ---- fila ----
  app.get('/api/gc/items', T, wrap(async (req, res) => {
    const u = req.user;
    const tab = String(req.query.tab || '');
    const rows = await Q(`SELECT i.*, b.name AS business_name, b.color AS business_color, c.name AS channel_name, c.color AS channel_color, a.ad_code, a.title AS ad_title,
        (SELECT json_agg(json_build_object('id', f.id, 'slot', f.slot, 'status', f.status) ORDER BY f.id) FROM gc_files f WHERE f.item_id=i.id) AS files
      FROM gc_items i LEFT JOIN businesses b ON b.id=i.business_id LEFT JOIN channels c ON c.id=i.channel_id LEFT JOIN ads a ON a.id=i.ad_id
      WHERE i.company_id=$1 AND i.tab=$2 ${u.scope ? 'AND i.business_id = ANY($3::int[])' : ''} ORDER BY i.updated_at DESC LIMIT 1000`, u.scope ? [u.company_id, tab, u.scope] : [u.company_id, tab]);
    res.json(rows);
  }));

  // cria itens: a partir de anúncios da planilha (ad_ids) ou livres (sku/título)
  app.post('/api/gc/items', T, wrap(async (req, res) => {
    const u = req.user; const b = req.body || {};
    const tab = String(b.tab || '');
    const START = { anuncio: 'a_escrever', foto: 'roteiro', clip: 'pesquisa', promo: 'calculada', ads: 'aberto', oportunidade: 'sugerida', palavra: 'sugerida' };
    if (!START[tab]) throw new HttpError(400, 'Aba inválida');
    const out = [];
    const adIds = (Array.isArray(b.ad_ids) ? b.ad_ids : []).map(int).filter(Boolean).slice(0, 300);
    if (adIds.length) {
      const ads = await Q('SELECT id, business_id, channel_id, sku, title FROM ads WHERE company_id=$1 AND id = ANY($2::int[]) AND NOT archived', [u.company_id, adIds]);
      for (const a of ads) {
        if (!inScope(u, a.business_id)) continue;
        if (await one(`SELECT 1 FROM gc_items WHERE ad_id=$1 AND tab=$2 AND stage NOT IN ('no_ar','reprovado','concluido','recusada','aplicado','descartado')`, [a.id, tab])) continue;
        out.push((await one(`INSERT INTO gc_items (company_id, tab, business_id, channel_id, ad_id, sku, title, stage, data, history, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
          [u.company_id, tab, a.business_id, a.channel_id, a.id, a.sku, a.title || a.sku || '', START[tab], JSON.stringify({ palavras: txt(b.palavras, 2000) || '', contexto: txt(b.contexto, 4000) || '' }), hist(u, 'Entrou na fila'), u.id])).id);
      }
    } else {
      const bid = int(b.business_id);
      if (!bid || !inScope(u, bid)) throw new HttpError(400, 'Escolha o cliente no seletor do topo');
      const list = Array.isArray(b.items) ? b.items : [b];
      for (const it of list.slice(0, 300)) {
        const title = txt(it.title, 300) || txt(it.sku, 120);
        if (!title) continue;
        out.push((await one(`INSERT INTO gc_items (company_id, tab, business_id, channel_id, sku, title, stage, data, history, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
          [u.company_id, tab, bid, int(it.channel_id || b.channel_id), txt(it.sku, 120), title, START[tab], JSON.stringify(it.data || {}), hist(u, 'Entrou na fila'), u.id])).id);
      }
    }
    done(u); res.status(201).json({ created: out.length, ids: out });
  }));

  // edição manual do item (rascunho, etapa, observação) e decisões humanas
  app.patch('/api/gc/items/:id', T, wrap(async (req, res) => {
    const u = req.user; const b = req.body || {};
    const it = await one('SELECT * FROM gc_items WHERE id=$1 AND company_id=$2', [int(req.params.id), u.company_id]);
    if (!it || !inScope(u, it.business_id)) throw new HttpError(404, 'Item não encontrado');
    if (it.locked_until && b.stage && it.tab === 'ads' && it.locked_until > todayIn(u.timezone) && ['aprovado'].includes(b.stage)) throw new HttpError(400, `SKU travado no Ads até ${it.locked_until} (7 dias depois da última mudança)`);
    const set = {};
    if (b.data && typeof b.data === 'object') set.data = { ...it.data, ...b.data };
    if (b.stage) set.stage = String(b.stage).slice(0, 40);
    if (b.note !== undefined) set.note = txt(b.note, 2000);
    if (b.title) set.title = txt(b.title, 300);
    if (it.tab === 'ads' && b.stage === 'aplicado') set.locked_until = addDays(todayIn(u.timezone), 7);
    // anúncio aprovado marcado como no ar: grava o ID e o título na planilha de Anúncios
    if (it.tab === 'anuncio' && b.stage === 'no_ar' && it.ad_id) {
      const code = txt(b.ad_code, 60);
      await pool.query('UPDATE ads SET title=COALESCE($2, title), ad_code=COALESCE($3, ad_code), updated_at=now() WHERE id=$1', [it.ad_id, it.data?.draft?.titulo || null, code]);
    }
    await push(it.id, u, b.what || (b.stage ? `Etapa: ${b.stage}` : 'Editado'), set);
    done(u); res.json({ ok: true });
  }));
  app.delete('/api/gc/items/:id', T, wrap(async (req, res) => {
    const u = req.user;
    const it = await one('SELECT * FROM gc_items WHERE id=$1 AND company_id=$2', [int(req.params.id), u.company_id]);
    if (!it || !inScope(u, it.business_id)) throw new HttpError(404, 'Item não encontrado');
    await push(it.id, u, 'Descartado', { stage: 'descartado' });
    done(u); res.json({ ok: true });
  }));

  // ---- ações com IA ----
  const load = async (u, ids, tab) => {
    const list = await Q(`SELECT i.*, b.name AS business_name, c.name AS channel_name, a.title AS ad_title, a.ad_code FROM gc_items i LEFT JOIN businesses b ON b.id=i.business_id
      LEFT JOIN channels c ON c.id=i.channel_id LEFT JOIN ads a ON a.id=i.ad_id WHERE i.company_id=$1 AND i.id = ANY($2::int[]) AND i.tab=$3`, [u.company_id, ids, tab]);
    return list.filter((x) => inScope(u, x.business_id));
  };

  // Anúncios: Claude escreve → app checa (volta pro Claude se furar) → Grok double check (volta pro Claude se reprovar)
  async function claudeWrite(u, it, extra = '') {
    const d = it.data || {};
    const text = `Cliente: ${it.business_name}\nMarketplace: ${it.channel_name || '—'}\nSKU: ${it.sku || '—'}\nProduto/título atual: ${it.ad_title || it.title}\n` +
      (d.palavras ? `Palavras-chave (JoomPulse): ${d.palavras}\n` : '') + (d.contexto ? `Informações do produto: ${d.contexto}\n` : '') +
      (d.draft ? `Rascunho anterior: ${JSON.stringify(d.draft).slice(0, 6000)}\n` : '') + (extra ? `CORRIJA: ${extra}\n` : '');
    const out = await callClaude(u, 'claude_anuncio', text, { business_id: it.business_id });
    return parseJSON(out);
  }
  async function pipelineAnuncio(u, items) {
    const report = [];
    const ready = [];
    for (const it of items) {
      try {
        let draft = null, errs = [], tries = 0, fix = it.data?.grok_motivo && it.stage === 'reprovado_grok' ? `Reprovado no double check: ${it.data.grok_motivo}` : '';
        do {
          draft = await claudeWrite(u, { ...it, data: { ...it.data, draft: draft || it.data?.draft } }, fix);
          errs = checkRules(draft); tries++;
          fix = errs.join('; ');
        } while (errs.length && tries < 3);
        if (errs.length) {
          await push(it.id, u, `Claude escreveu, mas furou regra fixa: ${errs.join('; ')}`, { stage: 'regra_falhou', data: { ...it.data, draft, regras: errs }, attempts: it.attempts + tries });
          report.push({ id: it.id, stage: 'regra_falhou' });
        } else {
          await push(it.id, u, `Claude escreveu (${tries}x) e passou nas regras fixas`, { stage: 'double_check', data: { ...it.data, draft, regras: [] }, attempts: it.attempts + tries });
          ready.push({ ...it, data: { ...it.data, draft } });
        }
      } catch (e) { report.push({ id: it.id, erro: e.message }); await push(it.id, u, `Erro: ${e.message}`, {}); if (e.status === 400 || e.status === 402) throw e; }
    }
    // Grok confere em lote: só a ficha + os padrões
    for (let i = 0; i < ready.length; i += 10) {
      const batch = ready.slice(i, i + 10);
      const fichas = batch.map((x) => ({ id: x.id, marketplace: x.channel_name, titulo: x.data.draft.titulo, ficha: x.data.draft.ficha, descricao: String(x.data.draft.descricao || '').slice(0, 1800), palavras: x.data.palavras || '' }));
      let verdicts = [];
      try { verdicts = parseJSON(await callGrok(u, 'grok_double_check', JSON.stringify(fichas), { items: batch.length, business_id: batch[0].business_id })); } catch (e) { for (const x of batch) report.push({ id: x.id, erro: e.message }); continue; }
      for (const x of batch) {
        const v = (Array.isArray(verdicts) ? verdicts : []).find((y) => Number(y.id) === x.id);
        if (v?.ok) { await push(x.id, u, 'Grok aprovou no double check', { stage: 'aprovado', data: { ...x.data, grok_motivo: '' } }); report.push({ id: x.id, stage: 'aprovado' }); }
        else { await push(x.id, u, `Grok reprovou: ${v?.motivo || 'sem motivo'}`, { stage: 'reprovado_grok', data: { ...x.data, grok_motivo: v?.motivo || 'sem motivo' } }); report.push({ id: x.id, stage: 'reprovado_grok' }); }
      }
    }
    return report;
  }

  app.post('/api/gc/run', T, wrap(async (req, res) => {
    const u = req.user; const b = req.body || {};
    const ids = (Array.isArray(b.ids) ? b.ids : []).map(int).filter(Boolean).slice(0, 30);
    const action = String(b.action || '');
    let out = {};
    if (action === 'anuncio_pipeline') {
      if (!ids.length) throw new HttpError(400, 'Escolha os itens');
      out.report = await pipelineAnuncio(u, await load(u, ids, 'anuncio'));
    } else if (action === 'foto_roteiro' || action === 'foto_capa' || action === 'foto_outras') {
      const [it] = await load(u, ids.slice(0, 1), 'foto');
      if (!it) throw new HttpError(404, 'Item não encontrado');
      const d = it.data || {};
      if (action === 'foto_roteiro') {
        const r = parseJSON(await callClaude(u, 'claude_fotos', `Produto: ${it.title} (SKU ${it.sku || '—'})\nCategoria: ${d.categoria || '—'}\nAvaliações e perguntas dos concorrentes:\n${d.avaliacoes || '(não informadas)'}\nPadrão da categoria:\n${d.padrao || '—'}`, { business_id: it.business_id }));
        await push(it.id, u, 'Claude montou os argumentos e o roteiro', { stage: 'capa', data: { ...d, roteiro: r } });
      } else {
        const slots = action === 'foto_capa' ? (d.roteiro?.fotos || []).slice(0, 1) : (d.roteiro?.fotos || []).slice(1, 10);
        if (!slots.length) throw new HttpError(400, 'Gere o roteiro antes');
        if (action === 'foto_outras' && it.stage !== 'outras') throw new HttpError(400, 'Aprove a capa antes de gerar as outras fotos');
        for (const s of slots) {
          const imgs = await grokImage(u, `${it.title}. Foto ${s.slot} — ${s.titulo}: ${s.prompt}`, { business_id: it.business_id });
          for (const b64 of imgs) await pool.query('INSERT INTO gc_files (company_id, item_id, slot, mime, data) VALUES ($1,$2,$3,$4,$5)', [u.company_id, it.id, String(s.slot), 'image/jpeg', Buffer.from(b64, 'base64')]);
        }
        await push(it.id, u, action === 'foto_capa' ? 'Grok gerou a capa — aguardando aprovação' : `Grok gerou ${slots.length} foto(s)`, { stage: action === 'foto_capa' ? 'aprovar_capa' : 'salvar_drive' });
      }
    } else if (action === 'clip_pesquisa' || action === 'clip_videos') {
      const [it] = await load(u, ids.slice(0, 1), 'clip');
      if (!it) throw new HttpError(404, 'Item não encontrado');
      const d = it.data || {};
      if (action === 'clip_pesquisa') {
        const r = parseJSON(await callClaude(u, 'claude_clips', `Produto: ${it.title} (SKU ${it.sku || '—'})\nInformações: ${d.contexto || '—'}`, { business_id: it.business_id }));
        await push(it.id, u, 'Claude fez a pesquisa e o roteiro', { stage: 'buscar_videos', data: { ...d, pesquisa: r } });
      } else {
        const r = parseJSON(await callGrok(u, 'grok_clips', `Produto: ${it.title}\nDiferenciais: ${JSON.stringify(d.pesquisa?.diferenciais || [])}`, { business_id: it.business_id }));
        const videos = (Array.isArray(r) ? r : []).slice(0, 20).map((v) => ({ url: String(v.url || ''), dono: String(v.dono || ''), plataforma: String(v.plataforma || ''), nota: Number(v.nota) || 0, motivo: String(v.motivo || ''), status: 'pedir_autorizacao' }));
        await push(it.id, u, `Grok achou ${videos.length} vídeo(s)`, { stage: 'autorizacao', data: { ...d, videos: [...(d.videos || []), ...videos] } });
      }
    } else if (action === 'promo_pick' || action === 'ads_causa' || action === 'oport_pick' || action === 'palavra_pick') {
      const tab = { promo_pick: 'promo', ads_causa: 'ads', oport_pick: 'oportunidade', palavra_pick: 'palavra' }[action];
      const func = { promo_pick: 'grok_promocoes', ads_causa: 'grok_ads', oport_pick: 'grok_oportunidades', palavra_pick: 'grok_palavras' }[action];
      const list = await load(u, ids, tab);
      if (!list.length) throw new HttpError(400, 'Escolha os itens');
      const fichas = list.map((x) => ({ id: x.id, cliente: x.business_name, sku: x.sku, titulo: x.title, ...x.data }));
      const r = parseJSON(await callGrok(u, func, JSON.stringify(fichas).slice(0, 60000), { items: list.length, business_id: list[0].business_id }));
      for (const x of list) {
        const v = (Array.isArray(r) ? r : []).find((y) => Number(y.id) === x.id) || {};
        if (tab === 'ads') await push(x.id, u, `Grok: problema de ${v.causa || '?'} → ${v.fluxo || '?'}. ${v.motivo || ''}`, { stage: 'aguardando_aprovacao', data: { ...x.data, grok: v } });
        else await push(x.id, u, v.ok ? `Grok escolheu: ${v.motivo || ''}` : `Grok não escolheu: ${v.motivo || ''}`, { stage: v.ok ? 'aguardando_aprovacao' : 'nao_escolhida', data: { ...x.data, grok: v } });
      }
    } else throw new HttpError(400, 'Ação desconhecida');
    done(u); res.json({ ok: true, ...out });
  }));

  // imagens geradas
  app.get('/api/gc/files/:id', T, wrap(async (req, res) => {
    const f = await one('SELECT f.mime, f.data, i.business_id FROM gc_files f JOIN gc_items i ON i.id=f.item_id WHERE f.id=$1 AND f.company_id=$2', [int(req.params.id), req.user.company_id]);
    if (!f || !inScope(req.user, f.business_id)) throw new HttpError(404, 'Arquivo não encontrado');
    res.set('Content-Type', f.mime); res.set('Cache-Control', 'private, max-age=86400'); res.send(f.data);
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
    return Q(`SELECT a.id AS ad_id, a.business_id, a.channel_id, a.sku, a.title, a.ad_code,
        sum(s.qty)::float AS qty, sum(s.gross+s.cancel)::float AS fat, sum(s.ads_rev)::float AS ads_rev, -sum(s.ads_cost)::float AS ads_cost, sum(s.visits)::float AS visits,
        sum(s.gross+s.cancel+s.tax+s.commission+s.freight+s.ads_cost+s.rebate+s.affiliate_fee+s.cogs)::float AS margem,
        sum(s.gross+s.cancel+s.tax+s.commission+s.freight+s.rebate+s.affiliate_fee+s.cogs)::float AS mc_antes_ads,
        sum(s.qty) FILTER (WHERE s.day > now()::date - 8)::float AS qty7, -sum(s.ads_cost) FILTER (WHERE s.day > now()::date - 8)::float AS cost7, sum(s.ads_rev) FILTER (WHERE s.day > now()::date - 8)::float AS rev7
      FROM ads a JOIN sales_daily s ON s.ad_id=a.id AND s.day > now()::date - $2::int
      WHERE a.company_id=$1 AND NOT a.archived ${u.scope ? 'AND a.business_id = ANY($3::int[])' : ''} GROUP BY a.id`, u.scope ? [u.company_id, days, u.scope] : [u.company_id, days]);
  }
  app.get('/api/gc/targets', T, wrap(async (req, res) => {
    res.json(await Q('SELECT * FROM gc_targets WHERE company_id=$1', [req.user.company_id]));
  }));
  app.put('/api/gc/targets/:bid', T, wrap(async (req, res) => {
    const u = req.user; const bid = int(req.params.bid);
    if (!inScope(u, bid)) throw new HttpError(403, 'Sem acesso a este cliente');
    const n = (v) => (v === '' || v == null ? null : Number(v));
    const b = req.body || {};
    await pool.query(`INSERT INTO gc_targets (business_id, company_id, acos_max, tacos_max, roas_min, margem_min) VALUES ($1,$2,$3,$4,$5,$6)
      ON CONFLICT (business_id) DO UPDATE SET acos_max=$3, tacos_max=$4, roas_min=$5, margem_min=$6, updated_at=now()`, [bid, u.company_id, n(b.acos_max), n(b.tacos_max), n(b.roas_min), n(b.margem_min)]);
    done(u); res.json({ ok: true });
  }));

  // Ads: o app marca o que fugiu do objetivo (ACOS subindo, gasto sem venda, curva A sem verba) e cria a ficha
  app.post('/api/gc/ads/scan', T, wrap(async (req, res) => {
    const u = req.user;
    const m = await adMetrics(u, 30);
    const tg = new Map((await Q('SELECT * FROM gc_targets WHERE company_id=$1', [u.company_id])).map((t) => [t.business_id, t]));
    const byBiz = {}; for (const r of m) (byBiz[r.business_id] = byBiz[r.business_id] || []).push(r);
    let created = 0;
    for (const [bid, rows] of Object.entries(byBiz)) {
      const t = tg.get(Number(bid)) || {};
      const total = rows.reduce((a, r) => a + Math.max(0, r.fat || 0), 0);
      let acc = 0; const curve = new Map();
      for (const r of [...rows].sort((a, b) => b.fat - a.fat)) { acc += Math.max(0, r.fat || 0); curve.set(r.ad_id, total && acc / total <= 0.8 ? 'A' : total && acc / total <= 0.95 ? 'B' : 'C'); }
      for (const r of rows) {
        const acos = r.ads_rev ? r.ads_cost / r.ads_rev : null;
        const mcPct = r.fat ? r.mc_antes_ads / r.fat : null;
        const acosMax = t.acos_max != null ? Number(t.acos_max) / 100 : mcPct; // ACOS máximo de equilíbrio = margem antes do Ads
        const flags = [];
        if (acos != null && acosMax != null && acos > acosMax) flags.push(`ACOS ${(acos * 100).toFixed(1)}% acima do máximo ${(acosMax * 100).toFixed(1)}%`);
        if (r.ads_cost > 0 && !r.ads_rev) flags.push(`Gasto de R$ ${r.ads_cost.toFixed(2)} sem venda por Ads`);
        if (curve.get(r.ad_id) === 'A' && !r.ads_cost) flags.push('Curva A sem verba de Ads');
        if (!flags.length) continue;
        if (await one(`SELECT 1 FROM gc_items WHERE tab='ads' AND ad_id=$1 AND (stage NOT IN ('aplicado','recusada','descartado') OR locked_until > now()::date)`, [r.ad_id])) continue;
        await pool.query(`INSERT INTO gc_items (company_id, tab, business_id, channel_id, ad_id, sku, title, stage, data, history, created_by) VALUES ($1,'ads',$2,$3,$4,$5,$6,'aberto',$7,$8,$9)`,
          [u.company_id, r.business_id, r.channel_id, r.ad_id, r.sku, r.title || r.sku || '', JSON.stringify({ flags, curva: curve.get(r.ad_id), acos, acos_max: acosMax, tacos: r.fat ? r.ads_cost / r.fat : null, roas: r.ads_cost ? r.ads_rev / r.ads_cost : null,
            fat: r.fat, qty: r.qty, visitas: r.visits, conversao: r.visits ? r.qty / r.visits : null, margem: r.margem, ads_cost: r.ads_cost, ads_rev: r.ads_rev,
            sugestao: flags[0].startsWith('Curva A') ? 'Ligar campanha de Rentabilidade com verba de teste' : 'Subir o ROAS objetivo ou cortar a verba deste SKU' }), hist(null, `App marcou: ${flags.join('; ')}`), u.id]);
        created++;
      }
    }
    done(u); res.json({ created, analisados: m.length });
  }));

  // Promoções: o app calcula a margem de cada SKU contra a margem mínima do cliente; o que não cabe fica de fora (sem token)
  app.post('/api/gc/promo/calc', T, wrap(async (req, res) => {
    const u = req.user; const b = req.body || {};
    const desconto = Math.max(0, Math.min(90, Number(b.desconto) || 10)) / 100;
    const campanha = txt(b.campanha, 200) || 'Campanha';
    const m = await adMetrics(u, 30);
    const tg = new Map((await Q('SELECT * FROM gc_targets WHERE company_id=$1', [u.company_id])).map((t) => [t.business_id, t]));
    let fits = 0, out = 0;
    for (const r of m) {
      if (!r.fat || r.fat <= 0) continue;
      const min = tg.get(r.business_id)?.margem_min != null ? Number(tg.get(r.business_id).margem_min) / 100 : null;
      const mPct = r.margem / r.fat;
      const after = (r.margem - r.fat * desconto) / (r.fat * (1 - desconto));
      const ok = min == null ? after > 0 : after >= min;
      if (!ok) { out++; continue; }
      fits++;
      await pool.query(`INSERT INTO gc_items (company_id, tab, business_id, channel_id, ad_id, sku, title, stage, data, history, created_by) VALUES ($1,'promo',$2,$3,$4,$5,$6,'calculada',$7,$8,$9)`,
        [u.company_id, r.business_id, r.channel_id, r.ad_id, r.sku, r.title || r.sku || '', JSON.stringify({ campanha, desconto: desconto * 100, margem_atual: mPct, margem_com_desconto: after, margem_min: min, fat30: r.fat, qty30: r.qty }), hist(u, `App calculou: margem ${(after * 100).toFixed(1)}% com ${desconto * 100}% de desconto`), u.id]);
    }
    done(u); res.json({ cabem: fits, ficaram_fora: out });
  }));

  // Funil: frio (0–15 vendas em 30 dias), morno (> 15), quente (curva A com mais de 15 vendas)
  app.get('/api/gc/funil', T, wrap(async (req, res) => {
    const u = req.user;
    const m = await adMetrics(u, 30);
    const ads = await Q(`SELECT id AS ad_id, business_id, channel_id, sku, title, ad_code FROM ads WHERE company_id=$1 AND NOT archived ${u.scope ? 'AND business_id = ANY($2::int[])' : ''}`, u.scope ? [u.company_id, u.scope] : [u.company_id]);
    const mm = new Map(m.map((r) => [r.ad_id, r]));
    const byBiz = {}; for (const r of m) (byBiz[r.business_id] = byBiz[r.business_id] || []).push(r);
    const curve = new Map();
    for (const rows of Object.values(byBiz)) {
      const total = rows.reduce((a, r) => a + Math.max(0, r.fat || 0), 0); let acc = 0;
      for (const r of [...rows].sort((a, b) => b.fat - a.fat)) { acc += Math.max(0, r.fat || 0); curve.set(r.ad_id, total && acc / total <= 0.8 ? 'A' : total && acc / total <= 0.95 ? 'B' : 'C'); }
    }
    const subir = await Q(`SELECT ad_id FROM gc_items WHERE company_id=$1 AND tab='anuncio' AND stage NOT IN ('no_ar','descartado')`, [u.company_id]);
    const subirSet = new Set(subir.map((x) => x.ad_id));
    const rows = ads.map((a) => {
      const r = mm.get(a.ad_id) || {};
      const qty = r.qty || 0;
      const etapa = !a.ad_code || subirSet.has(a.ad_id) ? 'a_subir' : qty > 15 && curve.get(a.ad_id) === 'A' ? 'quente' : qty > 15 ? 'morno' : 'frio';
      return { ...a, etapa, qty, fat: r.fat || 0, visitas: r.visits || 0, conversao: r.visits ? qty / r.visits : null, curva: curve.get(a.ad_id) || null, tacos: r.fat ? (r.ads_cost || 0) / r.fat : null };
    });
    res.json(rows);
  }));

  // Cupons pré-fixados: o app agenda e renova sozinho (zero token). No piloto só registra o que faria.
  app.get('/api/gc/coupons', T, wrap(async (req, res) => {
    const u = req.user;
    res.json(await Q(`SELECT c.*, b.name AS business_name, ch.name AS channel_name, a.name AS account_name FROM gc_coupons c JOIN businesses b ON b.id=c.business_id LEFT JOIN channels ch ON ch.id=c.channel_id LEFT JOIN mkt_accounts a ON a.id=c.account_id
      WHERE c.company_id=$1 ${u.scope ? 'AND c.business_id = ANY($2::int[])' : ''} ORDER BY b.name, c.id`, u.scope ? [u.company_id, u.scope] : [u.company_id]));
  }));
  app.post('/api/gc/coupons', T, wrap(async (req, res) => {
    const u = req.user; const b = req.body || {};
    const bid = int(b.business_id);
    if (!bid || !inScope(u, bid)) throw new HttpError(400, 'Escolha o cliente');
    const pct = Number(b.percent);
    if (!(pct > 0 && pct <= 90)) throw new HttpError(400, 'Desconto entre 0,1% e 90%');
    await pool.query('INSERT INTO gc_coupons (company_id, business_id, channel_id, account_id, percent, renew, run_time, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
      [u.company_id, bid, int(b.channel_id), int(b.account_id), pct, ['diario', 'semanal', 'mensal'].includes(b.renew) ? b.renew : 'diario', /^\d{2}:\d{2}$/.test(b.run_time || '') ? b.run_time : '00:05', u.id]);
    done(u); res.status(201).json({ ok: true });
  }));
  app.patch('/api/gc/coupons/:id', T, wrap(async (req, res) => {
    const u = req.user;
    const c = await one('SELECT * FROM gc_coupons WHERE id=$1 AND company_id=$2', [int(req.params.id), u.company_id]);
    if (!c || !inScope(u, c.business_id)) throw new HttpError(404, 'Cupom não encontrado');
    if (req.body?.remove) await pool.query('DELETE FROM gc_coupons WHERE id=$1', [c.id]);
    else await pool.query('UPDATE gc_coupons SET active=$2 WHERE id=$1', [c.id, !!req.body?.active]);
    done(u); res.json({ ok: true });
  }));
}

// agendador dos cupons (chamado pela automação a cada poucos minutos)
export async function runCoupons() {
  const list = await Q(`SELECT c.*, s.upload_enabled FROM gc_coupons c LEFT JOIN ai_settings s ON s.company_id=c.company_id WHERE c.active`);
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
