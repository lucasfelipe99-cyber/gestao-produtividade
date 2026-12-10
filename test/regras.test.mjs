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

describe('8. Falta subir e duplicar para outro canal', () => {
  let shopee, contaShopee;
  before(async () => {
    shopee = (await t.one(`INSERT INTO channels (company_id, name) VALUES ($1,'Shopee') RETURNING id`, [t.d.empresa])).id;
    contaShopee = (await t.one(`INSERT INTO mkt_accounts (company_id, business_id, channel_id, name) VALUES ($1,$2,$3,'Loja Shopee') RETURNING id`, [t.d.empresa, t.d.alfa, shopee])).id;
  });
  const daConta = (lista, conta) => (lista || []).filter((r) => r.conta_id === conta).map((r) => r.sku);
  it('SKU vivo no ML aparece como "precisa subir" na conta da Shopee; excluído não conta como vivo', async () => {
    const r = await t.api('admin', '/ads/falta-subir');
    assert.equal(r.status, 200);
    assert.deepEqual(daConta(r.json, contaShopee), ['S1']);
    assert.equal(r.json[0].bases[0].ad_id, t.d.adAlfa);
  });
  it('a comparação é por conta e não mistura clientes', async () => {
    const r = await t.api('soAlfa', '/ads/falta-subir');
    assert.ok(!(r.json || []).some((x) => x.business_id === t.d.beta), 'apareceu SKU da Beta para quem só vê a Alfa');
    assert.ok(!(r.json || []).some((x) => x.sku === 'S2'), 'o S2 é da Beta: não pode faltar numa conta da Alfa');
  });
  it('"Não subir aqui" exige motivo, tira da lista e dá para desfazer', async () => {
    assert.equal((await t.api('admin', '/ads/falta-subir/nao-subir', { method: 'POST', body: { conta_id: contaShopee, sku: 'S1' } })).status, 400);
    assert.equal((await t.api('admin', '/ads/falta-subir/nao-subir', { method: 'POST', body: { conta_id: contaShopee, sku: 'S1', motivo: 'categoria proibida' } })).status, 200);
    assert.deepEqual(daConta((await t.api('admin', '/ads/falta-subir')).json, contaShopee), []);
    const ocultos = (await t.api('admin', '/ads/falta-subir?ocultos=1')).json;
    assert.equal(ocultos[0].nao_subir.motivo, 'categoria proibida');
    assert.equal((await t.api('admin', `/ads/falta-subir/nao-subir/${ocultos[0].nao_subir.id}/desfazer`, { method: 'POST' })).status, 200);
    assert.deepEqual(daConta((await t.api('admin', '/ads/falta-subir')).json, contaShopee), ['S1']);
  });
  it('colaborador não marca "não subir" em conta de cliente que não vê', async () => {
    const contaBeta = (await t.one('SELECT id FROM mkt_accounts WHERE business_id=$1', [t.d.beta])).id;
    assert.equal((await t.api('soAlfa', '/ads/falta-subir/nao-subir', { method: 'POST', body: { conta_id: contaBeta, sku: 'S2', motivo: 'x' } })).status, 403);
  });
  it('duplicar cria o trabalho do agente sem preço; não duplica duas vezes', async () => {
    const r = await t.api('admin', '/ads/falta-subir/duplicar', { method: 'POST', body: { conta_id: contaShopee, base_ad_id: t.d.adAlfa } });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    const it8 = await t.one('SELECT kind, stage, ad_id, channel_id, data FROM gc_items WHERE id=$1', [r.json.item_id]);
    assert.equal(it8.kind, 'duplicar'); assert.equal(it8.stage, 'a_escrever'); assert.equal(it8.ad_id, null); assert.equal(it8.channel_id, shopee);
    assert.equal(it8.data.duplicar.base.ad_id, t.d.adAlfa);
    assert.ok(!('preco' in (it8.data.draft || {})), 'o preço não pode vir preenchido');
    assert.equal((await t.api('admin', '/ads/falta-subir/duplicar', { method: 'POST', body: { conta_id: contaShopee, base_ad_id: t.d.adAlfa } })).status, 409);
    const linha = (await t.api('admin', '/ads/falta-subir')).json.find((x) => x.conta_id === contaShopee);
    assert.equal(linha.andamento.item_id, r.json.item_id);
  });
  it('o preço só é aprovado com valor informado pelo gestor', async () => {
    const it8 = await t.one(`SELECT id FROM gc_items WHERE kind='duplicar' ORDER BY id DESC LIMIT 1`);
    await t.db.query(`UPDATE gc_items SET stage='aguardando_aprovacao', data = data || '{"draft":{"titulo":"Produto S1 Shopee"}}'::jsonb WHERE id=$1`, [it8.id]);
    const det = (await t.api('admin', `/agents/items/${it8.id}`)).json;
    assert.ok(det.partes_sit.propostas.includes('preco'), 'o preço tem que aparecer para aprovar');
    assert.equal((await t.api('admin', `/agents/items/${it8.id}/decide`, { method: 'POST', body: { ok: true, parte: 'preco' } })).status, 400);
    assert.equal((await t.api('admin', `/agents/items/${it8.id}/decide`, { method: 'POST', body: { ok: true, parte: 'preco', valor: '1.289,90' } })).status, 200);
    const d = (await t.one('SELECT data FROM gc_items WHERE id=$1', [it8.id])).data;
    assert.equal(d.partes.preco.valor, 1289.9);
    // com ponto decimal também ("29.90" não pode virar 2990)
    const { decidir } = await import('../server/agents.js');
    const it9 = await t.one('SELECT * FROM gc_items WHERE id=$1', [it8.id]);
    const partes = { ...it9.data.partes }; delete partes.preco;
    await t.db.query(`UPDATE gc_items SET data = jsonb_set(data, '{partes}', $2::jsonb) WHERE id=$1`, [it8.id, JSON.stringify(partes)]);
    await decidir(await t.one('SELECT * FROM gc_items WHERE id=$1', [it8.id]), { id: null, name: 'teste', company_id: t.d.empresa }, { ok: true, parte: 'preco', valor: '29.90' });
    assert.equal((await t.one('SELECT data FROM gc_items WHERE id=$1', [it8.id])).data.partes.preco.valor, 29.9);
    await t.db.query(`UPDATE gc_items SET data = jsonb_set(data, '{partes}', $2::jsonb) WHERE id=$1`, [it8.id, JSON.stringify(partes)]);
    await decidir(await t.one('SELECT * FROM gc_items WHERE id=$1', [it8.id]), { id: null, name: 'teste', company_id: t.d.empresa }, { ok: true, parte: 'preco', valor: '1.289,90' });
    assert.equal((await t.one('SELECT data FROM gc_items WHERE id=$1', [it8.id])).data.partes.preco.valor, 1289.9);
  });
  it('com tudo aprovado vira pacote para subir na mão: não sobe pela API, e "Subi na mão" conclui', async () => {
    const it8 = await t.one(`SELECT id FROM gc_items WHERE kind='duplicar' ORDER BY id DESC LIMIT 1`);
    assert.equal((await t.api('admin', `/agents/items/${it8.id}/decide`, { method: 'POST', body: { ok: true, parte: 'titulo' } })).status, 200);
    let env = null;
    for (let k = 0; k < 20 && !env?.data?.previa; k++) { await new Promise((r) => setTimeout(r, 300)); env = await t.one(`SELECT id, stage, data FROM gc_items WHERE tab='envio' AND data->>'origem_item'=$1`, [String(it8.id)]); }
    assert.ok(env, 'não criou o envio');
    const n = env.data.envio_partes.anuncio_novo;
    assert.equal(n.preco, 1289.9); assert.equal(n.titulo, 'Produto S1 Shopee'); assert.equal(String(n.conta_id), String(contaShopee));
    assert.equal(env.data.previa.manual, true);
    assert.equal((await t.api('admin', `/agents/envios/${env.id}/aprovar`, { method: 'POST' })).status, 409);
    assert.equal((await t.api('admin', `/agents/envios/${env.id}/subido-manual`, { method: 'POST', body: { codigo: '22334455' } })).status, 200);
    const fim = await t.one('SELECT stage, data FROM gc_items WHERE id=$1', [env.id]);
    assert.equal(fim.stage, 'enviado'); assert.equal(fim.data.manual.codigo, '22334455');
  });
  it('linha da planilha sem código (ou com anotação no lugar) vai para "Falta subir" daquela conta', async () => {
    const ml = (await t.one('SELECT channel_id, id FROM mkt_accounts WHERE business_id=$1 ORDER BY id LIMIT 1', [t.d.alfa]));
    await t.db.query(`INSERT INTO ads (company_id, business_id, channel_id, account_id, ad_code, sku, title) VALUES ($1,$2,$3,$4,NULL,'S7','Planejado'), ($1,$2,$3,$4,'SEM ESTOQUE','S8','Anotado')`,
      [t.d.empresa, t.d.alfa, ml.channel_id, ml.id]);
    const l = (await t.api('admin', '/ads/falta-subir')).json.filter((r) => r.conta_id === ml.id);
    const s7 = l.find((r) => r.sku === 'S7'), s8 = l.find((r) => r.sku === 'S8');
    assert.ok(s7 && s8, 'linha sem código não apareceu');
    assert.deepEqual(s7.bases, []); assert.equal(s8.planejada.anotacao, 'SEM ESTOQUE');
  });
});

describe('9. Lápis da ficha do produto', () => {
  let id;
  before(async () => {
    id = (await t.one(`INSERT INTO gc_items (company_id, tab, kind, business_id, sku, title, stage, data, history)
      VALUES ($1,'ficha','ficha',$2,'S1','Ficha S1','aguardando_aprovacao','{"ficha":{"garantia":"30 dias (similar)","usos":["festa"]}}','[]') RETURNING id`, [t.d.empresa, t.d.alfa])).id;
  });
  it('corrige o campo e guarda o valor do agente', async () => {
    assert.equal((await t.api('admin', `/agents/items/${id}/ficha-campo`, { method: 'POST', body: { k: 'garantia', valor: '3 meses (fabricante)' } })).status, 200);
    assert.equal((await t.api('admin', `/agents/items/${id}/ficha-campo`, { method: 'POST', body: { k: 'garantia', valor: '6 meses' } })).status, 200);
    const d = (await t.one('SELECT data FROM gc_items WHERE id=$1', [id])).data;
    assert.equal(d.ficha.garantia, '6 meses');
    assert.equal(d.ficha_original.garantia, '30 dias (similar)', 'o valor do agente tem que ficar guardado, mesmo depois de duas correções');
    assert.ok(d.ficha_editados.garantia.por);
  });
  it('não mexe em ficha que não está aguardando aprovação nem em cliente que o colaborador não vê', async () => {
    const beta = (await t.one(`INSERT INTO gc_items (company_id, tab, kind, business_id, sku, title, stage, data, history)
      VALUES ($1,'ficha','ficha',$2,'S2','Ficha S2','aguardando_aprovacao','{"ficha":{"garantia":"x"}}','[]') RETURNING id`, [t.d.empresa, t.d.beta])).id;
    assert.ok([403, 404].includes((await t.api('soAlfa', `/agents/items/${beta}/ficha-campo`, { method: 'POST', body: { k: 'garantia', valor: 'y' } })).status));
    assert.equal((await t.one('SELECT data FROM gc_items WHERE id=$1', [beta])).data.ficha.garantia, 'x', 'a ficha da Beta não pode ter mudado');
    await t.db.query(`UPDATE gc_items SET stage='aprovado' WHERE id=$1`, [id]);
    assert.equal((await t.api('admin', `/agents/items/${id}/ficha-campo`, { method: 'POST', body: { k: 'garantia', valor: 'x' } })).status, 409);
  });
});

describe('10. Anúncio novo sempre passa pela aprovação', () => {
  it('a aprovação automática por curva não mexe em anúncio novo (sem curva)', async () => {
    const id = (await t.one(`INSERT INTO gc_items (company_id, tab, kind, business_id, sku, title, stage, data, history)
      VALUES ($1,'anuncio','criar',$2,'S9','Novo','aguardando_aprovacao','{"draft":{"titulo":"Produto novo"}}','[]') RETURNING id`, [t.d.empresa, t.d.alfa])).id;
    const { autoAprovar } = await import('../server/agents.js');
    await autoAprovar(t.d.empresa);
    const it = await t.one('SELECT stage, data FROM gc_items WHERE id=$1', [id]);
    assert.equal(it.stage, 'aguardando_aprovacao');
    assert.ok(!it.data.partes, 'nenhuma parte pode ter sido aprovada sozinha');
  });
});

describe('11. Aprovação automática por curva (chave em Configurações)', () => {
  let id;
  before(async () => {
    id = (await t.one(`INSERT INTO gc_items (company_id, tab, kind, business_id, channel_id, ad_id, sku, title, stage, data, history)
      SELECT $1,'ficha','ficha',$2,NULL,NULL,'S5','Ficha S5','aguardando_aprovacao','{"ficha":{"marca":"X"}}','[]' RETURNING id`, [t.d.empresa, t.d.alfa])).id;
  });
  it('desligada (padrão): nada é aprovado sozinho, nem sem curva', async () => {
    const { autoAprovar } = await import('../server/agents.js');
    await autoAprovar(t.d.empresa);
    assert.equal((await t.one('SELECT stage FROM gc_items WHERE id=$1', [id])).stage, 'aguardando_aprovacao');
    const lista = (await t.api('admin', '/agents/items?tab=ficha')).json;
    assert.equal(lista.find((x) => x.id === id).precisa_aprovar, true);
  });
  it('ligada: sem curva volta a seguir sozinho', async () => {
    await t.db.query(`INSERT INTO ai_settings (company_id, auto_aprovar_curva) VALUES ($1, true) ON CONFLICT (company_id) DO UPDATE SET auto_aprovar_curva=true`, [t.d.empresa]);
    const { autoAprovar } = await import('../server/agents.js');
    await autoAprovar(t.d.empresa);
    assert.notEqual((await t.one('SELECT stage FROM gc_items WHERE id=$1', [id])).stage, 'aguardando_aprovacao');
    await t.db.query(`UPDATE ai_settings SET auto_aprovar_curva=false WHERE company_id=$1`, [t.d.empresa]);
  });
});

describe('12. Fotos e clips: um por SKU', () => {
  let ad2;
  before(async () => {
    const ch = (await t.one(`INSERT INTO channels (company_id, name) VALUES ($1,'Magalu') RETURNING id`, [t.d.empresa])).id;
    const acc = (await t.one(`INSERT INTO mkt_accounts (company_id, business_id, channel_id, name) VALUES ($1,$2,$3,'Loja Magalu') RETURNING id`, [t.d.empresa, t.d.alfa, ch])).id;
    ad2 = (await t.one(`INSERT INTO ads (company_id, business_id, channel_id, account_id, ad_code, sku, title) VALUES ($1,$2,$3,$4,'MGL1','S1','S1 Magalu') RETURNING id`, [t.d.empresa, t.d.alfa, ch, acc])).id;
  });
  it('pedidos de foto do mesmo SKU (canais e fotos diferentes) são aprovados juntos e viram um trabalho só', async () => {
    const ev = async (ad) => (await t.one(`INSERT INTO ad_evaluations (company_id, ad_id, agent_name) VALUES ($1,$2,'teste') RETURNING id`, [t.d.empresa, ad])).id;
    const e1 = await ev(t.d.adAlfa), e2 = await ev(ad2);
    const sg = async (ad, e, item) => (await t.one(`INSERT INTO demand_suggestions (company_id, ad_id, business_id, channel_id, evaluation_id, item, destino, o_que_melhorar, prioridade, agent_name)
      SELECT $1, a.id, a.business_id, a.channel_id, $3, $4, 'foto', 'melhorar ' || $4, 'media', 'teste' FROM ads a WHERE a.id=$2 RETURNING id`, [t.d.empresa, ad, e, item])).id;
    const s1 = await sg(t.d.adAlfa, e1, 'capa'); await sg(t.d.adAlfa, e1, 'ambientada'); await sg(ad2, e2, 'capa');
    const r = await t.api('admin', '/demand-suggestions/decide', { method: 'POST', body: { ids: [s1], ok: true } });
    assert.equal(r.status, 200); assert.equal(r.json.decididas, 3); assert.equal(r.json.juntos_do_sku, 2);
    const fotos = await t.db.query(`SELECT id, data FROM gc_items WHERE tab='foto' AND business_id=$1 AND lower(sku)='s1' AND stage NOT IN ('descartado','aprovado')`, [t.d.alfa]);
    assert.equal(fotos.rows.length, 1, 'tem que ser um trabalho de fotos só para o SKU');
    assert.equal(fotos.rows[0].data.melhorias.length, 3, 'os três pedidos ficam guardados no trabalho');
  });
  it('trabalhos de foto repetidos do mesmo SKU que já existiam são juntados (o repetido fica descartado, nada se perde)', async () => {
    const ins = async (ad) => (await t.one(`INSERT INTO gc_items (company_id, tab, kind, business_id, ad_id, sku, title, stage, data, history)
      VALUES ($1,'foto','fotos',$2,$3,'S7','x','roteiro','{"faltam":[{"k":"capa","l":"Capa"}],"melhorias":[{"item":"capa"}]}','[]') RETURNING id`, [t.d.empresa, t.d.alfa, ad])).id;
    const a = await ins(t.d.adAlfa), b = await ins(ad2);
    const { juntarPorSku } = await import('../server/agents.js');
    assert.equal(await juntarPorSku(t.d.empresa), 1);
    const fica = await t.one('SELECT stage, data FROM gc_items WHERE id=$1', [a]), sai = await t.one('SELECT stage, data FROM gc_items WHERE id=$1', [b]);
    assert.equal(fica.stage, 'roteiro'); assert.equal(sai.stage, 'descartado'); assert.equal(sai.data.juntado_em, a);
    assert.equal(fica.data.melhorias.length, 2);
  });
});

describe('13. Status do anúncio antes dos agentes', () => {
  const novo = async (status, stage = 'a_escrever', sub = null) => {
    const ad = (await t.one(`INSERT INTO ads (company_id, business_id, channel_id, account_id, ad_code, sku, title, plat_status, plat_status_raw, plat_status_sub)
      SELECT $1, $2, channel_id, account_id, 'MLB' || floor(random()*1e9)::text, 'ST' || floor(random()*1e6)::text, 'x', $3, $3, $4 FROM ads WHERE id=$5 RETURNING id, sku`,
      [t.d.empresa, t.d.alfa, status, sub ? JSON.stringify(sub) : null, t.d.adAlfa]));
    const it = (await t.one(`INSERT INTO gc_items (company_id, tab, kind, business_id, ad_id, sku, title, stage, data, history) VALUES ($1,'texto','texto',$2,$3,$4,'x',$5,'{}','[]') RETURNING id`,
      [t.d.empresa, t.d.alfa, ad.id, ad.sku, stage])).id;
    return { ad: ad.id, it };
  };
  it('excluído e inativo: recusado direto; pausado: espera liberar com o motivo; ativo segue', async () => {
    const ex = await novo('excluido'), in_ = await novo('inativo'), pa = await novo('pausado', 'a_escrever', ['out_of_stock']), at = await novo('ativo');
    const { travarPorStatus } = await import('../server/travas.js');
    await travarPorStatus(t.d.empresa, { forcar: true });
    const st = async (x) => (await t.one('SELECT stage, data FROM gc_items WHERE id=$1', [x.it]));
    assert.equal((await st(ex)).stage, 'descartado'); assert.equal((await st(in_)).stage, 'descartado');
    const p = await st(pa); assert.equal(p.stage, 'liberar_pausado'); assert.match(p.data.pausa.motivo, /sem estoque/); assert.equal(p.data.stage_antes, 'a_escrever');
    assert.equal((await st(at)).stage, 'a_escrever');
    // liberar: volta para a etapa em que estava e não trava de novo
    assert.equal((await t.api('admin', `/agents/items/${pa.it}/decide`, { method: 'POST', body: { ok: true } })).status, 200);
    await travarPorStatus(t.d.empresa, { forcar: true });
    assert.equal((await st(pa)).stage, 'a_escrever');
  });
  it('item que já está esperando o gestor não é mexido', async () => {
    const x = await novo('excluido', 'aguardando_aprovacao');
    const { travarPorStatus } = await import('../server/travas.js');
    await travarPorStatus(t.d.empresa, { forcar: true });
    assert.equal((await t.one('SELECT stage FROM gc_items WHERE id=$1', [x.it])).stage, 'aguardando_aprovacao');
  });
});

describe('14. Anúncio novo pela API (prévia oficial, correção, criação com chave)', () => {
  it('prévia aponta o erro, a correção libera, e a criação usa a chave do envio e põe o código no catálogo', async () => {
    const conta = await t.one(`SELECT id, channel_id FROM mkt_accounts WHERE name='Loja Shopee'`);
    await t.db.query(`UPDATE mkt_accounts SET rv_conta='loja', rv_cliente='alfa', rv_canal='shopee' WHERE id=$1`, [conta.id]);
    const id = (await t.one(`INSERT INTO gc_items (company_id, tab, kind, business_id, channel_id, ad_id, sku, title, stage, data, history)
      VALUES ($1,'envio','envio',$2,$3,NULL,'SNOVO','Produto novo','na_fila',$4,'[]') RETURNING id`,
    [t.d.empresa, t.d.alfa, conta.channel_id, JSON.stringify({ envio_partes: { anuncio_novo: { titulo: 'Produto novo', descricao: 'x', preco: 50, estoque: 5, fotos: ['https://exemplo/1.jpg'], conta_id: String(conta.id), categoria: { id: 'CAT1' } } } })])).id;
    let r = await t.api('admin', `/agents/envios/${id}/previa`, { method: 'POST' });
    assert.equal(r.json.previa.ok, false); assert.match(r.json.previa.erro, /Peso/);
    assert.equal((await t.api('admin', `/agents/envios/${id}/aprovar`, { method: 'POST' })).status, 409, 'não pode aprovar com a prévia recusando');
    r = await t.api('admin', `/anuncios-novos/${id}/dados`, { method: 'POST', body: { campos: { peso: '120', preco: '1.289,90' } } });
    assert.equal(r.status, 200); assert.equal(r.json.previa.ok, true);
    const n = (await t.one('SELECT data FROM gc_items WHERE id=$1', [id])).data.envio_partes.anuncio_novo;
    assert.equal(n.peso, 120); assert.equal(n.preco, 1289.9); assert.equal(n.condicao, 'novo');
    assert.ok((await t.api('admin', `/anuncios-novos/${id}/categorias`, { method: 'POST', body: { texto: 'teste' } })).json.sugestoes.length);
    await t.db.query(`INSERT INTO ai_settings (company_id, upload_enabled) VALUES ($1, true) ON CONFLICT (company_id) DO UPDATE SET upload_enabled=true`, [t.d.empresa]);
    assert.equal((await t.api('admin', `/agents/envios/${id}/aprovar`, { method: 'POST' })).status, 200);
    let it = null;
    for (let k = 0; k < 30 && it?.stage !== 'enviado'; k++) { await new Promise((ok) => setTimeout(ok, 300)); it = await t.one('SELECT stage, data FROM gc_items WHERE id=$1', [id]); }
    await t.db.query(`UPDATE ai_settings SET upload_enabled=false WHERE company_id=$1`, [t.d.empresa]);
    assert.equal(it.stage, 'enviado'); assert.equal(it.data.envio.item_id, 'NOVO1');
    const criar = t.rvLog.filter((x) => x.rota === '/anuncios/criar');
    assert.equal(criar.length, 1); assert.equal(criar[0].body.chave, `envio-${id}`); assert.equal(criar[0].body.confirmar, true);
    const ad = await t.one(`SELECT ad_code, plat_status, account_id FROM ads WHERE ad_code='NOVO1'`);
    assert.equal(ad.account_id, conta.id); assert.equal(ad.plat_status, 'pausado');
  });
});

describe('15. Status do TikTok Shop e da Amazon', () => {
  it('situação normalizada do Relatório de Vendas e status crus dos dois canais', async () => {
    const { normalizarStatus } = await import('../server/status.js');
    assert.equal(normalizarStatus('ACTIVATE', []), 'ativo');
    assert.equal(normalizarStatus('SELLER_DEACTIVATED', []), 'pausado');
    assert.equal(normalizarStatus('PLATFORM_DEACTIVATED', []), 'inativo');
    assert.equal(normalizarStatus('DELETED', []), 'excluido');
    assert.equal(normalizarStatus('BUYABLE,DISCOVERABLE', []), 'ativo');
    assert.equal(normalizarStatus('DISCOVERABLE', [], 'incompleto'), 'pausado', 'incompleto segura o trabalho como pausado');
    assert.equal(normalizarStatus('qualquer', [], 'excluido'), 'excluido');
  });
});

describe('16. API do Claude', () => {
  const call = (path, body, chave = t.chaveClaude) => fetch(`${t.base}/api/claude${path}`, { method: body ? 'POST' : 'GET', headers: { authorization: `Bearer ${chave}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })
    .then(async (r) => ({ status: r.status, json: await r.json().catch(() => ({})) }));
  it('chave errada é recusada; a certa entra', async () => {
    assert.equal((await call('/ping', null, 'z'.repeat(48))).status, 401);
    assert.equal((await call('/ping')).status, 200);
  });
  it('leitura esconde senha e tokens; consulta que grava é barrada', async () => {
    const r = await call('/consulta', { sql: 'SELECT id, email, password_hash FROM users ORDER BY id LIMIT 3' });
    assert.equal(r.status, 200, JSON.stringify(r.json)); assert.equal(r.json.linhas[0].password_hash, '[oculto]');
    assert.equal((await call('/consulta', { sql: "UPDATE users SET name='x'" })).status, 400);
    assert.equal((await call('/consulta', { sql: "WITH x AS (UPDATE users SET name='x' RETURNING id) SELECT * FROM x" })).status, 400, 'transação só de leitura');
    assert.equal((await call('/consulta', { sql: 'SELECT pg_sleep(1)' })).status, 400);
  });
  it('ação da lista fecha e fica no registro; aprovar não existe', async () => {
    const id = (await t.one(`INSERT INTO gc_items (company_id, tab, kind, business_id, sku, title, stage, data, history) VALUES ($1,'texto','texto',$2,'S1','x','a_escrever','{}','[]') RETURNING id`, [t.d.empresa, t.d.alfa])).id;
    assert.equal((await call('/acao', { acao: 'recusar_item', item_id: id, motivo: 'teste' })).status, 200);
    assert.equal((await t.one('SELECT stage FROM gc_items WHERE id=$1', [id])).stage, 'descartado');
    assert.equal((await call('/acao', { acao: 'aprovar', item_id: id })).status, 400);
    const reg = await t.one(`SELECT count(*)::int AS n FROM claude_api_log WHERE acao='recusar_item' AND ok`);
    assert.equal(reg.n, 1);
  });
});

describe('17. Vendas de outro cliente não entram (mistura de clientes)', () => {
  const csv = (linhas) => 'data:text/csv;base64,' + Buffer.from(['Marketplace;Marketplace venda;SKU;Id anúncio;Data;Categoria;Sub Categoria;Valor completo;Type', ...linhas].join('\n')).toString('base64');
  const linha = (conta, sku, code, valor) => `Mercado Livre;${conta};${sku};${code};2026-12-01;Faturamento;Bruto;${valor};Organico`;
  it('anúncio da Beta no relatório da Alfa vai para a quarentena; conta do relatório que é da Beta nem é criada', async () => {
    const body = { business_id: t.d.alfa, filename: 'vendas.csv', create_missing: false, data: csv([
      linha('Conta', 'S1', 'MLB1', '100'), linha('Conta', 'S7', 'MLB7', '50'), linha('Conta', 'S2', 'MLB2', '30'),
      linha('Beta Loja', 'S2', 'MLB2', '70') ]) };
    const pv = await t.api('admin', '/sales/preview', { method: 'POST', body });
    assert.equal(pv.status, 200, JSON.stringify(pv.json));
    assert.equal(pv.json.mistura?.linhas, 2, 'as duas linhas do MLB2 (da Beta) ficam de fora');
    assert.ok(!pv.json.sources.some((s) => s.source === 'Beta Loja'), 'a conta "Beta Loja" não aparece para ser criada');
    const r = await t.api('admin', '/sales/apply', { method: 'POST', body });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    const naAlfa = await t.one(`SELECT count(*)::int AS n, coalesce(sum(gross),0)::float AS fat FROM sales_daily WHERE business_id=$1 AND day='2026-12-01'`, [t.d.alfa]);
    assert.deepEqual(naAlfa, { n: 2, fat: 150 });
    const q = await t.one(`SELECT count(*)::int AS n, coalesce(sum(gross),0)::float AS fat FROM sales_quarentena WHERE business_id=$1 AND outro_business_id=$2`, [t.d.alfa, t.d.beta]);
    assert.deepEqual(q, { n: 2, fat: 100 }, 'guardadas na quarentena, nada se perde');
    assert.equal((await t.one(`SELECT count(*)::int AS n FROM mkt_accounts WHERE business_id=$1 AND name='Beta Loja'`, [t.d.alfa])).n, 0);
    // reimportar o mesmo período não duplica a quarentena
    await t.api('admin', '/sales/apply', { method: 'POST', body });
    assert.equal((await t.one(`SELECT count(*)::int AS n FROM sales_quarentena WHERE business_id=$1`, [t.d.alfa])).n, 2);
  });
});
