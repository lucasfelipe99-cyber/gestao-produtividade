// API do Claude no Gestão: LEITURA (consultas só de leitura, com senhas/tokens/chaves ocultos) + AÇÕES de uma lista fechada.
// Nunca aprova nem sobe nada para as plataformas. Tudo fica registrado em claude_api_log (e no histórico do item, como "Claude (API)").
// Chave: o Render guarda só o hash (CLAUDE_API_HASH, sha256 em hex). Apagar a variável corta a API na hora.
import crypto from 'node:crypto';
import { pool, broadcast } from './db.js';

class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const Q = async (sql, p) => (await pool.query(sql, p)).rows;
const one = async (sql, p) => (await pool.query(sql, p)).rows[0] || null;
const QUEM = 'Claude (API)';
const hist = (what) => JSON.stringify([{ at: new Date().toISOString(), by: QUEM, what }]);

// ---- o que nunca sai: senha, token, segredo, chave, hash, cookie, credencial (nome da coluna ou chave dentro de JSON) ----
const SENSIVEL = /pass|senha|token|secret|segredo|api_?key|apikey|hash|refresh|cookie|credential|credencial|chave|private|_key$|^key$|authorization|bearer/i;
function oculta(v, prof = 0) {
  if (v == null || prof > 8) return v;
  if (Array.isArray(v)) return v.map((x) => oculta(x, prof + 1));
  if (typeof v === 'object' && !(v instanceof Date)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, SENSIVEL.test(k) ? '[oculto]' : oculta(x, prof + 1)]));
  return v;
}

async function registrar(companyId, tipo, acao, alvo, detalhe, ok, erro) {
  await pool.query(`INSERT INTO claude_api_log (company_id, tipo, acao, alvo, detalhe, ok, erro) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [companyId, tipo, acao, alvo ? String(alvo).slice(0, 200) : null, JSON.stringify(detalhe || {}).slice(0, 20000), ok, erro ? String(erro).slice(0, 1000) : null]).catch(() => {});
}

function autentica(req, _res, next) {
  const hash = String(process.env.CLAUDE_API_HASH || '').trim().toLowerCase();
  const m = /^Bearer\s+(\S{32,})$/i.exec(req.headers.authorization || '');
  if (!/^[0-9a-f]{64}$/.test(hash) || !m) return next(new HttpError(401, 'API do Claude desligada ou chave ausente'));
  const h = crypto.createHash('sha256').update(m[1]).digest();
  if (!crypto.timingSafeEqual(h, Buffer.from(hash, 'hex'))) return next(new HttpError(401, 'Chave inválida'));
  next();
}

export function registerClaudeApi(app) {
  const r = '/api/claude';
  app.use(r, autentica);
  const empresa = async (req) => {
    const id = parseInt(req.body?.empresa || req.query.empresa, 10) || (await one('SELECT id FROM companies ORDER BY id LIMIT 1'))?.id;
    if (!id) throw new HttpError(404, 'Sem empresa');
    return id;
  };

  app.get(`${r}/ping`, wrap(async (req, res) => {
    const tabelas = (await Q(`SELECT table_name FROM information_schema.tables WHERE table_schema='public' ORDER BY 1`)).map((x) => x.table_name);
    res.json({ ok: true, empresa: await empresa(req), tabelas, acoes: Object.keys(ACOES) });
  }));
  app.get(`${r}/colunas/:tabela`, wrap(async (req, res) => {
    res.json(await Q(`SELECT column_name AS coluna, data_type AS tipo FROM information_schema.columns WHERE table_schema='public' AND table_name=$1 ORDER BY ordinal_position`, [req.params.tabela]));
  }));

  // LEITURA: uma consulta SELECT/WITH, numa transação só de leitura, com tempo e linhas limitados
  app.post(`${r}/consulta`, wrap(async (req, res) => {
    const cid = await empresa(req);
    const sql = String(req.body?.sql || '').trim().replace(/;+\s*$/, '');
    if (!/^(select|with)\b/i.test(sql) || sql.includes(';')) throw new HttpError(400, 'Só uma consulta SELECT (ou WITH … SELECT), sem ";"');
    if (/\b(pg_terminate_backend|pg_cancel_backend|pg_sleep|pg_read_file|pg_read_binary_file|pg_ls_dir|lo_import|lo_export|dblink|set_config|pg_reload_conf|pg_rotate_logfile|pg_advisory|copy)\b/i.test(sql)) throw new HttpError(400, 'Função não permitida na consulta');
    const lim = Math.min(2000, parseInt(req.body?.limite, 10) || 500);
    const c = await pool.connect();
    try {
      await c.query('BEGIN TRANSACTION READ ONLY');
      await c.query("SET LOCAL statement_timeout = '20s'");
      const out = await c.query({ text: sql, values: Array.isArray(req.body?.params) ? req.body.params.slice(0, 20) : [] });
      await c.query('ROLLBACK');
      const linhas = out.rows.slice(0, lim).map((x) => oculta(x));
      await registrar(cid, 'leitura', 'consulta', null, { sql: sql.slice(0, 4000), linhas: out.rows.length }, true);
      res.json({ ok: true, total: out.rows.length, linhas, cortado: out.rows.length > lim });
    } catch (e) {
      await c.query('ROLLBACK').catch(() => {});
      await registrar(cid, 'leitura', 'consulta', null, { sql: sql.slice(0, 4000) }, false, e.message);
      throw new HttpError(400, e.message);
    } finally { c.release(); }
  }));

  // AÇÕES: lista fechada; cada uma registrada
  app.post(`${r}/acao`, wrap(async (req, res) => {
    const cid = await empresa(req);
    const nome = String(req.body?.acao || '');
    const fn = ACOES[nome];
    if (!fn) throw new HttpError(400, `Ação desconhecida. Disponíveis: ${Object.keys(ACOES).join(', ')}`);
    try {
      const out = await fn(cid, req.body || {});
      await registrar(cid, 'acao', nome, req.body?.item_id || req.body?.ad_id || req.body?.conta_id, { pedido: oculta(req.body), resultado: out }, true);
      broadcast(cid, { type: 'gc' }); broadcast(cid, { type: 'ads' });
      res.json({ ok: true, ...out });
    } catch (e) {
      await registrar(cid, 'acao', nome, req.body?.item_id || req.body?.ad_id || req.body?.conta_id, { pedido: oculta(req.body) }, false, e.message);
      throw e instanceof HttpError ? e : new HttpError(e.status || 500, e.message);
    }
  }));
  app.get(`${r}/registro`, wrap(async (req, res) => {
    res.json(await Q(`SELECT * FROM claude_api_log WHERE company_id=$1 ORDER BY id DESC LIMIT $2`, [await empresa(req), Math.min(500, parseInt(req.query.limite, 10) || 100)]));
  }));
}

const usuario = (cid) => ({ id: null, name: QUEM, role: 'admin', company_id: cid });
const item = async (cid, id) => {
  const it = await one('SELECT * FROM gc_items WHERE id=$1 AND company_id=$2', [parseInt(id, 10) || 0, cid]);
  if (!it) throw new HttpError(404, 'Item não encontrado');
  return it;
};
const FINAIS = ['aprovado', 'no_ar', 'descartado', 'aplicado', 'enviado', 'concluido', 'recusado_envio', 'substituido'];

const ACOES = {
  // recusa um trabalho dos agentes (ou um envio que ainda não subiu); fica descartado com o motivo — nada é apagado
  recusar_item: async (cid, b) => {
    const it = await item(cid, b.item_id);
    const motivo = String(b.motivo || '').trim();
    if (!motivo) throw new HttpError(400, 'Informe o motivo');
    if (FINAIS.includes(it.stage)) throw new HttpError(409, `O item já está ${it.stage}`);
    if (it.tab === 'envio' && it.data?.aprovado_envio) throw new HttpError(409, 'Envio já aprovado: não recuso pela API');
    const novo = it.tab === 'envio' ? 'recusado_envio' : 'descartado';
    await pool.query(`UPDATE gc_items SET stage=$2, data = data || $3::jsonb, history = history || $4::jsonb, updated_at=now() WHERE id=$1`,
      [it.id, novo, JSON.stringify({ recusado_api: { motivo, em: new Date().toISOString() } }), hist(`Recusou: ${motivo}`)]);
    return { item_id: it.id, de: it.stage, para: novo };
  },
  // anúncio pausado: libera para o agente ou recusa
  liberar_pausado: async (cid, b) => {
    const it = await item(cid, b.item_id);
    if (it.stage !== 'liberar_pausado') throw new HttpError(409, 'O item não está esperando liberação');
    const { decidir } = await import('./agents.js');
    await decidir(it, usuario(cid), { ok: true });
    return { item_id: it.id };
  },
  recusar_pausado: async (cid, b) => {
    const it = await item(cid, b.item_id);
    if (it.stage !== 'liberar_pausado') throw new HttpError(409, 'O item não está esperando liberação');
    const { decidir } = await import('./agents.js');
    await decidir(it, usuario(cid), { ok: false, motivo: String(b.motivo || 'Recusado pela API').slice(0, 500) });
    return { item_id: it.id };
  },
  juntar_por_sku: async (cid) => ({ juntados: await (await import('./agents.js')).juntarPorSku(cid) }),
  travar_por_status: async (cid) => (await import('./travas.js')).travarPorStatus(cid, { forcar: true }),
  // prévia de um envio (não publica nada)
  previa_envio: async (cid, b) => {
    const it = await item(cid, b.item_id);
    if (it.tab !== 'envio') throw new HttpError(400, 'Não é um envio');
    return { previa: await (await import('./envio.js')).prepararEnvio(it.id) };
  },
  // envio que falhou volta para a fila (continua precisando da aprovação do gestor)
  envio_de_volta_para_fila: async (cid, b) => {
    const it = await item(cid, b.item_id);
    if (it.tab !== 'envio') throw new HttpError(400, 'Não é um envio');
    return { ok: !!(await (await import('./envio.js')).tentarDeNovo(it.id, QUEM)) };
  },
  // lê o anúncio na plataforma (atualiza status e link)
  ler_anuncio: async (cid, b) => {
    const ad = await one('SELECT * FROM ads WHERE id=$1 AND company_id=$2', [parseInt(b.ad_id, 10) || 0, cid]);
    if (!ad) throw new HttpError(404, 'Anúncio não encontrado');
    const d = await (await import('./relatorios.js')).detalheAnuncio(ad);
    return { anuncio: oculta({ ok: d.ok, erro: d.erro, status: d.status, situacao: d.situacao, sub_status: d.sub_status, titulo: d.titulo, link: d.link, fotos: (d.fotos || []).length, preco: d.preco }) };
  },
  // relê a conta inteira no Relatório de Vendas (status de todos os anúncios)
  reler_conta: async (cid, b) => ({ resultado: await (await import('./relatorios.js')).syncCompany(cid, parseInt(b.conta_id, 10) || undefined) }),
  // cadastro do anúncio: SKU, título, link, observação, arquivar/desarquivar (o valor antigo fica no registro)
  corrigir_anuncio: async (cid, b) => {
    const ad = await one('SELECT id, sku, title, link, notes, archived FROM ads WHERE id=$1 AND company_id=$2', [parseInt(b.ad_id, 10) || 0, cid]);
    if (!ad) throw new HttpError(404, 'Anúncio não encontrado');
    const pode = { sku: 'sku', titulo: 'title', link: 'link', observacao: 'notes', arquivado: 'archived' };
    const set = [], vals = [ad.id], de = {};
    for (const [k, col] of Object.entries(pode)) if (b.campos && k in b.campos) { vals.push(col === 'archived' ? !!b.campos[k] : String(b.campos[k] ?? '').slice(0, 2000)); set.push(`${col}=$${vals.length}`); de[k] = ad[col]; }
    if (!set.length) throw new HttpError(400, `Campos aceitos: ${Object.keys(pode).join(', ')}`);
    await pool.query(`UPDATE ads SET ${set.join(', ')}, updated_at=now() WHERE id=$1`, vals);
    return { ad_id: ad.id, de, para: b.campos };
  },
  // cadastro da conta do marketplace: nome e ativa
  corrigir_conta: async (cid, b) => {
    const c = await one('SELECT id, name, active FROM mkt_accounts WHERE id=$1 AND company_id=$2', [parseInt(b.conta_id, 10) || 0, cid]);
    if (!c) throw new HttpError(404, 'Conta não encontrada');
    const nome = b.campos?.nome != null ? String(b.campos.nome).trim().slice(0, 120) : c.name;
    const ativa = b.campos?.ativa != null ? !!b.campos.ativa : c.active;
    if (!nome) throw new HttpError(400, 'Nome vazio');
    await pool.query('UPDATE mkt_accounts SET name=$2, active=$3 WHERE id=$1', [c.id, nome, ativa]);
    return { conta_id: c.id, de: { nome: c.name, ativa: c.active }, para: { nome, ativa } };
  },
};
