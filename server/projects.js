// Gestão de projetos por cliente: etapas, tarefas (responsável + prazo) e anúncios ligados
import { one, many, q, tx, broadcast } from './db.js';

class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const txt = (v, n = 2000) => { const t = String(v ?? '').trim(); return t ? t.slice(0, n) : null; };
const int = (v) => { const n = parseInt(v, 10); return Number.isFinite(n) && n > 0 ? n : null; };
const day = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? v : null);
const STATUS = ['planejado', 'andamento', 'pausado', 'concluido', 'cancelado'];

// modelos prontos: etapas e tarefas iniciais
export const TEMPLATES = {
  branco: { name: 'Em branco', stages: [['Tarefas', []]] },
  entrada: { name: 'Entrada de cliente novo', stages: [
    ['Diagnóstico', ['Reunião de kickoff com o cliente', 'Levantar acessos dos marketplaces', 'Analisar anúncios e vendas atuais']],
    ['Estrutura no sistema', ['Cadastrar canais, contas e responsáveis', 'Subir planilha de SKUs', 'Importar base de anúncios', 'Importar relatório de vendas']],
    ['Otimização', ['Fotos de alta performance dos anúncios curva A', 'Revisar títulos e fichas técnicas', 'Ativar ADS nos anúncios prioritários']],
    ['Acompanhamento', ['Reunião de resultados — 30 dias']],
  ] },
  canal: { name: 'Abertura de novo canal', stages: [
    ['Preparação', ['Criar/configurar a conta no marketplace', 'Configurar logística e frete', 'Definir política de preços']],
    ['Cadastro', ['Cadastrar anúncios dos produtos curva A', 'Fotos e vídeo dos anúncios', 'Colocar anúncios no ar']],
    ['Tração', ['Ativar ADS', 'Promoção de lançamento', 'Cupom de primeira compra']],
  ] },
  campanha: { name: 'Campanha / data comercial', stages: [
    ['Planejamento', ['Definir produtos participantes', 'Definir descontos e metas']],
    ['Preparação', ['Ajustar preços e estoque', 'Criar cupons e ofertas relâmpago', 'Configurar ADS da campanha']],
    ['Execução', ['Acompanhar vendas diariamente']],
    ['Fechamento', ['Relatório de resultados da campanha']],
  ] },
  lancamento: { name: 'Lançamento de produtos', stages: [
    ['Cadastro', ['Cadastrar os SKUs no catálogo', 'Criar anúncios em todos os canais']],
    ['Conteúdo', ['Fotos: capa, ambientada, benefícios, objeções e como usar', 'Vídeo do produto']],
    ['Lançamento', ['Colocar anúncios no ar', 'Ativar ADS', 'Promoção de lançamento']],
  ] },
};

export function registerProjects(app, { requireTab }) {
  const T = requireTab('projetos');
  const isAdmin = (u) => u.role === 'admin';
  const load = async (db, u, id, { manage } = {}) => {
    const p = (await db.query('SELECT * FROM projects WHERE id=$1 AND company_id=$2', [id, u.company_id])).rows[0];
    if (!p) throw new HttpError(404, 'Projeto não encontrado');
    if (manage && !isAdmin(u) && p.owner_id !== u.id && p.created_by !== u.id) throw new HttpError(403, 'Só o responsável pelo projeto (ou um administrador) pode alterar isso');
    return p;
  };
  const assertUser = async (db, u, id) => { if (id && !(await db.query('SELECT 1 FROM users WHERE id=$1 AND company_id=$2', [id, u.company_id])).rowCount) throw new HttpError(400, 'Colaborador inválido'); };
  const cleanIds = async (db, u, list) => {
    const ids = [...new Set((Array.isArray(list) ? list : []).map(int).filter(Boolean))].slice(0, 20);
    if (!ids.length) return [];
    const ok = (await db.query('SELECT id FROM users WHERE company_id=$1 AND id = ANY($2::int[])', [u.company_id, ids])).rows.map((r) => r.id);
    return ids.filter((x) => ok.includes(x));
  };
  // notificação pessoal (sino) para cada pessoa
  const notify = async (db, u, userIds, kind, title, body, link) => {
    for (const id of [...new Set(userIds)].filter((x) => x && x !== u.id)) {
      await db.query('INSERT INTO user_notifications (company_id, user_id, kind, title, body, link, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7)', [u.company_id, id, kind, title, body, link, u.id]);
    }
  };
  const fmtD = (d) => (d ? `${String(d).slice(8, 10)}/${String(d).slice(5, 7)}` : null);
  const touch = (db, id) => db.query('UPDATE projects SET updated_at=now() WHERE id=$1', [id]);
  const done = (u) => { broadcast(u.company_id, { type: 'projects' }); };

  app.get('/api/projects/templates', T, (req, res) => res.json(Object.entries(TEMPLATES).map(([k, t]) => ({ key: k, name: t.name, stages: t.stages.map(([n, ts]) => ({ name: n, tasks: ts.length })) }))));

  // lista com progresso
  app.get('/api/projects', T, wrap(async (req, res) => {
    const u = req.user;
    const rows = await many(`
      SELECT p.*, b.name AS business_name, b.color AS business_color, o.name AS owner_name,
        (SELECT count(*)::int FROM project_tasks t WHERE t.project_id=p.id) AS tasks_total,
        (SELECT count(*)::int FROM project_tasks t WHERE t.project_id=p.id AND t.status='done') AS tasks_done,
        (SELECT count(*)::int FROM project_tasks t WHERE t.project_id=p.id AND t.status<>'done' AND t.due_date < (now() AT TIME ZONE $2)::date) AS tasks_late,
        (SELECT min(t.due_date) FROM project_tasks t WHERE t.project_id=p.id AND t.status<>'done' AND t.due_date IS NOT NULL) AS next_due,
        (SELECT count(*)::int FROM project_ads pa JOIN ads a ON a.id=pa.ad_id AND NOT a.archived WHERE pa.project_id=p.id) AS ads_count,
        COALESCE((SELECT json_agg(x ORDER BY x.position, x.id) FROM (SELECT s.id, s.name, s.position,
            (SELECT count(*)::int FROM project_tasks t WHERE t.stage_id=s.id) AS total,
            (SELECT count(*)::int FROM project_tasks t WHERE t.stage_id=s.id AND t.status='done') AS done
          FROM project_stages s WHERE s.project_id=p.id) x), '[]') AS stages
      FROM projects p JOIN businesses b ON b.id=p.business_id AND NOT b.archived LEFT JOIN users o ON o.id=p.owner_id
      WHERE p.company_id=$1 AND NOT p.archived ORDER BY (p.status IN ('concluido','cancelado')), p.due_date NULLS LAST, p.created_at DESC`, [u.company_id, u.timezone || 'America/Sao_Paulo']);
    res.json(rows);
  }));

  // tarefas de projeto na aba Tarefas: abertas + concluídas hoje (admin vê todas, ou de uma pessoa)
  app.get('/api/project-tasks/open', requireTab('tarefas'), wrap(async (req, res) => {
    const u = req.user;
    const who = isAdmin(u) ? int(req.query.user) : u.id;
    const p = [u.company_id, u.timezone || 'America/Sao_Paulo'];
    let w = '';
    if (who) { p.push(who); w += ` AND $${p.length} = ANY(t.assignee_ids)`; }
    if (int(req.query.business)) { p.push(int(req.query.business)); w += ` AND pr.business_id=$${p.length}`; }
    res.json(await many(`SELECT t.id, t.title, t.status, t.due_date, t.assignee_ids, t.done_at, t.project_id, pr.name AS project_name, pr.business_id, b.name AS business_name, b.color AS business_color, s.name AS stage_name
      FROM project_tasks t JOIN projects pr ON pr.id=t.project_id AND NOT pr.archived AND pr.status NOT IN ('concluido','cancelado')
      JOIN businesses b ON b.id=pr.business_id AND NOT b.archived LEFT JOIN project_stages s ON s.id=t.stage_id
      WHERE pr.company_id=$1 AND (t.status<>'done' OR (t.done_at AT TIME ZONE $2)::date = (now() AT TIME ZONE $2)::date) ${w}
      ORDER BY b.name, t.due_date NULLS LAST, t.id`, p));
  }));

  // cronograma (Gantt): projetos com etapas e tarefas datadas
  app.get('/api/projects-gantt', T, wrap(async (req, res) => {
    const u = req.user;
    const all = req.query.all === '1';
    const projects = await many(`SELECT p.id, p.name, p.business_id, p.status, p.start_date, p.due_date, p.created_at, p.owner_id, b.name AS business_name, b.color AS business_color,
        k.title AS kr_title, o.title AS objective_title, o.id AS objective_id
      FROM projects p JOIN businesses b ON b.id=p.business_id AND NOT b.archived LEFT JOIN okr_krs k ON k.id=p.kr_id LEFT JOIN okr_objectives o ON o.id=k.objective_id
      WHERE p.company_id=$1 AND NOT p.archived ${all ? '' : "AND p.status NOT IN ('concluido','cancelado')"} ORDER BY b.name, p.start_date NULLS LAST, p.id`, [u.company_id]);
    const ids = projects.map((p) => p.id);
    const [stages, tasks] = ids.length ? await Promise.all([
      many('SELECT id, project_id, name, position, due_date FROM project_stages WHERE project_id = ANY($1::int[]) ORDER BY position, id', [ids]),
      many("SELECT id, project_id, stage_id, title, to_char(due_date,'YYYY-MM-DD') AS due_date, to_char(start_date,'YYYY-MM-DD') AS start_date, to_char(original_due_date,'YYYY-MM-DD') AS original_due_date, postpone_count, status, assignee_ids, done_at, created_at FROM project_tasks WHERE project_id = ANY($1::int[]) ORDER BY due_date NULLS LAST, id", [ids]),
    ]) : [[], []];
    // tarefas normais com cliente (não as diárias de rotina): entram no cronograma como "tarefas avulsas"
    const vis = isAdmin(u) ? '' : 'AND (t.assignee_id=$2 OR $2 = ANY(t.member_ids))';
    const loose = await many(`SELECT t.id, t.title, t.business_id, b.name AS business_name, b.color AS business_color, t.status, t.kind,
        to_char(t.start_date,'YYYY-MM-DD') AS start_date, to_char(t.due_date,'YYYY-MM-DD') AS due_date, to_char(t.original_due_date,'YYYY-MM-DD') AS original_due_date,
        t.postpone_count, t.assignee_id, (array_prepend(t.assignee_id, t.member_ids)) AS assignee_ids, t.completed_at AS done_at, t.created_at, ok.title AS kr_title, oo.title AS objective_title, oo.id AS objective_id
      FROM tasks t JOIN businesses b ON b.id=t.business_id AND NOT b.archived LEFT JOIN okr_krs ok ON ok.id=t.kr_id LEFT JOIN okr_objectives oo ON oo.id=ok.objective_id
      WHERE t.company_id=$1 AND t.status<>'cancelled' AND t.kind<>'daily' ${vis}
        AND (${all ? 'TRUE' : "t.status<>'done' OR t.completed_at > now() - interval '14 days'"}) AND t.due_date > now()::date - 120
      ORDER BY t.due_date LIMIT 1500`, isAdmin(u) ? [u.company_id] : [u.company_id, u.id]);
    res.json({ projects: projects.map((p) => ({ ...p, stages: stages.filter((s) => s.project_id === p.id), tasks: tasks.filter((t) => t.project_id === p.id) })), loose });
  }));

  // minhas tarefas de projeto (todas as abertas atribuídas a mim)
  app.get('/api/projects/my-tasks', T, wrap(async (req, res) => {
    const u = req.user;
    const who = isAdmin(u) && int(req.query.user) ? int(req.query.user) : u.id;
    res.json(await many(`SELECT t.*, p.name AS project_name, p.business_id, b.name AS business_name, s.name AS stage_name
      FROM project_tasks t JOIN projects p ON p.id=t.project_id AND NOT p.archived AND p.status NOT IN ('concluido','cancelado')
      JOIN businesses b ON b.id=p.business_id LEFT JOIN project_stages s ON s.id=t.stage_id
      WHERE p.company_id=$1 AND $2 = ANY(t.assignee_ids) AND t.status<>'done' ORDER BY t.due_date NULLS LAST, t.id`, [u.company_id, who]));
  }));

  app.post('/api/projects', T, wrap(async (req, res) => {
    const u = req.user, b = req.body || {};
    const name = txt(b.name, 200); if (!name) throw new HttpError(400, 'Dê um nome ao projeto');
    const tpl = TEMPLATES[b.template] || TEMPLATES.branco;
    const r = await tx(async (db) => {
      if (!(await db.query('SELECT 1 FROM businesses WHERE id=$1 AND company_id=$2', [int(b.business_id), u.company_id])).rowCount) throw new HttpError(400, 'Escolha o cliente');
      const owner = int(b.owner_id) || u.id; await assertUser(db, u, owner);
      const p = (await db.query(`INSERT INTO projects (company_id, business_id, name, description, owner_id, status, start_date, due_date, template, created_by)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
        [u.company_id, int(b.business_id), name, txt(b.description, 4000), owner, STATUS.includes(b.status) ? b.status : 'andamento', day(b.start_date) || new Date().toISOString().slice(0, 10), day(b.due_date), b.template || 'branco', u.id])).rows[0];
      let pos = 0;
      for (const [si, [sname, tasks]] of tpl.stages.entries()) {
        const s = (await db.query('INSERT INTO project_stages (project_id, name, position) VALUES ($1,$2,$3) RETURNING id', [p.id, sname, si])).rows[0];
        for (const t of tasks) await db.query('INSERT INTO project_tasks (project_id, stage_id, title, position, created_by) VALUES ($1,$2,$3,$4,$5)', [p.id, s.id, t, pos++, u.id]);
      }
      return p;
    });
    done(u);
    res.json(r);
  }));

  app.get('/api/projects/:id', T, wrap(async (req, res) => {
    const u = req.user;
    const p = await one(`SELECT p.*, b.name AS business_name, b.color AS business_color FROM projects p JOIN businesses b ON b.id=p.business_id WHERE p.id=$1 AND p.company_id=$2`, [req.params.id, u.company_id]);
    if (!p) throw new HttpError(404, 'Projeto não encontrado');
    const [stages, tasks, ads] = await Promise.all([
      many('SELECT * FROM project_stages WHERE project_id=$1 ORDER BY position, id', [p.id]),
      many(`SELECT t.*, du.name AS done_by_name FROM project_tasks t LEFT JOIN users du ON du.id=t.done_by WHERE t.project_id=$1 ORDER BY t.position, t.id`, [p.id]),
      many(`SELECT pa.ad_id FROM project_ads pa JOIN ads a ON a.id=pa.ad_id AND NOT a.archived WHERE pa.project_id=$1`, [p.id]),
    ]);
    res.json({ ...p, stages, tasks, ad_ids: ads.map((a) => a.ad_id) });
  }));

  app.patch('/api/projects/:id', T, wrap(async (req, res) => {
    const u = req.user, b = req.body || {};
    await tx(async (db) => {
      const p = await load(db, u, req.params.id, { manage: true });
      const set = []; const v = [p.id];
      const put = (c, x) => { v.push(x); set.push(`${c}=$${v.length}`); };
      if ('name' in b) { const n = txt(b.name, 200); if (!n) throw new HttpError(400, 'Dê um nome ao projeto'); put('name', n); }
      if ('description' in b) put('description', txt(b.description, 4000));
      if ('status' in b) { if (!STATUS.includes(b.status)) throw new HttpError(400, 'Status inválido'); put('status', b.status); }
      if ('owner_id' in b) { const o = int(b.owner_id); await assertUser(db, u, o); put('owner_id', o); }
      if ('start_date' in b) put('start_date', day(b.start_date));
      if ('due_date' in b) put('due_date', day(b.due_date));
      if ('archived' in b) put('archived', !!b.archived);
      if ('kr_id' in b) {
        const k = int(b.kr_id);
        if (k && !(await db.query('SELECT 1 FROM okr_krs k JOIN okr_objectives o ON o.id=k.objective_id WHERE k.id=$1 AND o.company_id=$2', [k, u.company_id])).rowCount) throw new HttpError(400, 'Resultado-chave inválido');
        put('kr_id', k);
      }
      if (set.length) await db.query(`UPDATE projects SET ${set.join(', ')}, updated_at=now() WHERE id=$1`, v);
    });
    done(u);
    res.json({ ok: true });
  }));

  // etapas
  app.post('/api/projects/:id/stages', T, wrap(async (req, res) => {
    const u = req.user;
    const r = await tx(async (db) => {
      const p = await load(db, u, req.params.id);
      const name = txt(req.body?.name, 120); if (!name) throw new HttpError(400, 'Dê um nome à etapa');
      const pos = (await db.query('SELECT COALESCE(max(position),-1)+1 AS p FROM project_stages WHERE project_id=$1', [p.id])).rows[0].p;
      await touch(db, p.id);
      return (await db.query('INSERT INTO project_stages (project_id, name, position, due_date) VALUES ($1,$2,$3,$4) RETURNING *', [p.id, name, pos, day(req.body?.due_date)])).rows[0];
    });
    done(u); res.json(r);
  }));
  app.patch('/api/project-stages/:id', T, wrap(async (req, res) => {
    const u = req.user, b = req.body || {};
    await tx(async (db) => {
      const s = (await db.query('SELECT * FROM project_stages WHERE id=$1', [req.params.id])).rows[0];
      if (!s) throw new HttpError(404, 'Etapa não encontrada');
      await load(db, u, s.project_id);
      if ('move' in b) { // sobe/desce a etapa
        const list = (await db.query('SELECT id FROM project_stages WHERE project_id=$1 ORDER BY position, id', [s.project_id])).rows.map((x) => x.id);
        const i = list.indexOf(s.id); const j = i + (b.move < 0 ? -1 : 1);
        if (j >= 0 && j < list.length) { [list[i], list[j]] = [list[j], list[i]]; for (const [k, id] of list.entries()) await db.query('UPDATE project_stages SET position=$2 WHERE id=$1', [id, k]); }
      }
      if ('name' in b) { const n = txt(b.name, 120); if (n) await db.query('UPDATE project_stages SET name=$2 WHERE id=$1', [s.id, n]); }
      if ('due_date' in b) await db.query('UPDATE project_stages SET due_date=$2 WHERE id=$1', [s.id, day(b.due_date)]);
      await touch(db, s.project_id);
    });
    done(u); res.json({ ok: true });
  }));
  app.delete('/api/project-stages/:id', T, wrap(async (req, res) => {
    const u = req.user;
    await tx(async (db) => {
      const s = (await db.query('SELECT * FROM project_stages WHERE id=$1', [req.params.id])).rows[0];
      if (!s) throw new HttpError(404, 'Etapa não encontrada');
      await load(db, u, s.project_id, { manage: true });
      // as tarefas da etapa não se perdem: vão para a etapa anterior (ou ficam sem etapa)
      const prev = (await db.query('SELECT id FROM project_stages WHERE project_id=$1 AND id<>$2 ORDER BY position, id LIMIT 1', [s.project_id, s.id])).rows[0];
      await db.query('UPDATE project_tasks SET stage_id=$2 WHERE stage_id=$1', [s.id, prev?.id || null]);
      await db.query('DELETE FROM project_stages WHERE id=$1', [s.id]);
      await touch(db, s.project_id);
    });
    done(u); res.json({ ok: true });
  }));

  // tarefas
  app.post('/api/projects/:id/tasks', T, wrap(async (req, res) => {
    const u = req.user, b = req.body || {};
    const r = await tx(async (db) => {
      const p = await load(db, u, req.params.id);
      const title = txt(b.title, 300); if (!title) throw new HttpError(400, 'Escreva a tarefa');
      const ids = await cleanIds(db, u, b.assignee_ids ?? (b.assignee_id ? [b.assignee_id] : []));
      const st = int(b.stage_id);
      if (st && !(await db.query('SELECT 1 FROM project_stages WHERE id=$1 AND project_id=$2', [st, p.id])).rowCount) throw new HttpError(400, 'Etapa inválida');
      const pos = (await db.query('SELECT COALESCE(max(position),-1)+1 AS p FROM project_tasks WHERE project_id=$1', [p.id])).rows[0].p;
      await touch(db, p.id);
      const row = (await db.query(`INSERT INTO project_tasks (project_id, stage_id, title, notes, assignee_id, assignee_ids, due_date, position, created_by, start_date) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
        [p.id, st, title, txt(b.notes, 4000), ids[0] || null, ids, day(b.due_date), pos, u.id, day(b.start_date)])).rows[0];
      await notify(db, u, ids, 'assigned', `Nova tarefa para você: ${title}`, `${p.name}${row.due_date ? ` · prazo ${fmtD(row.due_date)}` : ''} · por ${u.name}`, `/projetos/${p.id}`);
      return row;
    });
    done(u); res.json(r);
  }));
  app.patch('/api/project-tasks/:id', T, wrap(async (req, res) => {
    const u = req.user, b = req.body || {};
    const r = await tx(async (db) => {
      const t = (await db.query('SELECT * FROM project_tasks WHERE id=$1', [req.params.id])).rows[0];
      if (!t) throw new HttpError(404, 'Tarefa não encontrada');
      await load(db, u, t.project_id);
      const set = []; const v = [t.id];
      const put = (c, x) => { v.push(x); set.push(`${c}=$${v.length}`); };
      if ('title' in b) { const n = txt(b.title, 300); if (!n) throw new HttpError(400, 'Escreva a tarefa'); put('title', n); }
      if ('notes' in b) put('notes', txt(b.notes, 4000));
      if ('assignee_ids' in b) {
        const ids = await cleanIds(db, u, b.assignee_ids); put('assignee_ids', ids); put('assignee_id', ids[0] || null);
        const added = ids.filter((x) => !(t.assignee_ids || []).includes(x));
        const p = (await db.query('SELECT name FROM projects WHERE id=$1', [t.project_id])).rows[0];
        await notify(db, u, added, 'assigned', `Você foi incluído na tarefa: ${t.title}`, `${p.name}${t.due_date ? ` · prazo ${fmtD(t.due_date)}` : ''} · por ${u.name}`, `/projetos/${t.project_id}`);
      }
      else if ('assignee_id' in b) { const ids = await cleanIds(db, u, b.assignee_id ? [b.assignee_id] : []); put('assignee_ids', ids); put('assignee_id', ids[0] || null); }
      if ('due_date' in b) put('due_date', day(b.due_date));
      if ('start_date' in b) put('start_date', day(b.start_date));
      if ('stage_id' in b) put('stage_id', int(b.stage_id));
      if ('status' in b) {
        if (!['todo', 'doing', 'done'].includes(b.status)) throw new HttpError(400, 'Status inválido');
        put('status', b.status);
        if (b.status === 'done' && t.status !== 'done') { put('done_by', u.id); set.push('done_at=now()'); }
        if (b.status !== 'done') { set.push('done_by=NULL', 'done_at=NULL'); }
      }
      if (set.length) await db.query(`UPDATE project_tasks SET ${set.join(', ')} WHERE id=$1`, v);
      await touch(db, t.project_id);
      return (await db.query('SELECT * FROM project_tasks WHERE id=$1', [t.id])).rows[0];
    });
    done(u); res.json(r);
  }));
  app.delete('/api/project-tasks/:id', T, wrap(async (req, res) => {
    const u = req.user;
    await tx(async (db) => {
      const t = (await db.query('SELECT * FROM project_tasks WHERE id=$1', [req.params.id])).rows[0];
      if (!t) throw new HttpError(404, 'Tarefa não encontrada');
      await load(db, u, t.project_id);
      await db.query('DELETE FROM project_tasks WHERE id=$1', [t.id]);
      await touch(db, t.project_id);
    });
    done(u); res.json({ ok: true });
  }));

  // cobrar: notifica no sistema os responsáveis de uma tarefa
  app.post('/api/project-tasks/:id/nudge', T, wrap(async (req, res) => {
    const u = req.user;
    const n = await tx(async (db) => {
      const t = (await db.query('SELECT t.*, p.name AS project_name FROM project_tasks t JOIN projects p ON p.id=t.project_id WHERE t.id=$1 AND p.company_id=$2', [req.params.id, u.company_id])).rows[0];
      if (!t) throw new HttpError(404, 'Tarefa não encontrada');
      if (!(t.assignee_ids || []).length) throw new HttpError(400, 'A tarefa não tem responsável para cobrar');
      const msg = txt(req.body?.message, 500);
      await notify(db, u, t.assignee_ids, 'nudge', `🔔 ${u.name.split(' ')[0]} está cobrando: ${t.title}`,
        `${t.project_name}${t.due_date ? ` · prazo ${fmtD(t.due_date)}` : ''}${msg ? ` — ${msg}` : ''}`, `/projetos/${t.project_id}`);
      return t.assignee_ids.filter((x) => x !== u.id).length;
    });
    broadcast(u.company_id, { type: 'alerts' });
    res.json({ notified: n });
  }));
  // cobra de uma vez todos com tarefa atrasada ou vencendo hoje no projeto
  app.post('/api/projects/:id/nudge', T, wrap(async (req, res) => {
    const u = req.user;
    const n = await tx(async (db) => {
      const p = await load(db, u, req.params.id);
      const tz = u.timezone || 'America/Sao_Paulo';
      const ts = (await db.query(`SELECT * FROM project_tasks WHERE project_id=$1 AND status<>'done' AND due_date <= (now() AT TIME ZONE $2)::date AND array_length(assignee_ids,1) > 0`, [p.id, tz])).rows;
      const byUser = new Map();
      for (const t of ts) for (const id of t.assignee_ids) { const l = byUser.get(id) || []; l.push(t); byUser.set(id, l); }
      for (const [id, l] of byUser) await notify(db, u, [id], 'nudge', `🔔 ${u.name.split(' ')[0]} está cobrando ${l.length} tarefa(s) de ${p.name}`, l.map((t) => `${t.title}${t.due_date ? ` (${fmtD(t.due_date)})` : ''}`).join(' · '), `/projetos/${p.id}`);
      return [...byUser.keys()].filter((x) => x !== u.id).length;
    });
    broadcast(u.company_id, { type: 'alerts' });
    res.json({ notified: n });
  }));
  // tarefas abertas com prazo até daqui N dias (para a mensagem de cobrança do WhatsApp)
  app.get('/api/project-due-tasks', T, wrap(async (req, res) => {
    const u = req.user;
    const days = Math.min(30, Math.max(0, parseInt(req.query.days, 10) || 0));
    const p = [u.company_id, u.timezone || 'America/Sao_Paulo', days];
    let w = '';
    if (int(req.query.project)) { p.push(int(req.query.project)); w += ` AND p.id=$${p.length}`; }
    if (int(req.query.business)) { p.push(int(req.query.business)); w += ` AND p.business_id=$${p.length}`; }
    res.json(await many(`SELECT t.id, t.title, t.due_date, t.status, t.assignee_ids, p.id AS project_id, p.business_id, p.name AS project_name, b.name AS business_name
      FROM project_tasks t JOIN projects p ON p.id=t.project_id AND NOT p.archived AND p.status NOT IN ('concluido','cancelado') JOIN businesses b ON b.id=p.business_id
      WHERE p.company_id=$1 AND t.status<>'done' AND t.due_date IS NOT NULL AND t.due_date <= (now() AT TIME ZONE $2)::date + $3::int ${w}
      ORDER BY t.due_date, p.name, t.id`, p));
  }));

  // anúncios ligados ao projeto (por seleção ou por lista de SKUs)
  app.post('/api/projects/:id/ads', T, wrap(async (req, res) => {
    const u = req.user, b = req.body || {};
    const n = await tx(async (db) => {
      const p = await load(db, u, req.params.id);
      let ids = (Array.isArray(b.ad_ids) ? b.ad_ids : []).map(int).filter(Boolean);
      const skus = (Array.isArray(b.skus) ? b.skus : String(b.skus || '').split(/[\n,;\t]+/)).map((s) => String(s).trim().toLowerCase()).filter(Boolean);
      if (skus.length) ids = ids.concat((await db.query('SELECT id FROM ads WHERE business_id=$1 AND NOT archived AND lower(sku) = ANY($2::text[])', [p.business_id, skus])).rows.map((x) => x.id));
      const r = await db.query(`INSERT INTO project_ads (project_id, ad_id, added_by) SELECT $1, a.id, $3 FROM ads a WHERE a.id = ANY($2::int[]) AND a.business_id=$4
        ON CONFLICT DO NOTHING`, [p.id, [...new Set(ids)], u.id, p.business_id]);
      await touch(db, p.id);
      return r.rowCount;
    });
    done(u); res.json({ added: n });
  }));
  app.delete('/api/projects/:id/ads/:adId', T, wrap(async (req, res) => {
    const u = req.user;
    await tx(async (db) => { const p = await load(db, u, req.params.id); await db.query('DELETE FROM project_ads WHERE project_id=$1 AND ad_id=$2', [p.id, req.params.adId]); await touch(db, p.id); });
    done(u); res.json({ ok: true });
  }));
}
