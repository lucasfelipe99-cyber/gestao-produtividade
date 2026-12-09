// Trava pelo status do anúncio na plataforma, ANTES dos agentes (evita gasto à toa):
// - excluído, inativo ou que não existe mais na conta → o trabalho é recusado direto (descartado, com o motivo; nada é apagado);
// - pausado → o trabalho sai da fila do agente e espera o gestor liberar ("Pausado: liberar?"), com o motivo da pausa.
// Fotos e clips são do SKU: só param se nenhum anúncio do SKU estiver vivo / ativo (senão passam para um anúncio vivo do SKU).
import { pool, broadcast } from './db.js';

const Q = async (sql, p) => (await pool.query(sql, p)).rows;
const hist = (who, what) => JSON.stringify([{ at: new Date().toISOString(), by: who, what }]);
export const MORTOS = ['excluido', 'inativo', 'nao_encontrado'];
export const LIBERAR = 'liberar_pausado';
// etapas em que o trabalho ainda está com o sistema/agentes (antes de chegar para o gestor)
const NAO_MEXE = ['aguardando_aprovacao', 'aprovar_capa', 'aprovar_fotos', LIBERAR, 'aprovado', 'no_ar', 'descartado', 'aplicado', 'recusada', 'aprovada', 'nao_escolhida', 'fora_margem', 'concluido', 'revisao_grok'];
const TABS = ['texto', 'anuncio', 'foto', 'clip', 'promo', 'ads'];
const NOME_ST = { excluido: 'excluído na plataforma', inativo: 'inativo na plataforma', nao_encontrado: 'não existe mais na conta' };

// motivos da pausa que a plataforma informa (Mercado Livre manda em sub_status)
const MOTIVO = {
  out_of_stock: 'sem estoque', held: 'retido pela plataforma', freezed: 'congelado pela plataforma', suspended: 'suspenso pela plataforma',
  forbidden: 'proibido pela plataforma', under_review: 'em revisão pela plataforma', waiting_for_patch: 'aguardando correção pedida pela plataforma',
  picture_download_pending: 'fotos ainda sendo baixadas', warning: 'com advertência da plataforma', expired: 'expirado', deleted: 'excluído',
  pending_documentation: 'documentação pendente', moderation: 'em moderação', banned: 'banido', unlisted: 'fora da listagem',
};
export function motivoPausa(raw, sub) {
  const subs = (Array.isArray(sub) ? sub : sub ? [sub] : []).map(String).filter(Boolean);
  if (!subs.length) return 'Pausado na plataforma (a plataforma não informou o motivo; pode ter sido pausado pelo vendedor)';
  const traduz = (s) => { const k = s.trim().toLowerCase().replace(/\s+/g, '_'); return MOTIVO[k] || (/seller|vendedor/.test(k) ? 'pausado pelo vendedor' : /stock|estoque/.test(k) ? 'sem estoque' : s.replace(/_/g, ' ')); };
  return `Pausado na plataforma: ${[...new Set(subs.map(traduz))].join(', ')}`;
}

const ultima = new Map();
export async function travarPorStatus(companyId, { forcar = false } = {}) {
  if (!forcar && Date.now() - (ultima.get(companyId) || 0) < 60_000) return { recusados: 0, pausados: 0, liberados: 0 };
  ultima.set(companyId, Date.now());
  const agora = new Date().toISOString();
  let recusados = 0, pausados = 0, liberados = 0;

  // foto e clip: se o anúncio do trabalho morreu mas o SKU tem outro anúncio vivo, o trabalho passa para ele
  await pool.query(`UPDATE gc_items i SET ad_id = (SELECT a2.id FROM ads a2 WHERE a2.business_id=i.business_id AND lower(trim(a2.sku))=lower(trim(i.sku)) AND NOT a2.archived
      AND coalesce(a2.ad_code,'') <> '' AND coalesce(a2.plat_status,'') <> ALL($2::text[]) ORDER BY (a2.plat_status='ativo') DESC, a2.id LIMIT 1), channel_id = coalesce((SELECT a2.channel_id FROM ads a2 WHERE a2.business_id=i.business_id AND lower(trim(a2.sku))=lower(trim(i.sku)) AND NOT a2.archived
      AND coalesce(a2.ad_code,'') <> '' AND coalesce(a2.plat_status,'') <> ALL($2::text[]) ORDER BY (a2.plat_status='ativo') DESC, a2.id LIMIT 1), i.channel_id)
    FROM ads a WHERE a.id=i.ad_id AND i.company_id=$1 AND i.tab IN ('foto','clip') AND a.plat_status = ANY($2::text[]) AND i.stage <> ALL($3::text[])
      AND EXISTS (SELECT 1 FROM ads a2 WHERE a2.business_id=i.business_id AND lower(trim(a2.sku))=lower(trim(i.sku)) AND NOT a2.archived AND coalesce(a2.ad_code,'') <> '' AND coalesce(a2.plat_status,'') <> ALL($2::text[]))`,
  [companyId, MORTOS, NAO_MEXE]);

  // 1) excluído / inativo / não existe mais → recusado direto
  for (const it of await Q(`SELECT i.id, i.tab, a.plat_status FROM gc_items i JOIN ads a ON a.id=i.ad_id
      WHERE i.company_id=$1 AND i.tab = ANY($2::text[]) AND a.plat_status = ANY($3::text[]) AND i.stage <> ALL($4::text[])`, [companyId, TABS, MORTOS, NAO_MEXE.filter((s) => s !== LIBERAR)])) {
    await pool.query(`UPDATE gc_items SET stage='descartado', data = data || $2::jsonb, history = history || $3::jsonb, updated_at=now() WHERE id=$1`,
      [it.id, JSON.stringify({ recusado_por_status: { status: it.plat_status, em: agora } }), hist('Sistema', `Recusado direto: o anúncio está ${NOME_ST[it.plat_status] || it.plat_status}. Não vai para os agentes.`)]);
    recusados++;
  }

  // 2) pausado (e sem liberação) → espera o gestor liberar, com o motivo
  for (const it of await Q(`SELECT i.id, i.tab, i.stage, i.business_id, i.sku, a.plat_status_raw, a.plat_status_sub FROM gc_items i JOIN ads a ON a.id=i.ad_id
      WHERE i.company_id=$1 AND i.tab = ANY($2::text[]) AND a.plat_status='pausado' AND i.stage <> ALL($3::text[]) AND NOT (i.data ? 'liberado_pausado')
        AND NOT (i.tab IN ('foto','clip') AND EXISTS (SELECT 1 FROM ads a2 WHERE a2.business_id=i.business_id AND lower(trim(a2.sku))=lower(trim(i.sku)) AND NOT a2.archived AND a2.plat_status IN ('ativo','em_revisao')))`,
  [companyId, TABS, NAO_MEXE])) {
    const motivo = motivoPausa(it.plat_status_raw, it.plat_status_sub);
    await pool.query(`UPDATE gc_items SET stage=$2, data = data || $3::jsonb, history = history || $4::jsonb, updated_at=now() WHERE id=$1`,
      [it.id, LIBERAR, JSON.stringify({ stage_antes: it.stage, pausa: { motivo, sub: it.plat_status_sub || [], em: agora } }), hist('Sistema', `${motivo}. Saiu da fila do agente: espera você liberar.`)]);
    pausados++;
  }

  // 3) anúncio voltou a ficar ativo → o trabalho volta sozinho para o agente
  for (const it of await Q(`SELECT i.id, i.data->>'stage_antes' AS antes FROM gc_items i LEFT JOIN ads a ON a.id=i.ad_id
      WHERE i.company_id=$1 AND i.stage=$2 AND (a.plat_status IN ('ativo','em_revisao') OR (i.tab IN ('foto','clip') AND EXISTS (SELECT 1 FROM ads a2 WHERE a2.business_id=i.business_id AND lower(trim(a2.sku))=lower(trim(i.sku)) AND NOT a2.archived AND a2.plat_status IN ('ativo','em_revisao'))))`, [companyId, LIBERAR])) {
    await pool.query(`UPDATE gc_items SET stage=$2, history = history || $3::jsonb, updated_at=now() WHERE id=$1`,
      [it.id, it.antes || 'a_escrever', hist('Sistema', 'O anúncio voltou a ficar ativo: voltou para o agente')]);
    liberados++;
  }
  if (recusados || pausados || liberados) broadcast(companyId, { type: 'gc' });
  return { recusados, pausados, liberados };
}

export async function travarTodas() {
  for (const c of await Q('SELECT id FROM companies')) {
    try { const r = await travarPorStatus(c.id, { forcar: true }); if (r.recusados || r.pausados || r.liberados) console.log(`[trava por status] empresa ${c.id}: ${r.recusados} recusado(s), ${r.pausados} pausado(s) esperando liberação, ${r.liberados} voltaram`); }
    catch (e) { console.error('[trava por status]', e.message); }
  }
}
