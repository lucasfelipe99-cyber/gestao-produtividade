// Versão Consultoria: dados macro dos alunos direto da API do Mercado Livre (app dedicado), sem margem.
// Tudo fica em tabelas próprias (cons_*): os agentes, o Relatório de Vendas e os envios da Assessoria não enxergam nada daqui.
//  - o aluno (ou a equipe) conecta a conta do Mercado Livre (OAuth do app da consultoria);
//  - uma leitura por dia (e o botão "Atualizar agora"): pedidos, cancelamentos, visitas, anúncios e Ads;
//  - Resumo por cliente com o período anterior; Anúncios com status, vendas e visitas de 30 dias;
//  - tarefas do aluno: a equipe cria, o aluno marca como feita.
import crypto from 'node:crypto';
import { pool } from './db.js';
import { enc, dec } from './gestao.js';
import { idsConsultoria } from './tipos.js';

class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const Q = async (sql, p) => (await pool.query(sql, p)).rows;
const one = async (sql, p) => (await pool.query(sql, p)).rows[0] || null;

const API = () => process.env.ML_API_BASE || 'https://api.mercadolibre.com';
const AUTH = () => process.env.ML_AUTH_BASE || 'https://auth.mercadolivre.com.br';
const CLIENT_ID = () => String(process.env.ML_CONSULTORIA_CLIENT_ID || '').trim();
const SECRET = () => String(process.env.ML_CONSULTORIA_SECRET || '').trim();
export const consConfigurada = () => !!(CLIENT_ID() && SECRET());
const redirectUri = (req) => `${process.env.PUBLIC_URL || `${req.protocol === 'http' && !/localhost|127\.0\.0\.1/.test(req.get('host')) ? 'https' : req.protocol}://${req.get('host')}`}/api/cons/ml/retorno`;

const TZ = 'America/Sao_Paulo';
const diaSP = (d) => new Date(d).toLocaleDateString('sv-SE', { timeZone: TZ });
const hojeSP = () => diaSP(new Date());
const somaDias = (iso, n) => { const d = new Date(iso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const espera = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- acesso ----------
// quem vê a consultoria: administrador, colaborador com a aba liberada (nos clientes liberados para ele) e o aluno (só o dele)
async function clientesVisiveis(u) {
  const cons = await idsConsultoria(u.company_id);
  if (u.role === 'client') return cons.has(Number(u.business_id)) ? [Number(u.business_id)] : [];
  if (u.picked) return cons.has(u.picked) ? [u.picked] : []; // cliente escolhido no topo
  const base = (u.scopeBase !== undefined ? u.scopeBase : u.scope) || [...cons];
  return base.filter((id) => cons.has(id));
}
function podeAba(u, tab) {
  if (u.role === 'admin') return true;
  if (u.role === 'client') return u.modo === 'consultoria';
  return (u.tabs_consultoria || []).includes(tab);
}
const exigeAba = (tab) => (req, _res, next) => (podeAba(req.user, tab) ? next() : next(new HttpError(403, 'Você não tem acesso a esta área da Consultoria')));
async function exigeCliente(u, businessId) {
  const vis = await clientesVisiveis(u);
  if (!businessId || !vis.includes(Number(businessId))) throw new HttpError(403, 'Você não tem acesso a este cliente.');
}

// ---------- chamadas ao Mercado Livre ----------
async function mlFetch(conta, path, { headers = {}, tentativas = 3 } = {}) {
  const token = await tokenValido(conta);
  for (let i = 0; ; i++) {
    const r = await fetch(API() + path, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', ...headers }, signal: AbortSignal.timeout(60000) }).catch((e) => ({ ok: false, status: 0, erro: e.message }));
    if (r.ok) return r.json();
    if ((r.status === 429 || r.status >= 500 || r.status === 0) && i < tentativas - 1) { await espera(1500 * (i + 1)); continue; }
    let msg = r.erro || ''; try { const j = await r.json(); msg = j.message || j.error || msg; } catch { /* */ }
    const e = new Error(`Mercado Livre ${r.status}: ${msg || 'erro'} (${path.split('?')[0]})`); e.status = r.status; throw e;
  }
}
async function trocarToken(params) {
  const body = new URLSearchParams({ client_id: CLIENT_ID(), client_secret: SECRET(), ...params });
  const r = await fetch(API() + '/oauth/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' }, body, signal: AbortSignal.timeout(30000) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) throw new Error(`Mercado Livre recusou a autorização: ${j.message || j.error || r.status}`);
  return j;
}
async function tokenValido(conta) {
  if (conta.expires_at && new Date(conta.expires_at) - Date.now() > 10 * 60 * 1000) return dec(conta.access_token);
  // renova antes de vencer (o refresh token do Mercado Livre é de uso único: sempre guarda o novo)
  const j = await trocarToken({ grant_type: 'refresh_token', refresh_token: dec(conta.refresh_token) });
  const exp = new Date(Date.now() + (j.expires_in || 21600) * 1000);
  await pool.query('UPDATE cons_ml_contas SET access_token=$2, refresh_token=$3, expires_at=$4 WHERE id=$1', [conta.id, enc(j.access_token), enc(j.refresh_token || dec(conta.refresh_token)), exp]);
  conta.access_token = enc(j.access_token); conta.refresh_token = enc(j.refresh_token || dec(conta.refresh_token)); conta.expires_at = exp;
  return j.access_token;
}

// estado assinado do OAuth (quem pediu, para qual cliente)
const SEG = () => crypto.createHash('sha256').update('cons-ml-state:' + (process.env.JWT_SECRET || 'dev')).digest();
const assinar = (o) => { const b = Buffer.from(JSON.stringify(o)).toString('base64url'); return `${b}.${crypto.createHmac('sha256', SEG()).update(b).digest('base64url')}`; };
function lerEstado(s) {
  const [b, sig] = String(s || '').split('.');
  if (!b || !sig || crypto.createHmac('sha256', SEG()).update(b).digest('base64url') !== sig) throw new HttpError(400, 'Retorno do Mercado Livre inválido');
  const o = JSON.parse(Buffer.from(b, 'base64url').toString());
  if (Date.now() - o.t > 30 * 60 * 1000) throw new HttpError(400, 'A autorização demorou demais: clique em Conectar de novo');
  return o;
}

// ---------- leitura ----------
const lendo = new Set();
export async function lerConta(contaId, { dias = 35 } = {}) {
  if (lendo.has(contaId)) return { ja: true };
  lendo.add(contaId);
  const conta = await one('SELECT * FROM cons_ml_contas WHERE id=$1 AND ativa', [contaId]);
  if (!conta) { lendo.delete(contaId); return null; }
  await pool.query("UPDATE cons_ml_contas SET status='lendo', erro=NULL WHERE id=$1", [contaId]);
  const avisos = [];
  try {
    const ate = hojeSP(), de = somaDias(ate, -(dias - 1));
    const porDia = {}; const porItem = {};
    const dia = (d) => (porDia[d] = porDia[d] || { pedidos: 0, unidades: 0, faturamento: 0, cancelados: 0, cancelado_valor: 0 });
    const ini30 = somaDias(ate, -29);
    // pedidos: janelas de 7 dias (o Mercado Livre limita a paginação)
    for (let a = de; a <= ate; a = somaDias(a, 7)) {
      const b = somaDias(a, 6) > ate ? ate : somaDias(a, 6);
      for (let off = 0; off < 10000; off += 50) {
        const r = await mlFetch(conta, `/orders/search?seller=${conta.ml_user_id}&order.date_created.from=${a}T00:00:00.000-03:00&order.date_created.to=${b}T23:59:59.999-03:00&sort=date_asc&limit=50&offset=${off}`);
        for (const o of r.results || []) {
          const d = diaSP(o.date_created); const x = dia(d);
          const valor = Number(o.total_amount || 0); const un = (o.order_items || []).reduce((s, i) => s + Number(i.quantity || 0), 0);
          x.faturamento += valor;
          if (o.status === 'cancelled') { x.cancelados++; x.cancelado_valor += valor; continue; }
          x.pedidos++; x.unidades += un;
          if (d >= ini30) for (const i of o.order_items || []) {
            const id = i.item?.id; if (!id) continue;
            const p = (porItem[id] = porItem[id] || { un: 0, fat: 0 });
            p.un += Number(i.quantity || 0); p.fat += Number(i.unit_price || 0) * Number(i.quantity || 0);
          }
        }
        const total = r.paging?.total || 0;
        if (off + 50 >= total) break;
      }
    }
    // visitas por dia
    const visitas = {};
    try {
      const v = await mlFetch(conta, `/users/${conta.ml_user_id}/items_visits/time_window?last=${dias}&unit=day&ending=${ate}`);
      for (const r of v.results || []) visitas[String(r.date).slice(0, 10)] = Number(r.total || 0);
    } catch (e) { avisos.push(`visitas: ${e.message}`); }
    // Ads (Product Ads): investimento e faturamento por dia — se o app/conta não tiver acesso, segue sem
    const ads = {}; let adsOk = conta.ads_ok;
    try {
      const adv = await mlFetch(conta, '/advertising/advertisers?product_id=PADS', { headers: { 'Api-Version': '1' } });
      for (const a of adv.advertisers || []) {
        for (let off = 0; off < 5000; off += 50) {
          const r = await mlFetch(conta, `/advertising/advertisers/${a.advertiser_id}/product_ads/campaigns?limit=50&offset=${off}&date_from=${de}&date_to=${ate}&metrics=cost,total_amount,units_quantity&aggregation_type=daily`, { headers: { 'api-version': '2' } });
          for (const x of r.results || []) {
            const d = String(x.date || '').slice(0, 10); if (!d) continue;
            const m = x.metrics || x; const y = (ads[d] = ads[d] || { inv: 0, fat: 0, un: 0 });
            y.inv += Number(m.cost || 0); y.fat += Number(m.total_amount || 0); y.un += Number(m.units_quantity || 0);
          }
          if (off + 50 >= (r.paging?.total || 0)) break;
        }
      }
      adsOk = true;
    } catch (e) {
      if ([401, 403, 404].includes(e.status)) adsOk = false; else avisos.push(`Ads: ${e.message}`);
    }
    // grava os dias (substitui só os dias lidos; os anteriores ficam)
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      for (let d = de; d <= ate; d = somaDias(d, 1)) {
        const x = porDia[d] || { pedidos: 0, unidades: 0, faturamento: 0, cancelados: 0, cancelado_valor: 0 };
        const a = ads[d];
        await client.query(`INSERT INTO cons_dia (conta_id, business_id, company_id, dia, pedidos, unidades, faturamento, cancelados, cancelado_valor, visitas, ads_invest, ads_fat, ads_unidades)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
          ON CONFLICT (conta_id, dia) DO UPDATE SET pedidos=EXCLUDED.pedidos, unidades=EXCLUDED.unidades, faturamento=EXCLUDED.faturamento, cancelados=EXCLUDED.cancelados,
            cancelado_valor=EXCLUDED.cancelado_valor, visitas=COALESCE(EXCLUDED.visitas, cons_dia.visitas),
            ads_invest=COALESCE(EXCLUDED.ads_invest, cons_dia.ads_invest), ads_fat=COALESCE(EXCLUDED.ads_fat, cons_dia.ads_fat), ads_unidades=COALESCE(EXCLUDED.ads_unidades, cons_dia.ads_unidades)`,
        [conta.id, conta.business_id, conta.company_id, d, x.pedidos, x.unidades, x.faturamento.toFixed(2), x.cancelados, x.cancelado_valor.toFixed(2),
          d in visitas ? visitas[d] : null, adsOk ? (a ? a.inv.toFixed(2) : 0) : null, adsOk ? (a ? a.fat.toFixed(2) : 0) : null, adsOk ? (a ? a.un : 0) : null]);
      }
      await client.query('COMMIT');
    } catch (e) { await client.query('ROLLBACK'); throw e; } finally { client.release(); }
    // anúncios
    try { await lerAnuncios(conta, porItem); } catch (e) { avisos.push(`anúncios: ${e.message}`); }
    await pool.query("UPDATE cons_ml_contas SET status='conectada', erro=$2, ads_ok=$3, ultima_leitura=now() WHERE id=$1", [contaId, avisos.length ? avisos.join(' | ').slice(0, 1000) : null, adsOk]);
    return { ok: true, avisos };
  } catch (e) {
    await pool.query("UPDATE cons_ml_contas SET status='erro', erro=$2 WHERE id=$1", [contaId, String(e.message).slice(0, 1000)]);
    return { ok: false, erro: e.message };
  } finally { lendo.delete(contaId); }
}

async function lerAnuncios(conta, porItem) {
  const ids = [];
  let scroll = null;
  for (let i = 0; i < 200; i++) {
    const r = await mlFetch(conta, `/users/${conta.ml_user_id}/items/search?search_type=scan&limit=100${scroll ? `&scroll_id=${encodeURIComponent(scroll)}` : ''}`);
    const lote = r.results || [];
    ids.push(...lote);
    scroll = r.scroll_id;
    if (!lote.length || !scroll) break;
  }
  const ate = hojeSP(), de = somaDias(ate, -29);
  const visitas = {};
  for (let i = 0; i < ids.length; i += 50) {
    try {
      const v = await mlFetch(conta, `/items/visits?ids=${ids.slice(i, i + 50).join(',')}&date_from=${de}&date_to=${ate}`);
      for (const x of Array.isArray(v) ? v : []) visitas[x.item_id || x.id] = Number(x.total_visits ?? x.visits ?? 0);
    } catch { /* visitas por anúncio são opcionais */ }
  }
  const vistos = new Set();
  for (let i = 0; i < ids.length; i += 20) {
    const r = await mlFetch(conta, `/items?ids=${ids.slice(i, i + 20).join(',')}&attributes=id,title,price,status,sub_status,available_quantity,sold_quantity,permalink,thumbnail,seller_custom_field`);
    for (const w of Array.isArray(r) ? r : []) {
      const it = w.body || w; if (!it?.id) continue;
      vistos.add(it.id);
      const p = porItem[it.id] || { un: 0, fat: 0 };
      await pool.query(`INSERT INTO cons_anuncios (conta_id, business_id, company_id, ml_id, titulo, sku, preco, status, sub_status, estoque, vendidos_total, link, thumb, visitas_30, vendas_30, faturamento_30, atualizado_em)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,now())
        ON CONFLICT (conta_id, ml_id) DO UPDATE SET titulo=EXCLUDED.titulo, sku=EXCLUDED.sku, preco=EXCLUDED.preco, status=EXCLUDED.status, sub_status=EXCLUDED.sub_status,
          estoque=EXCLUDED.estoque, vendidos_total=EXCLUDED.vendidos_total, link=EXCLUDED.link, thumb=EXCLUDED.thumb, visitas_30=COALESCE(EXCLUDED.visitas_30, cons_anuncios.visitas_30),
          vendas_30=EXCLUDED.vendas_30, faturamento_30=EXCLUDED.faturamento_30, atualizado_em=now()`,
      [conta.id, conta.business_id, conta.company_id, it.id, it.title, it.seller_custom_field || null, it.price, it.status, (it.sub_status || []).join(',') || null,
        it.available_quantity, it.sold_quantity, it.permalink, it.thumbnail, it.id in visitas ? visitas[it.id] : null, p.un, p.fat.toFixed(2)]);
    }
  }
  return vistos.size;
}

// leitura diária: uma vez por dia, de madrugada (horário de Brasília), todas as contas ativas
let ultimaRodada = null;
export async function consTick() {
  if (!consConfigurada()) return;
  const agora = new Date();
  const hora = Number(agora.toLocaleTimeString('pt-BR', { timeZone: TZ, hour: '2-digit', hour12: false }));
  const hoje = hojeSP();
  if (hora < 5 || ultimaRodada === hoje) return;
  ultimaRodada = hoje;
  for (const c of await Q(`SELECT id FROM cons_ml_contas WHERE ativa AND (ultima_leitura IS NULL OR ultima_leitura < now() - interval '20 hours') ORDER BY id`)) {
    await lerConta(c.id).catch((e) => console.error('[consultoria]', e.message));
  }
}

// ---------- números do Resumo ----------
const SOMA = `COALESCE(sum(pedidos),0)::int AS pedidos, COALESCE(sum(unidades),0)::int AS unidades, COALESCE(sum(faturamento),0)::float AS faturamento,
  COALESCE(sum(cancelados),0)::int AS cancelados, COALESCE(sum(cancelado_valor),0)::float AS cancelado_valor, sum(visitas)::int AS visitas,
  sum(ads_invest)::float AS ads_invest, sum(ads_fat)::float AS ads_fat`;
function indicadores(x) {
  const n = (v) => (v == null ? null : Number(v));
  const fat = n(x.faturamento) || 0, vis = n(x.visitas), inv = n(x.ads_invest), adsFat = n(x.ads_fat);
  return {
    vendas: x.unidades, pedidos: x.pedidos, visitas: vis, faturamento: fat,
    conversao: vis ? (x.pedidos / vis) * 100 : null,
    cancelamento: n(x.cancelado_valor) || 0, cancelamento_pct: fat ? ((n(x.cancelado_valor) || 0) / fat) * 100 : null,
    ads_fat: adsFat, ads_invest: inv,
    acos: inv != null && adsFat ? (inv / adsFat) * 100 : null,
    tacos: inv != null && fat ? (inv / fat) * 100 : null,
  };
}

// ---------- rotas ----------
export function registerConsultoria(app) {
  // contas do Mercado Livre conectadas (sem tokens)
  app.get('/api/cons/contas', wrap(async (req, res) => {
    const vis = await clientesVisiveis(req.user);
    const rows = await Q(`SELECT c.id, c.business_id, b.name AS cliente, c.ml_user_id, c.nickname, c.ativa, c.status, c.erro, c.ads_ok, c.ultima_leitura, c.created_at
      FROM cons_ml_contas c JOIN businesses b ON b.id=c.business_id WHERE c.company_id=$1 AND c.business_id = ANY($2::int[]) ORDER BY b.name, c.id`, [req.user.company_id, vis]);
    res.json({ configurada: consConfigurada(), contas: rows });
  }));
  // começa a conexão: devolve o link de autorização do Mercado Livre
  app.post('/api/cons/ml/conectar', wrap(async (req, res) => {
    const u = req.user;
    const bid = u.role === 'client' ? Number(u.business_id) : Number(req.body?.business_id);
    await exigeCliente(u, bid);
    if (u.role === 'member' && !podeAba(u, 'clientes') && !podeAba(u, 'resumo')) throw new HttpError(403, 'Sem acesso');
    if (!consConfigurada()) throw new HttpError(503, 'O app do Mercado Livre da Consultoria ainda não foi configurado no servidor (ML_CONSULTORIA_CLIENT_ID e ML_CONSULTORIA_SECRET).');
    const state = assinar({ b: bid, u: u.id, c: u.company_id, t: Date.now() });
    res.json({ url: `${AUTH()}/authorization?response_type=code&client_id=${encodeURIComponent(CLIENT_ID())}&redirect_uri=${encodeURIComponent(redirectUri(req))}&state=${encodeURIComponent(state)}` });
  }));
  // volta do Mercado Livre: troca o código pelos tokens e começa a primeira leitura (90 dias)
  app.get('/api/cons/ml/retorno', wrap(async (req, res) => {
    const u = req.user;
    const fim = (msg, ok) => res.redirect(`/${u.role === 'client' ? 'conta' : 'resumo'}?ml=${ok ? 'ok' : 'erro'}&msg=${encodeURIComponent(msg)}`);
    try {
      if (req.query.error) return fim(`O Mercado Livre não autorizou: ${req.query.error_description || req.query.error}`, false);
      const st = lerEstado(req.query.state);
      if (st.u !== u.id || st.c !== u.company_id) throw new HttpError(403, 'Esta autorização foi pedida por outra pessoa');
      await exigeCliente(u, st.b);
      const j = await trocarToken({ grant_type: 'authorization_code', code: String(req.query.code || ''), redirect_uri: redirectUri(req) });
      const exp = new Date(Date.now() + (j.expires_in || 21600) * 1000);
      let nick = null;
      try { const me = await (await fetch(API() + '/users/me', { headers: { Authorization: `Bearer ${j.access_token}` } })).json(); nick = me.nickname || null; } catch { /* */ }
      // a mesma conta do Mercado Livre não pode estar em dois clientes (nunca misturar)
      const outra = await one('SELECT b.name FROM cons_ml_contas c JOIN businesses b ON b.id=c.business_id WHERE c.company_id=$1 AND c.ml_user_id=$2 AND c.business_id<>$3 AND c.ativa', [u.company_id, j.user_id, st.b]);
      if (outra) return fim(`Esta conta do Mercado Livre já está conectada ao cliente ${outra.name}.`, false);
      const c = await one(`INSERT INTO cons_ml_contas (company_id, business_id, ml_user_id, nickname, access_token, refresh_token, expires_at, ativa, status, conectada_por)
        VALUES ($1,$2,$3,$4,$5,$6,$7,true,'conectada',$8)
        ON CONFLICT (business_id, ml_user_id) DO UPDATE SET nickname=COALESCE(EXCLUDED.nickname, cons_ml_contas.nickname), access_token=EXCLUDED.access_token, refresh_token=EXCLUDED.refresh_token,
          expires_at=EXCLUDED.expires_at, ativa=true, status='conectada', erro=NULL RETURNING id`,
      [u.company_id, st.b, j.user_id, nick, enc(j.access_token), enc(j.refresh_token || ''), exp, u.id]);
      lerConta(c.id, { dias: 90 }).catch((e) => console.error('[consultoria]', e.message));
      fim(`Conta ${nick || j.user_id} conectada. A primeira leitura (90 dias) está rodando.`, true);
    } catch (e) { fim(e.message, false); }
  }));
  app.post('/api/cons/contas/:id/atualizar', wrap(async (req, res) => {
    const c = await one('SELECT * FROM cons_ml_contas WHERE id=$1 AND company_id=$2', [Number(req.params.id), req.user.company_id]);
    if (!c) throw new HttpError(404, 'Conta não encontrada');
    await exigeCliente(req.user, c.business_id);
    lerConta(c.id, { dias: c.ultima_leitura ? 35 : 90 }).catch(() => {});
    res.json({ ok: true });
  }));
  // desconectar: para de ler, mas os números já lidos ficam (nunca apaga)
  app.post('/api/cons/contas/:id/desconectar', wrap(async (req, res) => {
    const c = await one('SELECT * FROM cons_ml_contas WHERE id=$1 AND company_id=$2', [Number(req.params.id), req.user.company_id]);
    if (!c) throw new HttpError(404, 'Conta não encontrada');
    await exigeCliente(req.user, c.business_id);
    if (req.user.role === 'member' && !podeAba(req.user, 'clientes')) throw new HttpError(403, 'Sem acesso');
    await pool.query("UPDATE cons_ml_contas SET ativa=false, status='desconectada', access_token=NULL, refresh_token=NULL WHERE id=$1", [c.id]);
    res.json({ ok: true });
  }));

  // Resumo: um cliente por linha (com as contas dele abaixo), comparando com o período anterior de mesmo tamanho
  app.get('/api/cons/resumo', exigeAba('resumo'), wrap(async (req, res) => {
    const vis = await clientesVisiveis(req.user);
    const ate = /^\d{4}-\d{2}-\d{2}$/.test(req.query.to || '') ? req.query.to : hojeSP();
    const de = /^\d{4}-\d{2}-\d{2}$/.test(req.query.from || '') ? req.query.from : somaDias(ate, -29);
    const n = Math.round((new Date(ate) - new Date(de)) / 864e5) + 1;
    if (n < 1 || n > 400) throw new HttpError(400, 'Período inválido');
    // período de comparação: o informado (ex.: 1 a 8 do mês anterior) ou o de mesmo tamanho logo antes
    const okD = (v) => /^\d{4}-\d{2}-\d{2}$/.test(v || '');
    const pDe = okD(req.query.pfrom) && okD(req.query.pto) ? req.query.pfrom : somaDias(de, -n);
    const pAte = okD(req.query.pfrom) && okD(req.query.pto) ? req.query.pto : somaDias(de, -1);
    const per = async (a, b, por) => Q(`SELECT ${por}, ${SOMA} FROM cons_dia WHERE company_id=$1 AND business_id = ANY($2::int[]) AND dia BETWEEN $3 AND $4 GROUP BY ${por}`, [req.user.company_id, vis, a, b]);
    const [cur, prev, curC, prevC] = await Promise.all([per(de, ate, 'business_id'), per(pDe, pAte, 'business_id'), per(de, ate, 'conta_id'), per(pDe, pAte, 'conta_id')]);
    const bizs = await Q('SELECT id, name, color FROM businesses WHERE id = ANY($1::int[]) AND NOT archived ORDER BY name', [vis]);
    const contas = await Q('SELECT id, business_id, nickname, ml_user_id, status, ativa, ads_ok, ultima_leitura FROM cons_ml_contas WHERE business_id = ANY($1::int[]) ORDER BY id', [vis]);
    const map = (rows, k) => Object.fromEntries(rows.map((r) => [r[k], indicadores(r)]));
    const C = map(cur, 'business_id'), P = map(prev, 'business_id'), CC = map(curC, 'conta_id'), PC = map(prevC, 'conta_id');
    const linhas = bizs.map((b) => ({
      business_id: b.id, cliente: b.name, cor: b.color, atual: C[b.id] || null, anterior: P[b.id] || null,
      contas: contas.filter((c) => c.business_id === b.id).map((c) => ({ ...c, atual: CC[c.id] || null, anterior: PC[c.id] || null })),
    }));
    const tot = (rows) => indicadores(rows.reduce((s, r) => { for (const k of ['pedidos', 'unidades', 'faturamento', 'cancelados', 'cancelado_valor']) s[k] += Number(r[k] || 0); for (const k of ['visitas', 'ads_invest', 'ads_fat']) if (r[k] != null) s[k] = (s[k] || 0) + Number(r[k]); return s; }, { pedidos: 0, unidades: 0, faturamento: 0, cancelados: 0, cancelado_valor: 0, visitas: null, ads_invest: null, ads_fat: null }));
    res.json({ de, ate, anterior: { de: pDe, ate: pAte }, total: { atual: tot(cur), anterior: tot(prev) }, linhas, configurada: consConfigurada() });
  }));

  app.get('/api/cons/anuncios', exigeAba('anuncios'), wrap(async (req, res) => {
    const vis = await clientesVisiveis(req.user);
    const bid = Number(req.query.business) || null;
    if (bid && !vis.includes(bid)) throw new HttpError(403, 'Você não tem acesso a este cliente.');
    const rows = await Q(`SELECT a.ml_id, a.business_id, b.name AS cliente, a.conta_id, c.nickname, a.titulo, a.sku, a.preco::float, a.status, a.sub_status, a.estoque, a.vendidos_total,
        a.link, a.thumb, a.visitas_30, a.vendas_30, a.faturamento_30::float, a.atualizado_em
      FROM cons_anuncios a JOIN businesses b ON b.id=a.business_id JOIN cons_ml_contas c ON c.id=a.conta_id
      WHERE a.company_id=$1 AND a.business_id = ANY($2::int[]) ${bid ? 'AND a.business_id=$3' : ''}
      ORDER BY a.faturamento_30 DESC NULLS LAST, a.vendas_30 DESC NULLS LAST, a.titulo LIMIT 5000`, bid ? [req.user.company_id, vis, bid] : [req.user.company_id, vis]);
    res.json(rows);
  }));

  // tarefas do aluno: a equipe cria e edita; o aluno vê as dele e marca como feita
  app.get('/api/cons/tarefas', exigeAba('tarefas'), wrap(async (req, res) => {
    const vis = await clientesVisiveis(req.user);
    const bid = Number(req.query.business) || null;
    if (bid && !vis.includes(bid)) throw new HttpError(403, 'Você não tem acesso a este cliente.');
    res.json(await Q(`SELECT t.id, t.business_id, b.name AS cliente, t.titulo, t.descricao, t.prazo, t.feita_em, fu.name AS feita_por_nome, cu.name AS criada_por_nome, t.created_at
      FROM cons_tarefas t JOIN businesses b ON b.id=t.business_id LEFT JOIN users fu ON fu.id=t.feita_por LEFT JOIN users cu ON cu.id=t.criada_por
      WHERE t.company_id=$1 AND NOT t.arquivada AND t.business_id = ANY($2::int[]) ${bid ? 'AND t.business_id=$3' : ''}
      ORDER BY (t.feita_em IS NOT NULL), t.prazo NULLS LAST, t.id`, bid ? [req.user.company_id, vis, bid] : [req.user.company_id, vis]));
  }));
  app.post('/api/cons/tarefas', exigeAba('tarefas'), wrap(async (req, res) => {
    const u = req.user;
    if (u.role === 'client') throw new HttpError(403, 'Só a equipe cria tarefas');
    const b = req.body || {};
    await exigeCliente(u, Number(b.business_id));
    const titulo = String(b.titulo || '').trim().slice(0, 300);
    if (!titulo) throw new HttpError(400, 'Informe a tarefa');
    const prazo = /^\d{4}-\d{2}-\d{2}$/.test(b.prazo || '') ? b.prazo : null;
    res.json(await one('INSERT INTO cons_tarefas (company_id, business_id, titulo, descricao, prazo, criada_por) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id',
      [u.company_id, Number(b.business_id), titulo, String(b.descricao || '').slice(0, 4000) || null, prazo, u.id]));
  }));
  app.patch('/api/cons/tarefas/:id', exigeAba('tarefas'), wrap(async (req, res) => {
    const u = req.user;
    const t = await one('SELECT * FROM cons_tarefas WHERE id=$1 AND company_id=$2 AND NOT arquivada', [Number(req.params.id), u.company_id]);
    if (!t) throw new HttpError(404, 'Tarefa não encontrada');
    await exigeCliente(u, t.business_id);
    const b = req.body || {};
    if (b.feita !== undefined) await pool.query('UPDATE cons_tarefas SET feita_em=$2, feita_por=$3 WHERE id=$1', [t.id, b.feita ? new Date() : null, b.feita ? u.id : null]);
    if (u.role !== 'client') {
      if (b.titulo !== undefined) { const ti = String(b.titulo).trim().slice(0, 300); if (!ti) throw new HttpError(400, 'Informe a tarefa'); await pool.query('UPDATE cons_tarefas SET titulo=$2 WHERE id=$1', [t.id, ti]); }
      if (b.descricao !== undefined) await pool.query('UPDATE cons_tarefas SET descricao=$2 WHERE id=$1', [t.id, String(b.descricao || '').slice(0, 4000) || null]);
      if (b.prazo !== undefined) await pool.query('UPDATE cons_tarefas SET prazo=$2 WHERE id=$1', [t.id, /^\d{4}-\d{2}-\d{2}$/.test(b.prazo || '') ? b.prazo : null]);
      // "excluir" só tira da lista (fica guardada)
      if (b.arquivar) await pool.query('UPDATE cons_tarefas SET arquivada=true WHERE id=$1', [t.id]);
    }
    res.json({ ok: true });
  }));
}
