// Ambiente dos testes automáticos: um banco de TESTE (gestao_test, recriado a cada rodada — nunca o de produção),
// o app rodando de verdade contra ele, e dados fictícios: 2 clientes de Assessoria, 1 aluno de Consultoria,
// usuários com acessos diferentes, anúncios, uma ficha aprovada, itens de agentes e envios.
// Nada aqui muda o código do app: os testes só chamam as rotas e conferem as respostas.
import { spawn } from 'node:child_process';
import http from 'node:http';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import bcrypt from 'bcryptjs';

const RAIZ = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE_PG = process.env.TEST_PG_URL || 'postgres://postgres@localhost:5432';
const BANCO = 'gestao_test';
const PORTA = Number(process.env.TEST_PORT || 4599);
const SEGREDO = 'segredo-so-de-teste';
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
export const IMG_PNG_B64 = PNG.toString('base64');

export const CHAVE_CLAUDE = 'c'.repeat(48);
const espera = (ms) => new Promise((r) => setTimeout(r, ms));

export async function subir() {
  if (!/_test$/.test(BANCO)) throw new Error('os testes só rodam num banco terminado em _test');
  // banco de teste do zero
  const adm = new pg.Client({ connectionString: `${BASE_PG}/postgres` });
  await adm.connect();
  await adm.query(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname=$1`, [BANCO]);
  await adm.query(`DROP DATABASE IF EXISTS ${BANCO}`);
  await adm.query(`CREATE DATABASE ${BANCO}`);
  await adm.end();
  const url = `${BASE_PG}/${BANCO}`;

  // servidor de imagens (as "fotos que já estão no anúncio")
  const img = http.createServer((_q, r) => { r.writeHead(200, { 'content-type': 'image/png' }); r.end(PNG); });
  await new Promise((ok) => img.listen(0, '127.0.0.1', ok));
  const imgBase = `http://127.0.0.1:${img.address().port}`;

  // Relatório de Vendas falso: só a criação de anúncio novo (prévia, criar com chave) e categorias; o resto responde "sem API"
  const rvLog = [];
  const criados = {};
  const rvFalso = http.createServer((q, r) => {
    let b = ''; q.on('data', (c) => { b += c; });
    q.on('end', () => {
      const body = (() => { try { return JSON.parse(b || '{}'); } catch { return {}; } })();
      const rota = q.url.replace('/api/agente/v1', '');
      rvLog.push({ rota, body });
      const n = body.dados?.anuncio_novo || {};
      let out = { ok: false, sem_api: true, erro: 'Ainda sem API (Relatório falso)' };
      if (rota === '/anuncios/simular' && body.acao === 'criar') out = n.peso ? { ok: true, pode_criar: true, erros: [], avisos: ['ok'], mudaria: [{ campo: 'Anúncio novo', para: n.titulo }] }
        : { ok: true, pode_criar: false, erros: ['Peso da embalagem é obrigatório'], avisos: [] };
      if (rota === '/anuncios/criar') {
        if (!body.chave || body.confirmar !== true) out = { ok: false, erro: 'sem chave' };
        else if (criados[body.chave]) out = { ...criados[body.chave], ok: true, ja_criado: true };
        else out = criados[body.chave] = { ok: true, item_id: `NOVO${Object.keys(criados).length + 1}`, link: 'https://exemplo/novo', status: 'paused' };
      }
      if (rota === '/categorias/buscar') out = { ok: true, sugestoes: [{ id: 'CAT1', nome: 'Categoria teste', caminho: 'A > B', folha: true }] };
      if (rota === '/categorias/atributos') out = { ok: true, categoria: { id: body.categoria_id }, atributos: [{ id: 'BRAND', nome: 'Marca', obrigatorio: true }] };
      r.writeHead(200, { 'content-type': 'application/json' }); r.end(JSON.stringify(out));
    });
  });
  await new Promise((ok) => rvFalso.listen(0, '127.0.0.1', ok));

  // o app de verdade, apontando para o banco de teste (o Relatório de Vendas é o falso acima)
  const env = { PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: 'test', PORT: String(PORTA), DATABASE_URL: url, JWT_SECRET: SEGREDO,
    RELATORIOS_URL: `http://127.0.0.1:${rvFalso.address().port}`, RELATORIOS_TOKEN: 'x'.repeat(40),
    CLAUDE_API_HASH: crypto.createHash('sha256').update(CHAVE_CLAUDE).digest('hex') };
  const proc = spawn(process.execPath, ['server/index.js'], { cwd: RAIZ, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  proc.stdout.on('data', (d) => { log += d; });
  proc.stderr.on('data', (d) => { log += d; });
  const API = `http://127.0.0.1:${PORTA}`;
  for (let i = 0; ; i++) {
    try { if ((await fetch(`${API}/healthz`)).ok) break; } catch { /* subindo */ }
    if (i > 120 || proc.exitCode != null) throw new Error(`o app não subiu:\n${log.slice(-3000)}`);
    await espera(250);
  }

  const db = new pg.Pool({ connectionString: url, max: 3 });
  const one = async (sql, p) => (await db.query(sql, p)).rows[0];
  const dados = await semear(db, one, imgBase);

  // login de cada pessoa (cookie de sessão)
  const cookies = {};
  for (const [quem, email] of Object.entries(dados.emails)) {
    const r = await fetch(`${API}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password: 'senha-teste-123' }) });
    if (!r.ok) throw new Error(`login de ${quem} falhou: ${r.status} ${await r.text()}`);
    cookies[quem] = (r.headers.getSetCookie?.() || [r.headers.get('set-cookie')]).map((c) => c.split(';')[0]).join('; ');
  }

  // chamada à API como uma pessoa; modo e cliente do topo opcionais
  async function api(quem, caminho, { method = 'GET', body, modo, cliente } = {}) {
    const headers = { cookie: cookies[quem] };
    if (body) headers['content-type'] = 'application/json';
    if (modo) headers['X-Modo'] = modo;
    if (cliente) headers['X-Client'] = String(cliente);
    const r = await fetch(`${API}/api${caminho}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
    let json = null; try { json = await r.json(); } catch { /* sem corpo */ }
    return { status: r.status, json };
  }
  // chamada como agente externo (chave gd_)
  async function agente(caminho, { method = 'GET', body } = {}) {
    const r = await fetch(`${API}/api/agente${caminho}`, { method, headers: { authorization: `Bearer ${dados.chaveAgente}`, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    let json = null; try { json = await r.json(); } catch { /* */ }
    return { status: r.status, json };
  }

  async function descer() {
    proc.kill('SIGTERM');
    await db.end().catch(() => {});
    img.close();
    rvFalso.close();
  }
  return { api, agente, db, one, d: dados, imgBase, url, descer, log: () => log, rvLog, base: API, chaveClaude: CHAVE_CLAUDE };
}

async function semear(db, one, imgBase) {
  const hash = await bcrypt.hash('senha-teste-123', 4);
  const c = (await one(`INSERT INTO companies (name) VALUES ('Empresa Teste') RETURNING id`)).id;
  const biz = async (name, tipo) => (await one(`INSERT INTO businesses (company_id, name, tipo) VALUES ($1,$2,$3) RETURNING id`, [c, name, tipo])).id;
  const alfa = await biz('Alfa', 'assessoria');
  const beta = await biz('Beta', 'assessoria');
  const aluno = await biz('Aluno Gama', 'consultoria');
  const ml = (await one(`INSERT INTO channels (company_id, name) VALUES ($1,'Mercado Livre') RETURNING id`, [c])).id;
  const conta = async (b) => (await one(`INSERT INTO mkt_accounts (company_id, business_id, channel_id, name) VALUES ($1,$2,$3,'Conta') RETURNING id`, [c, b, ml])).id;
  const contaAlfa = await conta(alfa), contaBeta = await conta(beta);
  const ad = async (b, acc, code, sku, extra = '') => (await one(`INSERT INTO ads (company_id, business_id, channel_id, account_id, ad_code, sku, title${extra ? ', plat_status' : ''}) VALUES ($1,$2,$3,$4,$5,$6,$7${extra ? ',$8' : ''}) RETURNING id`,
    [c, b, ml, acc, code, sku, `Anúncio ${code}`, ...(extra ? [extra] : [])])).id;
  const adAlfa = await ad(alfa, contaAlfa, 'MLB1', 'S1');
  const adBeta = await ad(beta, contaBeta, 'MLB2', 'S2');
  const adExcluido = await ad(alfa, contaAlfa, 'MLB3', 'S3', 'excluido');
  // a galeria que está no ar no anúncio da Alfa: 3 fotos
  const fotosNoAr = ['D_NQ_NP_2X_a-O.jpg', 'D_NQ_NP_2X_b-O.jpg', 'D_NQ_NP_2X_c-O.jpg'].map((n) => `${imgBase}/${n}`);
  await db.query(`INSERT INTO platform_listings (company_id, account_id, business_id, channel_id, item_id, sku, title, photos, photo_urls) VALUES ($1,$2,$3,$4,'MLB1','S1','x',3,$5)`,
    [c, contaAlfa, alfa, ml, JSON.stringify(fotosNoAr)]);
  // ficha aprovada só do S1 (Alfa) e do S3
  for (const s of ['S1', 'S3']) await db.query(`INSERT INTO product_sheets (company_id, business_id, sku, sku_norm, conteudo) VALUES ($1,$2,$3,$4,'{"Marca":"X"}')`, [c, alfa, s, s.toLowerCase()]);
  // o aluno também tem ficha: assim só a trava Assessoria x Consultoria pode tirar o item dele da fila dos agentes
  await db.query(`INSERT INTO product_sheets (company_id, business_id, sku, sku_norm, conteudo) VALUES ($1,$2,'S9','s9','{"Marca":"Y"}')`, [c, aluno]);

  // pessoas
  const user = async (name, email, role, extra = {}) => (await one(
    `INSERT INTO users (company_id, name, email, password_hash, role, business_id, all_clients, tabs_consultoria) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
    [c, name, email, hash, role, extra.business_id || null, extra.all_clients ?? true, extra.tabs_consultoria || []])).id;
  await user('Admin', 'admin@teste', 'admin');
  const so = await user('Só Alfa', 'soalfa@teste', 'member', { all_clients: false });
  await db.query('INSERT INTO user_businesses (user_id, business_id) VALUES ($1,$2)', [so, alfa]);
  const cons = await user('Consultor', 'consultor@teste', 'member', { all_clients: false, tabs_consultoria: ['resumo', 'tarefas'] });
  for (const b of [alfa, aluno]) await db.query('INSERT INTO user_businesses (user_id, business_id) VALUES ($1,$2)', [cons, b]);
  await user('Cliente Alfa', 'cliente@teste', 'client', { business_id: alfa });
  await user('Aluno Gama', 'aluno@teste', 'client', { business_id: aluno });

  // chave de agente (guardada só como hash, como em produção)
  const chaveAgente = 'gd_' + crypto.randomBytes(18).toString('hex');
  await db.query(`INSERT INTO agent_keys (company_id, name, provider, func, key_prefix, key_hash) VALUES ($1,'teste','grok','todas',$2,$3)`,
    [c, chaveAgente.slice(0, 8), crypto.createHmac('sha256', SEGREDO).update(chaveAgente).digest('hex')]);

  // itens dos agentes
  const item = async (tab, b, adId, sku, stage, data = {}) => (await one(
    `INSERT INTO gc_items (company_id, tab, kind, business_id, channel_id, ad_id, sku, title, stage, data) VALUES ($1,$2,$2,$3,$4,$5,$6,'item de teste',$7,$8) RETURNING id`,
    [c, tab, b, ml, adId, sku, stage, JSON.stringify(data)])).id;
  const textoLiberado = await item('texto', alfa, adAlfa, 'S1', 'roteiro');
  const textoSemFicha = await item('texto', beta, adBeta, 'S2', 'roteiro');
  const textoExcluido = await item('texto', alfa, adExcluido, 'S3', 'roteiro');
  const textoConsultoria = await item('texto', aluno, null, 'S9', 'roteiro');
  const foto = await item('foto', alfa, adAlfa, 'S1', 'outras', { faltam: [{ k: 'capa', l: 'Capa' }, { k: 'beneficios', l: 'Benefícios' }] });
  const capa = (await one(`INSERT INTO gc_files (company_id, item_id, slot, mime, data, status) VALUES ($1,$2,'1','image/png',$3,'aprovada') RETURNING id`, [c, foto, PNG])).id;
  // envios
  const previa = { previa: { ok: true, mudaria: [{ campo: 'Fotos' }] } };
  const envioSemPrevia = await item('envio', beta, adBeta, 'S2', 'na_fila', { envio_partes: { titulo: 'Novo título' } });
  const envioPoucasFotos = await item('envio', alfa, adAlfa, 'S1', 'na_fila', { ...previa, envio_partes: { fotos: [capa] } });
  const envioExcluido = await item('envio', alfa, adExcluido, 'S3', 'na_fila', { ...previa, envio_partes: { titulo: 'x' } });

  return {
    empresa: c, alfa, beta, aluno, adAlfa, adBeta, adExcluido, fotosNoAr, chaveAgente,
    itens: { textoLiberado, textoSemFicha, textoExcluido, textoConsultoria, foto, capa, envioSemPrevia, envioPoucasFotos, envioExcluido },
    emails: { admin: 'admin@teste', soAlfa: 'soalfa@teste', consultor: 'consultor@teste', cliente: 'cliente@teste', aluno: 'aluno@teste' },
  };
}
