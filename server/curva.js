// Curva ABC em 7 faixas: A+, A-, B+, B-, C+, C- e sem curva (sem venda no período).
// Ordena os anúncios do cliente por faturamento e olha a participação acumulada ANTES de cada um.
import { pool } from './db.js';

export const DEFAULT_ABC = { ap: 50, a: 80, bp: 90, b: 95, cp: 98 };
export const FAIXAS = ['A+', 'A-', 'B+', 'B-', 'C+', 'C-', 'S'];
// só estas curvas passam pela aprovação do gestor; B- para baixo e sem curva os agentes seguem sozinhos
export const PRECISA_APROVAR = new Set(['A+', 'A-', 'B+']);
export const precisaAprovar = (curva) => PRECISA_APROVAR.has(curva);

export function normAbc(x) {
  const v = { ...DEFAULT_ABC, ...(x || {}) };
  const n = (k) => Number(v[k]);
  // configuração antiga só tinha A e B: completa as faixas novas dentro delas
  if (!(n('ap') < n('a'))) v.ap = Math.round(n('a') * 0.625);
  if (!(n('bp') > n('a') && n('bp') < n('b'))) v.bp = Math.round((n('a') + n('b')) / 2);
  if (!(n('cp') > n('b') && n('cp') < 100)) v.cp = Math.min(99, Math.round((n('b') + 100) / 2) + 1);
  return { ap: n('ap'), a: n('a'), bp: n('bp'), b: n('b'), cp: n('cp') };
}
export function faixa(antes, abc) {
  return antes < abc.ap ? 'A+' : antes < abc.a ? 'A-' : antes < abc.bp ? 'B+' : antes < abc.b ? 'B-' : antes < abc.cp ? 'C+' : 'C-';
}
export async function abcDaEmpresa(companyId) {
  const r = (await pool.query('SELECT abc FROM company_settings WHERE company_id=$1', [companyId])).rows[0];
  return normAbc(r?.abc);
}
// rows: [{ ad_id, business_id, channel_id, account_id, fat }] → Map(ad_id → faixa).
// A curva é de cada conta de cada marketplace (o mesmo produto pode ser A+ no Mercado Livre e C- na Shopee); quem não vendeu fica 'S'.
export const grupoCurva = (r) => (r.account_id ? `a${r.account_id}` : `b${r.business_id}:${r.channel_id}`);
export function curvasPorConta(rows, abc) {
  const by = {}; for (const r of rows) (by[grupoCurva(r)] = by[grupoCurva(r)] || []).push(r);
  const out = new Map();
  for (const list of Object.values(by)) {
    const sold = list.filter((r) => (r.fat || 0) > 0).sort((x, y) => y.fat - x.fat);
    const total = sold.reduce((a, r) => a + r.fat, 0); let cum = 0;
    for (const r of sold) { out.set(r.ad_id, faixa((cum / total) * 100, abc)); cum += r.fat; }
  }
  return out;
}
export const curvasPorCliente = curvasPorConta; // nome antigo
export const curvaLabel = (c) => (c === 'S' || !c ? 'sem curva' : c);
