// Cadastro dos anúncios pela API das plataformas (lida pelo Relatório de Vendas): a fonte do ID, título, link, conta e SKU.
// As vendas continuam vindo do Dashboard. Regras:
//  - anúncio da plataforma que não está na base: cadastra (com o SKU da plataforma), sem checklist marcado;
//  - já está na base: a API vale para título e link (o status já é gravado à parte);
//  - SKU: a plataforma corrige o que está vazio ou é marcador ("SKU", "-", o próprio ID); SKU diferente de verdade NÃO é
//    trocado sozinho (a ficha do produto e os agentes usam o SKU) — fica guardado em sku_api e a tela mostra a diferença;
//    SKU corrigido à mão no Gestão (sku_manual) nunca é trocado.
//  - nada é apagado; anúncio arquivado não volta.
import { pool, broadcast } from './db.js';

const Q = async (sql, p = []) => (await pool.query(sql, p)).rows;
const norm = (x) => String(x || '').replace(/[^A-Za-z0-9]/g, '').toLowerCase();
const normCode = (c) => (c ? String(c).trim().toUpperCase().replace(/^MLB[-_ ]/, 'MLB') : null);
const limpo = (x) => { const t = String(x ?? '').trim(); return t ? t.slice(0, 120) : null; };
export const skuMarcador = (sku, code) => { const t = String(sku ?? '').trim().toLowerCase(); return !t || ['sku', 'sem sku', '-', '--', '0', 'n/a', 'na', 'null', 'undefined'].includes(t) || norm(t) === norm(code); };

export async function cadastrarDaApi(acc, itens) {
  const base = await Q('SELECT id, ad_code, sku, title, link, sku_api, sku_manual, archived FROM ads WHERE account_id=$1', [acc.id]);
  const porCodigo = new Map(); for (const a of base) if (a.ad_code) porCodigo.set(norm(a.ad_code), a);
  const out = { novos: 0, atualizados: 0, sku_corrigido: 0, sku_diferente: 0 };
  for (const l of itens || []) {
    if (!l.id) continue;
    const a = porCodigo.get(norm(l.id));
    const skuApi = limpo(l.sku);
    if (!a) {
      await pool.query(`INSERT INTO ads (company_id, business_id, channel_id, account_id, ad_code, link, sku, title, sku_api, origem, legacy, responsible_id)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$7,'api','{"from":"api"}'::jsonb,(SELECT ad_user_id FROM client_channel_owners WHERE business_id=$2 AND channel_id=$3))`,
      [acc.company_id, acc.business_id, acc.channel_id, acc.id, normCode(l.id), l.link || null, skuMarcador(skuApi, l.id) ? null : skuApi, limpo(l.titulo) ? String(l.titulo).slice(0, 500) : null]);
      out.novos++; continue;
    }
    if (a.archived) continue;
    const set = []; const p = [a.id]; const put = (c, v) => { p.push(v); set.push(`${c}=$${p.length}`); };
    if (l.titulo && l.titulo !== a.title) put('title', String(l.titulo).slice(0, 500));
    if (l.link && l.link !== a.link) put('link', l.link);
    if (skuApi !== a.sku_api) put('sku_api', skuApi);
    if (skuApi && !skuMarcador(skuApi, l.id) && !a.sku_manual && norm(skuApi) !== norm(a.sku)) {
      if (skuMarcador(a.sku, a.ad_code)) { put('sku', skuApi); out.sku_corrigido++; } else out.sku_diferente++;
    }
    if (set.length) { await pool.query(`UPDATE ads SET ${set.join(', ')}, updated_at=now() WHERE id=$1`, p); out.atualizados++; }
  }
  if (out.novos || out.atualizados) broadcast(acc.company_id, { type: 'ads' });
  return out;
}
