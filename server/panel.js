// Painel do gestor: visão geral por pessoa e por cliente (rotina diária, tarefas, projetos e anúncios)
import { pool } from './db.js';
import { todayIn, addDays } from './dates.js';
import { itemsFor } from './routines.js';

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

export function registerPanel(app) {
  // indicadores de vendas por cliente (e por canal) no mês, com o mês anterior para comparar
  app.get('/api/client-kpis', wrap(async (req, res) => {
    const u = req.user;
    // administrador vê todos os clientes; colaborador vê os clientes em que é responsável (anúncio ou estratégico) em algum canal
    const own = u.role === 'admin' ? null : u.role === 'client' ? u.scope : (await pool.query('SELECT DISTINCT business_id FROM client_channel_owners WHERE company_id=$1 AND (user_id=$2 OR ad_user_id=$2)', [u.company_id, u.id])).rows.map((r) => r.business_id);
    const months = (await pool.query(`SELECT DISTINCT to_char(day,'YYYY-MM') AS m FROM sales_daily WHERE company_id=$1 ORDER BY 1 DESC`, [u.company_id])).rows.map((r) => r.m);
    const month = /^\d{4}-\d{2}$/.test(req.query.month || '') ? req.query.month : months[0] || null;
    if (!month) return res.json({ month: null, months, rows: [] });
    // compara com o mesmo pedaço do mês anterior (ex.: 1 a 15 contra 1 a 15) quando o mês ainda está em andamento
    const refDay = (await pool.query(`SELECT max(day)::text AS d FROM sales_daily WHERE company_id=$1 AND day >= $2::date AND day < ($2::date + interval '1 month')`, [u.company_id, `${month}-01`])).rows[0].d;
    const upto = refDay ? Number(refDay.slice(8)) : 31;
    const rows = (await pool.query(`
      SELECT business_id, channel_id, CASE WHEN day >= $2::date THEN 'cur' ELSE 'prev' END AS per, max(day)::text AS ref,
        sum(qty)::float AS qty, sum(gross)::float AS gross, sum(cancel)::float AS cancel,
        sum(gross+cancel+tax+commission+freight+ads_cost+rebate+affiliate_fee+cogs)::float AS margem,
        sum(ads_rev)::float AS ads_rev, sum(ads_cost)::float AS ads_cost, sum(visits)::float AS visits,
        sum(qty) FILTER (WHERE visits > 0)::float AS qty_v
      FROM sales_daily
      WHERE company_id=$1 AND day >= ($2::date - interval '1 month') AND day < ($2::date + interval '1 month')
        AND (day >= $2::date OR extract(day FROM day) <= $3)
      GROUP BY 1,2,3`, [u.company_id, `${month}-01`, upto])).rows;
    const okB = (b) => (!own || own.includes(b)) && (!u.scope || u.scope.includes(b));
    res.json({ month, months, ref: refDay, upto, rows: own || u.scope ? rows.filter((r) => okB(r.business_id)) : rows, all: !own });
  }));

  app.get('/api/manager-panel', wrap(async (req, res) => {
    const u = req.user;
    const all = u.role === 'admin'; // gestor vê tudo; colaborador vê só o que é dele
    const me = u.id;
    const today = todayIn(u.timezone);
    const days = Array.from({ length: 7 }, (_, i) => addDays(today, -6 + i));
    const tz = u.timezone || 'America/Sao_Paulo';
    const Q = async (sql, p) => (await pool.query(sql, p)).rows;

    const users = await Q(`SELECT id, name, role FROM users WHERE company_id=$1 AND active AND role<>'client' ${all ? '' : 'AND id=$2'} ORDER BY name`, all ? [u.company_id] : [u.company_id, me]);
    const clients = (await Q('SELECT id, name, color FROM businesses WHERE company_id=$1 AND NOT archived ORDER BY name', [u.company_id])).filter((c) => !u.scope || u.scope.includes(c.id));

    // ---- rotina diária: últimos 7 dias, por pessoa e por cliente ----
    const checks = await Q(`SELECT routine_id, business_id, COALESCE(channel_id,0) AS c, day::text AS day, user_id FROM routine_checks WHERE company_id=$1 AND day BETWEEN $2 AND $3`, [u.company_id, days[0], today]);
    const ck = new Map(checks.map((k) => [`${k.day}|${k.routine_id}:${k.business_id}:${k.c}`, k]));
    const rotUser = {}; const rotBiz = {}; const rotDays = [];
    const missed = []; // pendências de ontem (não feitas)
    for (const d of days) {
      const { items, routines } = await itemsFor(pool, u, d);
      const title = new Map(routines.map((r) => [r.id, r.title]));
      const anyone = new Set(routines.filter((r) => r.who === 'qualquer').map((r) => r.id));
      let tot = 0, done = 0;
      for (const it of items) {
        const k = ck.get(`${d}|${it.routine_id}:${it.business_id}:${it.channel_id || 0}`);
        if (!all && !it.resp.includes(me) && !(anyone.has(it.routine_id) && (!k || k.user_id === me))) continue;
        tot++; if (k) done++;
        const owners = it.resp.length ? it.resp : all ? [] : [me];
        for (const id of owners) {
          if (!all && id !== me) continue;
          const x = (rotUser[id] = rotUser[id] || { today: [0, 0], week: [0, 0] });
          x.week[0]++; if (k) x.week[1]++;
          if (d === today) { x.today[0]++; if (k) x.today[1]++; }
        }
        if (!owners.length && k && (all || k.user_id === me)) { // rotina de "qualquer pessoa": conta para quem fez
          const x = (rotUser[k.user_id] = rotUser[k.user_id] || { today: [0, 0], week: [0, 0] });
          x.week[0]++; x.week[1]++; if (d === today) { x.today[0]++; x.today[1]++; }
        }
        if (u.scope && !u.scope.includes(it.business_id)) continue;
        if (d === today) { const y = (rotBiz[it.business_id] = rotBiz[it.business_id] || [0, 0]); y[0]++; if (k) y[1]++; }
        if (d === addDays(today, -1) && !k && (all || it.resp.includes(me) || !it.resp.length)) missed.push({ routine: title.get(it.routine_id), business_id: it.business_id, channel_id: it.channel_id, resp: it.resp });
      }
      rotDays.push({ day: d, total: tot, done });
    }

    // ---- tarefas (responsável principal + pessoas marcadas) ----
    const tasks = await Q(`
      SELECT x.uid, t.business_id,
        count(*) FILTER (WHERE t.due_date=$2 AND t.status<>'cancelled')::int AS hoje,
        count(*) FILTER (WHERE t.due_date=$2 AND t.status='done')::int AS hoje_feitas,
        count(*) FILTER (WHERE t.status NOT IN ('done','cancelled') AND t.due_date < $2)::int AS atrasadas,
        count(*) FILTER (WHERE t.status NOT IN ('done','cancelled') AND (t.due_date <= $2 OR t.kind='oneoff'))::int AS abertas,
        count(*) FILTER (WHERE t.status='done' AND (t.completed_at AT TIME ZONE $3)::date > $2::date - 7)::int AS feitas7
      FROM tasks t CROSS JOIN LATERAL unnest(array_prepend(t.assignee_id, t.member_ids)) AS x(uid)
      WHERE t.company_id=$1 AND x.uid IS NOT NULL ${all ? '' : `AND x.uid=${Number(me)}`} AND (t.due_date >= $2::date - 60 OR t.status NOT IN ('done','cancelled'))
      GROUP BY 1,2`, [u.company_id, today, tz]);
    const lateTasks = await Q(`
      SELECT t.id, t.title, t.due_date::text AS due_date, t.assignee_id, us.name AS assignee_name, t.business_id, b.name AS business_name
        FROM tasks t LEFT JOIN users us ON us.id=t.assignee_id LEFT JOIN businesses b ON b.id=t.business_id
       WHERE t.company_id=$1 AND t.status NOT IN ('done','cancelled') AND t.due_date < $2 ${all ? '' : `AND (t.assignee_id=${Number(me)} OR ${Number(me)} = ANY(t.member_ids))`}
       ORDER BY t.due_date LIMIT 60`, [u.company_id, today]);

    // ---- projetos ----
    const ptasks = await Q(`
      SELECT x.uid, pr.business_id,
        count(*) FILTER (WHERE t.status<>'done')::int AS abertas,
        count(*) FILTER (WHERE t.status<>'done' AND t.due_date < $2)::int AS atrasadas
      FROM project_tasks t JOIN projects pr ON pr.id=t.project_id AND NOT pr.archived AND pr.status NOT IN ('concluido','cancelado')
      CROSS JOIN LATERAL unnest(CASE WHEN cardinality(t.assignee_ids) > 0 THEN t.assignee_ids ELSE ARRAY[NULL::int] END) AS x(uid)
      WHERE pr.company_id=$1 ${all ? '' : `AND ${Number(me)} = ANY(t.assignee_ids)`} GROUP BY 1,2`, [u.company_id, today]);
    const projects = await Q(`
      SELECT pr.id, pr.name, pr.business_id, pr.status, pr.due_date::text AS due_date, pr.owner_id,
        count(t.*)::int AS total, count(t.*) FILTER (WHERE t.status='done')::int AS feitas,
        count(t.*) FILTER (WHERE t.status<>'done' AND t.due_date < $2)::int AS atrasadas
      FROM projects pr LEFT JOIN project_tasks t ON t.project_id=pr.id
      WHERE pr.company_id=$1 AND NOT pr.archived AND pr.status NOT IN ('concluido','cancelado')
        ${all ? '' : `AND (pr.owner_id=${Number(me)} OR EXISTS (SELECT 1 FROM project_tasks x WHERE x.project_id=pr.id AND ${Number(me)} = ANY(x.assignee_ids)))`}
      GROUP BY pr.id ORDER BY pr.due_date NULLS LAST, pr.id`, [u.company_id, today]);
    const lateProj = await Q(`
      SELECT t.id, t.title, t.due_date::text AS due_date, t.assignee_ids, pr.id AS project_id, pr.name AS project_name, pr.business_id
        FROM project_tasks t JOIN projects pr ON pr.id=t.project_id AND NOT pr.archived AND pr.status NOT IN ('concluido','cancelado')
       WHERE pr.company_id=$1 AND t.status<>'done' AND t.due_date < $2 ${all ? '' : `AND ${Number(me)} = ANY(t.assignee_ids)`} ORDER BY t.due_date LIMIT 60`, [u.company_id, today]);

    // ---- volume de anúncios (marcações do checklist, IDs/links colocados e anúncios criados) ----
    const vol = await Q(`
      SELECT uid, count(*) FILTER (WHERE d=$2::date)::int AS hoje, count(*)::int AS semana FROM (
        SELECT (c.value->>'by')::int AS uid, ((c.value->>'at')::timestamptz AT TIME ZONE $3)::date AS d
          FROM ads a CROSS JOIN LATERAL jsonb_each(a.checks) c
         WHERE a.company_id=$1 AND c.value->>'s'='ok' AND c.value->>'at' IS NOT NULL AND (c.value->>'at')::timestamptz > now() - interval '8 days'
        UNION ALL SELECT a.link_by, (a.link_at AT TIME ZONE $3)::date FROM ads a WHERE a.company_id=$1 AND a.link_by IS NOT NULL AND a.link_at > now() - interval '8 days'
      ) v WHERE d > $2::date - 7 AND uid IS NOT NULL ${all ? '' : `AND uid=${Number(me)}`} GROUP BY uid`, [u.company_id, today, tz]);

    // ---- última atividade de cada pessoa ----
    const last = await Q(`
      SELECT uid, max(at) AS at FROM (
        SELECT (c.value->>'by')::int AS uid, (c.value->>'at')::timestamptz AS at FROM ads a CROSS JOIN LATERAL jsonb_each(a.checks) c
          WHERE a.company_id=$1 AND c.value->>'at' IS NOT NULL AND (c.value->>'at')::timestamptz > now() - interval '30 days'
        UNION ALL SELECT user_id, created_at FROM routine_checks WHERE company_id=$1 AND created_at > now() - interval '30 days'
        UNION ALL SELECT assignee_id, completed_at FROM tasks WHERE company_id=$1 AND completed_at > now() - interval '30 days'
        UNION ALL SELECT done_by, done_at FROM project_tasks t JOIN projects p ON p.id=t.project_id WHERE p.company_id=$1 AND done_at > now() - interval '30 days'
      ) x WHERE uid IS NOT NULL ${all ? '' : `AND uid=${Number(me)}`} GROUP BY uid`, [u.company_id]);

    const incidents = await Q(`
      SELECT k.id, k.day::text AS day, k.note, k.user_id, us.name AS user_name, r.title, k.business_id, b.name AS business_name, c.name AS channel_name,
        (SELECT count(*)::int FROM routine_files f WHERE f.check_id=k.id) AS nfiles
        FROM routine_checks k JOIN routines r ON r.id=k.routine_id JOIN businesses b ON b.id=k.business_id
        LEFT JOIN channels c ON c.id=k.channel_id LEFT JOIN users us ON us.id=k.user_id
       WHERE k.company_id=$1 AND k.incident AND k.incident_resolved_at IS NULL ${all ? '' : `AND k.user_id=${Number(me)}`}
       ORDER BY k.day DESC, k.id DESC LIMIT 50`, [u.company_id]);
    res.json({ incidents, all, today, days, users, clients, rotUser, rotBiz, rotDays, missed, tasks, lateTasks, ptasks, projects, lateProj, vol, last });
  }));
}
