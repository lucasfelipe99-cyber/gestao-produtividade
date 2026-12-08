// Ficha do produto: uma por SKU de cada cliente. Feita pelo agente Ficha técnica do produto com o Claude, aprovada pelo gestor
// (ou automática pela curva) e usada por todos os anúncios daquele SKU e pelos outros agentes.
import { SO_ASSESSORIA } from './tipos.js';
import { pool, broadcast } from './db.js';

class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const Q = async (sql, p) => (await pool.query(sql, p)).rows;
const one = async (sql, p) => (await pool.query(sql, p)).rows[0];
export const skuNorm = (s) => String(s || '').trim().toLowerCase();
const hist = (who, what) => JSON.stringify([{ at: new Date().toISOString(), by: who, what }]);
const ABERTO = ['a_escrever', 'aguardando_aprovacao', 'revisao_grok'];

// sem ficha aprovada do SKU no sistema, nada disso é gerado: título e descrição, criar anúncio, fotos e clips
export const PRECISA_FICHA = ['texto', 'anuncio', 'foto', 'clip'];
export const TEM_FICHA_SQL = (a = 'i') => `EXISTS (SELECT 1 FROM product_sheets ps WHERE ps.business_id=${a}.business_id AND ps.sku_norm=lower(trim(${a}.sku)))`;
// liberado para o agente: tem a ficha do produto (quando precisa) e o anúncio não está excluído/fechado na plataforma
export const LIBERADO_SQL = (a = 'i') => `(${SO_ASSESSORIA(`${a}.business_id`)} AND (${a}.tab <> ALL('{${PRECISA_FICHA.join(',')}}'::text[]) OR ${TEM_FICHA_SQL(a)})
  AND (${a}.ad_id IS NULL OR NOT EXISTS (SELECT 1 FROM ads bloq WHERE bloq.id=${a}.ad_id AND bloq.plat_status IN ('excluido','nao_encontrado'))))`;
export async function temFicha(businessId, sku) { return !!(sku && String(sku).trim() && await fichaDoSku(businessId, sku)); }

// todo pedido de título e descrição leva também a ficha técnica da plataforma (o marketplace) daquele anúncio
export async function garantirFichaPlataforma(companyId) {
  const r = await pool.query(`UPDATE gc_items SET data = jsonb_set(COALESCE(data,'{}'::jsonb), '{faltam}', COALESCE(data->'faltam','[]'::jsonb) || '[{"k":"ficha","l":"Ficha técnica da plataforma"}]'::jsonb),
      history = history || $2::jsonb, updated_at=now()
    WHERE company_id=$1 AND tab='texto' AND stage='a_escrever' AND ad_id IS NOT NULL
      AND NOT (COALESCE(data->'faltam','[]'::jsonb) @> '[{"k":"ficha"}]'::jsonb) AND NOT (COALESCE(data->'partes','{}'::jsonb) ? 'ficha')`,
  [companyId, hist('Sistema', 'Incluiu a ficha técnica da plataforma (o marketplace) neste pedido')]);
  return r.rowCount;
}

// itens esperando ficha: pede a ficha do SKU sozinho (não repete se a ficha foi descartada nos últimos 7 dias)
export async function pedirFichasFaltantes(companyId) {
  const ads = (await Q(`SELECT DISTINCT ON (i.business_id, lower(trim(i.sku))) i.ad_id FROM gc_items i
    WHERE i.company_id=$1 AND i.tab = ANY($2) AND i.ad_id IS NOT NULL AND coalesce(trim(i.sku),'') <> ''
      AND i.stage NOT IN ('aprovado','no_ar','descartado','aplicado','concluido','enviado','na_fila') AND NOT ${TEM_FICHA_SQL('i')}
      AND NOT EXISTS (SELECT 1 FROM gc_items f WHERE f.company_id=i.company_id AND f.tab='ficha' AND f.business_id=i.business_id AND lower(f.sku)=lower(trim(i.sku))
        AND (f.stage = ANY($3) OR (f.stage='descartado' AND f.updated_at > now() - interval '7 days')))`, [companyId, PRECISA_FICHA, ABERTO])).map((r) => r.ad_id);
  if (!ads.length) return 0;
  const r = await pedirFichas(companyId, ads, 'Sistema (falta a ficha do produto)');
  if (r.criados) import('./agentapi.js').then((m) => m.avisarAgente(companyId, 'ficha', { fichas_pedidas: r.criados })).catch(() => {});
  return r.criados;
}

// campos sugeridos (o agente pode mandar outros; a tela mostra todos)
export const CAMPOS_FICHA = [
  ['resumo', 'Resumo do produto'], ['marca', 'Marca'], ['modelo', 'Modelo'], ['ean', 'EAN / GTIN'], ['categoria', 'Categoria sugerida'], ['tipo', 'O que é'],
  ['dimensoes_produto', 'Dimensões do produto'], ['peso_produto', 'Peso do produto'], ['dimensoes_embalagem', 'Dimensões da embalagem'], ['peso_embalagem', 'Peso da embalagem'],
  ['material', 'Material / composição'], ['cor', 'Cor'], ['voltagem', 'Voltagem'], ['conteudo_embalagem', 'Conteúdo da embalagem'], ['garantia', 'Garantia'], ['origem', 'Origem'], ['certificacoes', 'Certificações e registros'], ['compatibilidade', 'Compatibilidade'], ['variacoes', 'Variações (cor, tamanho, kit)'],
  ['especificacoes', 'Especificações técnicas'], ['diferenciais', 'Diferenciais'], ['publico', 'Para quem é'], ['usos', 'Como e onde usar'],
  ['cuidados', 'Cuidados, segurança e restrições'], ['argumentos_venda', 'Argumentos de venda'], ['objecoes', 'Dúvidas e objeções (com respostas)'], ['perguntas_frequentes', 'Perguntas frequentes'], ['regras_marketplace', 'Atenções por marketplace'], ['palavras_chave', 'Palavras-chave (JoomPulse)'], ['concorrentes', 'Concorrentes de referência'], ['fontes', 'Fontes dos dados'], ['pendencias', 'O que não foi possível confirmar'],
];

export async function fichaDoSku(businessId, sku) {
  return one('SELECT * FROM product_sheets WHERE business_id=$1 AND sku_norm=$2', [businessId, skuNorm(sku)]);
}

// pede a ficha de cada SKU (um item por cliente + SKU, sem duplicar o que já está aberto)
export async function pedirFichas(companyId, adIds, quem) {
  const ads = await Q(`SELECT id, business_id, channel_id, sku, title FROM ads WHERE company_id=$1 AND id = ANY($2::int[]) AND NOT archived AND coalesce(trim(sku),'') <> ''`, [companyId, adIds]);
  const porSku = {};
  for (const a of ads) (porSku[`${a.business_id}|${skuNorm(a.sku)}`] = porSku[`${a.business_id}|${skuNorm(a.sku)}`] || []).push(a);
  let criados = 0, ja = 0;
  for (const lista of Object.values(porSku)) {
    const a = lista[0];
    // anúncio que representa o SKU: o que mais vendeu nos últimos 30 dias (é a curva dele que decide se precisa de aprovação)
    const best = (await one(`SELECT a.id, a.channel_id FROM ads a LEFT JOIN sales_daily s ON s.ad_id=a.id AND s.day > now()::date - 30
      WHERE a.business_id=$1 AND lower(trim(a.sku))=$2 AND NOT a.archived GROUP BY a.id ORDER BY coalesce(sum(s.gross),0) DESC, a.id LIMIT 1`, [a.business_id, skuNorm(a.sku)])) || a;
    const aberto = await one(`SELECT id FROM gc_items WHERE company_id=$1 AND tab='ficha' AND business_id=$2 AND lower(sku)=$3 AND stage = ANY($4::text[])`, [companyId, a.business_id, skuNorm(a.sku), ABERTO]);
    if (aberto) { ja++; continue; }
    const atual = await fichaDoSku(a.business_id, a.sku);
    await pool.query(`INSERT INTO gc_items (company_id, tab, kind, business_id, channel_id, ad_id, sku, title, stage, data, history) VALUES ($1,'ficha',$2,$3,$4,$5,$6,$7,'a_escrever',$8,$9)`,
      [companyId, atual ? 'atualizar' : 'ficha', a.business_id, best.channel_id || a.channel_id, best.id || a.id, a.sku.trim(), a.title || a.sku,
        JSON.stringify({ anuncios: lista.map((x) => x.id), ficha_atual: atual?.conteudo || null, campos: CAMPOS_FICHA.map(([k, l]) => ({ k, l })) }), hist(quem, atual ? 'Pediu nova versão da ficha do produto' : 'Pediu a ficha do produto')]);
    criados++;
  }
  return { criados, ja_abertos: ja, sem_sku: adIds.length - ads.length };
}

// ficha aprovada → salva para o SKU (todos os anúncios desse SKU passam a usar)
export async function salvarFicha(it, quem) {
  const conteudo = it.data?.ficha;
  if (!conteudo || typeof conteudo !== 'object') return;
  const atual = await fichaDoSku(it.business_id, it.sku);
  if (atual) {
    await pool.query(`UPDATE product_sheets SET conteudo=$2, versao=versao+1, historico = (historico || $3::jsonb), feita_por=$4, aprovada_por=$5, aprovada_em=now(), updated_at=now() WHERE id=$1`,
      [atual.id, JSON.stringify(conteudo), JSON.stringify([{ versao: atual.versao, conteudo: atual.conteudo, aprovada_por: atual.aprovada_por, aprovada_em: atual.aprovada_em }]), it.data?.feita_por || 'Ficha técnica do produto', quem]);
  } else {
    await pool.query(`INSERT INTO product_sheets (company_id, business_id, sku, sku_norm, conteudo, feita_por, aprovada_por, aprovada_em) VALUES ($1,$2,$3,$4,$5,$6,$7,now())`,
      [it.company_id, it.business_id, it.sku, skuNorm(it.sku), JSON.stringify(conteudo), it.data?.feita_por || 'Criar anúncio', quem]);
  }
  broadcast(it.company_id, { type: 'ads' });
  // a ficha liberou o SKU: avisa os agentes que estavam esperando por ela
  import('./agentapi.js').then((m) => { for (const f of ['texto', 'fotos', 'clips', 'anuncios']) m.avisarAgente(it.company_id, f, { ficha_aprovada: it.sku, cliente_id: it.business_id }).catch(() => {}); }).catch(() => {});
}

export function registerFichas(app) {
  // situação da ficha de cada SKU (para a coluna da página Anúncios)
  app.get('/api/product-sheets', wrap(async (req, res) => {
    const u = req.user;
    const rows = await Q(`SELECT business_id, sku_norm, versao, aprovada_em, aprovada_por FROM product_sheets WHERE company_id=$1`, [u.company_id]);
    const abertos = await Q(`SELECT business_id, lower(sku) AS sku_norm, stage FROM gc_items WHERE company_id=$1 AND tab='ficha' AND stage = ANY($2::text[])`, [u.company_id, ABERTO]);
    const ok = (b) => !u.scope || u.scope.includes(b);
    res.json({ fichas: rows.filter((r) => ok(r.business_id)), abertos: abertos.filter((r) => ok(r.business_id)) });
  }));
  app.get('/api/product-sheets/:business/:sku', wrap(async (req, res) => {
    const u = req.user; const bid = parseInt(req.params.business, 10);
    if (u.scope && !u.scope.includes(bid)) throw new HttpError(404, 'Não encontrada');
    const f = await one('SELECT * FROM product_sheets WHERE company_id=$1 AND business_id=$2 AND sku_norm=$3', [u.company_id, bid, skuNorm(req.params.sku)]);
    const aberto = await one(`SELECT id, stage FROM gc_items WHERE company_id=$1 AND tab='ficha' AND business_id=$2 AND lower(sku)=$3 AND stage = ANY($4::text[])`, [u.company_id, bid, skuNorm(req.params.sku), ABERTO]);
    const anuncios = await Q(`SELECT a.id, a.ad_code, c.name AS canal FROM ads a JOIN channels c ON c.id=a.channel_id WHERE a.business_id=$1 AND lower(trim(a.sku))=$2 AND NOT a.archived`, [bid, skuNorm(req.params.sku)]);
    res.json({ ficha: f || null, aberto: aberto || null, anuncios, campos: CAMPOS_FICHA });
  }));
  app.post('/api/product-sheets/request', wrap(async (req, res) => {
    const u = req.user; if (u.role === 'client') throw new HttpError(403, 'Sem permissão');
    const ids = [...new Set((req.body?.ad_ids || []).map((x) => parseInt(x, 10)).filter(Boolean))].slice(0, 5000);
    if (!ids.length) throw new HttpError(400, 'Escolha os anúncios');
    const r = await pedirFichas(u.company_id, ids, u.name);
    broadcast(u.company_id, { type: 'gc' });
    if (r.criados) import('./agentapi.js').then((m) => m.avisarAgente(u.company_id, 'ficha', { fichas_pedidas: r.criados })).catch(() => {});
    res.json({ ok: true, ...r });
  }));
}
