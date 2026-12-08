// Transcrição de reunião (PDF) por cliente: o CS sobe o arquivo, o Claude lê, resume no padrão e sugere as tarefas.
// Nada é lançado sozinho: a prévia volta para a tela, a pessoa define para quem vai cada tarefa (e o prazo) e lança.
// O arquivo original fica guardado e ligado ao "Pontos de reunião" que é criado no histórico do cliente.
import { pool } from './db.js';
import { claudeParaAgente, parseJSON } from './gestao.js';
import { inScope } from './scope.js';

class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const one = async (sql, p) => (await pool.query(sql, p)).rows[0] || null;
const Q = async (sql, p) => (await pool.query(sql, p)).rows;

const TIPOS = { 'application/pdf': 'pdf', 'text/plain': 'txt' };
const MAX = 20 * 1024 * 1024;

const SISTEMA = `Você é o analista de reuniões da iComm, uma assessoria de marketplaces (Mercado Livre, Shopee, Amazon, Magalu).
Você recebe a transcrição de uma reunião entre a equipe da iComm e um cliente. Leia tudo e devolva SOMENTE um JSON, sem texto fora dele, neste formato:
{
  "data_reuniao": "AAAA-MM-DD ou null se não aparecer",
  "participantes": ["nomes que falaram ou foram citados como presentes"],
  "resumo": {
    "contexto": "2 a 4 frases: sobre o que foi a reunião e a situação do cliente",
    "decisoes": ["o que ficou decidido, uma frase cada"],
    "pontos_atencao": ["riscos, problemas e dúvidas em aberto"],
    "proximos_passos": ["o que acontece a seguir, em alto nível"]
  },
  "tarefas": [
    {
      "titulo": "verbo no infinitivo + objeto, curto e claro (ex.: Ajustar as fotos dos 3 anúncios campeões)",
      "detalhe": "o que exatamente fazer, com números, SKUs, anúncios e combinados citados",
      "responsavel_citado": "o nome de quem ficou de fazer, exatamente como aparece; null se ninguém foi citado",
      "lado": "equipe se quem faz é a iComm; cliente se quem faz é o próprio cliente/aluno; null se não der para saber",
      "prioridade": "urgent | high | medium | low",
      "prazo_dias": "número de dias até o prazo, só se a reunião disse um prazo menor que 7; senão 7",
      "trecho": "frase curta da transcrição que mostra de onde saiu a tarefa"
    }
  ]
}
Regras:
- Só crie tarefa para o que foi combinado de fazer. Não invente tarefas que ninguém pediu.
- Junte pedidos repetidos numa tarefa só. Uma tarefa = uma entrega.
- Se a transcrição estiver em outro idioma, responda em português do Brasil.
- Nunca use nomes, números ou fatos de fora desta transcrição.`;

export function registerReunioes(app, { requireTab }) {
  const T = requireTab('clientes');

  // analisa a transcrição (não lança nada): devolve o resumo e as tarefas sugeridas para a prévia
  app.post('/api/reunioes/analisar', T, wrap(async (req, res) => {
    const u = req.user;
    const b = req.body || {};
    const bid = Number(b.business_id);
    const biz = await one('SELECT id, name, tipo FROM businesses WHERE id=$1 AND company_id=$2 AND NOT archived', [bid, u.company_id]);
    if (!biz) throw new HttpError(400, 'Escolha o cliente da reunião');
    if (!inScope(u, bid)) throw new HttpError(403, 'Você não tem acesso a este cliente.');
    const mime = String(b.mime || '').toLowerCase();
    const tipo = TIPOS[mime] || (/\.pdf$/i.test(b.nome || '') ? 'pdf' : /\.txt$/i.test(b.nome || '') ? 'txt' : null);
    if (!tipo) throw new HttpError(400, 'Mande a transcrição em PDF (ou .txt)');
    const buf = Buffer.from(String(b.base64 || '').replace(/^data:[^,]+,/, ''), 'base64');
    if (!buf.length) throw new HttpError(400, 'Arquivo vazio');
    if (buf.length > MAX) throw new HttpError(400, 'Arquivo acima de 20 MB');
    if (tipo === 'pdf' && buf.subarray(0, 5).toString() !== '%PDF-') throw new HttpError(400, 'Este arquivo não é um PDF válido');

    const equipe = await Q(`SELECT name FROM users WHERE company_id=$1 AND active AND role<>'client' ORDER BY name`, [u.company_id]);
    const contexto = `Cliente: ${biz.name} (${biz.tipo === 'consultoria' ? 'Consultoria — o cliente é um aluno que executa parte das tarefas' : 'Assessoria — a equipe da iComm executa'}).
Equipe da iComm (nomes possíveis de responsável): ${equipe.map((x) => x.name).join(', ') || '—'}.
Data em que o arquivo foi enviado: ${new Date().toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' })}.`;
    const conteudo = tipo === 'pdf'
      ? [{ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: buf.toString('base64') } }, { type: 'text', text: `${contexto}\n\nAnalise a transcrição acima e devolva o JSON.` }]
      : [{ type: 'text', text: `${contexto}\n\nTranscrição:\n"""\n${buf.toString('utf8').slice(0, 400000)}\n"""\n\nAnalise a transcrição e devolva o JSON.` }];
    const r = await claudeParaAgente(u, 'reuniao', { system: SISTEMA, mensagens: [{ role: 'user', content: conteudo }], max_tokens: 8000, temperature: 0.2 }, { business_id: bid });
    let analise;
    try { analise = parseJSON(r.texto); } catch { throw new HttpError(502, 'O Claude não devolveu a análise no formato combinado. Tente de novo.'); }
    analise.tarefas = (Array.isArray(analise.tarefas) ? analise.tarefas : []).filter((t) => t && t.titulo).slice(0, 60).map((t) => ({
      titulo: String(t.titulo).slice(0, 300), detalhe: String(t.detalhe || '').slice(0, 4000), responsavel_citado: t.responsavel_citado ? String(t.responsavel_citado).slice(0, 120) : null,
      lado: ['equipe', 'cliente'].includes(t.lado) ? t.lado : null, prioridade: ['urgent', 'high', 'medium', 'low'].includes(t.prioridade) ? t.prioridade : 'medium',
      prazo_dias: Math.max(1, Math.min(7, parseInt(t.prazo_dias, 10) || 7)), trecho: t.trecho ? String(t.trecho).slice(0, 400) : null,
    }));
    const row = await one(`INSERT INTO reunioes (company_id, business_id, arquivo_nome, arquivo_mime, arquivo, analise, criado_por) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
      [u.company_id, bid, String(b.nome || 'transcricao').slice(0, 200), tipo === 'pdf' ? 'application/pdf' : 'text/plain', buf, JSON.stringify(analise), u.id]);
    res.json({ id: row.id, analise, custo_usd: r.uso?.custo_usd });
  }));

  // depois de lançar (o resumo vira "Pontos de reunião" e as tarefas foram criadas): liga tudo à reunião
  app.post('/api/reunioes/:id/lancada', T, wrap(async (req, res) => {
    const r = await one('SELECT * FROM reunioes WHERE id=$1 AND company_id=$2', [Number(req.params.id), req.user.company_id]);
    if (!r) throw new HttpError(404, 'Reunião não encontrada');
    const postId = Number(req.body?.post_id) || null;
    if (postId && !(await one('SELECT 1 AS x FROM client_posts WHERE id=$1 AND company_id=$2 AND business_id=$3', [postId, req.user.company_id, r.business_id]))) throw new HttpError(400, 'Registro da reunião inválido');
    await pool.query(`UPDATE reunioes SET status='lancada', post_id=COALESCE($2, post_id), lancadas=$3, lancada_em=now() WHERE id=$1`,
      [r.id, postId, JSON.stringify(req.body?.lancadas || null)]);
    // o PDF vai para o Drive (pasta do cliente / Reuniões, "cliente-DD_MM") e, conferido, sai do banco
    import('./drive.js').then((m) => m.salvarReuniaoNoDrive(r.id)).catch((e) => console.error('[reuniões drive]', e.message));
    res.json({ ok: true });
  }));

  // a transcrição original
  app.get('/api/reunioes/:id/arquivo', T, wrap(async (req, res) => {
    const r = await one('SELECT company_id, business_id, arquivo_nome, arquivo_mime, arquivo, drive_id FROM reunioes WHERE id=$1 AND company_id=$2', [Number(req.params.id), req.user.company_id]);
    if (!r || (!r.arquivo && !r.drive_id)) throw new HttpError(404, 'Arquivo não encontrado');
    if (!inScope(req.user, r.business_id)) throw new HttpError(403, 'Você não tem acesso a este cliente.');
    if (!r.arquivo) { // já está só no Drive
      const { baixarDoDrive } = await import('./drive.js');
      r.arquivo = await baixarDoDrive(r.company_id, r.drive_id).catch((e) => { throw new HttpError(502, `Não consegui buscar o arquivo no Drive: ${e.message}`); });
    }
    res.setHeader('Content-Type', r.arquivo_mime || 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${encodeURIComponent(r.arquivo_nome || 'transcricao.pdf')}"`);
    res.send(r.arquivo);
  }));
}
