// Agentes → Anúncios novos: todo anúncio que ainda não existe na plataforma (duplicar, falta neste canal, criar do zero),
// do trabalho do agente 6 até a criação pela API (Mercado Livre, Shopee, Magalu, TikTok Shop e Amazon).
// O gestor corrige aqui os dados que a plataforma exige (marca, EAN, peso, medidas, categoria e ficha do canal),
// roda a prévia oficial e aprova a criação. Nada é publicado sem a aprovação dele.
import { pool, broadcast } from './db.js';
import { inScope } from './scope.js';

class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const Q = async (sql, p) => (await pool.query(sql, p)).rows;
const one = async (sql, p) => (await pool.query(sql, p)).rows[0] || null;
const hist = (who, what) => JSON.stringify([{ at: new Date().toISOString(), by: who, what }]);

// o que o gestor pode corrigir no anúncio novo antes da prévia (contrato anuncio-novo-gestao.md)
const CAMPOS = {
  titulo: 'texto', descricao: 'texto', preco: 'numero', estoque: 'inteiro', sku: 'texto', marca: 'texto', gtin: 'texto', peso: 'numero',
  comprimento: 'numero', largura: 'numero', altura: 'numero', condicao: 'texto', frete_gratis: 'bool', tipo_anuncio: 'texto', garantia: 'texto',
  ncm: 'texto', origem: 'texto', categoria: 'obj', ficha: 'lista',
};
const conv = (tipo, v) => {
  if (v === '' || v == null) return null;
  if (tipo === 'numero') { const t = String(v).trim(); const n = typeof v === 'number' ? v : parseFloat(t.includes(',') ? t.replace(/\./g, '').replace(',', '.') : t); if (!Number.isFinite(n)) throw new HttpError(400, `Valor inválido: ${v}`); return n; }
  if (tipo === 'inteiro') { const n = parseInt(v, 10); if (!Number.isFinite(n)) throw new HttpError(400, `Valor inválido: ${v}`); return n; }
  if (tipo === 'bool') return !!v;
  if (tipo === 'obj') { if (typeof v !== 'object') throw new HttpError(400, 'Categoria inválida'); return { id: String(v.id || '').slice(0, 80), nome: v.nome ? String(v.nome).slice(0, 200) : null, caminho: v.caminho ? String(v.caminho).slice(0, 400) : null }; }
  if (tipo === 'lista') { if (!Array.isArray(v)) throw new HttpError(400, 'Ficha inválida'); return v.slice(0, 120).map((x) => ({ id: String(x.id || '').slice(0, 120), nome: x.nome ? String(x.nome).slice(0, 200) : undefined, valor: String(x.valor ?? '').slice(0, 500) })).filter((x) => x.id && x.valor); }
  return String(v).slice(0, 20000);
};

export function registerAnunciosNovos(app, { requireTab }) {
  const T = requireTab('contas');
  const envioVisivel = async (u, id) => {
    const it = await one(`SELECT * FROM gc_items WHERE id=$1 AND company_id=$2 AND tab='envio' AND ad_id IS NULL AND data->'envio_partes' ? 'anuncio_novo'`, [id, u.company_id]);
    if (!it || !inScope(u, it.business_id)) throw new HttpError(404, 'Anúncio novo não encontrado');
    return it;
  };
  // lista: do trabalho do agente até criado
  app.get('/api/anuncios-novos', T, wrap(async (req, res) => {
    const u = req.user;
    const rows = await Q(`SELECT i.id, i.tab, i.kind, i.stage, i.business_id, i.channel_id, i.sku, i.title, i.created_at, i.updated_at,
        i.data->'duplicar' AS duplicar, i.data->'previa' AS previa, i.data->'envio' AS envio, i.data->'falha' AS falha, i.data->>'erro_envio' AS erro_envio,
        i.data->'aprovado_envio' AS aprovado_envio, i.data->'manual' AS manual, i.data->'completado_da_ficha' AS completado,
        i.data->'envio_partes'->'anuncio_novo' AS novo, i.data->>'origem_item' AS origem_item, i.data->'partes' AS partes,
        b.name AS cliente, c.name AS canal, c.color AS cor
      FROM gc_items i JOIN businesses b ON b.id=i.business_id AND NOT b.archived LEFT JOIN channels c ON c.id=i.channel_id
      WHERE i.company_id=$1 AND i.ad_id IS NULL AND i.stage <> 'descartado' AND (
        (i.tab='anuncio' AND i.stage NOT IN ('aprovado','no_ar','aplicado','substituido'))
        OR (i.tab='envio' AND i.data->'envio_partes' ? 'anuncio_novo'))
      ORDER BY i.updated_at DESC LIMIT 500`, [u.company_id]);
    res.json(rows.filter((r) => inScope(u, r.business_id)));
  }));
  app.get('/api/anuncios-novos/:id', T, wrap(async (req, res) => {
    const it = await envioVisivel(req.user, Number(req.params.id));
    const { contaDoNovo } = await import('./relatorios.js');
    const c = await contaDoNovo(it, it.data.envio_partes.anuncio_novo);
    res.json({ ...it, conta: c.acc ? { id: c.acc.id, nome: c.acc.name, canal: c.acc.channel_name } : null, canal_api: c.canal || null, sem_api: !!c.sem_api, aviso_conta: c.erro || null });
  }));
  // corrigir dados (o valor antigo fica no histórico) e rodar a prévia de novo
  app.post('/api/anuncios-novos/:id/dados', T, wrap(async (req, res) => {
    const u = req.user;
    const it = await envioVisivel(u, Number(req.params.id));
    if (it.stage !== 'na_fila') throw new HttpError(409, 'Este anúncio novo não está mais esperando');
    const n = { ...it.data.envio_partes.anuncio_novo };
    const mud = [];
    for (const [k, v] of Object.entries(req.body?.campos || {})) {
      if (!CAMPOS[k]) continue;
      const novo = conv(CAMPOS[k], v);
      if (JSON.stringify(n[k] ?? null) === JSON.stringify(novo)) continue;
      mud.push({ k, de: n[k] ?? null, para: novo });
      if (novo == null) delete n[k]; else n[k] = novo;
    }
    if (!mud.length) return res.json({ ok: true, mudou: 0 });
    await pool.query(`UPDATE gc_items SET data = data || $2::jsonb, history = history || $3::jsonb, updated_at=now() WHERE id=$1`,
      [it.id, JSON.stringify({ envio_partes: { ...it.data.envio_partes, anuncio_novo: n }, previa: null, aprovado_envio: null, correcoes: [...(it.data.correcoes || []), ...mud.map((m) => ({ ...m, por: u.name, em: new Date().toISOString() }))].slice(-60) }),
        hist(u.name, `Corrigiu ${mud.map((m) => m.k).join(', ')} do anúncio novo`)]);
    const { prepararEnvio } = await import('./envio.js');
    const previa = await prepararEnvio(it.id);
    broadcast(u.company_id, { type: 'gc' });
    res.json({ ok: true, mudou: mud.length, previa });
  }));
  // categoria e atributos do canal de destino (Relatório de Vendas)
  app.post('/api/anuncios-novos/:id/categorias', T, wrap(async (req, res) => {
    const it = await envioVisivel(req.user, Number(req.params.id));
    const { contaDoNovo, buscarCategorias } = await import('./relatorios.js');
    const c = await contaDoNovo(it, it.data.envio_partes.anuncio_novo);
    if (c.erro) throw new HttpError(409, c.erro);
    res.json(await buscarCategorias(c.acc, c.canal, req.body?.texto || it.data.envio_partes.anuncio_novo.titulo || it.title, it.data.envio_partes.anuncio_novo.titulo));
  }));
  app.post('/api/anuncios-novos/:id/atributos', T, wrap(async (req, res) => {
    const it = await envioVisivel(req.user, Number(req.params.id));
    const { contaDoNovo, atributosCategoria } = await import('./relatorios.js');
    const c = await contaDoNovo(it, it.data.envio_partes.anuncio_novo);
    if (c.erro) throw new HttpError(409, c.erro);
    const cat = req.body?.categoria_id || it.data.envio_partes.anuncio_novo.categoria?.id;
    if (!cat) throw new HttpError(400, 'Escolha a categoria do canal primeiro');
    res.json(await atributosCategoria(c.acc, c.canal, cat));
  }));
}
