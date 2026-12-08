// Envio para a plataforma: quem sobe é o SISTEMA (pela API do Relatório de Vendas), nunca o agente.
// Cada parte aprovada (título/descrição, fotos, vídeo, ficha técnica, anúncio novo) entra na fila de envio do anúncio
// sem esperar o resto ficar pronto. Uma vez por dia (18h) o sistema junta o que está aprovado de cada anúncio e envia de uma vez.
// Regra dos 7 dias: depois de uma alteração, o anúncio fica 7 dias sem nova alteração (para medir o efeito); o que chegar nesse
// período espera na fila e sai no primeiro envio depois da trava.
import { pool, broadcast } from './db.js';
import { simulateItem, simularAnuncio, enviarAnuncioDeVerdade, detalheAnuncio } from './relatorios.js';
import { gravarStatus, BLOQUEADOS, AD_LIBERADO_SQL } from './status.js';
import { precisaAprovar, curvaLabel } from './curva.js';
import { settings } from './gestao.js';

const Q = async (sql, p) => (await pool.query(sql, p)).rows;
const hist = (who, what) => JSON.stringify([{ at: new Date().toISOString(), by: who, what }]);
const hoje = () => new Date(new Date().toLocaleString('en-US', { timeZone: 'America/Sao_Paulo' })).toISOString().slice(0, 10);
const maisDias = (d, n) => { const x = new Date(`${d}T12:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
export const NOME_PARTE = { titulo: 'Título', descricao: 'Descrição', fotos: 'Fotos', video: 'Vídeo', ficha: 'Ficha técnica da plataforma', categoria: 'Categoria', variacoes: 'Variações', anuncio_novo: 'Anúncio novo' };

// entra na fila de envio. UM envio por anúncio: cada parte nova substitui a versão anterior da mesma parte
// (a anterior fica guardada em versoes_anteriores). Antes de subir: prévia do que muda na plataforma + aprovação
// (mesma regra das outras telas: curvas A+, A- e B+ esperam o gestor; B- para baixo e sem curva seguem automático).
export async function criarEnvio(base, partes, origem, quem, origemItem = null) {
  const limpas = Object.fromEntries(Object.entries(partes || {}).filter(([, v]) => v != null && !(Array.isArray(v) && !v.length) && v !== ''));
  if (!Object.keys(limpas).length) return null;
  // trava central: cliente de consultoria não tem envio para a plataforma por aqui
  if (base.business_id && (await Q(`SELECT 1 FROM businesses WHERE id=$1 AND tipo='consultoria'`, [base.business_id])).length) return null;
  const agora = new Date().toISOString();
  const origens = Object.fromEntries(Object.keys(limpas).map((k) => [k, { origem, em: agora, origem_item: origemItem, por: quem }]));
  // um envio por anúncio: o que está na fila — ou o que falhou (ex.: devolvido ao agente) — recebe a nova versão e volta a esperar aprovação
  const aberto = base.ad_id ? (await Q(`SELECT id, data FROM gc_items WHERE company_id=$1 AND tab='envio' AND stage IN ('na_fila','falhou') AND ad_id=$2 ORDER BY (stage='na_fila') DESC, id DESC LIMIT 1`, [base.company_id, base.ad_id]))[0] : null;
  let id;
  if (aberto) {
    const d = aberto.data || {};
    const anteriores = Object.keys(limpas).filter((k) => d.envio_partes?.[k] != null).map((k) => ({ parte: k, valor: d.envio_partes[k], ...(d.partes_origem?.[k] || {}), substituida_em: agora }));
    const data = { ...d, envio_partes: { ...(d.envio_partes || {}), ...limpas }, partes_origem: { ...(d.partes_origem || {}), ...origens },
      versoes_anteriores: [...(d.versoes_anteriores || []), ...anteriores].slice(-30), previa: null, aprovado_envio: null,
      falha: null, erro_envio: null, erro_envio_em: null, tentativas_envio: 0 };
    await pool.query('UPDATE gc_items SET stage=\'na_fila\', data=$2, history = history || $3::jsonb, updated_at=now() WHERE id=$1', [aberto.id, JSON.stringify(data),
      hist(quem, `Nova versão na fila: ${Object.keys(limpas).map((k) => NOME_PARTE[k] || k).join(', ')} (vindo de ${origem})${anteriores.length ? ' — substitui a versão anterior' : ''}`)]);
    id = aberto.id;
  } else {
    id = (await Q(`INSERT INTO gc_items (company_id, tab, kind, business_id, channel_id, ad_id, sku, title, stage, data, history)
      VALUES ($1,'envio','subir',$2,$3,$4,$5,$6,'na_fila',$7,$8) RETURNING id`,
    [base.company_id, base.business_id, base.channel_id, base.ad_id || null, base.sku || null, base.title || base.sku || '',
      JSON.stringify({ envio_partes: limpas, partes_origem: origens, origem, origem_item: origemItem }), hist(quem, `Aprovado e na fila de envio: ${Object.keys(limpas).map((k) => NOME_PARTE[k] || k).join(', ')} (vindo de ${origem})`)]))[0].id;
  }
  broadcast(base.company_id, { type: 'gc' });
  setTimeout(() => prepararEnvio(id).catch((e) => console.error('[prévia de envio]', e.message)), 1500);
  return id;
}

// prévia (o que muda na plataforma); a aprovação do envio é sempre do gestor
export async function prepararEnvio(itemId) {
  const it = (await Q(`SELECT i.*, a.ad_code, a.account_id FROM gc_items i LEFT JOIN ads a ON a.id=i.ad_id WHERE i.id=$1 AND i.tab='envio' AND i.stage='na_fila'`, [itemId]))[0];
  if (!it) return null;
  const d = it.data || {};
  // anúncio novo (criar/duplicar): a criação pela API ainda não existe — a prévia é o pacote para subir na mão
  if (!it.ad_id && d.envio_partes?.anuncio_novo) {
    const n = d.envio_partes.anuncio_novo;
    const previa = { ok: true, manual: true, mudaria: [{ campo: 'Anúncio novo', de: null, para: n.titulo || it.title || it.sku }],
      avisos: ['A criação de anúncio pela API ainda não existe: abra o pacote, suba na mão e marque "Subi na mão".'] };
    await pool.query('UPDATE gc_items SET data = data || $2::jsonb, updated_at=now() WHERE id=$1', [it.id, JSON.stringify({ previa })]);
    broadcast(it.company_id, { type: 'gc' });
    return previa;
  }
  const dados = { ...(d.envio_partes || {}) };
  if (Array.isArray(dados.fotos)) dados.fotos = dados.fotos.map((f) => (typeof f === 'number' ? `gestao://foto/${f}` : f));
  const previa = await simularAnuncio(it, dados);
  if (previa?.ok && it.ad_id && previa.status) await gravarStatus(it.ad_id, previa.status, previa.sub_status).then(() => broadcast(it.company_id, { type: 'ads' })).catch(() => {});
  if (dados.video) previa.mudaria = [...(previa.mudaria || []), { campo: 'Vídeo', de: 'atual', para: 'novo clip' }];
  const { curvaDosItens, curvaDoItemExport } = await import('./agents.js');
  const curva = curvaDoItemExport(await curvaDosItens(it.company_id), it);
  const data = { ...d, previa, curva };
  let what = previa.ok ? `Prévia: mudaria ${previa.mudaria.map((m) => m.campo).join(', ') || 'nada'}` : `Prévia não rodou: ${previa.erro}`;
  // nada sobe sem o gestor aprovar (vale para qualquer curva)
  await pool.query('UPDATE gc_items SET data=$2, history = history || $3::jsonb, updated_at=now() WHERE id=$1', [it.id, JSON.stringify(data), hist('Sistema', what)]);
  broadcast(it.company_id, { type: 'gc' });
  return previa;
}

// a fila antiga tinha uma linha por aprovação: junta numa só por anúncio (a mais recente de cada parte vale; nada se perde)
export async function unificarEnvios() {
  // travas de 7 dias criadas por envios em modo teste (nada mudou na plataforma): libera
  const lib = await pool.query(`UPDATE ads a SET agent_lock_until=NULL WHERE a.agent_lock_until IS NOT NULL AND EXISTS (SELECT 1 FROM gc_items i WHERE i.ad_id=a.id AND i.tab='envio' AND i.stage='enviado' AND coalesce(i.data->>'real','false') <> 'true')
    AND NOT EXISTS (SELECT 1 FROM gc_items i WHERE i.ad_id=a.id AND i.tab='envio' AND i.stage='enviado' AND i.data->>'real' = 'true')`);
  if (lib.rowCount) { await pool.query(`UPDATE gc_items SET data = data - 'trava_ate' WHERE tab='envio' AND stage='na_fila' AND data ? 'trava_ate'`); console.log(`[envio] ${lib.rowCount} anúncio(s) liberados da trava de 7 dias criada em modo teste`); }
  // envios aprovados automaticamente pela curva (regra antiga) voltam a esperar o gestor
  await pool.query(`UPDATE gc_items SET data = data - 'aprovado_envio', history = history || $1::jsonb WHERE tab='envio' AND stage='na_fila' AND data->'aprovado_envio'->>'auto' = 'true'`, [hist('Sistema', 'Volta a esperar a aprovação do gestor: nada sobe sem ele aprovar')]);
  const grupos = await Q(`SELECT ad_id, array_agg(id ORDER BY id) AS ids FROM gc_items WHERE tab='envio' AND stage='na_fila' AND ad_id IS NOT NULL GROUP BY ad_id HAVING count(*) > 1`);
  for (const g of grupos) {
    const itens = await Q('SELECT id, data, created_at FROM gc_items WHERE id = ANY($1) ORDER BY id', [g.ids]);
    const fica = itens[itens.length - 1];
    const partes = {}, origens = {}, anteriores = [];
    for (const it of itens) for (const [k, v] of Object.entries(it.data?.envio_partes || {})) {
      if (partes[k] != null) anteriores.push({ parte: k, valor: partes[k], ...(origens[k] || {}), substituida_em: it.created_at });
      partes[k] = v; origens[k] = it.data?.partes_origem?.[k] || { origem: it.data?.origem, em: it.created_at, origem_item: it.data?.origem_item };
    }
    for (const it of itens) if (it.id !== fica.id) await pool.query(`UPDATE gc_items SET stage='substituido', history = history || $2::jsonb, updated_at=now() WHERE id=$1`, [it.id, hist('Sistema', `Juntado no envio #${fica.id} (um envio por anúncio, vale a última versão de cada parte)`)]);
    await pool.query('UPDATE gc_items SET data = data || $2::jsonb, history = history || $3::jsonb, updated_at=now() WHERE id=$1',
      [fica.id, JSON.stringify({ envio_partes: partes, partes_origem: origens, versoes_anteriores: [...(fica.data?.versoes_anteriores || []), ...anteriores].slice(-30), previa: null, aprovado_envio: null }),
        hist('Sistema', `Recebeu ${itens.length - 1} envio(s) do mesmo anúncio; ficou só a última versão de cada parte`)]);
  }
  // envios aprovados que falharam antes desta versão (com o retorno da plataforma guardado): classifica agora
  for (const it of await Q(`SELECT i.*, a.ad_code, a.account_id FROM gc_items i LEFT JOIN ads a ON a.id=i.ad_id WHERE i.tab='envio' AND i.stage='na_fila'
      AND coalesce(i.data->>'aprovado_envio','') <> '' AND i.data ? 'ultima_tentativa' AND NOT (i.data ? 'falha')`)) {
    await tratarFalha(it, [it], it.data.ultima_tentativa || {}, it.data.erro_envio || 'não subiu', 'Sistema').catch((e) => console.error('[envio] revisar falha', it.id, e.message));
  }
  // prévia de tudo o que está na fila sem prévia
  const sem = await Q(`SELECT id FROM gc_items WHERE tab='envio' AND stage='na_fila' AND coalesce(data->>'previa', '') = ''`);
  for (const r of sem) await prepararEnvio(r.id).catch(() => {});
  return grupos.length;
}

export async function aprovarEnvio(itemId, quem) {
  const it = (await Q(`SELECT i.id, i.company_id, i.data, a.plat_status FROM gc_items i LEFT JOIN ads a ON a.id=i.ad_id WHERE i.id=$1 AND i.tab='envio' AND i.stage='na_fila'`, [itemId]))[0];
  if (!it) return false;
  if (BLOQUEADOS.includes(it.plat_status)) throw Object.assign(new Error(it.plat_status === 'excluido' ? 'Anúncio excluído/fechado na plataforma: não dá para alterar. Recuse este envio.' : 'Anúncio não existe mais nesta conta da plataforma. Recuse este envio.'), { status: 409 });
  await pool.query('UPDATE gc_items SET data = data || $2::jsonb, history = history || $3::jsonb, updated_at=now() WHERE id=$1',
    [it.id, JSON.stringify({ aprovado_envio: { por: quem, em: new Date().toISOString() }, tentativas_envio: 0 }), hist(quem, 'Aprovou o envio para a plataforma (viu a prévia do que muda)')]);
  broadcast(it.company_id, { type: 'gc' });
  await enfileirarEnvio(it.company_id, it.id, quem); // aprovou: entra na fila do canal (um anúncio por vez); não espera subir
  return true;
}

// ---- FILA DE ENVIO: uma fila por canal (ML, Shopee, Magalu…), as filas rodam ao mesmo tempo ----
// Dentro de cada canal sobe um anúncio por vez, na ordem da aprovação, com uma pausa curta entre um e outro (limite da plataforma).
// Aprovar, "Enviar agora" e o tick só colocam na fila. A fila fica na memória: se o servidor reiniciar, o tick põe de volta.
const PAUSA_MS = 1500;
const filas = new Map(); // channel_id → { fila: [{ companyId, id, quem, em }], subindo: {…}|null, rodando }
const filaDo = (canal) => { if (!filas.has(canal)) filas.set(canal, { fila: [], subindo: null, rodando: false }); return filas.get(canal); };
export function situacaoFilaEnvio(id) {
  for (const f of filas.values()) {
    if (f.subindo?.id === id) return { subindo: true, posicao: 0, na_fila: f.fila.length + 1 };
    const i = f.fila.findIndex((x) => x.id === id);
    if (i >= 0) return { subindo: false, posicao: i + 1 + (f.subindo ? 1 : 0), na_fila: f.fila.length + (f.subindo ? 1 : 0) };
  }
  return null;
}
// o retrato das filas para a tela "Subindo" (tempo real)
export function retratoFilas(companyId) {
  const out = [];
  for (const [canal, f] of filas) {
    const doCliente = (x) => x && x.companyId === companyId;
    if (!doCliente(f.subindo) && !f.fila.some(doCliente)) continue;
    out.push({ channel_id: canal, subindo: doCliente(f.subindo) ? { id: f.subindo.id, desde: f.subindo.desde } : null, fila: f.fila.filter(doCliente).map((x) => ({ id: x.id, em: x.em })) });
  }
  return out;
}
export async function enfileirarEnvio(companyId, id, quem = 'Sistema') {
  if (situacaoFilaEnvio(id)) return false;
  const r = (await Q('SELECT channel_id FROM gc_items WHERE id=$1', [id]))[0];
  const f = filaDo(r?.channel_id || 0);
  f.fila.push({ companyId, id, quem, em: new Date().toISOString() });
  broadcast(companyId, { type: 'gc' });
  if (!f.rodando) rodarFila(f);
  return true;
}
async function rodarFila(f) {
  f.rodando = true;
  try {
    while (f.fila.length) {
      const x = f.fila.shift();
      f.subindo = { ...x, desde: new Date().toISOString() }; broadcast(x.companyId, { type: 'gc' });
      try { await enviarFila(x.companyId, x.quem, [x.id]); } catch (e) { console.error('[envio] item', x.id, e.message); }
      f.subindo = null; broadcast(x.companyId, { type: 'gc' });
      if (f.fila.length) await new Promise((ok) => setTimeout(ok, PAUSA_MS));
    }
  } finally { f.rodando = false; f.subindo = null; }
}
// o que está aprovado e pode subir agora (fora da trava; quem falhou espera 1 h antes de tentar de novo, a não ser que forceAgora)
async function aprovadosParaSubir(companyId, forcarAgora = false) {
  return Q(`SELECT i.id FROM gc_items i LEFT JOIN ads a ON a.id=i.ad_id
    WHERE i.company_id=$1 AND i.tab='envio' AND i.stage='na_fila' AND coalesce(i.data->>'aprovado_envio','') <> '' AND (a.id IS NULL OR ${AD_LIBERADO_SQL('a')})
      AND (a.agent_lock_until IS NULL OR a.agent_lock_until <= (now() AT TIME ZONE 'America/Sao_Paulo')::date)
      ${forcarAgora ? '' : `AND (i.data->>'erro_envio_em' IS NULL OR (i.data->>'erro_envio_em')::timestamptz < now() - interval '1 hour') AND coalesce((i.data->>'tentativas_envio')::int, 0) < 3`}
    ORDER BY (i.data->'aprovado_envio'->>'em') NULLS LAST, i.id`, [companyId]);
}
export async function enviarAgora(companyId, quem) {
  const ids = await aprovadosParaSubir(companyId, true);
  let entraram = 0; for (const r of ids) if (await enfileirarEnvio(companyId, r.id, quem)) entraram++;
  return { na_fila: entraram };
}
export async function reprovarEnvio(itemId, quem, motivo) {
  const it = (await Q(`SELECT id, company_id FROM gc_items WHERE id=$1 AND tab='envio' AND stage IN ('na_fila','falhou')`, [itemId]))[0];
  if (!it) return false;
  await pool.query(`UPDATE gc_items SET stage='recusado_envio', history = history || $2::jsonb, updated_at=now() WHERE id=$1`, [it.id, hist(quem, `Recusou o envio: ${motivo || 'sem motivo'} — nada sobe`)]);
  broadcast(it.company_id, { type: 'gc' });
  return true;
}

// envio do dia: junta por anúncio, respeita a trava de 7 dias, envia (hoje em modo teste) e trava o anúncio
export async function enviarFila(companyId, quem = 'Sistema', soIds = null) {
  const s = await settings(companyId);
  const itens = await Q(`SELECT i.*, a.ad_code, a.account_id, a.agent_lock_until FROM gc_items i LEFT JOIN ads a ON a.id=i.ad_id
    WHERE i.company_id=$1 AND i.tab='envio' AND i.stage='na_fila' AND coalesce(i.data->>'aprovado_envio', '') <> '' ${soIds ? 'AND i.id = ANY($2)' : String(quem).startsWith('Sistema') ? `AND (i.data->>'erro_envio_em' IS NULL OR (i.data->>'erro_envio_em')::timestamptz < now() - interval '1 hour')` : ''} ORDER BY i.id`, [companyId, ...(soIds ? [soIds] : [])]);
  const porAnuncio = {};
  for (const it of itens) (porAnuncio[it.ad_id ? `a${it.ad_id}` : `i${it.id}`] = porAnuncio[it.ad_id ? `a${it.ad_id}` : `i${it.id}`] || []).push(it);
  const dia = hoje();
  let enviados = 0, travados = 0;
  for (const lista of Object.values(porAnuncio)) {
    const ad = lista[0];
    const trava = ad.agent_lock_until ? String(ad.agent_lock_until instanceof Date ? ad.agent_lock_until.toISOString() : ad.agent_lock_until).slice(0, 10) : null;
    if (ad.ad_id && trava && trava > dia) {
      for (const it of lista) if (it.data?.trava_ate !== trava) await pool.query('UPDATE gc_items SET data = data || $2::jsonb, updated_at=now() WHERE id=$1', [it.id, JSON.stringify({ trava_ate: trava })]);
      travados += lista.length; continue;
    }
    // junta as partes aprovadas (a mais recente vale)
    const partes = {}; for (const it of lista) Object.assign(partes, it.data?.envio_partes || {});
    const principal = lista[lista.length - 1];
    await pool.query('UPDATE gc_items SET data = data || $2::jsonb WHERE id=$1', [principal.id, JSON.stringify({ envio_partes: partes })]);
    // subida ligada em Configurações → aplica na plataforma; desligada → modo teste (mostra o que mudaria, nada sobe)
    let envio, real = false;
    if (s.upload_enabled) {
      const base = (await Q(`SELECT i.*, a.ad_code, a.account_id FROM gc_items i LEFT JOIN ads a ON a.id=i.ad_id WHERE i.id=$1`, [principal.id]))[0];
      envio = await enviarAnuncioDeVerdade({ ...base, envio_item_id: base.id }, partes);
      real = !!envio.ok;
      if (!envio.ok) { // não subiu (ou subiu em parte): continua na fila, com o motivo de cada campo à vista
        const falhas = (envio.mudaria || []).filter((m) => m.ok === false).map((m) => `${m.campo}: ${m.erro || 'recusado'}`);
        const subiram = (envio.mudaria || []).filter((m) => m.ok !== false).map((m) => m.campo);
        const motivo = envio.erro || (falhas.length ? falhas.join(' · ') : 'a plataforma não aceitou, sem motivo informado') + (subiram.length ? ` (subiu: ${subiram.join(', ')})` : '');
        await tratarFalha(base, lista, envio, motivo, quem);
        continue;
      }
    } else envio = await simulateItem(principal.id);
    const ate = maisDias(dia, 7);
    for (const it of lista) {
      await pool.query(`UPDATE gc_items SET stage='enviado', data = data || $2::jsonb, history = history || $3::jsonb, updated_at=now() WHERE id=$1`,
        [it.id, JSON.stringify({ envio, enviado_em: new Date().toISOString(), real, junto_com: lista.length > 1 ? lista.map((x) => x.id) : undefined }),
          hist(quem, `${real ? 'Enviado' : 'Envio em teste (nada mudou na plataforma)'}: ${Object.keys(it.data?.envio_partes || {}).map((k) => NOME_PARTE[k] || k).join(', ')}${ad.ad_id && real ? ` — anúncio travado até ${ate.split('-').reverse().join('/')}` : ''}`)]);
    }
    if (ad.ad_id && real) { await pool.query('UPDATE ads SET agent_lock_until=$2 WHERE id=$1', [ad.ad_id, ate]); broadcast(companyId, { type: 'ads' }); } // em modo teste nada mudou: não trava
    enviados += lista.length;
  }
  if (enviados || travados) broadcast(companyId, { type: 'gc' });
  return { enviados, travados };
}

// aprovado sobe na hora; este tick (a cada 10 min) sobe o que estava aprovado esperando a trava de 7 dias acabar
export async function envioDiarioTick() {
  for (const c of await Q(`SELECT DISTINCT company_id FROM gc_items WHERE tab='envio' AND stage='na_fila' AND coalesce(data->>'aprovado_envio', '') <> ''`)) {
    try {
      let n = 0; for (const r of await aprovadosParaSubir(c.company_id)) if (await enfileirarEnvio(c.company_id, r.id, 'Sistema (fila de envio)')) n++;
      if (n) console.log(`[envio] empresa ${c.company_id}: ${n} anúncio(s) entraram na fila de envio`);
    } catch (e) { console.error('[envio]', e.message); }
  }
}

// ---- quando a plataforma recusa ----
// 1) anúncio excluído/fechado: não tenta mais (vai para Falhou);
// 2) recusa de conteúdo (ficha/atributo, título, descrição): volta sozinho para o agente com o motivo (vai para Falhou, "devolvido ao agente");
// 3) o resto (rede, token, plataforma fora): tenta de novo 1 h depois, até 3 vezes; depois vai para Falhou.
const PARTE_DO_CAMPO = (campo) => /ficha|atribut/i.test(campo) ? 'ficha' : /t[ií]tulo/i.test(campo) ? 'titulo' : /descri/i.test(campo) ? 'descricao' : /categoria/i.test(campo) ? 'categoria' : null;
const RECUSA_DE_CONTEUDO = /invalid|inválid|error_busi|attribute|atribut|required|obrigat|not allowed|não permitid|400/i;
async function tratarFalha(base, lista, envio, motivo, quem) {
  const agora = new Date().toISOString();
  // confere o status do anúncio na plataforma (ex.: excluído) antes de decidir
  let status = null;
  if (base?.ad_id) {
    try { const r = await detalheAnuncio({ id: base.ad_id, account_id: base.account_id, ad_code: base.ad_code }); if (r.ok) status = (await Q('SELECT plat_status FROM ads WHERE id=$1', [base.ad_id]))[0]?.plat_status; else status = (await Q('SELECT plat_status FROM ads WHERE id=$1', [base.ad_id]))[0]?.plat_status; }
    catch { /* segue sem status */ }
  }
  const falhas = (envio.mudaria || []).filter((m) => m.ok === false);
  const subiu = (envio.mudaria || []).filter((m) => m.ok !== false).map((m) => m.campo);
  let falha = null;
  if (BLOQUEADOS.includes(status)) falha = { tipo: 'excluido', motivo: status === 'excluido' ? 'Anúncio excluído/fechado na plataforma: não dá para alterar.' : 'O anúncio não existe mais nesta conta da plataforma.' };
  else {
    const devolver = [...new Set(falhas.filter((m) => RECUSA_DE_CONTEUDO.test(String(m.erro || ''))).map((m) => PARTE_DO_CAMPO(m.campo)).filter(Boolean))];
    if (devolver.length && base?.ad_id) {
      await devolverAoAgente(base, devolver, falhas.filter((m) => devolver.includes(PARTE_DO_CAMPO(m.campo))).map((m) => `${m.campo}: ${m.erro}`).join(' · '));
      falha = { tipo: 'devolvido', partes: devolver, motivo };
    }
  }
  for (const it of lista) {
    const tent = (Number(it.data?.tentativas_envio) || 0) + 1;
    const vira = falha || (tent >= 3 ? { tipo: 'tentativas', motivo } : null);
    const dados = { erro_envio: motivo, erro_envio_em: agora, ultima_tentativa: envio, tentativas_envio: tent, subiu_em_parte: subiu.length ? subiu : null, ...(vira ? { falha: { ...vira, em: agora } } : {}) };
    await pool.query(`UPDATE gc_items SET ${vira ? "stage='falhou', " : ''}data = data || $2::jsonb, history = history || $3::jsonb, updated_at=now() WHERE id=$1`,
      [it.id, JSON.stringify(dados), hist(quem, vira?.tipo === 'excluido' ? `Não subiu: ${vira.motivo} Parou de tentar.` : vira?.tipo === 'devolvido' ? `Não subiu: a plataforma recusou ${vira.partes.map((k) => NOME_PARTE[k] || k).join(', ')} — devolvido ao agente com o motivo` : vira ? `Não subiu depois de ${tent} tentativas: ${motivo}` : `Não subiu na plataforma (tenta de novo em 1 h): ${motivo}`)]);
  }
  broadcast(base?.company_id || lista[0].company_id, { type: 'gc' });
}
// a plataforma recusou o conteúdo: o agente de Título e descrição refaz as partes com o motivo
async function devolverAoAgente(base, partes, motivo) {
  const ROT = { titulo: 'Título', descricao: 'Descrição', ficha: 'Ficha técnica da plataforma', categoria: 'Categoria' };
  const faltam = partes.map((k) => ({ k, l: ROT[k] || k }));
  const contexto = `A plataforma recusou o envio. Motivo: ${motivo}. Refaça só ${faltam.map((f) => f.l).join(', ')}, seguindo os campos obrigatórios e os valores aceitos da categoria (leia GET /anuncios/:id/plataforma).`;
  const aberto = (await Q(`SELECT id FROM gc_items WHERE company_id=$1 AND tab='texto' AND ad_id=$2 AND stage='a_escrever' ORDER BY id DESC LIMIT 1`, [base.company_id, base.ad_id]))[0];
  if (aberto) {
    await pool.query(`UPDATE gc_items SET data = data || jsonb_build_object('faltam', $2::jsonb, 'recusa_plataforma', $3::text, 'contexto', $4::text), history = history || $5::jsonb, updated_at=now() WHERE id=$1`,
      [aberto.id, JSON.stringify(faltam), motivo, contexto, hist('Sistema', `A plataforma recusou: ${motivo}`)]);
  } else {
    await pool.query(`INSERT INTO gc_items (company_id, tab, kind, business_id, channel_id, ad_id, sku, title, stage, data, history) VALUES ($1,'texto','texto',$2,$3,$4,$5,$6,'a_escrever',$7,$8)`,
      [base.company_id, base.business_id, base.channel_id, base.ad_id, base.sku, base.title || base.sku, JSON.stringify({ faltam, recusa_plataforma: motivo, contexto }), hist('Sistema', `Devolvido pelo envio: a plataforma recusou (${motivo})`)]);
  }
  import('./agentapi.js').then(({ avisarAgente }) => avisarAgente(base.company_id, 'texto', { recusa_plataforma: 1, cliente_id: base.business_id, anuncio_id: base.ad_id, partes, motivo })).catch(() => {});
}
// Falhou → "Tentar de novo": volta para a fila (zera as tentativas)
export async function tentarDeNovo(itemId, quem) {
  const it = (await Q(`SELECT i.id, i.company_id, a.plat_status FROM gc_items i LEFT JOIN ads a ON a.id=i.ad_id WHERE i.id=$1 AND i.tab='envio' AND i.stage IN ('falhou','na_fila')`, [itemId]))[0];
  if (!it) return false;
  if (BLOQUEADOS.includes(it.plat_status)) throw Object.assign(new Error('Anúncio excluído/fechado na plataforma: não dá para alterar. Recuse este envio.'), { status: 409 });
  await pool.query(`UPDATE gc_items SET stage='na_fila', data = (data - 'falha') || $2::jsonb, history = history || $3::jsonb, updated_at=now() WHERE id=$1`,
    [it.id, JSON.stringify({ tentativas_envio: 0, erro_envio_em: null }), hist(quem, 'Tentar de novo: voltou para a fila de envio')]);
  await enfileirarEnvio(it.company_id, it.id, quem);
  return true;
}
