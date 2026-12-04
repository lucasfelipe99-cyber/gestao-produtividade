// OKRs: objetivos (por período, opcionalmente por cliente) com resultados-chave ligados às tarefas e projetos
import { one, many, q, tx, broadcast } from './db.js';

class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const txt = (v, n = 2000) => { const t = String(v ?? '').trim(); return t ? t.slice(0, n) : null; };
const int = (v) => { const n = parseInt(v, 10); return Number.isFinite(n) && n > 0 ? n : null; };
const num = (v, d = 0) => { const n = Number(String(v ?? '').replace(',', '.')); return Number.isFinite(n) ? n : d; };
const KINDS = ['number', 'percent', 'money', 'tasks'];
const PERIOD = /^\d{4}-(Q[1-4]|S[12]|A)$/; // trimestre, semestre ou ano

export function periodRange(p) {
  const [y, k] = p.split('-'); const Y = Number(y);
  if (k === 'A') return [`${Y}-01-01`, `${Y}-12-31`];
  if (k[0] === 'S') return k === 'S1' ? [`${Y}-01-01`, `${Y}-06-30`] : [`${Y}-07-01`, `${Y}-12-31`];
  const qn = Number(k[1]); const m0 = (qn - 1) * 3 + 1; const m1 = m0 + 2;
  const last = new Date(Date.UTC(Y, m1, 0)).getUTCDate();
  return [`${Y}-${String(m0).padStart(2, '0')}-01`, `${Y}-${String(m1).padStart(2, '0')}-${last}`];
}

export function registerOkrs(app, { requireTab }) {
  const T = requireTab('okrs');
  const isAdmin = (u) => u.role === 'admin';
  const loadObj = async (db, u, id) => {
    const o = (await db.query('SELECT * FROM okr_objectives WHERE id=$1 AND company_id=$2', [id, u.company_id])).rows[0];
    if (!o) throw new HttpError(404, 'Objetivo não encontrado');
    return o;
  };
  const loadKr = async (db, u, id) => {
    const k = (await db.query('SELECT k.*, o.company_id, o.owner_id AS obj_owner FROM okr_krs k JOIN okr_objectives o ON o.id=k.objective_id WHERE k.id=$1 AND o.company_id=$2', [id, u.company_id])).rows[0];
    if (!k) throw new HttpError(404, 'Resultado-chave não encontrado');
    return k;
  };
  const assertUser = async (db, u, id) => { if (id && !(await db.query('SELECT 1 FROM users WHERE id=$1 AND company_id=$2', [id, u.company_id])).rowCount) throw new HttpError(400, 'Colaborador inválido'); };
  const done = (u) => broadcast(u.company_id, { type: 'okrs' });
  const krFields = (b) => ({
    title: txt(b.title, 300), kind: KINDS.includes(b.kind) ? b.kind : 'number',
    start_value: num(b.start_value, 0), target_value: num(b.target_value, 100), current_value: num(b.current_value, num(b.start_value, 0)), unit: txt(b.unit, 20), owner_id: int(b.owner_id),
  });

  // lista de objetivos com progresso (KRs numéricos pelo valor atual; KRs "por tarefas" pelas tarefas ligadas)
  app.get('/api/okrs', T, wrap(async (req, res) => {
    const u = req.user;
    const periods = (await many('SELECT DISTINCT period FROM okr_objectives WHERE company_id=$1 AND NOT archived ORDER BY period DESC', [u.company_id])).map((r) => r.period);
    const period = PERIOD.test(req.query.period || '') ? req.query.period : null;
    const p = [u.company_id]; let w = '';
    if (period) { p.push(period); w += ` AND o.period=$${p.length}`; }
    if (int(req.query.business)) { p.push(int(req.query.business)); w += ` AND o.business_id=$${p.length}`; }
    if (u.role === 'client') w += ' AND o.business_id IS NOT NULL'; // cliente não vê os objetivos gerais da agência
    const objs = await many(`SELECT o.*, b.name AS business_name, b.color AS business_color, ow.name AS owner_name FROM okr_objectives o
      LEFT JOIN businesses b ON b.id=o.business_id LEFT JOIN users ow ON ow.id=o.owner_id
      WHERE o.company_id=$1 AND NOT o.archived ${w} ORDER BY o.period DESC, b.name NULLS FIRST, o.id`, p);
    const ids = objs.map((o) => o.id);
    const krs = ids.length ? await many(`SELECT k.*, kw.name AS owner_name,
        (SELECT count(*)::int FROM tasks t WHERE t.kr_id=k.id AND t.status<>'cancelled') +
        (SELECT count(*)::int FROM project_tasks pt JOIN projects pr ON pr.id=pt.project_id AND NOT pr.archived WHERE COALESCE(pt.kr_id, pr.kr_id)=k.id) AS tasks_total,
        (SELECT count(*)::int FROM tasks t WHERE t.kr_id=k.id AND t.status='done') +
        (SELECT count(*)::int FROM project_tasks pt JOIN projects pr ON pr.id=pt.project_id AND NOT pr.archived WHERE COALESCE(pt.kr_id, pr.kr_id)=k.id AND pt.status='done') AS tasks_done,
        (SELECT count(*)::int FROM projects pr WHERE pr.kr_id=k.id AND NOT pr.archived) AS projects
      FROM okr_krs k LEFT JOIN users kw ON kw.id=k.owner_id WHERE k.objective_id = ANY($1::int[]) ORDER BY k.position, k.id`, [ids]) : [];
    const prog = (k) => {
      if (k.kind === 'tasks') return k.tasks_total ? k.tasks_done / k.tasks_total : 0;
      const s = Number(k.start_value), t = Number(k.target_value), c = Number(k.current_value);
      if (t === s) return c >= t ? 1 : 0;
      return Math.max(0, Math.min(1, (c - s) / (t - s)));
    };
    const today = new Date().toISOString().slice(0, 10);
    const out = objs.map((o) => {
      const ks = krs.filter((k) => k.objective_id === o.id).map((k) => ({ ...k, progress: Math.round(prog(k) * 100) }));
      const [a, z] = periodRange(o.period);
      const elapsed = today <= a ? 0 : today >= z ? 1 : (Date.parse(today) - Date.parse(a)) / (Date.parse(z) - Date.parse(a));
      return { ...o, krs: ks, progress: ks.length ? Math.round(ks.reduce((x, k) => x + k.progress, 0) / ks.length) : 0, expected: Math.round(elapsed * 100), range: [a, z] };
    });
    res.json({ periods, objectives: out });
  }));

  // opções para ligar tarefas/projetos (objetivos ativos e seus KRs)
  app.get('/api/okr-options', wrap(async (req, res) => {
    const u = req.user;
    res.json(await many(`SELECT k.id, k.title, k.kind, o.id AS objective_id, o.title AS objective_title, o.period, o.business_id
      FROM okr_krs k JOIN okr_objectives o ON o.id=k.objective_id WHERE o.company_id=$1 AND NOT o.archived ${u.role === 'client' ? 'AND o.business_id IS NOT NULL' : ''} ORDER BY o.period DESC, o.title, k.position, k.id`, [u.company_id]));
  }));

  app.post('/api/okrs', T, wrap(async (req, res) => {
    const u = req.user, b = req.body || {};
    const title = txt(b.title, 300); if (!title) throw new HttpError(400, 'Escreva o objetivo');
    if (!PERIOD.test(b.period || '')) throw new HttpError(400, 'Período inválido');
    const r = await tx(async (db) => {
      const biz = int(b.business_id);
      if (biz && !(await db.query('SELECT 1 FROM businesses WHERE id=$1 AND company_id=$2', [biz, u.company_id])).rowCount) throw new HttpError(400, 'Cliente inválido');
      const owner = int(b.owner_id) || u.id; await assertUser(db, u, owner);
      const o = (await db.query(`INSERT INTO okr_objectives (company_id, business_id, title, description, period, owner_id, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
        [u.company_id, biz, title, txt(b.description, 4000), b.period, owner, u.id])).rows[0];
      let pos = 0;
      for (const k of Array.isArray(b.krs) ? b.krs : []) {
        const f = krFields(k); if (!f.title) continue;
        await db.query(`INSERT INTO okr_krs (objective_id, title, kind, start_value, target_value, current_value, unit, owner_id, position, updated_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
          [o.id, f.title, f.kind, f.start_value, f.target_value, f.current_value, f.unit, f.owner_id, pos++, u.id]);
      }
      return o;
    });
    done(u); res.json(r);
  }));
  app.patch('/api/okrs/:id', T, wrap(async (req, res) => {
    const u = req.user, b = req.body || {};
    await tx(async (db) => {
      const o = await loadObj(db, u, req.params.id);
      if (!isAdmin(u) && o.owner_id !== u.id && o.created_by !== u.id) throw new HttpError(403, 'Só o dono do objetivo (ou um administrador) pode alterar');
      const set = []; const v = [o.id];
      const put = (c, x) => { v.push(x); set.push(`${c}=$${v.length}`); };
      if ('title' in b) { const t = txt(b.title, 300); if (!t) throw new HttpError(400, 'Escreva o objetivo'); put('title', t); }
      if ('description' in b) put('description', txt(b.description, 4000));
      if ('period' in b) { if (!PERIOD.test(b.period || '')) throw new HttpError(400, 'Período inválido'); put('period', b.period); }
      if ('business_id' in b) put('business_id', int(b.business_id));
      if ('owner_id' in b) { await assertUser(db, u, int(b.owner_id)); put('owner_id', int(b.owner_id)); }
      if ('archived' in b) put('archived', !!b.archived);
      if (set.length) await db.query(`UPDATE okr_objectives SET ${set.join(', ')} WHERE id=$1`, v);
    });
    done(u); res.json({ ok: true });
  }));
  app.post('/api/okrs/:id/krs', T, wrap(async (req, res) => {
    const u = req.user;
    const r = await tx(async (db) => {
      const o = await loadObj(db, u, req.params.id);
      const f = krFields(req.body || {}); if (!f.title) throw new HttpError(400, 'Escreva o resultado-chave');
      const pos = (await db.query('SELECT COALESCE(max(position),-1)+1 AS p FROM okr_krs WHERE objective_id=$1', [o.id])).rows[0].p;
      return (await db.query(`INSERT INTO okr_krs (objective_id, title, kind, start_value, target_value, current_value, unit, owner_id, position, updated_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
        [o.id, f.title, f.kind, f.start_value, f.target_value, f.current_value, f.unit, f.owner_id, pos, u.id])).rows[0];
    });
    done(u); res.json(r);
  }));
  app.patch('/api/okr-krs/:id', T, wrap(async (req, res) => {
    const u = req.user, b = req.body || {};
    await tx(async (db) => {
      const k = await loadKr(db, u, req.params.id);
      const set = []; const v = [k.id];
      const put = (c, x) => { v.push(x); set.push(`${c}=$${v.length}`); };
      if ('title' in b) { const t = txt(b.title, 300); if (t) put('title', t); }
      if ('kind' in b && KINDS.includes(b.kind)) put('kind', b.kind);
      for (const c of ['start_value', 'target_value', 'current_value']) if (c in b) put(c, num(b[c], 0));
      if ('unit' in b) put('unit', txt(b.unit, 20));
      if ('owner_id' in b) { await assertUser(db, u, int(b.owner_id)); put('owner_id', int(b.owner_id)); }
      if (set.length) await db.query(`UPDATE okr_krs SET ${set.join(', ')}, updated_at=now(), updated_by=$${v.length + 1} WHERE id=$1`, [...v, u.id]);
    });
    done(u); res.json({ ok: true });
  }));
  app.delete('/api/okr-krs/:id', T, wrap(async (req, res) => {
    const u = req.user;
    await tx(async (db) => { const k = await loadKr(db, u, req.params.id); await db.query('DELETE FROM okr_krs WHERE id=$1', [k.id]); });
    done(u); res.json({ ok: true });
  }));
  // tarefas e projetos ligados a um resultado-chave
  app.get('/api/okr-krs/:id/items', T, wrap(async (req, res) => {
    const u = req.user;
    const k = await loadKr({ query: q }, u, req.params.id);
    const [tasks, ptasks, projects] = await Promise.all([
      many(`SELECT t.id, t.title, t.status, t.due_date, t.kind, us.name AS assignee_name FROM tasks t LEFT JOIN users us ON us.id=t.assignee_id
        WHERE t.kr_id=$1 AND t.status<>'cancelled' ORDER BY t.status='done', t.due_date NULLS LAST LIMIT 300`, [k.id]),
      many(`SELECT pt.id, pt.title, pt.status, pt.due_date, pt.project_id, pr.name AS project_name FROM project_tasks pt JOIN projects pr ON pr.id=pt.project_id AND NOT pr.archived
        WHERE COALESCE(pt.kr_id, pr.kr_id)=$1 ORDER BY pt.status='done', pt.due_date NULLS LAST LIMIT 300`, [k.id]),
      many('SELECT id, name, status FROM projects WHERE kr_id=$1 AND NOT archived', [k.id]),
    ]);
    res.json({ tasks, ptasks, projects });
  }));
}
