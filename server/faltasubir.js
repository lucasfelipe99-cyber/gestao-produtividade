// "Falta subir": SKU com anúncio vivo numa conta do cliente e sem anúncio vivo em outra conta dele.
// Cada linha pode ser duplicada (o agente 6 — Criar anúncio — adapta o anúncio base ao canal; você aprova; preço na aprovação)
// ou marcada "Não subir aqui" (com motivo; some da lista, não apaga nada). Não muda a aba Anúncios de hoje.
import { pool, broadcast } from './db.js';
import { inScope } from './scope.js';

class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const Q = async (sql, p) => (await pool.query(sql, p)).rows;
const one = async (sql, p) => (await pool.query(sql, p)).rows[0] || null;

// mesmo SKU escrito de jeitos diferentes ("8230-3 - KIT1" e "8230-3-KIT1"): compara sem espaços e sem diferença de maiúscula
export const skuNorm = (s) => String(s || '').toLowerCase().replace(/\s+/g, '');
const VIVO = ['ativo', 'pausado', 'em_revisao'];
// vivo = está na plataforma; canal sem leitura de status (TikTok, Amazon) conta pelo código do anúncio
const codigoReal = (c) => !!c && !/\s/.test(String(c).trim()) && String(c).trim().length >= 4;
const vivo = (a) => (a.plat_status ? VIVO.includes(a.plat_status) : codigoReal(a.ad_code));

export async function faltaSubir(u, { ocultos = false } = {}) {
  const cid = u.company_id;
  const contas = (await Q(`SELECT m.id, m.business_id, m.channel_id, m.name, c.name AS canal, c.color, b.name AS cliente
    FROM mkt_accounts m JOIN channels c ON c.id=m.channel_id AND NOT c.archived JOIN businesses b ON b.id=m.business_id AND NOT b.archived AND b.tipo='assessoria'
    WHERE m.company_id=$1 AND m.active`, [cid])).filter((c) => inScope(u, c.business_id));
  const bizIds = [...new Set(contas.map((c) => c.business_id))];
  if (!bizIds.length) return [];
  const ads = await Q(`SELECT id, business_id, account_id, channel_id, sku, ad_code, title, plat_status, link
    FROM ads WHERE company_id=$1 AND NOT archived AND business_id = ANY($2::int[])`, [cid, bizIds]);
  const vendas = new Map((await Q(`SELECT ad_id, sum(gross)::float AS fat, sum(qty)::float AS qtd FROM sales_daily
    WHERE company_id=$1 AND day >= (now() AT TIME ZONE 'America/Sao_Paulo')::date - 30 AND ad_id IS NOT NULL GROUP BY ad_id`, [cid])).map((r) => [r.ad_id, r]));
  const naoSubir = await Q(`SELECT n.id, n.account_id, n.sku_norm, n.sku, n.motivo, n.em, u.name AS por FROM ads_nao_subir n LEFT JOIN users u ON u.id=n.por WHERE n.company_id=$1 AND n.ativo`, [cid]);
  const ocultoDe = new Map(naoSubir.map((n) => [`${n.account_id}|${n.sku_norm}`, n]));
  const andamento = new Map((await Q(`SELECT id, stage, data->'duplicar'->>'conta_id' AS conta, data->'duplicar'->>'sku_norm' AS sku FROM gc_items
    WHERE company_id=$1 AND tab='anuncio' AND kind='duplicar' AND stage NOT IN ('descartado')`, [cid])).map((r) => [`${r.conta}|${r.sku}`, r]));
  const contaDe = new Map(contas.map((c) => [c.id, c]));
  // SKU → anúncios vivos (por cliente)
  const porSku = new Map();
  const temNaConta = new Set();
  for (const a of ads) {
    const s = skuNorm(a.sku);
    if (!s) continue;
    // inativo (bloqueado) ainda existe na conta: não é "falta subir", mas também não serve de base
    if (a.plat_status === 'inativo') { temNaConta.add(`${a.account_id}|${s}`); continue; }
    if (!vivo(a)) continue;
    temNaConta.add(`${a.account_id}|${s}`);
    const k = `${a.business_id}|${s}`;
    if (!porSku.has(k)) porSku.set(k, []);
    const c = contaDe.get(a.account_id);
    porSku.get(k).push({ ad_id: a.id, sku: a.sku, titulo: a.title, ad_code: a.ad_code, status: a.plat_status || 'sem leitura', link: a.link,
      conta_id: a.account_id, conta: c?.name, marketplace: c?.canal, fat30: vendas.get(a.id)?.fat || 0, qtd30: vendas.get(a.id)?.qtd || 0 });
  }
  // linhas planejadas (sem código de anúncio, ou com anotação no lugar do código) também são "falta subir" naquela conta
  const planejadas = new Map();
  for (const a of ads) {
    const s = skuNorm(a.sku);
    if (!s || a.plat_status || codigoReal(a.ad_code) || !contaDe.has(a.account_id)) continue;
    const k = `${a.account_id}|${s}`;
    if (!planejadas.has(k)) planejadas.set(k, { ad_id: a.id, anotacao: String(a.ad_code || '').trim() || null, sku: a.sku, titulo: a.title, business_id: a.business_id });
  }
  const linhas = [];
  const feitas = new Set();
  for (const [k, bases] of porSku) {
    const bid = Number(k.split('|')[0]), s = k.slice(k.indexOf('|') + 1);
    bases.sort((x, y) => y.fat30 - x.fat30);
    for (const c of contas.filter((x) => x.business_id === bid)) {
      if (temNaConta.has(`${c.id}|${s}`)) continue;
      const oc = ocultoDe.get(`${c.id}|${s}`);
      if (!!oc !== !!ocultos) continue;
      const and = andamento.get(`${c.id}|${s}`);
      const pl = planejadas.get(`${c.id}|${s}`);
      feitas.add(`${c.id}|${s}`);
      linhas.push({ business_id: bid, cliente: c.cliente, channel_id: c.channel_id, marketplace: c.canal, cor: c.color, conta_id: c.id, conta: c.name,
        sku: bases[0].sku, sku_norm: s, titulo: bases[0].titulo, fat30: bases.reduce((t, b) => t + b.fat30, 0), bases,
        planejada: pl ? { ad_id: pl.ad_id, anotacao: pl.anotacao } : null,
        andamento: and ? { item_id: and.id, stage: and.stage } : null, nao_subir: oc ? { id: oc.id, motivo: oc.motivo, por: oc.por, em: oc.em } : null });
    }
  }
  // planejadas sem nenhum anúncio vivo do SKU em outra conta: não tem base para duplicar (cria do zero ou cola o ID quando subir)
  for (const [k, pl] of planejadas) {
    if (feitas.has(k) || temNaConta.has(k)) continue;
    const c = contaDe.get(Number(k.split('|')[0]));
    const s = k.slice(k.indexOf('|') + 1);
    const oc = ocultoDe.get(k);
    if (!!oc !== !!ocultos) continue;
    const and = andamento.get(k);
    linhas.push({ business_id: c.business_id, cliente: c.cliente, channel_id: c.channel_id, marketplace: c.canal, cor: c.color, conta_id: c.id, conta: c.name,
      sku: pl.sku, sku_norm: s, titulo: pl.titulo, fat30: 0, bases: [], planejada: { ad_id: pl.ad_id, anotacao: pl.anotacao },
      andamento: and ? { item_id: and.id, stage: and.stage } : null, nao_subir: oc ? { id: oc.id, motivo: oc.motivo, por: oc.por, em: oc.em } : null });
  }
  linhas.sort((a, b) => b.fat30 - a.fat30 || String(a.sku).localeCompare(String(b.sku)));
  return linhas;
}

// monta o rascunho a partir do anúncio base: ficha, descrição, fotos aprovadas (Drive) ou as da plataforma, estoque e frete
async function rascunhoDoBase(base) {
  const out = { titulo: base.title, descricao: null, ficha: null, categoria: null, estoque: null, frete_gratis: null, logistica: null, preco_base: null, tipo: null, condicao: null, fotos: [], aviso: null };
  try {
    const { detalheAnuncio } = await import('./relatorios.js');
    const d = await detalheAnuncio(base);
    if (d?.ok) Object.assign(out, { titulo: d.titulo || base.title, descricao: d.descricao || null, ficha: d.ficha || null, categoria: d.categoria || null,
      estoque: d.estoque ?? null, frete_gratis: d.frete_gratis ?? null, logistica: d.logistica || null, preco_base: d.preco ?? null, tipo: d.tipo || null, condicao: d.condicao || null,
      fotos: (d.fotos || []).map((f) => (typeof f === 'string' ? f : f?.url)).filter(Boolean) });
    else out.aviso = d?.erro || 'Não consegui ler o anúncio base na plataforma';
  } catch (e) { out.aviso = e.message; }
  // fotos aprovadas pelo gestor (galeria do anúncio base, na ordem) valem mais que as da plataforma
  const aprov = await Q(`SELECT f.id FROM gc_files f JOIN gc_items i ON i.id=f.item_id WHERE i.ad_id=$1 AND i.tab='foto' AND f.status='aprovada' AND f.origem IN ('agente','plataforma')
    AND i.id = (SELECT max(i2.id) FROM gc_items i2 JOIN gc_files f2 ON f2.item_id=i2.id AND f2.status='aprovada' WHERE i2.ad_id=$1 AND i2.tab='foto')
    ORDER BY f.posicao NULLS LAST, (f.slot='1') DESC, f.id`, [base.id]);
  if (aprov.length) out.fotos = aprov.map((f) => f.id);
  return out;
}

export function registerFaltaSubir(app, { requireTab }) {
  const T = requireTab('anuncios');
  app.get('/api/ads/falta-subir', T, wrap(async (req, res) => {
    res.json(await faltaSubir(req.user, { ocultos: req.query.ocultos === '1' }));
  }));
  // "Não subir aqui": tira a linha da lista, com o motivo (dá para desfazer)
  app.post('/api/ads/falta-subir/nao-subir', T, wrap(async (req, res) => {
    const u = req.user, b = req.body || {};
    const c = await one('SELECT id, business_id FROM mkt_accounts WHERE id=$1 AND company_id=$2', [Number(b.conta_id), u.company_id]);
    if (!c || !inScope(u, c.business_id)) throw new HttpError(403, 'Conta não encontrada');
    const motivo = String(b.motivo || '').trim().slice(0, 300);
    if (!motivo) throw new HttpError(400, 'Diga o motivo de não subir neste canal');
    const s = skuNorm(b.sku);
    if (!s) throw new HttpError(400, 'SKU inválido');
    await pool.query(`INSERT INTO ads_nao_subir (company_id, business_id, account_id, sku_norm, sku, motivo, por) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [u.company_id, c.business_id, c.id, s, String(b.sku).slice(0, 120), motivo, u.id]);
    broadcast(u.company_id, { type: 'ads' });
    res.json({ ok: true });
  }));
  app.post('/api/ads/falta-subir/nao-subir/:id/desfazer', T, wrap(async (req, res) => {
    const n = await one('SELECT id, business_id FROM ads_nao_subir WHERE id=$1 AND company_id=$2', [Number(req.params.id), req.user.company_id]);
    if (!n || !inScope(req.user, n.business_id)) throw new HttpError(404, 'Não encontrado');
    await pool.query('UPDATE ads_nao_subir SET ativo=false WHERE id=$1', [n.id]);
    broadcast(req.user.company_id, { type: 'ads' });
    res.json({ ok: true });
  }));
  // Duplicar: cria o trabalho do agente 6 (Criar anúncio) a partir do anúncio base escolhido
  app.post('/api/ads/falta-subir/duplicar', T, wrap(async (req, res) => {
    const u = req.user, b = req.body || {};
    const conta = await one(`SELECT m.id, m.business_id, m.channel_id, m.name, c.name AS canal FROM mkt_accounts m JOIN channels c ON c.id=m.channel_id WHERE m.id=$1 AND m.company_id=$2 AND m.active`, [Number(b.conta_id), u.company_id]);
    if (!conta || !inScope(u, conta.business_id)) throw new HttpError(403, 'Conta não encontrada');
    const base = await one(`SELECT a.*, m.name AS conta, c.name AS canal FROM ads a JOIN mkt_accounts m ON m.id=a.account_id JOIN channels c ON c.id=a.channel_id
      WHERE a.id=$1 AND a.company_id=$2 AND NOT a.archived`, [Number(b.base_ad_id), u.company_id]);
    if (!base || base.business_id !== conta.business_id) throw new HttpError(400, 'Escolha um anúncio base do mesmo cliente');
    if (!vivo(base)) throw new HttpError(400, 'O anúncio base precisa estar vivo na plataforma (ativo ou pausado)');
    const sku = base.sku;
    const s = skuNorm(sku);
    if (base.account_id === conta.id) throw new HttpError(400, 'O anúncio base já é desta conta');
    const ja = await one(`SELECT id FROM gc_items WHERE company_id=$1 AND tab='anuncio' AND kind='duplicar' AND stage <> 'descartado' AND data->'duplicar'->>'conta_id'=$2 AND data->'duplicar'->>'sku_norm'=$3`,
      [u.company_id, String(conta.id), s]);
    if (ja) throw new HttpError(409, 'Já existe uma duplicação deste SKU para esta conta em andamento');
    const r = await rascunhoDoBase(base);
    const data = {
      duplicar: { conta_id: String(conta.id), conta: conta.name, marketplace: conta.canal, sku_norm: s, por: u.name, em: new Date().toISOString(),
        base: { ad_id: base.id, ad_code: base.ad_code, conta: base.conta, marketplace: base.canal, titulo: base.title, link: base.link } },
      base: { titulo: r.titulo, descricao: r.descricao, ficha: r.ficha, categoria: r.categoria, preco_base: r.preco_base },
      envio_extra: { estoque: r.estoque, frete_gratis: r.frete_gratis, logistica: r.logistica, fotos: r.fotos, ...(r.tipo ? { tipo_anuncio: r.tipo } : {}), ...(r.condicao ? { condicao: r.condicao === 'used' ? 'usado' : 'novo' } : {}) },
      faltam: [{ k: 'titulo', l: 'Título' }, { k: 'descricao', l: 'Descrição' }, { k: 'ficha', l: 'Ficha técnica da plataforma' }, { k: 'categoria', l: 'Categoria' }],
      ...(r.aviso ? { alerta: `Anúncio base: ${r.aviso}` } : {}),
    };
    const hist = JSON.stringify([{ at: new Date().toISOString(), by: u.name, what: `Duplicar de ${base.canal} (${base.conta}, ${base.ad_code}) para ${conta.canal} (${conta.name})` }]);
    const it = await one(`INSERT INTO gc_items (company_id, tab, kind, business_id, channel_id, ad_id, sku, title, stage, data, history, created_by)
      VALUES ($1,'anuncio','duplicar',$2,$3,NULL,$4,$5,'a_escrever',$6,$7,$8) RETURNING id`,
    [u.company_id, conta.business_id, conta.channel_id, sku, r.titulo || base.title || sku, JSON.stringify(data), hist, u.id]);
    // sem ficha do produto aprovada o agente não pega o item: pede a ficha a partir do anúncio base
    const { temFicha, pedirFichas } = await import('./fichas.js');
    const semFicha = !(await temFicha(conta.business_id, sku));
    if (semFicha) await pedirFichas(u.company_id, [base.id], u.name).catch(() => {});
    import('./agentapi.js').then((m) => m.avisarAgente(u.company_id, 'anuncios', { novos: 1, duplicar: 1, cliente_id: conta.business_id, item: it.id })).catch(() => {});
    broadcast(u.company_id, { type: 'gc' }); broadcast(u.company_id, { type: 'ads' });
    res.json({ ok: true, item_id: it.id, aviso: r.aviso || null, sem_ficha: semFicha });
  }));
}
