// Rotina diária: tarefas que se repetem em todos os clientes (ou em cada canal de cada cliente).
// Nada é gerado antecipadamente: a lista do dia é calculada; cada conclusão grava um apontamento em texto.
import { pool, broadcast } from './db.js';
import { todayIn } from './dates.js';

class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const txt = (v, n = 2000) => { const t = String(v ?? '').trim(); return t ? t.slice(0, n) : null; };
const int = (v) => { const n = parseInt(v, 10); return Number.isFinite(n) && n > 0 ? n : null; };
const day = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? v : null);
const ids = (v) => (Array.isArray(v) ? [...new Set(v.map(int).filter(Boolean))] : null);
const WHO = ['estrategico', 'anuncio', 'fixo', 'qualquer'];
const weekday = (d) => new Date(d + 'T12:00:00Z').getUTCDay();

// itens (rotina × cliente [× canal]) que valem para um dia
export async function itemsFor(db, u, d, onlyRoutine) {
  const routines = (await db.query(`SELECT * FROM routines WHERE company_id=$1 AND active ${onlyRoutine ? 'AND id=$2' : ''} ORDER BY position, id`,
    onlyRoutine ? [u.company_id, onlyRoutine] : [u.company_id])).rows;
  const clients = (await db.query('SELECT id, name, color FROM businesses WHERE company_id=$1 AND NOT archived ORDER BY name', [u.company_id])).rows.filter((c) => !u.scope || u.scope.includes(c.id));
  const chans = (await db.query(
    `SELECT DISTINCT a.business_id, a.channel_id, c.name, c.color, o.user_id AS estr, o.ad_user_id AS anun
       FROM mkt_accounts a JOIN channels c ON c.id=a.channel_id AND NOT c.archived
       LEFT JOIN client_channel_owners o ON o.business_id=a.business_id AND o.channel_id=a.channel_id
      WHERE a.company_id=$1 AND a.active ORDER BY c.name`, [u.company_id])).rows;
  const wd = weekday(d);
  const items = [];
  for (const r of routines) {
    if (!r.weekdays.includes(wd) || r.start_date > d) continue;
    for (const b of clients) {
      if (r.business_ids && !r.business_ids.includes(b.id)) continue;
      const cs = chans.filter((c) => c.business_id === b.id && (!r.channel_ids || r.channel_ids.includes(c.channel_id)));
      const respOf = (list) => (r.who === 'fixo' ? [r.user_id].filter(Boolean) : r.who === 'qualquer' ? []
        : [...new Set(list.map((c) => (r.who === 'anuncio' ? c.anun : c.estr)).filter(Boolean))]);
      if (r.scope === 'canal') for (const c of cs) items.push({ routine_id: r.id, business_id: b.id, channel_id: c.channel_id, resp: respOf([c]) });
      else if (!r.channel_ids || cs.length) items.push({ routine_id: r.id, business_id: b.id, channel_id: null, resp: respOf(cs) });
    }
  }
  return { routines, clients, chans, items };
}


export function registerRoutines(app, { requireTab }) {
  const T = requireTab('tarefas');
  const isAdmin = (u) => u.role === 'admin';
  // qualquer pessoa cria rotina; alterar: quem criou ou um administrador
  const canEdit = async (u, id) => {
    if (isAdmin(u)) return;
    const r = (await pool.query('SELECT created_by FROM routines WHERE id=$1 AND company_id=$2', [id, u.company_id])).rows[0];
    if (!r) throw new HttpError(404, 'Rotina não encontrada');
    if (r.created_by !== u.id) throw new HttpError(403, 'Só quem criou a rotina (ou um administrador) pode alterá-la');
  };
  const done = (u) => broadcast(u.company_id, { type: 'routines' });

  // contas dos clientes (para marcar na tarefa)
  app.get('/api/client-accounts', wrap(async (req, res) => {
    res.json((await pool.query(
      `SELECT a.id, a.name, a.business_id, a.channel_id, c.name AS channel_name FROM mkt_accounts a
         JOIN channels c ON c.id=a.channel_id AND NOT c.archived JOIN businesses b ON b.id=a.business_id AND NOT b.archived
        WHERE a.company_id=$1 AND a.active ORDER BY c.name, a.position, a.name`, [req.user.company_id])).rows);
  }));

  app.get('/api/routines', T, wrap(async (req, res) => {
    const u = req.user;
    const today = todayIn(u.timezone);
    const d = day(req.query.day) || today;
    const { routines, clients, chans, items } = await itemsFor(pool, u, d);
    const checks = (await pool.query(
      `SELECT k.*, us.name AS user_name, rs.name AS resolved_name, (SELECT COALESCE(json_agg(json_build_object('id', f.id, 'name', f.name, 'mime', f.mime) ORDER BY f.id), '[]') FROM routine_files f WHERE f.check_id=k.id) AS files FROM routine_checks k LEFT JOIN users us ON us.id=k.user_id LEFT JOIN users rs ON rs.id=k.incident_resolved_by WHERE k.company_id=$1 AND k.day=$2`, [u.company_id, d])).rows;
    const key = (x) => `${x.routine_id}:${x.business_id}:${x.channel_id || 0}`;
    const byKey = new Map(checks.map((k) => [key(k), k]));
    for (const it of items) it.check = byKey.get(key(it)) || null;
    if (!isAdmin(u)) {
      const anyone = new Set(routines.filter((r) => r.who === 'qualquer').map((r) => r.id));
      const own = items.filter((it) => it.resp.includes(u.id) || anyone.has(it.routine_id) || it.check?.user_id === u.id);
      items.splice(0, items.length, ...own);
    }
    const all = (await pool.query(`SELECT * FROM routines WHERE company_id=$1 ${isAdmin(u) ? '' : 'AND created_by=$2'} ORDER BY active DESC, position, id`, isAdmin(u) ? [u.company_id] : [u.company_id, u.id])).rows;
    res.json({ day: d, today, routines, all_routines: all, clients, channels: chans, items });
  }));

  // contagem de pendências do dia (para o selo na aba Tarefas)
  app.get('/api/routines/pending', T, wrap(async (req, res) => {
    const u = req.user;
    const d = todayIn(u.timezone);
    const { items, routines } = await itemsFor(pool, u, d);
    const anyone = new Set(routines.filter((r) => r.who === 'qualquer').map((r) => r.id));
    const checks = new Set((await pool.query('SELECT routine_id, business_id, COALESCE(channel_id,0) AS c FROM routine_checks WHERE company_id=$1 AND day=$2', [u.company_id, d])).rows.map((k) => `${k.routine_id}:${k.business_id}:${k.c}`));
    const open = items.filter((it) => !checks.has(`${it.routine_id}:${it.business_id}:${it.channel_id || 0}`));
    res.json({ total: open.length, mine: open.filter((it) => it.resp.includes(u.id) || anyone.has(it.routine_id)).length });
  }));

  const fields = async (pool, u, b, partial) => {
    const out = {};
    if (!partial || 'title' in b) { out.title = txt(b.title, 300); if (!out.title) throw new HttpError(400, 'Informe o nome da rotina'); }
    if (!partial || 'description' in b) out.description = txt(b.description, 4000) || '';
    if (!partial || 'scope' in b) out.scope = b.scope === 'canal' ? 'canal' : 'cliente';
    if (!partial || 'who' in b) out.who = WHO.includes(b.who) ? b.who : 'estrategico';
    if (!partial || 'user_id' in b) {
      out.user_id = int(b.user_id);
      if (out.user_id && !(await pool.query('SELECT 1 FROM users WHERE id=$1 AND company_id=$2', [out.user_id, u.company_id])).rowCount) throw new HttpError(400, 'Colaborador inválido');
    }
    if (!partial || 'weekdays' in b) { out.weekdays = [...new Set((Array.isArray(b.weekdays) ? b.weekdays : []).map(Number).filter((x) => Number.isInteger(x) && x >= 0 && x <= 6))].sort(); if (!out.weekdays.length) throw new HttpError(400, 'Escolha pelo menos um dia da semana'); }
    if (!partial || 'business_ids' in b) { const v = ids(b.business_ids); out.business_ids = v && v.length ? v : null; }
    if (!partial || 'channel_ids' in b) { const v = ids(b.channel_ids); out.channel_ids = v && v.length ? v : null; }
    if ('active' in b) out.active = !!b.active;
    if (out.who === 'fixo' && !out.user_id && !partial) throw new HttpError(400, 'Escolha a pessoa responsável');
    return out;
  };

  app.post('/api/routines', T, wrap(async (req, res) => {
    const u = req.user;
    const f = await fields(pool, u, req.body || {}, false);
    const cols = Object.keys(f);
    const r = (await pool.query(`INSERT INTO routines (company_id, created_by, start_date, ${cols.join(',')}) VALUES ($1,$2,$3,${cols.map((_, i) => `$${i + 4}`).join(',')}) RETURNING *`,
      [u.company_id, u.id, todayIn(u.timezone), ...Object.values(f)])).rows[0];
    done(u); res.status(201).json(r);
  }));

  app.patch('/api/routines/:id', T, wrap(async (req, res) => {
    const u = req.user; await canEdit(u, int(req.params.id));
    const f = await fields(pool, u, req.body || {}, true);
    const cols = Object.keys(f);
    if (!cols.length) return res.json({});
    const r = (await pool.query(`UPDATE routines SET ${cols.map((c, i) => `${c}=$${i + 3}`).join(',')} WHERE id=$1 AND company_id=$2 RETURNING *`, [int(req.params.id), u.company_id, ...Object.values(f)])).rows[0];
    if (!r) throw new HttpError(404, 'Rotina não encontrada');
    done(u); res.json(r);
  }));

  // concluir (ou corrigir o apontamento): o texto é obrigatório
  app.post('/api/routine-checks', T, wrap(async (req, res) => {
    const u = req.user;
    const b = req.body || {};
    const note = txt(b.note, 5000);
    if (!note || note.length < 3) throw new HttpError(400, 'Escreva o apontamento do que foi visto para concluir');
    const d = day(b.day) || todayIn(u.timezone);
    if (d > todayIn(u.timezone)) throw new HttpError(400, 'Não dá para concluir um dia que ainda não chegou');
    const rid = int(b.routine_id), bid = int(b.business_id), cid = int(b.channel_id);
    const r = (await pool.query('SELECT * FROM routines WHERE id=$1 AND company_id=$2', [rid, u.company_id])).rows[0];
    if (!r) throw new HttpError(404, 'Rotina não encontrada');
    if (!(await pool.query('SELECT 1 FROM businesses WHERE id=$1 AND company_id=$2', [bid, u.company_id])).rowCount) throw new HttpError(400, 'Cliente inválido');
    if (r.scope === 'canal' && !cid) throw new HttpError(400, 'Informe o canal');
    const prev = (await pool.query('SELECT * FROM routine_checks WHERE routine_id=$1 AND business_id=$2 AND COALESCE(channel_id,0)=$3 AND day=$4', [rid, bid, cid || 0, d])).rows[0];
    const incident = !!b.incident;
    let row;
    if (prev) {
      if (!isAdmin(u) && prev.user_id !== u.id) throw new HttpError(403, 'Só quem concluiu (ou um administrador) pode alterar o apontamento');
      row = (await pool.query('UPDATE routine_checks SET note=$2, incident=$3, updated_at=now() WHERE id=$1 RETURNING *', [prev.id, note, incident])).rows[0];
    } else {
      row = (await pool.query('INSERT INTO routine_checks (company_id, routine_id, business_id, channel_id, day, user_id, note, incident) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *',
        [u.company_id, rid, bid, r.scope === 'canal' ? cid : null, d, u.id, note, incident])).rows[0];
    }
    // intercorrência nova: avisa os administradores no sino
    if (incident && !prev?.incident) {
      const bn = (await pool.query('SELECT name FROM businesses WHERE id=$1', [bid])).rows[0]?.name || '';
      const admins = (await pool.query("SELECT id FROM users WHERE company_id=$1 AND role='admin' AND active AND id<>$2", [u.company_id, u.id])).rows;
      for (const a of admins) await pool.query('INSERT INTO user_notifications (company_id, user_id, kind, title, body, link, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7)',
        [u.company_id, a.id, 'incident', `⚠ Intercorrência: ${r.title} — ${bn}`, `${u.name}: ${note}`.slice(0, 500), '/resumo', u.id]);
    }
    done(u); res.json(row);
  }));

  app.delete('/api/routine-checks/:id', T, wrap(async (req, res) => {
    const u = req.user;
    const k = (await pool.query('SELECT * FROM routine_checks WHERE id=$1 AND company_id=$2', [int(req.params.id), u.company_id])).rows[0];
    if (!k) throw new HttpError(404, 'Apontamento não encontrado');
    if (!isAdmin(u) && k.user_id !== u.id) throw new HttpError(403, 'Só quem concluiu (ou um administrador) pode desfazer');
    await pool.query('DELETE FROM routine_checks WHERE id=$1', [k.id]);
    done(u); res.json({ ok: true });
  }));

  // prints do apontamento (imagens ou PDF, guardados no banco)
  const loadCheck = async (u, id) => {
    const k = (await pool.query('SELECT * FROM routine_checks WHERE id=$1 AND company_id=$2', [id, u.company_id])).rows[0];
    if (!k) throw new HttpError(404, 'Apontamento não encontrado');
    return k;
  };
  app.post('/api/routine-checks/:id/files', T, wrap(async (req, res) => {
    const u = req.user; const k = await loadCheck(u, int(req.params.id));
    if (!isAdmin(u) && k.user_id !== u.id) throw new HttpError(403, 'Só quem concluiu (ou um administrador) pode anexar');
    const b = req.body || {};
    const mime = String(b.mime || '');
    if (!/^image\/(png|jpe?g|webp|gif)$|^application\/pdf$/.test(mime)) throw new HttpError(400, 'Envie imagem (print) ou PDF');
    const buf = Buffer.from(String(b.data || '').replace(/^data:[^,]+,/, ''), 'base64');
    if (!buf.length) throw new HttpError(400, 'Arquivo vazio');
    if (buf.length > 8 * 1024 * 1024) throw new HttpError(400, 'Arquivo muito grande (máx. 8 MB)');
    if ((await pool.query('SELECT count(*)::int AS n FROM routine_files WHERE check_id=$1', [k.id])).rows[0].n >= 10) throw new HttpError(400, 'Máximo de 10 anexos por apontamento');
    const f = (await pool.query('INSERT INTO routine_files (company_id, check_id, name, mime, size, data, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id, name, mime',
      [u.company_id, k.id, txt(b.name, 200) || 'print', mime, buf.length, buf, u.id])).rows[0];
    done(u); res.status(201).json(f);
  }));
  app.get('/api/routine-files/:id', T, wrap(async (req, res) => {
    const f = (await pool.query('SELECT name, mime, data FROM routine_files WHERE id=$1 AND company_id=$2', [int(req.params.id), req.user.company_id])).rows[0];
    if (!f) throw new HttpError(404, 'Anexo não encontrado');
    res.set('Content-Type', f.mime);
    res.set('Cache-Control', 'private, max-age=86400');
    res.set('Content-Disposition', `inline; filename="${encodeURIComponent(f.name)}"`);
    res.send(f.data);
  }));
  app.delete('/api/routine-files/:id', T, wrap(async (req, res) => {
    const u = req.user;
    const f = (await pool.query('SELECT f.id, k.user_id FROM routine_files f JOIN routine_checks k ON k.id=f.check_id WHERE f.id=$1 AND f.company_id=$2', [int(req.params.id), u.company_id])).rows[0];
    if (!f) throw new HttpError(404, 'Anexo não encontrado');
    if (!isAdmin(u) && f.user_id !== u.id) throw new HttpError(403, 'Só quem concluiu (ou um administrador) pode remover');
    await pool.query('DELETE FROM routine_files WHERE id=$1', [f.id]);
    done(u); res.json({ ok: true });
  }));
  // intercorrência: administrador marca como resolvida (ou reabre)
  app.patch('/api/routine-checks/:id/resolve', T, wrap(async (req, res) => {
    const u = req.user;
    if (!isAdmin(u)) throw new HttpError(403, 'Só administradores resolvem intercorrências');
    const k = await loadCheck(u, int(req.params.id));
    const on = req.body?.resolved !== false;
    const row = (await pool.query('UPDATE routine_checks SET incident_resolved_at=$2, incident_resolved_by=$3, incident_resolution=$4 WHERE id=$1 RETURNING *',
      [k.id, on ? new Date() : null, on ? u.id : null, on ? txt(req.body?.resolution, 2000) : null])).rows[0];
    if (on && k.user_id && k.user_id !== u.id) await pool.query('INSERT INTO user_notifications (company_id, user_id, kind, title, body, link, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7)',
      [u.company_id, k.user_id, 'incident', 'Intercorrência resolvida', txt(req.body?.resolution, 400) || k.note.slice(0, 200), '/tarefas', u.id]);
    done(u); res.json(row);
  }));

  // histórico de apontamentos
  app.get('/api/routine-history', T, wrap(async (req, res) => {
    const u = req.user;
    const to = day(req.query.to) || todayIn(u.timezone);
    const from = day(req.query.from) || to;
    const w = ['k.company_id=$1', 'k.day BETWEEN $2 AND $3']; const p = [u.company_id, from, to];
    if (int(req.query.routine)) { p.push(int(req.query.routine)); w.push(`k.routine_id=$${p.length}`); }
    if (int(req.query.business)) { p.push(int(req.query.business)); w.push(`k.business_id=$${p.length}`); }
    if (!isAdmin(u)) { p.push(u.id); w.push(`k.user_id=$${p.length}`); } // colaborador: só os próprios
    if (req.query.incident === '1') w.push('k.incident');
    if (req.query.incident === 'open') w.push('k.incident AND k.incident_resolved_at IS NULL');
    if (int(req.query.user)) { p.push(int(req.query.user)); w.push(`k.user_id=$${p.length}`); }
    const rows = (await pool.query(
      `SELECT k.*, r.title, b.name AS business_name, c.name AS channel_name, us.name AS user_name, rs.name AS resolved_name, (SELECT COALESCE(json_agg(json_build_object('id', f.id, 'name', f.name, 'mime', f.mime) ORDER BY f.id), '[]') FROM routine_files f WHERE f.check_id=k.id) AS files
         FROM routine_checks k JOIN routines r ON r.id=k.routine_id JOIN businesses b ON b.id=k.business_id
         LEFT JOIN channels c ON c.id=k.channel_id LEFT JOIN users us ON us.id=k.user_id LEFT JOIN users rs ON rs.id=k.incident_resolved_by
        WHERE ${w.join(' AND ')} ORDER BY k.day DESC, b.name, r.position, r.id LIMIT 2000`, p)).rows;
    res.json(rows);
  }));
}
