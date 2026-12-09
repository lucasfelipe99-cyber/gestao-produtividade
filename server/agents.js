// Agentes automáticos: o sistema acha o que precisa ser feito, o Claude produz, o Grok confere e decide,
// e o gestor só aprova ou reprova. Separação por canal: cada colaborador vê só os canais em que é responsável.
import { MIN_FOTOS } from './galeria.js';
import { pool, broadcast } from './db.js';
import { todayIn, addDays } from './dates.js';
import { settings, hasKey, callClaude, callGrok, grokImage, checkRules, parseJSON } from './gestao.js';
import { channelPairs, seesPair } from './scope.js';
import { criarEnvio, enviarAgora, aprovarEnvio, reprovarEnvio, prepararEnvio, situacaoFilaEnvio, retratoFilas, tentarDeNovo } from './envio.js';
import { avisarAgente } from './agentapi.js';
import { partesPropostas, aplicarTravas, situacao, nomeParte, temPartes } from './partes.js';
import { salvarFicha, LIBERADO_SQL, TEM_FICHA_SQL, PRECISA_FICHA, pedirFichasFaltantes, garantirFichaPlataforma } from './fichas.js';
import { situacaoClip, etapaClip, enfileirarDrive, enfileirarAjuste, erroAmigavel, receberArquivoDeVideo } from './clips.js';
import { driveStatus, enfileirarFotos } from './drive.js';
import { abcDaEmpresa, curvasPorCliente, precisaAprovar, curvaLabel } from './curva.js';

class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const int = (v) => { const n = parseInt(v, 10); return Number.isFinite(n) && n > 0 ? n : null; };
const txt = (v, n = 4000) => { const t = String(v ?? '').trim(); return t ? t.slice(0, n) : null; };
const Q = async (sql, p) => (await pool.query(sql, p)).rows;
const one = async (sql, p) => (await pool.query(sql, p)).rows[0];
const hist = (who, what) => JSON.stringify([{ at: new Date().toISOString(), by: who || 'Agentes', what }]);
async function push(id, who, what, set = {}) {
  const cols = Object.keys(set);
  await pool.query(`UPDATE gc_items SET ${cols.map((c, i) => `${c}=$${i + 3}`).join(', ')}${cols.length ? ',' : ''} history = history || $2::jsonb, updated_at=now() WHERE id=$1`,
    [id, hist(who, what), ...cols.map((c) => (set[c] !== null && typeof set[c] === 'object' && !(set[c] instanceof Date) ? JSON.stringify(set[c]) : set[c]))]);
}
const FINAL = ['aprovado', 'no_ar', 'descartado', 'aplicado', 'recusada', 'aprovada', 'nao_escolhida', 'fora_margem', 'concluido'];
const PHOTO = [['capa', 'Capa (fundo branco)'], ['ambientada', 'Ambientada'], ['beneficios', 'Benefícios'], ['objecao', 'Quebra de objeção'], ['como_usar', 'Como usar'], ['extra', 'Detalhes e medidas']];
const pending = (ad, k) => { const s = ad.checks?.[k]?.s; return s !== 'ok' && s !== 'na'; };

// ---------- métricas de vendas por anúncio (30 dias) ----------
async function adMetrics(companyId) {
  return Q(`SELECT a.id AS ad_id, a.business_id, a.channel_id, a.account_id, a.sku, a.title,
      sum(s.qty)::float AS qty, sum(s.gross+s.cancel)::float AS fat, sum(s.ads_rev)::float AS ads_rev, -sum(s.ads_cost)::float AS ads_cost, sum(s.visits)::float AS visits,
      sum(s.gross+s.cancel+s.tax+s.commission+s.freight+s.ads_cost+s.rebate+s.affiliate_fee+s.cogs)::float AS margem,
      sum(s.gross+s.cancel+s.tax+s.commission+s.freight+s.rebate+s.affiliate_fee+s.cogs)::float AS mc_antes_ads
    FROM ads a JOIN sales_daily s ON s.ad_id=a.id AND s.day > now()::date - 30
    WHERE a.company_id=$1 AND NOT a.archived GROUP BY a.id`, [companyId]);
}
const curves = (rows, abc) => curvasPorCliente(rows, abc);
async function targetsOf(companyId) {
  const cli = new Map((await Q('SELECT * FROM gc_targets WHERE company_id=$1', [companyId])).map((t) => [t.business_id, t]));
  const ch = new Map((await Q('SELECT * FROM gc_channel_targets WHERE company_id=$1', [companyId])).map((t) => [`${t.business_id}:${t.channel_id}`, t]));
  // regra do canal vale primeiro; o que estiver vazio cai na regra do cliente
  return (bid, cid) => { const a = ch.get(`${bid}:${cid}`) || {}, b = cli.get(bid) || {}; const pick = (k) => (a[k] != null ? Number(a[k]) : b[k] != null ? Number(b[k]) : null); return { acos_max: pick('acos_max'), tacos_max: pick('tacos_max'), roas_min: pick('roas_min'), margem_min: pick('margem_min') }; };
}

// fotos e clips são do SKU: junta trabalhos abertos repetidos do mesmo SKU num só (só os que ainda não têm foto/vídeo enviado)
export async function juntarPorSku(companyId) {
  let n = 0;
  for (const tab of ['foto', 'clip']) {
    const grupos = await Q(`SELECT business_id, lower(trim(sku)) AS sku, array_agg(id ORDER BY id) AS ids FROM gc_items
      WHERE company_id=$1 AND tab=$2 AND sku IS NOT NULL AND trim(sku) <> '' AND stage <> ALL($3::text[]) GROUP BY 1,2 HAVING count(*) > 1`, [companyId, tab, FINAL]);
    for (const g of grupos) {
      const itens = await Q(`SELECT i.id, i.stage, i.data, i.ad_id, (SELECT count(*) FROM gc_files f WHERE f.item_id=i.id)::int AS arquivos FROM gc_items i WHERE i.id = ANY($1) ORDER BY i.id`, [g.ids]);
      const fica = itens.find((x) => x.arquivos > 0) || itens[0];
      const sai = itens.filter((x) => x.id !== fica.id && x.arquivos === 0 && ['roteiro', 'pesquisa', 'a_escrever'].includes(x.stage));
      if (!sai.length) continue;
      const melhorias = [...(fica.data?.melhorias || [])], faltam = [...(fica.data?.faltam || [])];
      for (const x of sai) {
        for (const m of x.data?.melhorias || []) melhorias.push(m);
        for (const f of x.data?.faltam || []) if (!faltam.some((y) => (y.k || y) === (f.k || f))) faltam.push(f);
        await pool.query(`UPDATE gc_items SET stage='descartado', data = data || $2::jsonb, history = history || $3::jsonb, updated_at=now() WHERE id=$1`,
          [x.id, JSON.stringify({ juntado_em: fica.id }), hist('Sistema', `Juntado no #${fica.id}: ${tab === 'foto' ? 'fotos' : 'clips'} são um por SKU (valem para todos os anúncios do produto)`)]);
        n++;
      }
      await pool.query(`UPDATE gc_items SET data = data || $2::jsonb, history = history || $3::jsonb, updated_at=now() WHERE id=$1`,
        [fica.id, JSON.stringify({ melhorias, faltam, anuncios_do_sku: [...new Set([fica.ad_id, ...sai.map((x) => x.ad_id)].filter(Boolean))] }), hist('Sistema', `Recebeu ${sai.length} pedido(s) repetido(s) do mesmo SKU (${sai.map((x) => '#' + x.id).join(', ')})`)]);
    }
  }
  return n;
}

// ---------- 1) o sistema acha o que precisa ser feito (sem token) ----------
export async function scanCompany(companyId) {
  await juntarPorSku(companyId).catch((e) => console.error('[juntar por SKU]', e.message));
  await import('./travas.js').then((m) => m.travarPorStatus(companyId, { forcar: true })).catch((e) => console.error('[trava por status]', e.message));
  const ads = await Q(`SELECT a.* FROM ads a JOIN businesses b ON b.id=a.business_id AND NOT b.archived AND b.tipo='assessoria' JOIN channels c ON c.id=a.channel_id AND NOT c.archived
    WHERE a.company_id=$1 AND NOT a.archived AND coalesce(a.plat_status, '') NOT IN ('excluido','nao_encontrado','inativo')`, [companyId]);
  const open = new Set((await Q(`SELECT tab, ad_id, business_id, channel_id, lower(sku) AS sku FROM gc_items WHERE company_id=$1 AND stage <> ALL($2::text[])`, [companyId, FINAL]))
    .map((r) => (r.ad_id ? `${r.tab}:a${r.ad_id}` : `${r.tab}:${r.business_id}:${r.channel_id}:${r.sku}`)));
  // clips: um pedido de vídeos por SKU do cliente (o mesmo produto em vários canais usa os mesmos vídeos); concluído não volta
  for (const r of await Q(`SELECT business_id, lower(trim(sku)) AS sku FROM gc_items WHERE company_id=$1 AND tab='clip' AND sku IS NOT NULL AND (stage <> ALL($2::text[]) OR stage='aprovado')`, [companyId, FINAL])) open.add(`clipsku:${r.business_id}:${r.sku}`);
  // fotos: um trabalho por SKU do cliente; feitas uma vez, o SKU está feito (as fotos aprovadas valem para todos os anúncios dele, em todos os canais)
  for (const r of await Q(`SELECT business_id, lower(trim(sku)) AS sku FROM gc_items WHERE company_id=$1 AND tab='foto' AND sku IS NOT NULL AND (stage <> ALL($2::text[]) OR stage='aprovado')`, [companyId, FINAL])) open.add(`fotosku:${r.business_id}:${r.sku}`);
  // o que já foi resolvido nos últimos 30 dias não volta para a fila (no modo teste a plataforma ainda não mudou)
  for (const r of await Q(`SELECT tab, ad_id, business_id, channel_id, lower(sku) AS sku FROM gc_items WHERE company_id=$1 AND tab <> 'ads' AND stage = ANY($2::text[]) AND updated_at > now() - interval '30 days'`, [companyId, FINAL]))
    open.add(r.ad_id ? `${r.tab}:a${r.ad_id}` : `${r.tab}:${r.business_id}:${r.channel_id}:${r.sku}`);
  let created = 0;
  const novos = {};
  const fichasPendentes = [];
  const comFicha = new Set((await Q('SELECT business_id, sku_norm FROM product_sheets WHERE company_id=$1', [companyId])).map((r) => `${r.business_id}|${r.sku_norm}`));
  const add = async (tab, kind, a, stage, data, title) => {
    if (tab === 'clip') { const kk = `clipsku:${a.business_id}:${String(a.sku || '').trim().toLowerCase()}`; if (!a.sku || open.has(kk)) return; open.add(kk); }
    if (tab === 'foto') { const kk = `fotosku:${a.business_id}:${String(a.sku || '').trim().toLowerCase()}`; if (!a.sku || open.has(kk)) return; open.add(kk); }
    const key = a.id ? `${tab}:a${a.id}` : `${tab}:${a.business_id}:${a.channel_id}:${(a.sku || '').toLowerCase()}`;
    if (open.has(key)) return; open.add(key);
    await pool.query(`INSERT INTO gc_items (company_id, tab, kind, business_id, channel_id, ad_id, sku, title, stage, data, history) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [companyId, tab, kind, a.business_id, a.channel_id, a.id || null, a.sku || null, title || a.title || a.sku || '', stage, JSON.stringify(data || {}), hist('Sistema', 'Entrou na fila: ' + kind)]);
    created++; novos[tab] = (novos[tab] || 0) + 1;
  };
  // prioridade: quem vende primeiro (maior faturamento em 30 dias). Anúncio sem venda (sem curva) só entra quando a fila
  // dos agentes está folgada — o cadastro pela API traz todos os anúncios da conta, inclusive os parados.
  const fat30 = new Map((await adMetrics(companyId)).map((r) => [r.ad_id, r.fat || 0]));
  ads.sort((x, y) => (fat30.get(y.id) || 0) - (fat30.get(x.id) || 0));
  const fila = (await one(`SELECT count(*)::int AS n FROM gc_items WHERE company_id=$1 AND tab = ANY('{texto,foto,clip,promo,anuncio}'::text[]) AND stage <> ALL($2::text[])`, [companyId, FINAL]))?.n || 0;
  let folgaSemVenda = Math.max(0, Math.min(30, 60 - fila));
  const podeSemVenda = (a) => (fat30.get(a.id) || 0) > 0 || folgaSemVenda > 0;
  for (const a of ads) {
    if (!podeSemVenda(a)) continue;
    const antes = created;
    // anúncio sem ID (ou "no ar" pendente no checklist) → criar o anúncio
    if (!a.ad_code) await add('anuncio', 'criar', a, 'a_escrever', {}, null);
    // título, descrição, ficha técnica ou categoria pendentes → o Claude reescreve o anúncio
    // título e descrição → agente Título e descrição; ficha e categoria → Criar anúncio
    const texto = [['titulo', 'Título'], ['descricao', 'Descrição'], ['ficha', 'Ficha técnica da plataforma']].filter(([k]) => pending(a, k));
    if (texto.length && !texto.some(([k]) => k === 'ficha')) texto.push(['ficha', 'Ficha técnica da plataforma']);
    if (a.ad_code && texto.length) await add('texto', 'texto', a, 'a_escrever', { faltam: texto.map(([k, l]) => ({ k, l })), contexto: `Melhorar: ${texto.map(([, l]) => l).join(', ')}` }, null);
    // ficha técnica e categoria → agente Ficha técnica do produto (uma ficha por SKU)
    // ficha da plataforma pendente sem ficha do produto no sistema → pede a ficha do produto primeiro; categoria pendente → ficha do produto
    if (a.sku && (pending(a, 'categoria') || (pending(a, 'ficha') && !comFicha.has(`${a.business_id}|${String(a.sku).trim().toLowerCase()}`)))) fichasPendentes.push(a.id);
    // fotos que faltam na trilha
    const faltam = PHOTO.filter(([k]) => pending(a, k)).map(([k, l]) => ({ k, l }));
    if (a.ad_code && faltam.length) await add('foto', 'fotos', a, 'roteiro', { faltam }, null);
    // clip que falta
    if (a.ad_code && pending(a, 'video')) await add('clip', 'clip', a, 'pesquisa', {}, null);
    // promoção ou cupom pendentes → o app calcula a margem e o Grok escolhe
    if (a.ad_code && (pending(a, 'promocao') || pending(a, 'cupom'))) await add('promo', 'promocao', a, 'calcular', { faltam: ['promocao', 'cupom'].filter((k) => pending(a, k)) }, null);
    if (!(fat30.get(a.id) > 0)) folgaSemVenda -= created - antes;
  }
  // o que está na plataforma (lido pelo Relatório de Vendas): avaliação automática do anúncio real
  const plat = await Q(`SELECT l.*, a.id AS ad_id FROM platform_listings l
    LEFT JOIN ads a ON a.account_id=l.account_id AND lower(a.ad_code)=lower(l.item_id) AND NOT a.archived
    WHERE l.company_id=$1 AND l.removed_at IS NULL`, [companyId]);
  const adById0 = new Map(ads.map((a) => [a.id, a]));
  for (const l of plat) {
    const a = l.ad_id && adById0.get(l.ad_id); if (!a || !podeSemVenda(a)) continue;
    const antes = created;
    if (l.photos < 6) await add('foto', 'fotos', a, 'roteiro', { faltam: PHOTO.slice(Math.max(0, l.photos)).map(([k, lb]) => ({ k, l: lb })), plataforma: { fotos: l.photos } }, null);
    if (!l.has_video) await add('clip', 'clip', a, 'pesquisa', { plataforma: { video: false } }, null);
    if (!(fat30.get(a.id) > 0)) folgaSemVenda -= created - antes;
  }
  // produtos que estão no ar num canal e não existem em outro (Produtos por canal) → o Grok confere se falta mesmo
  const chOf = {};
  for (const r of await Q('SELECT DISTINCT business_id, channel_id FROM mkt_accounts m JOIN channels c ON c.id=m.channel_id AND NOT c.archived WHERE m.company_id=$1 AND m.active', [companyId])) (chOf[r.business_id] = chOf[r.business_id] || new Set()).add(r.channel_id);
  const bySku = new Map();
  for (const a of ads) { if (!a.sku?.trim()) continue; const k = `${a.business_id}|${a.sku.trim().toLowerCase()}`; const m = bySku.get(k) || { live: [], any: new Set() }; m.any.add(a.channel_id); if (a.ad_code) m.live.push(a); bySku.set(k, m); }
  // os anúncios reais da plataforma também contam (um SKU no ar no ML e ausente na Shopee, por exemplo)
  for (const l of plat) { if (!l.sku?.trim()) continue; const k = `${l.business_id}|${l.sku.trim().toLowerCase()}`; const m = bySku.get(k) || { live: [], any: new Set() }; m.any.add(l.channel_id); m.live.push({ id: null, business_id: l.business_id, channel_id: l.channel_id, sku: l.sku, title: l.title }); bySku.set(k, m); }
  let gaps = 0;
  for (const [k, m] of bySku) {
    if (!m.live.length || gaps >= 300) continue;
    const bid = Number(k.split('|')[0]);
    for (const cid of chOf[bid] || []) {
      if (m.any.has(cid)) continue;
      const src = m.live[0];
      await add('anuncio', 'lacuna', { business_id: bid, channel_id: cid, sku: src.sku, title: src.title }, 'verificar', { origem_canal: src.channel_id, origem_ad: src.id, titulo_origem: src.title }, src.title);
      gaps++;
    }
  }
  // Ads: o que fugiu do objetivo (ACOS acima do máximo, gasto sem venda, curva A sem verba)
  const m = await adMetrics(companyId);
  const cv = curves(m, await abcDaEmpresa(companyId));
  const tg = await targetsOf(companyId);
  const adById = new Map(ads.map((a) => [a.id, a]));
  for (const r of m) {
    const t = tg(r.business_id, r.channel_id);
    const acos = r.ads_rev ? r.ads_cost / r.ads_rev : null;
    const tacos = r.fat ? r.ads_cost / r.fat : null;
    const roas = r.ads_cost ? r.ads_rev / r.ads_cost : null;
    const acosMax = t.acos_max != null ? t.acos_max / 100 : (r.fat ? r.mc_antes_ads / r.fat : null); // equilíbrio = margem antes do Ads
    const flags = [];
    if (acos != null && acosMax != null && acos > acosMax) flags.push(`ACOS ${(acos * 100).toFixed(1)}% acima do máximo ${(acosMax * 100).toFixed(1)}%`);
    if (tacos != null && t.tacos_max != null && tacos > t.tacos_max / 100) flags.push(`TACoS ${(tacos * 100).toFixed(1)}% acima de ${t.tacos_max}%`);
    if (roas != null && t.roas_min != null && roas < t.roas_min) flags.push(`ROAS ${roas.toFixed(1)} abaixo de ${t.roas_min}`);
    if (r.ads_cost > 0 && !r.ads_rev) flags.push(`Gasto de R$ ${r.ads_cost.toFixed(2)} sem venda por Ads`);
    if (String(cv.get(r.ad_id) || '').startsWith('A') && !r.ads_cost) flags.push('Curva A sem verba de Ads');
    if (!flags.length) continue;
    const a = adById.get(r.ad_id); if (!a) continue;
    if (await one(`SELECT 1 FROM gc_items WHERE tab='ads' AND ad_id=$1 AND locked_until > now()::date`, [r.ad_id])) continue; // trava de 7 dias
    await add('ads', 'ads', a, 'analisar', { flags, curva: cv.get(r.ad_id), acos, acos_max: acosMax, tacos, roas, regra: t, fat: r.fat, qty: r.qty, visitas: r.visits,
      conversao: r.visits ? r.qty / r.visits : null, margem: r.margem, ads_cost: r.ads_cost, ads_rev: r.ads_rev,
      sugestao: flags[0].startsWith('Curva A') ? 'Ligar campanha de Rentabilidade com verba de teste' : 'Subir o ROAS objetivo, cortar verba ou tirar o SKU da campanha' }, null);
  }
  await pool.query('UPDATE ai_settings SET last_scan_at=now() WHERE company_id=$1', [companyId]);
  // avisa cada agente que tem trabalho novo (só os que têm aviso cadastrado)
  if (fichasPendentes.length) { const { pedirFichas } = await import('./fichas.js'); const r = await pedirFichas(companyId, fichasPendentes, 'Sistema'); if (r.criados) novos.ficha = r.criados; created += r.criados; }
  const FUNC_DA_TAB = { ficha: 'ficha', texto: 'texto', anuncio: 'anuncios', foto: 'fotos', clip: 'clips', promo: 'promocoes', ads: 'ads', oportunidade: 'funil' };
  for (const [tab, n] of Object.entries(novos)) avisarAgente(companyId, FUNC_DA_TAB[tab], { novos_na_fila: n }).catch(() => {});
  return created;
}

// ---------- 2) os agentes trabalham a fila ----------
async function claudeWrite(u, it, fix) {
  const d = it.data || {};
  const text = `Cliente: ${it.business_name}\nMarketplace: ${it.channel_name || '—'}\nSKU: ${it.sku || '—'}\nProduto: ${d.titulo_origem || it.ad_title || it.title}\n` +
    (d.palavras ? `Palavras-chave (JoomPulse): ${d.palavras}\n` : '') + (d.contexto ? `Informações: ${d.contexto}\n` : '') +
    (d.draft ? `Rascunho anterior: ${JSON.stringify(d.draft).slice(0, 6000)}\n` : '') + (fix ? `CORRIJA: ${fix}\n` : '');
  return parseJSON(await callClaude(u, 'claude_anuncio', text, { business_id: it.business_id }));
}
async function loadOpen(companyId, tab, stage, limit) {
  return Q(`SELECT i.*, b.name AS business_name, c.name AS channel_name, a.title AS ad_title, a.ad_code FROM gc_items i JOIN businesses b ON b.id=i.business_id AND NOT b.archived
    LEFT JOIN channels c ON c.id=i.channel_id LEFT JOIN ads a ON a.id=i.ad_id WHERE i.company_id=$1 AND i.tab=$2 AND i.stage=$3 AND ${LIBERADO_SQL('i')} ORDER BY i.updated_at LIMIT $4`, [companyId, tab, stage, limit]);
}

// lotes sempre de UM cliente só: a IA nunca vê dois clientes na mesma chamada
function porCliente(list, n) {
  const g = {}; for (const x of list) (g[x.business_id] = g[x.business_id] || []).push(x);
  const out = []; for (const items of Object.values(g)) for (let i = 0; i < items.length; i += n) out.push(items.slice(i, i + n));
  return out;
}

// quando uma parte é aprovada, ela vai direto para a fila de envio do sistema (não espera o resto ficar pronto)
// ficha do produto aprovada → cada anúncio do SKU precisa da ficha técnica da plataforma atualizada (agente Título e descrição)
async function pedirFichaPlataforma(companyId, ad, quem) {
  const full = await one('SELECT id, ad_code, business_id, channel_id, sku, title FROM ads WHERE id=$1', [ad.id]);
  if (!full?.ad_code) return;
  const FAZ = { k: 'ficha', l: 'Ficha técnica da plataforma' };
  const aberto = await one(`SELECT id, stage, data FROM gc_items WHERE company_id=$1 AND tab='texto' AND ad_id=$2 AND stage <> ALL($3::text[]) ORDER BY id DESC LIMIT 1`, [companyId, full.id, FINAL]);
  if (aberto) {
    if ((aberto.data?.faltam || []).some((x) => x.k === 'ficha')) return;
    if (aberto.stage !== 'a_escrever') return; // já está em aprovação: a ficha da plataforma entra no próximo pedido
    await pool.query(`UPDATE gc_items SET data = jsonb_set(data, '{faltam}', COALESCE(data->'faltam','[]'::jsonb) || $2::jsonb), history = history || $3::jsonb, updated_at=now() WHERE id=$1`,
      [aberto.id, JSON.stringify([FAZ]), hist(quem, 'Ficha do produto aprovada: incluir a ficha técnica da plataforma')]);
    return;
  }
  await pool.query(`INSERT INTO gc_items (company_id, tab, kind, business_id, channel_id, ad_id, sku, title, stage, data, history) VALUES ($1,'texto','texto',$2,$3,$4,$5,$6,'a_escrever',$7,$8)`,
    [companyId, full.business_id, full.channel_id, full.id, full.sku, full.title || full.sku, JSON.stringify({ faltam: [FAZ], contexto: 'A ficha do produto foi aprovada: montar a ficha técnica desta plataforma a partir dela' }),
      hist(quem, 'Ficha do produto aprovada: pedir a ficha técnica da plataforma')]);
}

async function enviarAprovado(it, quem) {
  const base = { company_id: it.company_id, business_id: it.business_id, channel_id: it.channel_id, ad_id: it.ad_id, sku: it.sku, title: it.title };
  const d = it.data || {};
  if (it.tab === 'texto' || it.tab === 'anuncio') {
    const partes = {};
    for (const [k, p] of Object.entries(d.partes || {})) if (p.s === 'aprovado') partes[k] = p.valor;
    // anúncio novo (inclui o duplicado de outro canal): leva também estoque, frete e fotos do anúncio base e a conta de destino
    if (it.tab === 'anuncio' && !it.ad_id) return criarEnvio(base, { anuncio_novo: { ...(d.draft || {}), ...partes, ...(d.envio_extra || {}),
      ...(d.duplicar ? { conta_id: d.duplicar.conta_id, conta: d.duplicar.conta, duplicado_de: d.duplicar.base } : {}) } }, it.kind === 'duplicar' ? 'Duplicar para outro canal' : 'Criar anúncio', quem, it.id);
    if (it.tab === 'texto' && it.ad_id && !partes.ficha) await pedirFichaPlataforma(it.company_id, { id: it.ad_id }, 'Sistema');
    return criarEnvio(base, partes, it.tab === 'texto' ? 'Título e descrição' : 'Criar anúncio', quem, it.id);
  }
  if (it.tab === 'foto') {
    // a galeria final completa, na ordem aprovada (a plataforma troca a galeria inteira pela lista)
    const { fotosParaEnvio } = await import('./galeria.js');
    const { fotos } = await fotosParaEnvio(it);
    if (!fotos.length) return null;
    // fotos são do SKU: a mesma galeria vai para todos os anúncios vivos desse SKU do cliente, em todos os canais
    const irmaos = it.sku ? await Q(`SELECT id, business_id, channel_id, sku, title FROM ads WHERE business_id=$1 AND lower(trim(sku))=lower(trim($2)) AND NOT archived
      AND coalesce(ad_code,'') <> '' AND coalesce(plat_status,'') NOT IN ('excluido','nao_encontrado') AND id <> $3`, [it.business_id, it.sku, it.ad_id || 0]) : [];
    const r = await criarEnvio(base, { fotos }, 'Fotos', quem, it.id);
    for (const ad of irmaos) await criarEnvio({ company_id: it.company_id, business_id: ad.business_id, channel_id: ad.channel_id, ad_id: ad.id, sku: ad.sku, title: ad.title }, { fotos }, 'Fotos (mesmo SKU)', quem, it.id);
    return r;
  }
  if (it.tab === 'clip') return null; // os vídeos aprovados vão para o Drive do cliente (pasta do SKU), não para a fila de envio
  if (it.tab === 'ficha') {
    // a ficha é do SKU: vai para todos os anúncios desse SKU do cliente
    const ads = await Q(`SELECT id, business_id, channel_id, sku, title FROM ads WHERE business_id=$1 AND lower(trim(sku))=lower(trim($2)) AND NOT archived`, [it.business_id, it.sku]);
    // a ficha do produto fica no sistema; a ficha técnica de cada plataforma é feita pelo agente Título e descrição a partir dela
    for (const ad of ads.filter((x) => x.id)) await pedirFichaPlataforma(it.company_id, ad, quem);
  }
  return null;
}

// decisão de um item (pelo gestor ou automática pela curva). u = { id, name, company_id, timezone }
export async function decidir(it, u, { ok, motivo = null, parte = '', video, fotos = null, valor = null } = {}) {
    // anúncio pausado: o gestor libera (volta para o agente, na etapa em que estava) ou recusa
    if (it.stage === 'liberar_pausado') {
      const agora = new Date().toISOString();
      if (ok) await pool.query(`UPDATE gc_items SET stage=$2, data = data || $3::jsonb, history = history || $4::jsonb, updated_at=now() WHERE id=$1`,
        [it.id, it.data?.stage_antes || 'a_escrever', JSON.stringify({ liberado_pausado: { por: u.name, em: agora } }), hist(u.name, 'Liberou mesmo com o anúncio pausado: voltou para o agente')]);
      else await pool.query(`UPDATE gc_items SET stage='descartado', data = data || $2::jsonb, history = history || $3::jsonb, updated_at=now() WHERE id=$1`,
        [it.id, JSON.stringify({ recusado_pausado: { por: u.name, em: agora, motivo } }), hist(u.name, `Recusou (anúncio pausado)${motivo ? `: ${motivo}` : ''}`)]);
      broadcast(it.company_id, { type: 'gc' });
      return;
    }
    const req = { body: { parte, video } };
    const s = await settings(u.company_id);
    const live = 'aprovado';
    let set = { decided_by: u.id || null, decided_at: new Date() }, what;
    if (temPartes(it.tab)) {
      if (it.stage !== 'aguardando_aprovacao') throw new HttpError(400, 'Este item não está aguardando aprovação');
      // cada parte (título, descrição, ficha, categoria, variações) é aprovada separadamente
      const parte = String(req.body?.parte || '');
      const props = partesPropostas(it);
      if (!props.includes(parte)) throw new HttpError(400, `Aprove cada parte separadamente (${props.map(nomeParte).join(', ') || 'nenhuma parte'})`);
      if (it.data?.partes?.[parte]) throw new HttpError(400, `${nomeParte(parte)} já foi decidido`);
      // preço (duplicar): quem define é o gestor, na aprovação
      let valorAprovado = ok ? it.data.draft?.[parte] : undefined;
      if (parte === 'preco') {
        if (!ok) throw new HttpError(400, 'O preço não é reprovado: informe o valor e aprove');
        const t = String(valor ?? '').trim(); // "1.289,90" (brasileiro) ou "29.90"
        const v = typeof valor === 'number' ? valor : Number(t.includes(',') ? t.replace(/\./g, '').replace(',', '.') : t);
        if (!(v > 0)) throw new HttpError(400, 'Informe o preço (R$) para aprovar');
        valorAprovado = Math.round(v * 100) / 100;
      }
      const data = { ...it.data, partes: { ...(it.data.partes || {}), [parte]: { s: ok ? 'aprovado' : 'reprovado', valor: valorAprovado, motivo: ok ? null : motivo || null, by: u.name, at: new Date().toISOString() } } };
      const st = situacao({ ...it, data });
      set.data = data;
      what = ok ? `${nomeParte(parte)} aprovado pelo gestor` : `${nomeParte(parte)} reprovado: ${motivo || '—'}`;
      if (!st.aguardando.length) {
        if (st.reprovadas.length) {
          set.stage = 'a_escrever';
          set.data = { ...data, refazer: st.reprovadas, motivo_reprova: `Refazer só: ${st.reprovadas.map((k) => `${nomeParte(k)} (${data.partes[k].motivo || 'sem motivo'})`).join('; ')}. Não mexa em: ${st.aprovadas.map(nomeParte).join(', ') || '—'}` };
          what += ` — ${st.reprovadas.map(nomeParte).join(', ')} volta(m) para o agente; o resto fica aprovado`;
        } else if (st.aprovadas.length) { set.stage = live; what += ' — todas as partes aprovadas'; }
      }
    } else if (it.tab === 'foto') {
      if (it.stage === 'aprovar_capa') {
        await pool.query(`UPDATE gc_files SET status=$2 WHERE item_id=$1 AND slot='1' AND status='gerada'`, [it.id, ok ? 'aprovada' : 'reprovada']);
        set.stage = ok ? 'outras' : 'capa'; what = ok ? 'Capa aprovada — o Grok segue com as outras fotos' : `Capa reprovada: ${motivo || '—'} — o Grok gera só a capa de novo`;
        avisarAgente(it.company_id, 'fotos', { [ok ? 'capa_aprovada' : 'capa_reprovada']: 1, cliente_id: it.business_id, item: it.id }).catch(() => {});
        setTimeout(() => enfileirarFotos(it.id), 500); // aprovada → Fotos; reprovada → Fotos/reprovadas
        if (!ok) set.data = { ...it.data, motivo_reprova: `Capa reprovada: ${motivo || 'sem motivo'}. Refaça só a capa.`, roteiro: { ...(it.data.roteiro || {}), fotos: (it.data.roteiro?.fotos || []).map((f, i) => (i === 0 ? { ...f, prompt: `${f.prompt}. Ajuste pedido: ${motivo || ''}` } : f)) } };
      } else if (it.stage === 'aprovar_fotos' && Array.isArray(fotos)) {
        // revisão foto a foto: as boas ficam aprovadas (e vão para o Drive); só as reprovadas voltam para o agente, com motivo e ajuste
        const pend = await Q(`SELECT id, slot FROM gc_files WHERE item_id=$1 AND status='gerada' AND slot<>'1'`, [it.id]);
        const dec = new Map(fotos.map((f) => [Number(f.id), f]));
        const falta = pend.filter((f) => !dec.has(f.id));
        if (falta.length) throw new HttpError(400, `Decida todas as fotos (falta${falta.length > 1 ? 'm' : ''} ${falta.length})`);
        const reprov = [];
        for (const f of pend) {
          const x = dec.get(f.id); const bom = !!x.ok;
          const mot = String(x.motivo || '').trim().slice(0, 500), aj = String(x.ajuste || '').trim().slice(0, 500);
          if (!bom && (!mot || !aj)) throw new HttpError(400, `Na foto ${f.slot.replace(/_/g, ' ')} reprovada, diga o motivo e o ajuste que você quer`);
          await pool.query('UPDATE gc_files SET status=$2, motivo=$3, ajuste=$4 WHERE id=$1', [f.id, bom ? 'aprovada' : 'reprovada', bom ? null : mot, bom ? null : aj]);
          if (!bom) reprov.push({ slot: f.slot, motivo: mot, ajuste: aj });
        }
        const aprovadas = (await Q(`SELECT slot FROM gc_files WHERE item_id=$1 AND status='aprovada' ORDER BY slot`, [it.id])).map((r) => r.slot);
        setTimeout(() => enfileirarFotos(it.id), 500); // aprovadas → Fotos; reprovadas → Fotos/reprovadas
        if (reprov.length) {
          const nome = (sl) => (sl === '1' ? 'capa' : `foto ${sl.replace(/_/g, ' ')}`);
          set.stage = 'outras';
          set.data = { ...it.data, refazer_fotos: reprov,
            motivo_reprova: `Refazer só: ${reprov.map((r) => `${nome(r.slot)} (motivo: ${r.motivo}; ajuste: ${r.ajuste})`).join('; ')}. Não mexa nas aprovadas: ${aprovadas.map(nome).join(', ') || '—'}.`,
            roteiro: { ...(it.data.roteiro || {}), fotos: (it.data.roteiro?.fotos || []).map((f) => { const r = reprov.find((x) => String(x.slot) === String(f.slot)); return r ? { ...f, prompt: `${f.prompt}. Ajuste pedido: ${r.ajuste}` } : f; }) } };
          what = `Fotos revisadas uma a uma: ${pend.length - reprov.length} aprovada(s), ${reprov.length} reprovada(s) — ${reprov.map((r) => `${nome(r.slot)}: ${r.motivo}`).join('; ')} — só essas voltam para o agente`;
          avisarAgente(it.company_id, 'fotos', { fotos_reprovadas: reprov.length, slots: reprov.map((r) => r.slot), cliente_id: it.business_id, item: it.id }).catch(() => {});
        } else { set.stage = live; set.data = { ...it.data, refazer_fotos: null, motivo_reprova: null }; what = `Fotos aprovadas pelo gestor (${pend.length} revisada(s) uma a uma)`; }
      } else if (it.stage === 'aprovar_fotos') {
        const pendSlots = (await Q(`SELECT slot FROM gc_files WHERE item_id=$1 AND slot<>'1' AND status='gerada' ORDER BY slot`, [it.id])).map((r) => r.slot);
        const jaAprov = (await Q(`SELECT slot FROM gc_files WHERE item_id=$1 AND slot<>'1' AND status='aprovada'`, [it.id])).length;
        await pool.query(`UPDATE gc_files SET status=$2, motivo=$3 WHERE item_id=$1 AND slot<>'1' AND status='gerada'`, [it.id, ok ? 'aprovada' : 'reprovada', ok ? null : (motivo || null)]);
        set.stage = ok ? live : 'outras'; what = ok ? 'Fotos aprovadas pelo gestor' : `Fotos reprovadas: ${motivo || '—'} — o Grok gera de novo`;
        if (!ok) avisarAgente(it.company_id, 'fotos', { fotos_reprovadas: 1, cliente_id: it.business_id, item: it.id }).catch(() => {});
        setTimeout(() => enfileirarFotos(it.id), 500);
        // já tem fotos aprovadas (rodada de refazer): só as pendentes voltam; as aprovadas ficam
        const refazer = !ok && jaAprov ? pendSlots.map((sl) => ({ slot: sl, motivo: motivo || 'sem motivo', ajuste: motivo || 'refazer' })) : null;
        set.data = { ...it.data, refazer_fotos: refazer, motivo_reprova: ok ? null : refazer ? `Refazer só: ${pendSlots.map((sl) => `foto ${sl.replace(/_/g, ' ')}`).join(', ')} — ${motivo || 'sem motivo'}. Não mexa nas aprovadas.` : `Fotos reprovadas: ${motivo || 'sem motivo'}. A capa já está aprovada: refaça só as outras.` };
      } else throw new HttpError(400, 'Este item não está aguardando aprovação');
    } else if (it.tab === 'clip') {
      // um vídeo por vez: aprovado → o agente baixa e ajusta, o sistema salva no Drive do cliente; recusado → o agente acha outro
      const k = Number(req.body?.video);
      const vids = [...(it.data?.videos || [])];
      if (!Number.isInteger(k) || !vids[k]) throw new HttpError(400, 'Escolha o vídeo');
      if (ok && !motivo) throw new HttpError(400, 'Diga o direito de uso do vídeo (ex.: vídeo do fabricante, do próprio cliente ou autorização do dono)');
      vids[k] = { ...vids[k], status: ok ? 'aprovado' : 'recusado', [ok ? 'direito_uso' : 'motivo_recusa']: motivo || null, decidido_em: new Date().toISOString(), decidido_por: u.name };
      const data = { ...it.data, videos: vids };
      const s = situacaoClip(data);
      set.data = data; set.stage = etapaClip(data);
      what = ok ? `Vídeo aprovado (${motivo}) — o agente baixa, deixa no modelo do clip do ML e o sistema salva no Drive: ${vids[k].url}` : `Vídeo recusado: ${motivo || 'sem motivo'} — ${vids[k].url}`;
      if (set.stage === 'pesquisa') { what += ` · o agente procura mais ${s.faltam}`; avisarAgente(it.company_id, 'clips', { videos_recusados: 1, faltam: s.faltam, cliente_id: it.business_id, item: it.id }).catch(() => {}); }
      if (set.stage === 'aprovado') { what += ` · ${s.aprovados} vídeo(s) aprovados: produto concluído`; set.decided_by = u.id || null; }
      if (set.stage === 'descartado') what += ` · limite de sugestões atingido sem nenhum vídeo aprovado`;
      if (ok) setTimeout(() => enfileirarDrive(it.id, k), 500);
    } else if (it.tab === 'ficha') {
      if (it.stage !== 'aguardando_aprovacao') throw new HttpError(400, 'Esta ficha não está aguardando aprovação');
      if (ok) { set.stage = 'aprovado'; what = 'Ficha do produto aprovada pelo gestor — vale para todos os anúncios deste SKU'; await salvarFicha(it, u.name); }
      else { set.stage = 'a_escrever'; set.data = { ...it.data, motivo_reprova: `Gestor reprovou: ${motivo || 'sem motivo'}` }; what = `Ficha reprovada: ${motivo || '—'} — volta para o agente`; }
    } else if (it.tab === 'ads') {
      if (ok) { set.stage = 'aplicado'; set.locked_until = addDays(todayIn(u.timezone), 7); what = 'Contenção aprovada pelo gestor — SKU travado por 7 dias'; }
      else { set.stage = 'recusada'; what = `Recusada pelo gestor: ${motivo || '—'}`; }
    } else if (it.tab === 'promo') {
      set.stage = ok ? 'aprovada' : 'escolher'; what = ok ? 'Promoção aprovada pelo gestor' : `Recusada: ${motivo || '—'} — volta para o Grok`;
      if (!ok) set.data = { ...it.data, recusas: [...(it.data.recusas || []), motivo || ''] };
    } else if (it.tab === 'oportunidade') {
      set.stage = ok ? 'aprovada' : 'recusada'; what = ok ? 'Oportunidade aprovada — entrou como anúncio a subir' : `Recusada: ${motivo || '—'}`;
      if (ok) await pool.query(`INSERT INTO gc_items (company_id, tab, kind, business_id, channel_id, sku, title, stage, data, history, created_by) VALUES ($1,'anuncio','oportunidade',$2,$3,$4,$5,'a_escrever',$6,$7,$8)`,
        [u.company_id, it.business_id, it.channel_id, it.sku, it.title, JSON.stringify({ contexto: JSON.stringify(it.data).slice(0, 1500) }), hist(u.name, 'Oportunidade aprovada'), u.id]);
    } else throw new HttpError(400, 'Item inválido');
    if (!u.id) what = String(what).replace(/pelo gestor/g, 'automaticamente');
    await push(it.id, u.name, what, set);
    // aprovado → teste de envio pelo Relatório de Vendas (modo teste: nada muda na plataforma)
    // aprovado → fila de envio do sistema (sobe no envio diário, respeitando a trava de 7 dias)
    if (set.stage === 'aprovado' && ['anuncio', 'texto', 'foto', 'clip', 'ficha'].includes(it.tab)) await enviarAprovado({ ...it, data: set.data || it.data }, u.name);
}

export async function processCompany(companyId, budget) {
  const s = await settings(companyId);
  const u = { company_id: companyId, id: null, name: 'Agentes', role: 'admin', scope: null };
  let used = 0;
  const left = () => budget - used;
  const log = [];
  const hasClaude = hasKey(s, 'claude'), hasGrok = hasKey(s, 'grok');
  if (!hasClaude && !hasGrok) return { used, log: ['sem chaves de IA'] };
  // funções que já têm um agente externo conectado (chave do app) não são feitas aqui dentro
  const ext = new Set((await Q('SELECT DISTINCT func FROM agent_keys WHERE company_id=$1 AND revoked_at IS NULL', [companyId])).map((r) => r.func));
  const STEP_FUNC = { lacunas: 'anuncios', anuncios: 'anuncios', 'fotos-roteiro': 'fotos', 'fotos-imagens': 'fotos', 'clips-pesquisa': 'clips', 'clips-videos': 'clips' };
  const TAB_FUNC = { promo: 'promocoes', ads: 'ads', oportunidade: 'funil' };
  const skip = (f) => ext.has('todas') || ext.has(f);
  // título, descrição, palavras-chave e ficha técnica: quem faz é sempre o Claude do agente Criar anúncio, com a JoomPulse (o app não escreve texto de anúncio)
  const SO_AGENTE = new Set(['anuncios']);
  const step = async (name, fn) => { if (SO_AGENTE.has(name) || (STEP_FUNC[name] && skip(STEP_FUNC[name]))) return; try { await fn(); } catch (e) { log.push(`${name}: ${e.message}`); } };
  await step('lacunas', async () => {
    // Grok confere se o produto falta mesmo no canal (lotes por cliente e canal)
    if (hasGrok && left() > 0) {
      const list = await loadOpen(companyId, 'anuncio', 'verificar', Math.min(120, left() * 4));
      const groups = {}; for (const it of list) (groups[`${it.business_id}:${it.channel_id}`] = groups[`${it.business_id}:${it.channel_id}`] || []).push(it);
      for (const [k, items] of Object.entries(groups)) {
        if (left() <= 0) break;
        const [bid, cid] = k.split(':').map(Number);
        const here = await Q(`SELECT sku, title FROM ads WHERE business_id=$1 AND channel_id=$2 AND NOT archived LIMIT 400`, [bid, cid]);
        const r = parseJSON(await callGrok(u, 'grok_lacunas', JSON.stringify({ canal: items[0].channel_name, faltando: items.map((x) => ({ sku: x.sku, titulo: x.title })), anuncios_do_canal: here }).slice(0, 60000), { items: items.length, business_id: bid }));
        for (const it of items) {
          const v = (Array.isArray(r) ? r : []).find((y) => String(y.sku).toLowerCase() === String(it.sku).toLowerCase()) || {};
          if (v.falta === false) await push(it.id, 'Grok', `Não falta: ${v.equivalente ? 'já existe como ' + v.equivalente : ''} ${v.motivo || ''}`, { stage: 'descartado', data: { ...it.data, grok: v } });
          else await push(it.id, 'Grok', `Confirmado: não existe no ${it.channel_name}. ${v.motivo || ''}`, { stage: 'a_escrever', data: { ...it.data, grok: v } });
        }
        used += Math.ceil(items.length / 10);
      }
    }
  });
  await step('anuncios', async () => {
    // Anúncios: Claude escreve → regras fixas → Grok double check → aguardando aprovação do gestor
    if (hasClaude && left() > 0) {
      const list = await loadOpen(companyId, 'anuncio', 'a_escrever', left());
      const ready = [];
      for (const it of list) {
        let draft = null, errs = [], tries = 0;
        let fix = it.data?.motivo_reprova || '';
        do { draft = await claudeWrite(u, { ...it, data: { ...it.data, draft: draft || it.data?.draft } }, fix); errs = checkRules(draft); tries++; fix = errs.join('; '); } while (errs.length && tries < 3);
        used++;
        const data = aplicarTravas({ ...it.data, draft, regras: errs, motivo_reprova: '' }); // o que já foi aprovado não muda
        if (errs.length) { await push(it.id, 'App', `Furou regra fixa depois de ${tries} tentativas: ${errs.join('; ')} — vai para o gestor decidir`, { stage: 'aguardando_aprovacao', data: { ...data, alerta: 'Não passou nas regras fixas' }, attempts: it.attempts + tries }); continue; }
        await push(it.id, 'Claude', `Escreveu (${tries}x) e passou nas regras fixas`, { stage: 'double_check', data, attempts: it.attempts + tries });
        ready.push({ ...it, data });
      }
      if (hasGrok) for (const batch of porCliente(ready, 10)) {
        const fichas = batch.map((x) => ({ id: x.id, marketplace: x.channel_name, titulo: x.data.draft.titulo, ficha: x.data.draft.ficha, descricao: String(x.data.draft.descricao || '').slice(0, 1800) }));
        const r = parseJSON(await callGrok(u, 'grok_double_check', JSON.stringify(fichas), { items: batch.length, business_id: batch[0].business_id }));
        for (const x of batch) {
          const v = (Array.isArray(r) ? r : []).find((y) => Number(y.id) === x.id) || {};
          if (v.ok) await push(x.id, 'Grok', 'Aprovou no double check — aguardando o gestor', { stage: 'aguardando_aprovacao' });
          else if ((x.attempts || 0) >= 6) await push(x.id, 'Grok', `Reprovou de novo (${v.motivo || ''}) — vai para o gestor decidir`, { stage: 'aguardando_aprovacao', data: { ...x.data, alerta: `Grok: ${v.motivo || 'reprovado'}` } });
          else await push(x.id, 'Grok', `Reprovou: ${v.motivo || 'sem motivo'} — voltou para o Claude`, { stage: 'a_escrever', data: { ...x.data, motivo_reprova: `Reprovado no double check: ${v.motivo || ''}` } });
        }
      }
    }
  });
  await step('fotos-roteiro', async () => {
    // Fotos: Claude faz o roteiro das que faltam → Grok gera a capa → gestor aprova → Grok gera as outras → gestor aprova
    if (hasClaude && left() > 0) for (const it of await loadOpen(companyId, 'foto', 'roteiro', Math.min(5, left()))) {
      const d = it.data || {};
      const r = parseJSON(await callClaude(u, 'claude_fotos', `Produto: ${it.ad_title || it.title} (SKU ${it.sku || '—'})\nMarketplace: ${it.channel_name}\nFotos que faltam: ${(d.faltam || []).map((x) => x.l).join(', ')}\nAvaliações e perguntas dos concorrentes: ${d.avaliacoes || '(não informadas)'}`, { business_id: it.business_id }));
      used++;
      const needCover = (d.faltam || []).some((x) => x.k === 'capa');
      await push(it.id, 'Claude', 'Montou os argumentos e o roteiro das fotos', { stage: needCover ? 'capa' : 'outras', data: { ...d, roteiro: r } });
    }
  });
  await step('fotos-imagens', async () => {
    if (hasGrok) for (const stage of ['capa', 'outras']) {
      for (const it of await loadOpen(companyId, 'foto', stage, Math.min(3, Math.max(0, left())))) {
        const fotos = it.data?.roteiro?.fotos || [];
        const slots = stage === 'capa' ? fotos.slice(0, 1) : fotos.slice(1, 10);
        for (const sl of slots) {
          const imgs = await grokImage(u, `${it.ad_title || it.title}. Foto ${sl.slot} — ${sl.titulo}: ${sl.prompt}`, { business_id: it.business_id });
          for (const b64 of imgs) await pool.query('INSERT INTO gc_files (company_id, item_id, slot, mime, data) VALUES ($1,$2,$3,$4,$5)', [companyId, it.id, String(sl.slot), 'image/jpeg', Buffer.from(b64, 'base64')]);
        }
        used++;
        await push(it.id, 'Grok', stage === 'capa' ? 'Gerou a capa — aguardando o gestor aprovar' : `Gerou ${slots.length} foto(s) — aguardando o gestor aprovar`, { stage: stage === 'capa' ? 'aprovar_capa' : 'aprovar_fotos' });
      }
    }
  });
  await step('clips-pesquisa', async () => {
    // Clips: Claude pesquisa → Grok busca e dá nota → gestor autoriza os vídeos
    if (hasClaude && left() > 0) for (const it of await loadOpen(companyId, 'clip', 'pesquisa', Math.min(5, left()))) {
      const r = parseJSON(await callClaude(u, 'claude_clips', `Produto: ${it.ad_title || it.title} (SKU ${it.sku || '—'})`, { business_id: it.business_id }));
      used++;
      await push(it.id, 'Claude', 'Fez a pesquisa e o roteiro do clip', { stage: hasGrok ? 'buscar_videos' : 'pesquisa', data: { ...it.data, pesquisa: r } });
    }
  });
  await step('clips-videos', async () => {
    if (hasGrok && left() > 0) for (const it of await loadOpen(companyId, 'clip', 'buscar_videos', Math.min(5, left()))) {
      const r = parseJSON(await callGrok(u, 'grok_clips', `Produto: ${it.ad_title || it.title}\nDiferenciais: ${JSON.stringify(it.data?.pesquisa?.diferenciais || [])}`, { business_id: it.business_id }));
      used++;
      const videos = (Array.isArray(r) ? r : []).slice(0, 15).map((v) => ({ url: String(v.url || ''), dono: String(v.dono || ''), plataforma: String(v.plataforma || ''), nota: Number(v.nota) || 0, motivo: String(v.motivo || ''), status: 'pedir_autorizacao' }));
      await push(it.id, 'Grok', `Achou ${videos.length} vídeo(s) — aguardando autorização dos donos`, { stage: 'aguardando_aprovacao', data: { ...it.data, videos } });
    }
  });
  await step('promocoes-margem', async () => {
    // Promoções: app calcula a margem (sem token) → Grok escolhe → gestor aprova
    const calc = await loadOpen(companyId, 'promo', 'calcular', 500);
    if (calc.length) {
      const m = new Map((await adMetrics(companyId)).map((r) => [r.ad_id, r]));
      const tg = await targetsOf(companyId);
      for (const it of calc) {
        const r = m.get(it.ad_id); const t = tg(it.business_id, it.channel_id);
        const desconto = 0.10;
        if (!r || !r.fat) { await push(it.id, 'App', 'Sem vendas nos últimos 30 dias para calcular a margem', { stage: 'fora_margem' }); continue; }
        const after = (r.margem - r.fat * desconto) / (r.fat * (1 - desconto));
        const min = t.margem_min != null ? t.margem_min / 100 : 0;
        if (after < min) { await push(it.id, 'App', `Não cabe: margem com 10% de desconto ${(after * 100).toFixed(1)}% (mín. ${(min * 100).toFixed(1)}%)`, { stage: 'fora_margem', data: { ...it.data, margem_com_desconto: after, margem_min: min } }); continue; }
        await push(it.id, 'App', `Cabe: margem com 10% de desconto ${(after * 100).toFixed(1)}%`, { stage: 'escolher', data: { ...it.data, desconto: 10, margem_atual: r.margem / r.fat, margem_com_desconto: after, margem_min: min, fat30: r.fat, qty30: r.qty, curva: curves([...m.values()], await abcDaEmpresa(companyId)).get(it.ad_id) } });
      }
    }
  });
  await step('grok-decisoes', async () => {
    for (const [tab, stage, func, okStage] of [['promo', 'escolher', 'grok_promocoes', 'aguardando_aprovacao'], ['ads', 'analisar', 'grok_ads', 'aguardando_aprovacao'], ['oportunidade', 'sugerida', 'grok_oportunidades', 'aguardando_aprovacao']]) {
      if (!hasGrok || left() <= 0) break;
      if (skip(TAB_FUNC[tab])) continue;
      const list = await loadOpen(companyId, tab, stage, Math.min(30, left() * 10));
      for (const batch of porCliente(list, 15)) {
        const r = parseJSON(await callGrok(u, func, JSON.stringify(batch.map((x) => ({ id: x.id, cliente: x.business_name, canal: x.channel_name, sku: x.sku, titulo: x.title, ...x.data }))).slice(0, 60000), { items: batch.length, business_id: batch[0].business_id }));
        used += Math.ceil(batch.length / 10);
        for (const x of batch) {
          const v = (Array.isArray(r) ? r : []).find((y) => Number(y.id) === x.id) || {};
          if (tab === 'ads') await push(x.id, 'Grok', `Problema de ${v.causa || '?'} → ${v.fluxo || '?'}. ${v.motivo || ''} — aguardando o gestor`, { stage: okStage, data: { ...x.data, grok: v } });
          else await push(x.id, 'Grok', v.ok ? `Escolheu: ${v.motivo || ''} — aguardando o gestor` : `Não escolheu: ${v.motivo || ''}`, { stage: v.ok ? okStage : 'nao_escolhida', data: { ...x.data, grok: v } });
        }
      }
    }
  });
  return { used, log };
}

// ---------- agendador ----------
let running = false;
// ---------- aprovação automática pela curva: B-, C+, C- e sem curva não precisam do gestor ----------
export async function curvaDosItens(companyId) {
  const m = await adMetrics(companyId);
  return curvasPorCliente(m, await abcDaEmpresa(companyId));
}
const ORDEM_CURVA = ['A+', 'A-', 'B+', 'B-', 'C+', 'C-', 'S'];
// ficha é do SKU: vale a melhor curva entre os anúncios dele (em qualquer marketplace/conta)
const curvaDoItem = (cv, it) => (it.tab === 'ficha' && it.data?.anuncios?.length
  ? it.data.anuncios.map((id) => cv.get(id) || 'S').sort((a, b) => ORDEM_CURVA.indexOf(a) - ORDEM_CURVA.indexOf(b))[0]
  : cv.get(it.ad_id) || cv.get(it.data?.origem_ad) || 'S');
export const curvaDoItemExport = (cv, it) => curvaDoItem(cv, it);
let autoBusy = false;
// anúncio novo (criar, duplicar, falta neste canal, oportunidade): sempre passa pela aprovação do gestor, qualquer que seja a curva
export const anuncioNovo = (it) => it.tab === 'anuncio' && !it.ad_id;
export async function autoAprovar(companyId) {
  if (autoBusy) return 0;
  // chave em Configurações → IA e chaves: desligada (padrão), nada é aprovado sozinho, em nenhuma curva
  if (!(await settings(companyId)).auto_aprovar_curva) return 0;
  autoBusy = true;
  let n = 0;
  try {
    const cv = await curvaDosItens(companyId);
    const quem = (c) => ({ id: null, name: c === 'S' ? 'Automático (sem curva)' : `Automático (curva ${c})`, company_id: companyId, timezone: 'America/Sao_Paulo' });
    // itens esperando aprovação (vídeos de terceiros ficam com o gestor: precisam da autorização do dono)
    for (const it of await Q(`SELECT * FROM gc_items WHERE company_id=$1 AND tab <> 'clip' AND stage IN ('aguardando_aprovacao','aprovar_capa','aprovar_fotos') ORDER BY id`, [companyId])) {
      const c = curvaDoItem(cv, it);
      if (precisaAprovar(c) || anuncioNovo(it)) continue;
      try {
        if (temPartes(it.tab)) {
          for (const p of situacao(it).aguardando) {
            const cur = (await Q('SELECT * FROM gc_items WHERE id=$1', [it.id]))[0];
            if (cur.stage !== 'aguardando_aprovacao') break;
            await decidir(cur, quem(c), { ok: true, parte: p });
          }
        } else await decidir(it, quem(c), { ok: true });
        await pool.query("UPDATE gc_items SET data = data || $2::jsonb WHERE id=$1", [it.id, JSON.stringify({ auto_aprovado: { curva: c, em: new Date().toISOString() } })]);
        n++;
      } catch (e) { console.error('[aprovação automática]', it.id, e.message); }
    }
    // demandas sugeridas pelo avaliador
    const { criarDemanda } = await import('./agentapi.js');
    for (const sg of await Q(`SELECT * FROM demand_suggestions WHERE company_id=$1 AND status='aguardando'`, [companyId])) {
      const c = cv.get(sg.ad_id) || 'S';
      if (precisaAprovar(c)) continue;
      try {
        const gid = await criarDemanda(sg, c === 'S' ? 'Automático (sem curva)' : `Automático (curva ${c})`);
        await pool.query(`UPDATE demand_suggestions SET status='aprovada', motivo=$2, decided_at=now(), gc_item_id=$3 WHERE id=$1`, [sg.id, c === 'S' ? 'Aprovada automaticamente (sem curva)' : `Aprovada automaticamente (curva ${c})`, gid]);
        n++;
      } catch (e) { console.error('[demanda automática]', sg.id, e.message); }
    }
    if (n) broadcast(companyId, { type: 'gc' });
  } finally { autoBusy = false; }
  return n;
}
export async function autoAprovarTodos() {
  for (const c of await Q(`SELECT DISTINCT company_id FROM gc_items WHERE tab = ANY($1)`, [PRECISA_FICHA])) {
    try { const g = await garantirFichaPlataforma(c.company_id); if (g) broadcast(c.company_id, { type: 'gc' }); } catch (e) { console.error('[ficha da plataforma]', e.message); }
    try { const n = await pedirFichasFaltantes(c.company_id); if (n) console.log(`[fichas] empresa ${c.company_id}: ${n} ficha(s) pedida(s) para liberar título, fotos e clips`); } catch (e) { console.error('[fichas]', e.message); }
  }
  for (const c of await Q(`SELECT DISTINCT company_id FROM gc_items WHERE stage IN ('aguardando_aprovacao','aprovar_capa','aprovar_fotos')
    UNION SELECT DISTINCT company_id FROM demand_suggestions WHERE status='aguardando'`)) {
    try { const n = await autoAprovar(c.company_id); if (n) console.log(`[aprovação automática] empresa ${c.company_id}: ${n} item(ns) pela curva`); } catch (e) { console.error('[aprovação automática]', e.message); }
  }
}

export async function agentsTick(force = null) {
  if (running) return; running = true;
  try {
    const list = (await Q(`SELECT * FROM ai_settings WHERE (agents_enabled ${force ? 'OR company_id=$1' : ''})`, force ? [force] : [])).filter((s) => hasKey(s, 'claude') || hasKey(s, 'grok'));
    for (const s of list) {
      const usedToday = (await one(`SELECT COALESCE(sum(items),0)::int AS n FROM ai_calls WHERE company_id=$1 AND created_at >= date_trunc('day', now() AT TIME ZONE 'America/Sao_Paulo') AT TIME ZONE 'America/Sao_Paulo'`, [s.company_id])).n;
      let created = 0;
      if (force || !s.last_scan_at || Date.now() - new Date(s.last_scan_at) > 6 * 3600e3) created = await scanCompany(s.company_id);
      const budget = Math.max(0, (s.daily_items || 40) - usedToday);
      const r = budget > 0 ? await processCompany(s.company_id, Math.min(budget, 15)) : { used: 0, log: ['limite diário atingido'] };
      const msg = `${created} novo(s) na fila · ${r.used} item(ns) trabalhados${r.log.length ? ' · ' + r.log.join('; ') : ''}`;
      await pool.query('UPDATE ai_settings SET last_run_at=now(), last_run_result=$2 WHERE company_id=$1', [s.company_id, msg.slice(0, 500)]);
      broadcast(s.company_id, { type: 'gc' });
    }
  } catch (e) { console.error('[agentes]', e.message); } finally { running = false; }
}

// ---------- rotas: o gestor só aprova ou reprova ----------
export function registerAgents(app, { requireTab }) {
  const T = requireTab('contas');
  const done = (u) => broadcast(u.company_id, { type: 'gc' });

  // listas dos agentes: duas formas da MESMA consulta.
  //  - lista (GET /api/agents/items?tab=…): sem o histórico e sem as partes pesadas do JSON (rodadas do Claude/Grok,
  //    versões anteriores, rascunho completo…) — só o que as colunas mostram, com contadores no lugar das listas;
  //  - item completo (GET /api/agents/items/:id): tudo, ao abrir o detalhe. Nada é apagado do banco.
  const LEVES_SQL = `i.data - 'revisoes' - 'execucoes_claude' - 'versoes_anteriores' - 'resultado' - 'contexto' - 'ficha_atual' - 'campos' - 'tentativas'`;
  const itensDosAgentes = (u, { tab, id, completo }) => Q(`SELECT i.id, i.company_id, i.tab, i.kind, i.business_id, i.channel_id, i.ad_id, i.sku, i.title, i.stage, i.created_by, i.decided_by, i.decided_at,
        i.locked_until, i.note, i.attempts, i.live_at, i.created_at, i.updated_at, ${completo ? 'i.data, i.history' : `${LEVES_SQL} AS data, jsonb_array_length(coalesce(i.history, '[]'::jsonb)) AS n_hist,
        jsonb_build_object('n_revisoes', jsonb_array_length(coalesce(i.data->'revisoes', '[]'::jsonb)), 'n_versoes_anteriores', jsonb_array_length(coalesce(i.data->'versoes_anteriores', '[]'::jsonb))) AS contagens`},
        b.name AS business_name, b.color AS business_color, c.name AS channel_name, c.color AS channel_color, a.ad_code, a.link AS ad_link, a.title AS ad_title, a.plat_status, a.plat_status_raw, a.plat_status_at,
        d.name AS decided_name, ${TEM_FICHA_SQL('i')} AS tem_ficha, (SELECT json_agg(json_build_object('id', f.id, 'slot', f.slot, 'status', f.status, 'drive_status', f.drive_status, 'drive_link', f.drive_link, 'drive_erro', f.drive_erro, 'motivo', f.motivo, 'ajuste', f.ajuste, 'origem', f.origem, 'posicao', f.posicao, 'funcao', f.funcao, 'acao', f.acao, 'url_origem', f.url_origem) ORDER BY f.posicao NULLS LAST, f.id) FROM gc_files f WHERE f.item_id=i.id AND f.status NOT IN ('descartada','antes_envio')) AS files
      FROM gc_items i JOIN businesses b ON b.id=i.business_id AND NOT b.archived LEFT JOIN channels c ON c.id=i.channel_id LEFT JOIN ads a ON a.id=i.ad_id LEFT JOIN users d ON d.id=i.decided_by
      WHERE i.company_id=$1 AND ${id ? 'i.id=$2' : `i.tab=$2 AND i.stage <> 'descartado'`} ORDER BY i.updated_at DESC LIMIT 3000`, [u.company_id, id || tab]);
  // tira do JSON da lista o que só o detalhe usa (o valor de cada parte e o texto completo do rascunho/envio)
  const enxugar = (r) => {
    const d = { ...(r.data || {}), ...(r.contagens || {}) };
    if (d.draft && typeof d.draft === 'object') d.draft = { titulo: d.draft.titulo ?? null };
    if (d.partes && typeof d.partes === 'object') d.partes = Object.fromEntries(Object.entries(d.partes).map(([k, p]) => [k, { s: p?.s, por: p?.por, em: p?.em }]));
    if (d.envio_partes && typeof d.envio_partes === 'object') {
      if (Array.isArray(d.envio_partes.fotos)) d.n_fotos_envio = d.envio_partes.fotos.length; // a lista leve guarda só quantas fotos sobem
      d.envio_partes = Object.fromEntries(Object.keys(d.envio_partes).map((k) => [k, true]));
    }
    if (d.envio && typeof d.envio === 'object') { const { aplicado, ...e } = d.envio; d.envio = e; }
    if (r.tab !== 'envio') delete d.ultima_tentativa; else if (d.ultima_tentativa && typeof d.ultima_tentativa === 'object') { const { aplicado, ...e } = d.ultima_tentativa; d.ultima_tentativa = e; }
    if (d.ficha && typeof d.ficha === 'object' && r.tab !== 'envio') { d.n_campos_ficha = Array.isArray(d.ficha) ? d.ficha.length : Object.keys(d.ficha).length; delete d.ficha; }
    if (d.parecer_grok && typeof d.parecer_grok === 'object') d.parecer_grok = { aprovado: d.parecer_grok.aprovado, nota: d.parecer_grok.nota, n_problemas: (d.parecer_grok.problemas || []).length };
    const { contagens, ...resto } = r;
    return { ...resto, data: d, enxuto: true };
  };
  const extras = (r, cv, auto = false) => ({ curva: curvaDoItem(cv, r), precisa_aprovar: !auto || precisaAprovar(curvaDoItem(cv, r)) || anuncioNovo(r), anuncio_novo: anuncioNovo(r), ...(temPartes(r.tab) ? { partes_sit: situacao(r) } : {}),
    ...(r.tab === 'envio' ? { fila_envio: situacaoFilaEnvio(r.id) } : {}) });
  const anunciosDoSku = async (companyId, rows) => {
    const alvo = rows.filter((r) => ['foto', 'clip'].includes(r.tab) && r.sku);
    if (!alvo.length) return new Map();
    const lst = await Q(`SELECT a.id, a.business_id, lower(trim(a.sku)) AS sku, a.ad_code, a.plat_status, c.name AS canal, m.name AS conta FROM ads a JOIN channels c ON c.id=a.channel_id LEFT JOIN mkt_accounts m ON m.id=a.account_id
      WHERE a.company_id=$1 AND NOT a.archived AND coalesce(a.ad_code,'') <> '' AND coalesce(a.plat_status,'') NOT IN ('excluido','nao_encontrado') AND a.business_id = ANY($2::int[])`, [companyId, [...new Set(alvo.map((r) => r.business_id))]]);
    const m = new Map();
    for (const a of lst) { const k = `${a.business_id}|${a.sku}`; if (!m.has(k)) m.set(k, []); m.get(k).push({ id: a.id, canal: a.canal, conta: a.conta, ad_code: a.ad_code, status: a.plat_status }); }
    return m;
  };
  app.get('/api/agents/items', T, wrap(async (req, res) => {
    const u = req.user;
    const pairs = await channelPairs(u);
    const cv = await curvaDosItens(u.company_id);
    const auto = !!(await settings(u.company_id)).auto_aprovar_curva;
    const rows = await itensDosAgentes(u, { tab: String(req.query.tab || '') });
    const doSku = await anunciosDoSku(u.company_id, rows);
    res.json(rows.filter((r) => seesPair(pairs, u, r.business_id, r.channel_id) || (!r.channel_id && (!pairs || r.created_by === u.id)))
      .map((r) => enxugar({ ...r, ...extras(r, cv, auto), ...(['foto', 'clip'].includes(r.tab) && r.sku ? { anuncios_sku: doSku.get(`${r.business_id}|${String(r.sku).trim().toLowerCase()}`) || [] } : {}) })));
  }));
  app.get('/api/agents/items/:id', T, wrap(async (req, res) => {
    const u = req.user;
    const r = (await itensDosAgentes(u, { id: int(req.params.id), completo: true }))[0];
    const pairs = await channelPairs(u);
    if (!r || !(seesPair(pairs, u, r.business_id, r.channel_id) || (!r.channel_id && (!pairs || r.created_by === u.id)))) throw new HttpError(404, 'Item não encontrado');
    res.json({ ...r, ...extras(r, await curvaDosItens(u.company_id), !!(await settings(u.company_id)).auto_aprovar_curva) });
  }));

  const loadVisible = async (u, id) => {
    const it = await one(`SELECT i.*, b.name AS business_name FROM gc_items i JOIN businesses b ON b.id=i.business_id WHERE i.id=$1 AND i.company_id=$2`, [id, u.company_id]);
    if (!it || !seesPair(await channelPairs(u), u, it.business_id, it.channel_id)) throw new HttpError(404, 'Item não encontrado');
    return it;
  };

  // Drive: status da conta de serviço e reenvio de um vídeo que falhou
  app.get('/api/drive/status', T, wrap(async (req, res) => res.json(await driveStatus(req.user.company_id))));
  app.post('/api/agents/items/:id/fotos/drive', T, wrap(async (req, res) => {
    const it = await loadVisible(req.user, int(req.params.id));
    if (it.tab !== 'foto') throw new HttpError(404, 'Item não encontrado');
    await pool.query(`UPDATE gc_files SET drive_status=NULL, drive_erro=NULL WHERE item_id=$1 AND drive_status='erro'`, [it.id]);
    enfileirarFotos(it.id); res.json({ ok: true });
  }));
  // o gestor envia o arquivo do vídeo (quando a plataforma bloqueia o download pelo servidor)
  app.post('/api/agents/items/:id/videos/:k/arquivo', T, wrap(async (req, res) => {
    const it = await loadVisible(req.user, int(req.params.id));
    if (it.tab !== 'clip') throw new HttpError(404, 'Item não encontrado');
    if (Number(req.headers['content-length'] || 0) > 400 * 1024 * 1024) throw new HttpError(400, 'Vídeo acima de 400 MB');
    try { res.json({ ok: true, ...(await receberArquivoDeVideo(it, parseInt(req.params.k, 10), { stream: req, mime: String(req.headers['content-type'] || '').split(';')[0] }, req.user.name)) }); }
    catch (e) { throw new HttpError(e.status || 500, e.message); }
  }));
  // colocar no modelo do clip do ML os vídeos que já estavam no Drive (um, ou todos os do cliente com k = todos)
  app.post('/api/agents/items/:id/videos/:k/ml', T, wrap(async (req, res) => {
    const it = await loadVisible(req.user, int(req.params.id));
    const v = it.data?.videos?.[parseInt(req.params.k, 10)];
    if (it.tab !== 'clip' || !v) throw new HttpError(404, 'Vídeo não encontrado');
    if (v.drive?.status !== 'salvo') throw new HttpError(409, 'O vídeo ainda não está no Drive');
    if (v.drive?.ajuste) return res.json({ ok: true, ja_no_modelo: true });
    await enfileirarAjuste(it.id, parseInt(req.params.k, 10)); res.json({ ok: true, pedido_ao_agente: true });
  }));
  app.post('/api/agents/clips/ml-todos', T, wrap(async (req, res) => {
    const u = req.user;
    const rows = await Q(`SELECT id, business_id, channel_id, data FROM gc_items WHERE company_id=$1 AND tab='clip' AND stage <> 'descartado' AND data ? 'videos'`, [u.company_id]);
    const pairs = await channelPairs(u);
    let n = 0;
    for (const it of rows) {
      if (req.body?.cliente && it.business_id !== Number(req.body.cliente)) continue;
      if (!seesPair(pairs, u, it.business_id, it.channel_id) && pairs) continue;
      for (const [k, v] of (it.data.videos || []).entries()) if (v.drive?.status === 'salvo' && !v.drive.ajuste && await enfileirarAjuste(it.id, k)) n++;
    }
    res.json({ ok: true, na_fila: n });
  }));
  app.post('/api/agents/items/:id/videos/:k/drive', T, wrap(async (req, res) => {
    const it = await loadVisible(req.user, int(req.params.id));
    const k = parseInt(req.params.k, 10);
    const v = it.data?.videos?.[k];
    if (it.tab !== 'clip' || !v) throw new HttpError(404, 'Vídeo não encontrado');
    if (!['aprovado', 'autorizado'].includes(v.status)) throw new HttpError(409, 'Só vídeo aprovado vai para o Drive');
    await enfileirarDrive(it.id, k); res.json({ ok: true, pedido_ao_agente: true });
  }));

  // tentar novamente: devolve o item ao agente para refazer do zero (o que já foi aprovado continua travado; a versão anterior fica guardada)
  const INICIO = { texto: 'a_escrever', ficha: 'a_escrever', anuncio: 'a_escrever', foto: 'roteiro', clip: 'pesquisa' };
  const FUNC_TAB = { texto: 'texto', ficha: 'ficha', anuncio: 'anuncios', foto: 'fotos', clip: 'clips' };
  app.post('/api/agents/items/:id/refazer', T, wrap(async (req, res) => {
    const u = req.user;
    const it = await loadVisible(u, int(req.params.id));
    if (!INICIO[it.tab]) throw new HttpError(400, 'Este tipo de item não tem "tentar novamente"');
    if (['aprovado', 'no_ar', 'enviado', 'na_fila', 'aplicado'].includes(it.stage)) throw new HttpError(409, 'Este item já foi aprovado: peça um novo pelo anúncio');
    const d = { ...(it.data || {}) };
    const anterior = { em: new Date().toISOString(), por: u.name, stage: it.stage, draft: d.draft || null, ficha: d.ficha || null, parecer_grok: d.parecer_grok || null, execucoes_claude: (d.execucoes_claude || []).length };
    d.tentativas = [...(d.tentativas || []), anterior].slice(-10);
    const travadas = Object.fromEntries(Object.entries(d.partes || {}).filter(([, p]) => p.s === 'aprovado'));
    d.partes = travadas;
    d.draft = Object.fromEntries(Object.entries(travadas).map(([k, p]) => [k, p.valor]));
    if (it.tab === 'ficha') delete d.ficha;
    if (it.tab === 'texto' && it.ad_id && !travadas.ficha && !(d.faltam || []).some((x) => x.k === 'ficha')) d.faltam = [...(d.faltam || []), { k: 'ficha', l: 'Ficha técnica da plataforma' }];
    delete d.parecer_grok; delete d.alerta; delete d.refazer; delete d.feita_por;
    d.motivo_reprova = req.body?.motivo ? txt(req.body.motivo, 1000) : null;
    await pool.query('UPDATE gc_items SET stage=$2, data=$3, decided_by=NULL, decided_at=NULL, history = history || $4::jsonb, updated_at=now() WHERE id=$1',
      [it.id, INICIO[it.tab], JSON.stringify(d), hist(u.name, 'Pediu para tentar novamente' + (d.motivo_reprova ? `: ${d.motivo_reprova}` : '') + ' — a versão anterior ficou guardada')]);
    if (it.tab === 'foto') await pool.query("UPDATE gc_files SET status='reprovada' WHERE item_id=$1 AND status='gerada'", [it.id]).catch(() => {});
    avisarAgente(u.company_id, FUNC_TAB[it.tab], { refazer: 1, cliente_id: it.business_id, item: it.id }).catch(() => {});
    done(u); res.json({ ok: true, etapa: INICIO[it.tab] });
  }));

  // aprovar ou reprovar (com motivo). Reprovou o que a IA fez → volta para ela refazer.
  // lápis da ficha do produto: corrige um campo antes de aprovar. O valor do agente fica guardado em data.ficha_original (nada se perde)
  app.post('/api/agents/items/:id/ficha-campo', T, wrap(async (req, res) => {
    const u = req.user;
    const it = await loadVisible(u, int(req.params.id));
    if (it.tab !== 'ficha') throw new HttpError(404, 'Item não encontrado');
    if (it.stage !== 'aguardando_aprovacao') throw new HttpError(409, 'Só dá para corrigir a ficha enquanto ela aguarda a sua aprovação');
    const k = String(req.body?.k || '').trim().slice(0, 60);
    if (!/^[a-z0-9_]+$/.test(k)) throw new HttpError(400, 'Campo inválido');
    let v = req.body?.valor;
    if (typeof v === 'string') v = v.slice(0, 8000);
    else if (v != null && typeof v === 'object') { if (JSON.stringify(v).length > 20000) throw new HttpError(400, 'Valor grande demais'); }
    else throw new HttpError(400, 'Valor inválido');
    const d = it.data || {};
    const ficha = { ...(d.ficha || {}) };
    const original = { ...(d.ficha_original || {}) };
    if (!(k in original)) original[k] = k in ficha ? ficha[k] : null;
    ficha[k] = v;
    const editados = { ...(d.ficha_editados || {}), [k]: { por: u.name, em: new Date().toISOString() } };
    await pool.query(`UPDATE gc_items SET data = data || $2::jsonb, history = history || $3::jsonb, updated_at=now() WHERE id=$1`,
      [it.id, JSON.stringify({ ficha, ficha_original: original, ficha_editados: editados }), JSON.stringify([{ at: new Date().toISOString(), by: u.name, what: `Corrigiu o campo ${k} da ficha` }])]);
    broadcast(it.company_id, { type: 'gc' });
    res.json({ ok: true });
  }));
  app.post('/api/agents/items/:id/decide', T, wrap(async (req, res) => {
    const u = req.user;
    const it = await loadVisible(u, int(req.params.id));
    await decidir(it, u, { ok: !!req.body?.ok, motivo: txt(req.body?.motivo, 1000), parte: req.body?.parte, video: req.body?.video, fotos: Array.isArray(req.body?.fotos) ? req.body.fotos : null, valor: req.body?.valor ?? null });
    done(u); res.json({ ok: true });
  }));

  // situação dos agentes (para o topo das telas)
  app.get('/api/agents/status', T, wrap(async (req, res) => {
    const u = req.user;
    const s = await settings(u.company_id);
    const pairs = await channelPairs(u);
    const rows = await Q(`SELECT tab, stage, business_id, channel_id FROM gc_items WHERE company_id=$1 AND stage <> 'descartado'`, [u.company_id]);
    const vis = rows.filter((r) => seesPair(pairs, u, r.business_id, r.channel_id));
    const count = {};
    for (const r of vis) { const c = (count[r.tab] = count[r.tab] || { aprovar: 0, producao: 0, feitos: 0 }); if (['aguardando_aprovacao', 'aprovar_capa', 'aprovar_fotos'].includes(r.stage)) c.aprovar++; else if (FINAL.includes(r.stage)) c.feitos++; else c.producao++; }
    res.json({ auto_aprovar_curva: !!s.auto_aprovar_curva, enabled: !!s.agents_enabled, has_claude: hasKey(s, 'claude'), has_grok: hasKey(s, 'grok'), upload_enabled: !!s.upload_enabled, last_scan_at: s.last_scan_at, last_run_at: s.last_run_at, last_run_result: s.last_run_result, count, my_channels: pairs ? pairs.size : null });
  }));
  // envio para a plataforma agora (sem esperar as 18h) — respeita a trava de 7 dias
  app.post('/api/agents/envio-agora', T, wrap(async (req, res) => {
    if (req.user.role !== 'admin') throw new HttpError(403, 'Só administradores');
    res.json({ ok: true, ...(await enviarAgora(req.user.company_id, req.user.name)) });
  }));
  // aprovar / recusar o envio de um anúncio (depois de ver a prévia do que muda) e refazer a prévia
  // a fila de envio em tempo real (uma fila por canal)
  app.get('/api/agents/envios/fila', T, wrap(async (req, res) => {
    const lanes = retratoFilas(req.user.company_id);
    const ids = lanes.flatMap((l) => [l.subindo?.id, ...l.fila.map((x) => x.id)]).filter(Boolean);
    const info = ids.length ? await Q(`SELECT i.id, i.business_id, i.sku, i.title, a.ad_code, a.link AS ad_link, b.name AS business_name FROM gc_items i LEFT JOIN ads a ON a.id=i.ad_id LEFT JOIN businesses b ON b.id=i.business_id WHERE i.id = ANY($1)`, [ids]) : [];
    const por = Object.fromEntries(info.map((r) => [r.id, r]));
    const canais = Object.fromEntries((await Q('SELECT id, name, color FROM channels WHERE company_id=$1', [req.user.company_id])).map((c) => [c.id, c]));
    res.json(lanes.map((l) => ({ channel_id: l.channel_id, canal: canais[l.channel_id]?.name || 'Sem canal', cor: canais[l.channel_id]?.color || null,
      subindo: l.subindo ? { ...l.subindo, ...(por[l.subindo.id] || {}) } : null, fila: l.fila.map((x) => ({ ...x, ...(por[x.id] || {}) })) })));
  }));
  app.post('/api/agents/envios/:id/tentar', T, wrap(async (req, res) => {
    const it = await loadVisible(req.user, int(req.params.id));
    if (it.tab !== 'envio') throw new HttpError(404, 'Envio não encontrado');
    try { if (!(await tentarDeNovo(it.id, req.user.name))) throw new HttpError(409, 'Este envio não pode voltar para a fila'); }
    catch (e) { throw e instanceof HttpError ? e : new HttpError(e.status || 500, e.message); }
    res.json({ ok: true });
  }));
  app.post('/api/agents/envios/:id/aprovar', T, wrap(async (req, res) => {
    const it = await loadVisible(req.user, int(req.params.id));
    if (it.tab !== 'envio') throw new HttpError(404, 'Envio não encontrado');
    if (it.data?.envio_partes?.anuncio_novo && !it.ad_id && !(it.data?.previa?.criar && it.data?.previa?.ok && !it.data?.previa?.manual))
      throw new HttpError(409, it.data?.previa?.manual ? 'Este canal ainda sobe na mão: use "Ver pacote" e "Subi na mão".' : 'Anúncio novo: a prévia da plataforma ainda não deixa criar. Corrija o que ela apontou e rode a prévia de novo.');
    if (!it.data?.previa) throw new HttpError(409, 'Espere a prévia do que muda antes de aprovar');
    // galeria com poucas fotos: só sobe com confirmação (a plataforma troca a galeria inteira pela lista)
    const nFotos = Array.isArray(it.data?.envio_partes?.fotos) ? it.data.envio_partes.fotos.length : null;
    if (nFotos != null && nFotos < MIN_FOTOS && !req.body?.confirmar_poucas_fotos)
      return res.status(409).json({ error: `A galeria vai ficar com ${nFotos} foto(s) — menos de ${MIN_FOTOS}. Confirme para subir assim.`, codigo: 'poucas_fotos', fotos: nFotos });
    let ok;
    try { ok = await aprovarEnvio(it.id, req.user.name); } catch (e) { throw new HttpError(e.status || 500, e.message); }
    if (!ok) throw new HttpError(409, 'Este envio não está na fila');
    done(req.user); res.json({ ok: true });
  }));
  // fotos do envio: antes (o que está no ar) e depois (a galeria aprovada, na ordem), com a origem de cada uma
  app.get('/api/agents/envios/:id/galeria', T, wrap(async (req, res) => {
    const it = await loadVisible(req.user, int(req.params.id));
    if (it.tab !== 'envio') throw new HttpError(404, 'Envio não encontrado');
    const ids = (it.data?.envio_partes?.fotos || []);
    const rows = ids.filter((x) => typeof x === 'number').length ? await Q(`SELECT id, origem, posicao, funcao, acao, drive_status, drive_link FROM gc_files WHERE id = ANY($1::int[])`, [ids.filter((x) => typeof x === 'number')]) : [];
    const ad = it.ad_id ? (await Q('SELECT account_id, ad_code FROM ads WHERE id=$1', [it.ad_id]))[0] : null;
    const { galeriaGuardada } = await import('./galeria.js');
    const antesDoEnvio = it.data?.galeria_anterior?.fotos || null;
    res.json({
      antes: antesDoEnvio ? antesDoEnvio.map((f) => ({ url: f.url, foto: f.foto, ficou: f.ficou })) : (await galeriaGuardada(ad)).map((url) => ({ url })),
      antes_guardado: !!antesDoEnvio,
      depois: ids.map((x, n) => (typeof x === 'number' ? { n: n + 1, ...(rows.find((r) => r.id === x) || { id: x }) } : { n: n + 1, url: x, origem: 'plataforma' })),
    });
  }));
  // volta a galeria que estava no ar antes deste envio (entra como um envio novo: prévia + sua aprovação)
  app.post('/api/agents/envios/:id/restaurar-fotos', T, wrap(async (req, res) => {
    const it = await loadVisible(req.user, int(req.params.id));
    if (it.tab !== 'envio') throw new HttpError(404, 'Envio não encontrado');
    const ant = it.data?.galeria_anterior?.fotos;
    if (!ant?.length) throw new HttpError(409, 'Este envio não tem a galeria anterior guardada');
    const fotos = ant.map((f) => f.foto || f.url);
    const base = { company_id: it.company_id, business_id: it.business_id, channel_id: it.channel_id, ad_id: it.ad_id, sku: it.sku, title: it.title };
    const novo = await criarEnvio(base, { fotos }, 'Fotos (restaurar galeria anterior)', req.user.name, null);
    done(req.user); res.json({ ok: true, envio: novo });
  }));
  // anúncio novo subido na mão (com o pacote pronto): fecha o envio; o anúncio entra no catálogo na próxima leitura da plataforma
  app.post('/api/agents/envios/:id/subido-manual', T, wrap(async (req, res) => {
    const it = await loadVisible(req.user, int(req.params.id));
    if (it.tab !== 'envio' || it.stage !== 'na_fila' || !it.data?.envio_partes?.anuncio_novo) throw new HttpError(409, 'Este envio não é um anúncio novo esperando subir');
    const codigo = txt(req.body?.codigo, 60) || null;
    const agora = new Date().toISOString();
    await pool.query(`UPDATE gc_items SET stage='enviado', data = data || $2::jsonb, history = history || $3::jsonb, updated_at=now() WHERE id=$1`,
      [it.id, JSON.stringify({ manual: { por: req.user.name, em: agora, codigo }, enviado_em: agora, real: true, envio: { ok: true, manual: true, mudaria: [{ campo: 'Anúncio novo', de: null, para: codigo || 'subido na mão' }] } }),
        JSON.stringify([{ at: agora, by: req.user.name, what: `Subiu na mão${codigo ? ` (${codigo})` : ''}` }])]);
    broadcast(it.company_id, { type: 'gc' }); broadcast(it.company_id, { type: 'ads' });
    done(req.user); res.json({ ok: true });
  }));
  app.post('/api/agents/envios/:id/recusar', T, wrap(async (req, res) => {
    const it = await loadVisible(req.user, int(req.params.id));
    if (it.tab !== 'envio') throw new HttpError(404, 'Envio não encontrado');
    if (!(await reprovarEnvio(it.id, req.user.name, txt(req.body?.motivo, 500)))) throw new HttpError(409, 'Este envio não está na fila');
    done(req.user); res.json({ ok: true });
  }));
  app.post('/api/agents/envios/:id/previa', T, wrap(async (req, res) => {
    const it = await loadVisible(req.user, int(req.params.id));
    if (it.tab !== 'envio') throw new HttpError(404, 'Envio não encontrado');
    res.json({ ok: true, previa: await prepararEnvio(it.id) });
  }));
  app.post('/api/agents/run', T, wrap(async (req, res) => {
    if (req.user.role !== 'admin') throw new HttpError(403, 'Só administradores');
    agentsTick(req.user.company_id); // roda em segundo plano
    res.json({ ok: true });
  }));

  // regras de Ads por cliente e por canal
  app.get('/api/agents/targets', T, wrap(async (req, res) => {
    const u = req.user;
    const pairs = await channelPairs(u);
    const cli = await Q('SELECT * FROM gc_targets WHERE company_id=$1', [u.company_id]);
    const ch = await Q('SELECT * FROM gc_channel_targets WHERE company_id=$1', [u.company_id]);
    const combos = await Q(`SELECT DISTINCT m.business_id, m.channel_id FROM mkt_accounts m JOIN businesses b ON b.id=m.business_id AND NOT b.archived JOIN channels c ON c.id=m.channel_id AND NOT c.archived WHERE m.company_id=$1 AND m.active`, [u.company_id]);
    res.json({ cliente: cli.filter((t) => !u.scope || u.scope.includes(t.business_id)), canal: ch.filter((t) => seesPair(pairs, u, t.business_id, t.channel_id)), combos: combos.filter((c) => seesPair(pairs, u, c.business_id, c.channel_id)), admin: !pairs });
  }));
  app.put('/api/agents/targets', T, wrap(async (req, res) => {
    const u = req.user; const b = req.body || {};
    const bid = int(b.business_id), cid = int(b.channel_id);
    const n = (v) => (v === '' || v == null ? null : Number(v));
    if (!bid) throw new HttpError(400, 'Cliente inválido');
    if (!cid) {
      if (u.role !== 'admin') throw new HttpError(403, 'A regra geral do cliente é definida por um administrador');
      await pool.query(`INSERT INTO gc_targets (business_id, company_id, acos_max, tacos_max, roas_min, margem_min) VALUES ($1,$2,$3,$4,$5,$6)
        ON CONFLICT (business_id) DO UPDATE SET acos_max=$3, tacos_max=$4, roas_min=$5, margem_min=$6, updated_at=now()`, [bid, u.company_id, n(b.acos_max), n(b.tacos_max), n(b.roas_min), n(b.margem_min)]);
    } else {
      if (!seesPair(await channelPairs(u), u, bid, cid)) throw new HttpError(403, 'Você não é responsável por este canal');
      await pool.query(`INSERT INTO gc_channel_targets (business_id, channel_id, company_id, acos_max, tacos_max, roas_min, margem_min, updated_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
        ON CONFLICT (business_id, channel_id) DO UPDATE SET acos_max=$4, tacos_max=$5, roas_min=$6, margem_min=$7, updated_by=$8, updated_at=now()`, [bid, cid, u.company_id, n(b.acos_max), n(b.tacos_max), n(b.roas_min), n(b.margem_min), u.id]);
    }
    done(u); res.json({ ok: true });
  }));

  // cupons por canal: cada colaborador cria só nos canais dele; o administrador aprova e vê tudo separado por canal
  app.get('/api/agents/coupons', T, wrap(async (req, res) => {
    const u = req.user; const pairs = await channelPairs(u);
    const rows = await Q(`SELECT c.*, b.name AS business_name, ch.name AS channel_name, ch.color AS channel_color, a.name AS account_name, cu.name AS created_name, ap.name AS approved_name
      FROM gc_coupons c JOIN businesses b ON b.id=c.business_id LEFT JOIN channels ch ON ch.id=c.channel_id LEFT JOIN mkt_accounts a ON a.id=c.account_id
      LEFT JOIN users cu ON cu.id=c.created_by LEFT JOIN users ap ON ap.id=c.approved_by WHERE c.company_id=$1 ORDER BY ch.name, b.name, c.id`, [u.company_id]);
    res.json(rows.filter((r) => seesPair(pairs, u, r.business_id, r.channel_id)));
  }));
  app.post('/api/agents/coupons', T, wrap(async (req, res) => {
    const u = req.user; const b = req.body || {};
    const bid = int(b.business_id), cid = int(b.channel_id);
    if (!bid || !cid) throw new HttpError(400, 'Escolha o cliente e o canal');
    if (!seesPair(await channelPairs(u), u, bid, cid)) throw new HttpError(403, 'Você só cria cupons nos canais em que é responsável');
    const pct = Number(b.percent);
    if (!(pct > 0 && pct <= 90)) throw new HttpError(400, 'Desconto entre 0,1% e 90%');
    const admin = u.role === 'admin';
    await pool.query('INSERT INTO gc_coupons (company_id, business_id, channel_id, account_id, percent, renew, run_time, created_by, status, approved_by, approved_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)',
      [u.company_id, bid, cid, int(b.account_id), pct, ['diario', 'semanal', 'mensal'].includes(b.renew) ? b.renew : 'diario', /^\d{2}:\d{2}$/.test(b.run_time || '') ? b.run_time : '00:05', u.id,
        admin ? 'aprovado' : 'aguardando_aprovacao', admin ? u.id : null, admin ? new Date() : null]);
    done(u); res.status(201).json({ ok: true });
  }));
  app.patch('/api/agents/coupons/:id', T, wrap(async (req, res) => {
    const u = req.user;
    const c = await one('SELECT * FROM gc_coupons WHERE id=$1 AND company_id=$2', [int(req.params.id), u.company_id]);
    if (!c || !seesPair(await channelPairs(u), u, c.business_id, c.channel_id)) throw new HttpError(404, 'Cupom não encontrado');
    const b = req.body || {};
    if (b.decide !== undefined) {
      if (u.role !== 'admin') throw new HttpError(403, 'Só o administrador aprova');
      await pool.query('UPDATE gc_coupons SET status=$2, approved_by=$3, approved_at=now() WHERE id=$1', [c.id, b.decide ? 'aprovado' : 'recusado', u.id]);
    } else if (b.remove) await pool.query('DELETE FROM gc_coupons WHERE id=$1', [c.id]);
    else if (b.active !== undefined) await pool.query('UPDATE gc_coupons SET active=$2 WHERE id=$1', [c.id, !!b.active]);
    done(u); res.json({ ok: true });
  }));

  // oportunidades da pesquisa (colar o que o Claude trouxe da JoomPulse)
  app.post('/api/agents/opportunities', T, wrap(async (req, res) => {
    const u = req.user; const b = req.body || {};
    const bid = int(b.business_id);
    if (!bid || (u.scope && !u.scope.includes(bid))) throw new HttpError(400, 'Escolha o cliente no seletor do topo');
    let n = 0;
    for (const it of (Array.isArray(b.items) ? b.items : []).slice(0, 200)) {
      const title = txt(it.title, 300); if (!title) continue;
      await pool.query(`INSERT INTO gc_items (company_id, tab, kind, business_id, channel_id, title, stage, data, history, created_by) VALUES ($1,'oportunidade','pesquisa',$2,$3,$4,'sugerida',$5,$6,$7)`,
        [u.company_id, bid, int(it.channel_id), title, JSON.stringify(it.data || {}), hist(u.name, 'Oportunidade adicionada'), u.id]);
      n++;
    }
    done(u); res.status(201).json({ created: n });
  }));
}
