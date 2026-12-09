// Status do anúncio na plataforma (lido pela API do Relatório de Vendas): ativo, pausado, em revisão, inativo, excluído.
// Anúncio excluído/fechado (ou que não existe mais na conta) não recebe trabalho dos agentes e não pode ser aprovado para subir.
import { pool } from './db.js';

const Q = async (sql, p = []) => (await pool.query(sql, p)).rows;
export const BLOQUEADOS = ['excluido', 'nao_encontrado'];
// anúncio liberado para os agentes e para o envio (sem status lido = liberado)
export const AD_LIBERADO_SQL = (a = 'a') => `coalesce(${a}.plat_status, '') <> ALL('{${BLOQUEADOS.join(',')}}'::text[])`;

// situacao: o status já normalizado pelo Relatório de Vendas (todos os canais). Sem ela, lê o status cru de cada plataforma.
const SITUACAO = { ativo: 'ativo', pausado: 'pausado', em_revisao: 'em_revisao', inativo: 'inativo', excluido: 'excluido', incompleto: 'pausado', rascunho: 'pausado' };
export function normalizarStatus(raw, sub, situacao) {
  if (situacao && SITUACAO[String(situacao).toLowerCase()]) return SITUACAO[String(situacao).toLowerCase()];
  const s = String(raw || '').trim().toLowerCase();
  const subs = (Array.isArray(sub) ? sub : sub ? [sub] : []).map((x) => String(x).toLowerCase());
  if (!s) return null;
  // TikTok Shop e Amazon (status cru)
  if (s === 'activate') return 'ativo';
  if (['seller_deactivated', 'draft'].includes(s)) return 'pausado';
  if (s === 'pending') return 'em_revisao';
  if (['failed', 'platform_deactivated', 'freeze'].includes(s)) return 'inativo';
  if (s.split(/[,\s]+/).includes('buyable')) return 'ativo';
  if (subs.includes('deleted') || ['closed', 'deleted', 'seller_delete', 'shopee_delete', 'excluido', 'excluído'].includes(s)) return 'excluido';
  if (['active', 'normal', 'ativo', 'published', 'publicado'].includes(s)) return 'ativo';
  if (['paused', 'unlist', 'pausado'].includes(s)) return 'pausado';
  if (['under_review', 'reviewing', 'em_revisao'].includes(s)) return 'em_revisao';
  if (['inactive', 'banned', 'inativo', 'blocked'].includes(s)) return 'inativo';
  return 'inativo';
}
export async function gravarStatus(adId, raw, sub, situacao) {
  const k = raw === 'nao_encontrado' ? 'nao_encontrado' : normalizarStatus(raw, sub, situacao);
  if (!adId || !k) return null;
  const subs = Array.isArray(sub) ? sub : sub ? [sub] : [];
  // incompleto/rascunho seguram o trabalho como pausado: o motivo vai junto
  if (['incompleto', 'rascunho'].includes(String(situacao || '').toLowerCase()) && !subs.length) subs.push(situacao === 'rascunho' ? 'rascunho' : 'informação pendente pedida pela plataforma');
  await pool.query('UPDATE ads SET plat_status=$2, plat_status_raw=$3, plat_status_sub=$4, plat_status_at=now() WHERE id=$1',
    [adId, k, raw === 'nao_encontrado' ? null : String(raw), JSON.stringify(subs)]);
  return k;
}
// erro da leitura que quer dizer "esse anúncio não existe nesta conta" (e não falha de rede/token)
export const naoExiste = (erro) => /não encontrado nesta conta|não é desta conta|not.?found|item_not_found|does not exist|invalid item/i.test(String(erro || ''));

const norm = (x) => String(x || '').replace(/[^A-Za-z0-9]/g, '').toLowerCase();
// depois de ler a lista da conta (ativos e pausados): grava o status dos anúncios que vieram
export async function statusDaLista(accountId, itens) {
  const porId = new Map(itens.filter((l) => l.id).map((l) => [norm(l.id), l]));
  const ads = await Q('SELECT id, ad_code, plat_status, plat_status_raw FROM ads WHERE account_id=$1 AND NOT archived AND coalesce(ad_code, \'\') <> \'\'', [accountId]);
  let fora = 0;
  for (const a of ads) {
    const l = porId.get(norm(a.ad_code));
    if (l) {
      if (String(l.status || '') !== String(a.plat_status_raw || '') || (l.situacao && normalizarStatus(null, null, l.situacao) !== a.plat_status)) await gravarStatus(a.id, l.status, l.sub_status, l.situacao);
      if (/^https:\/\//.test(l.link || '')) await pool.query(`UPDATE ads SET link=$2 WHERE id=$1 AND coalesce(link,'')=''`, [a.id, l.link]);
    }
    else fora++;
  }
  return { fora };
}
// os que não vieram na lista (podem estar inativos, em revisão ou excluídos): confere um por um, devagar
export async function conferirForaDaLista(companyId, { limite = 150, pausaMs = 800 } = {}) {
  const { detalheAnuncio } = await import('./relatorios.js');
  const ads = await Q(`SELECT a.* FROM ads a JOIN mkt_accounts m ON m.id=a.account_id AND m.rv_conta IS NOT NULL AND m.rv_sync_at IS NOT NULL
    WHERE a.company_id=$1 AND NOT a.archived AND coalesce(a.ad_code, '') <> ''
      AND NOT EXISTS (SELECT 1 FROM platform_listings l WHERE l.account_id=a.account_id AND l.removed_at IS NULL
        AND lower(regexp_replace(l.item_id,'[^A-Za-z0-9]','','g')) = lower(regexp_replace(a.ad_code,'[^A-Za-z0-9]','','g')))
      AND (a.plat_status_at IS NULL OR a.plat_status_at < now() - interval '3 days')
    ORDER BY a.plat_status_at NULLS FIRST, a.id LIMIT $2`, [companyId, limite]);
  let n = 0;
  for (const a of ads) {
    try {
      const r = await detalheAnuncio(a); // já grava o status
      if (!r.ok && naoExiste(r.erro)) await gravarStatus(a.id, 'nao_encontrado');
      n++;
    } catch { /* tenta na próxima */ }
    await new Promise((ok) => setTimeout(ok, pausaMs));
  }
  return n;
}

// na subida do servidor: preenche o status dos anúncios a partir da última leitura e confere os que ficaram de fora
export async function statusInicial() {
  const rows = await Q(`SELECT a.id, l.status, l.data->'sub_status' AS sub FROM ads a
    JOIN LATERAL (SELECT * FROM platform_listings l WHERE l.account_id=a.account_id
      AND lower(regexp_replace(l.item_id,'[^A-Za-z0-9]','','g')) = lower(regexp_replace(a.ad_code,'[^A-Za-z0-9]','','g')) ORDER BY l.removed_at NULLS FIRST LIMIT 1) l ON true
    WHERE a.plat_status IS NULL AND NOT a.archived AND coalesce(a.ad_code,'') <> '' AND l.removed_at IS NULL AND l.status IS NOT NULL`);
  for (const r of rows) await gravarStatus(r.id, r.status, r.sub);
  if (rows.length) console.log(`[status anúncios] ${rows.length} anúncio(s) com status da última leitura`);
  for (const c of await Q('SELECT DISTINCT company_id FROM mkt_accounts WHERE rv_conta IS NOT NULL AND rv_sync_at IS NOT NULL')) {
    const n = await conferirForaDaLista(c.company_id).catch(() => 0);
    if (n) { console.log(`[status anúncios] empresa ${c.company_id}: ${n} conferido(s) fora da lista`); (await import('./db.js')).broadcast(c.company_id, { type: 'ads' }); }
  }
}
