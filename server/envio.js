// Envio para a plataforma: quem sobe é o SISTEMA (pela API do Relatório de Vendas), nunca o agente.
// Cada parte aprovada (título/descrição, fotos, vídeo, ficha técnica, anúncio novo) entra na fila de envio do anúncio
// sem esperar o resto ficar pronto. Uma vez por dia (18h) o sistema junta o que está aprovado de cada anúncio e envia de uma vez.
// Regra dos 7 dias: depois de uma alteração, o anúncio fica 7 dias sem nova alteração (para medir o efeito); o que chegar nesse
// período espera na fila e sai no primeiro envio depois da trava.
import { pool, broadcast } from './db.js';
import { simulateItem, simularAnuncio, enviarAnuncioDeVerdade } from './relatorios.js';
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
  const agora = new Date().toISOString();
  const origens = Object.fromEntries(Object.keys(limpas).map((k) => [k, { origem, em: agora, origem_item: origemItem, por: quem }]));
  const aberto = base.ad_id ? (await Q(`SELECT id, data FROM gc_items WHERE company_id=$1 AND tab='envio' AND stage='na_fila' AND ad_id=$2 ORDER BY id DESC LIMIT 1`, [base.company_id, base.ad_id]))[0] : null;
  let id;
  if (aberto) {
    const d = aberto.data || {};
    const anteriores = Object.keys(limpas).filter((k) => d.envio_partes?.[k] != null).map((k) => ({ parte: k, valor: d.envio_partes[k], ...(d.partes_origem?.[k] || {}), substituida_em: agora }));
    const data = { ...d, envio_partes: { ...(d.envio_partes || {}), ...limpas }, partes_origem: { ...(d.partes_origem || {}), ...origens },
      versoes_anteriores: [...(d.versoes_anteriores || []), ...anteriores].slice(-30), previa: null, aprovado_envio: null };
    await pool.query('UPDATE gc_items SET data=$2, history = history || $3::jsonb, updated_at=now() WHERE id=$1', [aberto.id, JSON.stringify(data),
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
  const dados = { ...(d.envio_partes || {}) };
  if (Array.isArray(dados.fotos)) dados.fotos = dados.fotos.map((f) => (typeof f === 'number' ? `gestao://foto/${f}` : f));
  const previa = await simularAnuncio(it, dados);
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
  // prévia de tudo o que está na fila sem prévia
  const sem = await Q(`SELECT id FROM gc_items WHERE tab='envio' AND stage='na_fila' AND coalesce(data->>'previa', '') = ''`);
  for (const r of sem) await prepararEnvio(r.id).catch(() => {});
  return grupos.length;
}

export async function aprovarEnvio(itemId, quem) {
  const it = (await Q(`SELECT id, company_id, data FROM gc_items WHERE id=$1 AND tab='envio' AND stage='na_fila'`, [itemId]))[0];
  if (!it) return false;
  await pool.query('UPDATE gc_items SET data = data || $2::jsonb, history = history || $3::jsonb, updated_at=now() WHERE id=$1',
    [it.id, JSON.stringify({ aprovado_envio: { por: quem, em: new Date().toISOString() }, tentativas_envio: 0 }), hist(quem, 'Aprovou o envio para a plataforma (viu a prévia do que muda)')]);
  broadcast(it.company_id, { type: 'gc' });
  enfileirarEnvio(it.company_id, it.id, quem); // aprovou: entra na fila de envio (um anúncio por vez); não espera subir
  return true;
}

// ---- FILA DE ENVIO: um anúncio por vez, na ordem em que foi aprovado ----
// Aprovar, "Enviar agora" e o tick só colocam na fila; quem sobe é este laço, sempre um de cada vez.
// A fila fica na memória: se o servidor reiniciar, o tick põe de volta o que está aprovado e não subiu.
const filaEnvio = []; let subindoAgora = null; let rodandoEnvio = false;
export function situacaoFilaEnvio(id) {
  if (subindoAgora === id) return { subindo: true, posicao: 0, na_fila: filaEnvio.length };
  const i = filaEnvio.findIndex((x) => x.id === id);
  return i < 0 ? null : { subindo: false, posicao: i + 1 + (subindoAgora ? 1 : 0), na_fila: filaEnvio.length + (subindoAgora ? 1 : 0) };
}
export function enfileirarEnvio(companyId, id, quem = 'Sistema') {
  if (subindoAgora === id || filaEnvio.some((x) => x.id === id)) return false;
  filaEnvio.push({ companyId, id, quem });
  broadcast(companyId, { type: 'gc' });
  if (!rodandoEnvio) rodarFilaEnvio();
  return true;
}
async function rodarFilaEnvio() {
  rodandoEnvio = true;
  try {
    while (filaEnvio.length) {
      const x = filaEnvio.shift();
      subindoAgora = x.id; broadcast(x.companyId, { type: 'gc' });
      try { await enviarFila(x.companyId, x.quem, [x.id]); } catch (e) { console.error('[envio] item', x.id, e.message); }
      subindoAgora = null; broadcast(x.companyId, { type: 'gc' });
    }
  } finally { rodandoEnvio = false; subindoAgora = null; }
}
// o que está aprovado e pode subir agora (fora da trava; quem falhou espera 1 h antes de tentar de novo, a não ser que forceAgora)
async function aprovadosParaSubir(companyId, forcarAgora = false) {
  return Q(`SELECT i.id FROM gc_items i LEFT JOIN ads a ON a.id=i.ad_id
    WHERE i.company_id=$1 AND i.tab='envio' AND i.stage='na_fila' AND coalesce(i.data->>'aprovado_envio','') <> ''
      AND (a.agent_lock_until IS NULL OR a.agent_lock_until <= (now() AT TIME ZONE 'America/Sao_Paulo')::date)
      ${forcarAgora ? '' : `AND (i.data->>'erro_envio_em' IS NULL OR (i.data->>'erro_envio_em')::timestamptz < now() - interval '1 hour') AND coalesce((i.data->>'tentativas_envio')::int, 0) < 3`}
    ORDER BY (i.data->'aprovado_envio'->>'em') NULLS LAST, i.id`, [companyId]);
}
export async function enviarAgora(companyId, quem) {
  const ids = await aprovadosParaSubir(companyId, true);
  let entraram = 0; for (const r of ids) if (enfileirarEnvio(companyId, r.id, quem)) entraram++;
  return { na_fila: entraram };
}
export async function reprovarEnvio(itemId, quem, motivo) {
  const it = (await Q(`SELECT id, company_id FROM gc_items WHERE id=$1 AND tab='envio' AND stage='na_fila'`, [itemId]))[0];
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
      envio = await enviarAnuncioDeVerdade(base, partes);
      real = !!envio.ok;
      if (!envio.ok) { // não subiu (ou subiu em parte): continua na fila, com o motivo de cada campo à vista
        const falhas = (envio.mudaria || []).filter((m) => m.ok === false).map((m) => `${m.campo}: ${m.erro || 'recusado'}`);
        const subiram = (envio.mudaria || []).filter((m) => m.ok !== false).map((m) => m.campo);
        const motivo = envio.erro || (falhas.length ? falhas.join(' · ') : 'a plataforma não aceitou, sem motivo informado') + (subiram.length ? ` (subiu: ${subiram.join(', ')})` : '');
        for (const it of lista) await pool.query('UPDATE gc_items SET data = data || $2::jsonb, history = history || $3::jsonb, updated_at=now() WHERE id=$1', [it.id, JSON.stringify({ erro_envio: motivo, erro_envio_em: new Date().toISOString(), ultima_tentativa: envio, tentativas_envio: (Number(it.data?.tentativas_envio) || 0) + 1 }), hist(quem, `Não subiu na plataforma: ${motivo}`)]);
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
      let n = 0; for (const r of await aprovadosParaSubir(c.company_id)) if (enfileirarEnvio(c.company_id, r.id, 'Sistema (fila de envio)')) n++;
      if (n) console.log(`[envio] empresa ${c.company_id}: ${n} anúncio(s) entraram na fila de envio`);
    } catch (e) { console.error('[envio]', e.message); }
  }
}
