// Envio para a plataforma: quem sobe é o SISTEMA (pela API do Relatório de Vendas), nunca o agente.
// Cada parte aprovada (título/descrição, fotos, vídeo, ficha técnica, anúncio novo) entra na fila de envio do anúncio
// sem esperar o resto ficar pronto. Uma vez por dia (18h) o sistema junta o que está aprovado de cada anúncio e envia de uma vez.
// Regra dos 7 dias: depois de uma alteração, o anúncio fica 7 dias sem nova alteração (para medir o efeito); o que chegar nesse
// período espera na fila e sai no primeiro envio depois da trava.
import { pool, broadcast } from './db.js';
import { simulateItem } from './relatorios.js';
import { settings } from './gestao.js';

const Q = async (sql, p) => (await pool.query(sql, p)).rows;
const hist = (who, what) => JSON.stringify([{ at: new Date().toISOString(), by: who, what }]);
const hoje = () => new Date(new Date().toLocaleString('en-US', { timeZone: 'America/Sao_Paulo' })).toISOString().slice(0, 10);
const maisDias = (d, n) => { const x = new Date(`${d}T12:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
export const NOME_PARTE = { titulo: 'Título', descricao: 'Descrição', fotos: 'Fotos', video: 'Vídeo', ficha: 'Ficha técnica da plataforma', categoria: 'Categoria', variacoes: 'Variações', anuncio_novo: 'Anúncio novo' };

// entra na fila de envio (uma linha por aprovação; o envio diário junta as do mesmo anúncio)
export async function criarEnvio(base, partes, origem, quem, origemItem = null) {
  const limpas = Object.fromEntries(Object.entries(partes || {}).filter(([, v]) => v != null && !(Array.isArray(v) && !v.length) && v !== ''));
  if (!Object.keys(limpas).length) return null;
  const r = (await Q(`INSERT INTO gc_items (company_id, tab, kind, business_id, channel_id, ad_id, sku, title, stage, data, history)
    VALUES ($1,'envio','subir',$2,$3,$4,$5,$6,'na_fila',$7,$8) RETURNING id`,
  [base.company_id, base.business_id, base.channel_id, base.ad_id || null, base.sku || null, base.title || base.sku || '',
    JSON.stringify({ envio_partes: limpas, origem, origem_item: origemItem }), hist(quem, `Aprovado e na fila de envio: ${Object.keys(limpas).map((k) => NOME_PARTE[k] || k).join(', ')} (vindo de ${origem})`)]))[0];
  broadcast(base.company_id, { type: 'gc' });
  return r.id;
}

// envio do dia: junta por anúncio, respeita a trava de 7 dias, envia (hoje em modo teste) e trava o anúncio
export async function enviarFila(companyId, quem = 'Sistema') {
  const s = await settings(companyId);
  const itens = await Q(`SELECT i.*, a.ad_code, a.account_id, a.agent_lock_until FROM gc_items i LEFT JOIN ads a ON a.id=i.ad_id
    WHERE i.company_id=$1 AND i.tab='envio' AND i.stage='na_fila' ORDER BY i.id`, [companyId]);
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
    const envio = await simulateItem(principal.id); // modo teste: mostra o que mudaria, nada sobe
    const real = !!s.upload_enabled && false;          // envio real entra quando a escrita nas APIs estiver liberada
    const ate = maisDias(dia, 7);
    for (const it of lista) {
      await pool.query(`UPDATE gc_items SET stage='enviado', data = data || $2::jsonb, history = history || $3::jsonb, updated_at=now() WHERE id=$1`,
        [it.id, JSON.stringify({ envio, enviado_em: new Date().toISOString(), real, junto_com: lista.length > 1 ? lista.map((x) => x.id) : undefined }),
          hist(quem, `${real ? 'Enviado' : 'Envio em teste (nada mudou na plataforma)'}: ${Object.keys(it.data?.envio_partes || {}).map((k) => NOME_PARTE[k] || k).join(', ')}${ad.ad_id ? ` — anúncio travado até ${ate.split('-').reverse().join('/')}` : ''}`)]);
    }
    if (ad.ad_id) await pool.query('UPDATE ads SET agent_lock_until=$2 WHERE id=$1', [ad.ad_id, ate]);
    enviados += lista.length;
  }
  if (enviados || travados) broadcast(companyId, { type: 'gc' });
  return { enviados, travados };
}

// todo dia às 18h (horário de Brasília)
let ultimoDia = null;
export async function envioDiarioTick() {
  const agora = new Date(new Date().toLocaleString('en-US', { timeZone: 'America/Sao_Paulo' }));
  const dia = hoje();
  if (agora.getHours() < 18 || ultimoDia === dia) return;
  ultimoDia = dia;
  for (const c of await Q(`SELECT DISTINCT company_id FROM gc_items WHERE tab='envio' AND stage='na_fila'`)) {
    try { const r = await enviarFila(c.company_id, 'Envio diário (18h)'); console.log(`[envio diário] empresa ${c.company_id}: ${r.enviados} enviado(s), ${r.travados} esperando a trava de 7 dias`); }
    catch (e) { console.error('[envio diário]', e.message); }
  }
}
