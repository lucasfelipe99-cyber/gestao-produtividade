// Mistura de clientes: cada cliente é um ambiente separado.
// - relatorioMistura(): só leitura — mostra no log as contas que têm anúncios com o mesmo ID de anúncios de outro cliente.
// - corrigirPopperNaClick(): correção única da conta de TikTok "Popper" criada dentro da Click Piscinas pela importação de vendas.
//   Nada é apagado: as vendas vão para a quarentena (sales_quarentena), os anúncios são arquivados com o motivo,
//   a conta é desativada e os trabalhos dos agentes desses anúncios são descartados com o motivo.
import { pool } from './db.js';

const FINAIS = ['descartado', 'aprovado', 'no_ar', 'aplicado', 'concluido', 'recusada', 'aprovada', 'nao_escolhida', 'fora_margem'];

export async function relatorioMistura() {
  const { rows } = await pool.query(`
    SELECT b.name AS cliente, c.name AS canal, m.id AS conta_id, m.name AS conta, m.active AS ativa,
      count(DISTINCT upper(a.ad_code))::int AS anuncios,
      count(DISTINCT upper(a.ad_code)) FILTER (WHERE EXISTS (SELECT 1 FROM ads o WHERE o.company_id=a.company_id AND o.business_id <> a.business_id AND o.channel_id=a.channel_id
        AND NOT o.archived AND upper(o.ad_code)=upper(a.ad_code)))::int AS iguais_a_outro_cliente,
      (SELECT string_agg(DISTINCT ob.name, ', ') FROM ads o JOIN businesses ob ON ob.id=o.business_id JOIN ads x ON upper(x.ad_code)=upper(o.ad_code) AND x.account_id=m.id AND NOT x.archived
        WHERE o.business_id <> m.business_id AND o.channel_id=m.channel_id AND NOT o.archived) AS outros_clientes
    FROM mkt_accounts m JOIN businesses b ON b.id=m.business_id JOIN channels c ON c.id=m.channel_id
    JOIN ads a ON a.account_id=m.id AND NOT a.archived AND coalesce(a.ad_code,'') <> ''
    GROUP BY 1,2,3,4,5 HAVING count(*) FILTER (WHERE EXISTS (SELECT 1 FROM ads o WHERE o.company_id=a.company_id AND o.business_id <> a.business_id AND o.channel_id=a.channel_id
        AND NOT o.archived AND upper(o.ad_code)=upper(a.ad_code))) > 0
    ORDER BY 1,2,4`);
  if (!rows.length) console.log('[mistura] nenhuma conta com anúncios de outro cliente');
  for (const r of rows) console.log('[mistura]', JSON.stringify(r));
  return rows;
}

export async function corrigirPopperNaClick() {
  const contas = (await pool.query(`SELECT m.id, m.company_id, m.business_id, m.channel_id, m.name, b.name AS cliente FROM mkt_accounts m
      JOIN businesses b ON b.id=m.business_id JOIN channels c ON c.id=m.channel_id
      WHERE b.name ILIKE 'click%' AND c.name ILIKE '%tiktok%' AND lower(trim(m.name))='popper'`)).rows;
  for (const conta of contas) {
    const popper = (await pool.query(`SELECT id, name FROM businesses WHERE company_id=$1 AND name ILIKE 'popper%' AND id <> $2 ORDER BY archived, id LIMIT 1`, [conta.company_id, conta.business_id])).rows[0];
    if (!popper) { console.log('[correção mistura] Popper não encontrada; nada feito'); continue; }
    const c = await pool.connect();
    try {
      await c.query('BEGIN');
      const motivo = `Conta de outro cliente (${popper.name}) criada dentro da ${conta.cliente} pela importação de vendas`;
      // 1) vendas → quarentena (com a marca de quais a Popper já tem no mesmo dia, anúncio e origem)
      const vend = await c.query(`
        WITH mov AS (DELETE FROM sales_daily s WHERE s.account_id=$1 RETURNING s.*)
        INSERT INTO sales_quarentena (company_id, business_id, outro_business_id, channel_id, account_id, source_name, ad_code, sku, title, day, origin, valores, gross, tem_no_outro, motivo, origem)
        SELECT m.company_id, m.business_id, $2, m.channel_id, m.account_id, $3, m.ad_code, m.sku, m.title, m.day, m.origin,
          jsonb_build_object('qty',m.qty,'gross',m.gross,'cancel',m.cancel,'tax',m.tax,'commission',m.commission,'freight',m.freight,'ads_cost',m.ads_cost,'rebate',m.rebate,
            'affiliate_fee',m.affiliate_fee,'cogs',m.cogs,'ads_rev',m.ads_rev,'clicks',m.clicks,'visits',m.visits,'category',m.category,'import_id',m.import_id,'sales_daily_id',m.id),
          m.gross + m.cancel,
          EXISTS (SELECT 1 FROM sales_daily p WHERE p.business_id=$2 AND p.channel_id=m.channel_id AND upper(p.ad_code)=upper(m.ad_code) AND p.day=m.day AND p.origin=m.origin),
          $4, 'correcao'
        FROM mov m
        RETURNING gross, tem_no_outro`, [conta.id, popper.id, conta.name, motivo]);
      const linhas = vend.rowCount;
      const fat = vend.rows.reduce((s, r) => s + Number(r.gross), 0);
      const naPopper = vend.rows.filter((r) => r.tem_no_outro).length;
      // 2) trabalhos dos agentes desses anúncios → descartados com o motivo
      const trab = await c.query(`UPDATE gc_items i SET stage='descartado', data = i.data || $2::jsonb,
          history = i.history || jsonb_build_array(jsonb_build_object('at', now(), 'by', 'Sistema', 'what', $3::text)), updated_at=now()
        FROM ads a WHERE a.id=i.ad_id AND a.account_id=$1 AND i.stage <> ALL($4::text[])`,
        [conta.id, JSON.stringify({ descartado_mistura: { motivo, em: new Date().toISOString() } }), `Descartado: ${motivo}.`, FINAIS]);
      // 3) anúncios → arquivados com o motivo
      const ads = await c.query(`UPDATE ads SET archived=true, updated_at=now(),
          legacy = coalesce(legacy, '{}'::jsonb) || jsonb_build_object('arquivado_motivo', $2::text, 'arquivado_em', now(), 'pertence_a', $3::int)
        WHERE account_id=$1 AND NOT archived`, [conta.id, motivo, popper.id]);
      // 4) conta desativada (não recebe mais nada)
      await c.query('UPDATE mkt_accounts SET active=false WHERE id=$1', [conta.id]);
      await c.query('COMMIT');
      if (linhas || ads.rowCount || trab.rowCount) {
        console.log('[correção mistura]', JSON.stringify({ conta_id: conta.id, cliente: conta.cliente, conta: conta.name, pertence_a: popper.name,
          vendas_para_quarentena: linhas, faturamento: +fat.toFixed(2), dessas_a_popper_ja_tem: naPopper, anuncios_arquivados: ads.rowCount, trabalhos_descartados: trab.rowCount }));
      }
    } catch (e) {
      await c.query('ROLLBACK').catch(() => {});
      console.error('[correção mistura] NADA foi alterado:', e.message);
    } finally { c.release(); }
  }
}
