// Testes automáticos das regras críticas do Gestão de Demandas.
// Rodar: npm test   (precisa de um Postgres local; usa só o banco gestao_test)
// Cada bloco é uma regra que não pode quebrar. Se um teste falha, a mudança não sobe.
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { subir, IMG_PNG_B64 } from './ambiente.mjs';

let t;
before(async () => { t = await subir(); });
after(async () => { await t?.descer(); });

const ids = (lista) => (lista || []).map((x) => x.id);
const nomes = (lista) => (lista || []).map((x) => x.name).sort();

describe('1. Cada cliente separado', () => {
  it('colaborador liberado só para a Alfa não vê a Beta em lugar nenhum', async () => {
    const b = await t.api('soAlfa', '/businesses');
    assert.deepEqual(nomes(b.json), ['Alfa']);
    const ads = await t.api('soAlfa', '/ads');
    const negocios = new Set(JSON.stringify(ads.json).match(/"business_id":\d+/g) || []);
    assert.ok(![...negocios].includes(`"business_id":${t.d.beta}`), 'apareceu anúncio da Beta para quem só vê a Alfa');
  });
  it('colaborador não abre item de agente de outro cliente', async () => {
    const r = await t.api('soAlfa', `/agents/items/${t.d.itens.textoSemFicha}`);
    assert.ok([403, 404].includes(r.status), `esperava 403/404, veio ${r.status}`);
  });
  it('login de cliente (Assessoria) vê só o próprio cliente', async () => {
    const b = await t.api('cliente', '/businesses');
    assert.deepEqual(nomes(b.json), ['Alfa']);
  });
  it('trocar o cliente do topo para um não liberado não abre os dados dele', async () => {
    const r = await t.api('soAlfa', '/ads', { cliente: t.d.beta });
    const txt = JSON.stringify(r.json || {});
    assert.ok(!txt.includes(`"business_id":${t.d.beta}`), 'o seletor do topo furou o escopo');
  });
});

describe('2. Assessoria e Consultoria não se misturam', () => {
  it('no modo Assessoria o aluno de Consultoria não aparece', async () => {
    const r = await t.api('admin', '/businesses');
    assert.deepEqual(nomes(r.json), ['Alfa', 'Beta']);
  });
  it('no modo Consultoria só aparece o aluno', async () => {
    const r = await t.api('admin', '/businesses', { modo: 'consultoria' });
    assert.deepEqual(nomes(r.json), ['Aluno Gama']);
  });
  it('colaborador sem abas da Consultoria fica preso na Assessoria', async () => {
    const me = await t.api('soAlfa', '/me', { modo: 'consultoria' });
    assert.equal(me.json.modo, 'assessoria');
    const r = await t.api('soAlfa', '/cons/resumo', { modo: 'consultoria' });
    assert.equal(r.status, 403);
  });
  it('consultor vê o Resumo da Consultoria só dos alunos liberados para ele', async () => {
    const r = await t.api('consultor', '/cons/resumo', { modo: 'consultoria' });
    assert.equal(r.status, 200);
    assert.deepEqual(r.json.linhas.map((l) => l.cliente), ['Aluno Gama']);
    const a = await t.api('consultor', '/cons/anuncios', { modo: 'consultoria' });
    assert.equal(a.status, 403, 'a aba Anúncios não foi liberada para o consultor');
  });
  it('aluno entra na Consultoria e não alcança nada da Assessoria', async () => {
    const me = await t.api('aluno', '/me');
    assert.equal(me.json.modo, 'consultoria');
    assert.equal((await t.api('aluno', '/cons/resumo')).status, 200);
    for (const rota of ['/ads', '/agents/items?tab=foto', '/client-kpis', '/projects', '/tasks']) {
      const r = await t.api('aluno', rota);
      assert.equal(r.status, 403, `aluno abriu ${rota} (status ${r.status})`);
    }
  });
  it('aluno não cria tarefa e não troca o título da tarefa dele', async () => {
    const criada = await t.api('admin', '/cons/tarefas', { method: 'POST', modo: 'consultoria', body: { business_id: t.d.aluno, titulo: 'Original' } });
    assert.equal(criada.status, 200);
    const nova = await t.api('aluno', '/cons/tarefas', { method: 'POST', body: { business_id: t.d.aluno, titulo: 'x' } });
    assert.equal(nova.status, 403);
    await t.api('aluno', `/cons/tarefas/${criada.json.id}`, { method: 'PATCH', body: { titulo: 'Trocado', feita: true } });
    const row = await t.one('SELECT titulo, feita_em FROM cons_tarefas WHERE id=$1', [criada.json.id]);
    assert.equal(row.titulo, 'Original');
    assert.ok(row.feita_em, 'o aluno deveria conseguir marcar como feita');
  });
});

describe('3. Liberação dos agentes', () => {
  it('a fila do agente só traz o que está liberado', async () => {
    const r = await t.agente('/fila');
    assert.equal(r.status, 200, JSON.stringify(r.json));
    const fila = ids(r.json);
    assert.ok(fila.includes(t.d.itens.textoLiberado), 'item com ficha aprovada deveria estar na fila');
    assert.ok(!fila.includes(t.d.itens.textoSemFicha), 'item sem ficha aprovada entrou na fila');
    assert.ok(!fila.includes(t.d.itens.textoExcluido), 'item de anúncio excluído entrou na fila');
    assert.ok(!fila.includes(t.d.itens.textoConsultoria), 'item de cliente de Consultoria entrou na fila dos agentes');
  });
});

describe('4. Envio para as plataformas', () => {
  it('não aprova sem a prévia do que muda', async () => {
    const r = await t.api('admin', `/agents/envios/${t.d.itens.envioSemPrevia}/aprovar`, { method: 'POST', body: {} });
    assert.equal(r.status, 409);
  });
  it('galeria com menos de 6 fotos pede confirmação', async () => {
    const r = await t.api('admin', `/agents/envios/${t.d.itens.envioPoucasFotos}/aprovar`, { method: 'POST', body: {} });
    assert.equal(r.status, 409);
    assert.equal(r.json.codigo, 'poucas_fotos');
  });
  it('anúncio excluído na plataforma não pode ter envio aprovado', async () => {
    const r = await t.api('admin', `/agents/envios/${t.d.itens.envioExcluido}/aprovar`, { method: 'POST', body: {} });
    assert.equal(r.status, 409);
  });
});

describe('5. Galeria de fotos nunca diminui por acidente', () => {
  const entrega = (extra) => ({ cliente_id: t.d.alfa, imagens: [{ slot: 'beneficios', base64: IMG_PNG_B64, mime: 'image/png' }], ...extra });
  it('recusa as outras fotos sem o plano da galeria', async () => {
    const r = await t.agente(`/itens/${t.d.itens.foto}/resultado`, { method: 'POST', body: entrega({}) });
    assert.equal(r.status, 400);
    assert.match(r.json.erro || r.json.error, /galeria/);
  });
  it('recusa quando uma foto que está no ar ficou sem destino', async () => {
    const [a, b] = t.d.fotosNoAr;
    const r = await t.agente(`/itens/${t.d.itens.foto}/resultado`, { method: 'POST', body: entrega({
      galeria: [{ posicao: 1, funcao: 'capa', acao: 'criar', slot: 'capa' }, { posicao: 2, funcao: 'ambientada', acao: 'manter', url_plataforma: a }, { posicao: 3, funcao: 'beneficios', acao: 'criar', slot: 'beneficios' }],
      remover: [{ url_plataforma: b, motivo: 'repetida' }] }) });
    assert.equal(r.status, 400);
    assert.match(r.json.erro || r.json.error, /Faltou decidir/);
  });
  it('aceita o plano completo e monta o envio na ordem da galeria', async () => {
    const [a, b, c] = t.d.fotosNoAr;
    const r = await t.agente(`/itens/${t.d.itens.foto}/resultado`, { method: 'POST', body: entrega({
      galeria: [{ posicao: 1, funcao: 'capa', acao: 'trocar', slot: 'capa', substitui: c }, { posicao: 2, funcao: 'ambientada', acao: 'manter', url_plataforma: a }, { posicao: 3, funcao: 'beneficios', acao: 'criar', slot: 'beneficios' }],
      remover: [{ url_plataforma: b, motivo: 'repetida' }], resumo: 'teste' }) });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    const fotos = (await t.db.query(`SELECT slot, origem, posicao FROM gc_files WHERE item_id=$1 AND status <> 'descartada' ORDER BY posicao`, [t.d.itens.foto])).rows;
    assert.deepEqual(fotos.map((f) => [f.posicao, f.origem]), [[1, 'agente'], [2, 'plataforma'], [3, 'agente']]);
  });
  it('sem plano (item antigo), o envio junta as novas às que estão no ar', async () => {
    process.env.DATABASE_URL = t.url; // a função roda aqui, no banco de teste
    const { fotosParaEnvio } = await import('../server/galeria.js');
    const it = (await t.db.query('SELECT * FROM gc_items WHERE id=$1', [t.d.itens.foto])).rows[0];
    const r = await fotosParaEnvio({ ...it, data: { ...it.data, galeria: null } });
    assert.ok(r.juntou);
    assert.ok(r.fotos.length >= t.d.fotosNoAr.length, `a galeria diminuiria: ${r.fotos.length} < ${t.d.fotosNoAr.length}`);
  });
});

describe('6. O banco sobe de novo sem perder nada', () => {
  it('rodar o schema outra vez não apaga dados', async () => {
    const antes = (await t.db.query('SELECT (SELECT count(*) FROM gc_items) i, (SELECT count(*) FROM ads) a, (SELECT count(*) FROM users) u')).rows[0];
    const fs = await import('node:fs');
    await t.db.query(fs.readFileSync(new URL('../server/schema.sql', import.meta.url), 'utf8'));
    const depois = (await t.db.query('SELECT (SELECT count(*) FROM gc_items) i, (SELECT count(*) FROM ads) a, (SELECT count(*) FROM users) u')).rows[0];
    assert.deepEqual(depois, antes);
  });
});

describe('7. Arquivos fora do banco (Drive)', () => {
  it('nome do PDF da reunião: cliente sem espaço nem acento + dia_mês', async () => {
    process.env.DATABASE_URL = t.url;
    const { nomeReuniao } = await import('../server/drive.js');
    assert.equal(nomeReuniao('Click Piscinas', '2026-09-10'), 'clickpiscinas-10_09');
    assert.equal(nomeReuniao('Gigante das Baterias', '2026-12-01'), 'gigantedasbaterias-01_12');
    assert.equal(nomeReuniao('Ação & Cia', '2026-03-05'), 'acaocia-05_03');
  });
  it('foto ainda no banco continua abrindo na tela', async () => {
    const r = await t.api('admin', `/gc/files/${t.d.itens.capa}`);
    assert.equal(r.status, 200);
  });
  it('foto fora do banco sem Drive responde erro claro, sem derrubar o servidor', async () => {
    const f = await t.one(`INSERT INTO gc_files (company_id, item_id, slot, mime, data, status, drive_status, drive_id) VALUES ($1,$2,'x','image/png',NULL,'aprovada','salvo','id-que-nao-existe') RETURNING id`, [t.d.empresa, t.d.itens.foto]);
    const r = await t.api('admin', `/gc/files/${f.id}`);
    assert.ok([404, 502].includes(r.status), `veio ${r.status}`);
    assert.equal((await fetch(t.url ? `http://127.0.0.1:${process.env.TEST_PORT || 4599}/healthz` : '')).status, 200);
  });
  it('sem o Drive confirmar, nada sai do banco', async () => {
    process.env.DATABASE_URL = t.url;
    const { limparBanco } = await import('../server/drive.js');
    await t.db.query(`UPDATE gc_files SET drive_status='salvo', drive_link='https://drive.google.com/file/d/abcdefghijklmno/view' WHERE id=$1`, [t.d.itens.capa]);
    await limparBanco().catch(() => 0);
    const f = await t.one('SELECT data IS NOT NULL AS tem FROM gc_files WHERE id=$1', [t.d.itens.capa]);
    assert.equal(f.tem, true, 'a foto saiu do banco sem o Drive confirmar');
  });
});
