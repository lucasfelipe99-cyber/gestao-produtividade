import React, { useState } from 'react';
import { useSearchParams, Link } from 'react-router-dom';
import { useData, addDays, weekStart, fmtDate, fmtDateLong, fmtMonth, monthStart, monthEnd, fmtDur, fmtMin } from '../lib.js';
import { Icon, Segmented, Loading, Progress } from '../ui.jsx';
import { useApp } from '../App.jsx';
import { TaskTable, Kanban, CalendarView, TaskFilters, qs } from '../components/Tasks.jsx';
import TaskForm from '../components/TaskForm.jsx';
import { GroupsView } from './Groups.jsx';
import { ProjectTasksBlock } from './Projects.jsx';
import RoutineView from './Routines.jsx';

const TYPES = [['all', 'Todas'], ['rotina', 'Rotina diária'], ['daily', 'Diárias'], ['weekly', 'Semanais'], ['oneoff', 'Pontuais'], ['projeto', 'De projetos'], ['group', 'Em grupo']];
// padrão: separado por empresa (cada cliente em um grupo)
const DEFAULT_GROUP = { rotina: 'business', all: 'business', daily: 'business', weekly: 'business', oneoff: 'business', projeto: 'business', group: 'business' };
const ls = (k, v) => { try { if (v === undefined) return localStorage.getItem(k); localStorage.setItem(k, v); } catch { /* */ } return null; };

// Aba única de tarefas: diárias do dia, semanais da semana e pontuais em aberto
export default function AllTasks() {
  const { me, isAdmin } = useApp();
  const [params, setParams] = useSearchParams();
  const type = TYPES.some(([k]) => k === params.get('tipo')) ? params.get('tipo') : 'all';
  const setType = (t) => { const p = new URLSearchParams(params); if (t === 'all') p.delete('tipo'); else p.set('tipo', t); setParams(p, { replace: true }); setGroup(null); };
  const [date, setDate] = useState(me.today);
  const [view, setView] = useState(() => ls('tasksView') || 'table');
  const [groupSel, setGroup] = useState(null);
  const group = groupSel || DEFAULT_GROUP[type];
  const [filters, setFilters] = useState({});
  const [creating, setCreating] = useState(false);
  const [creatingGroup, setCreatingGroup] = useState(false);
  const isGroup = type === 'group';
  const groupsOpen = useData('/groups?status=open');
  const [showAllDone, setShowAllDone] = useState(false);
  const changeView = (v) => { setView(v); ls('tasksView', v); };
  const ws = weekStart(date);
  const isCal = view === 'calendar';

  const daily = useData(`/tasks?${qs({ kind: 'daily', from: date, to: date, ...filters })}`);
  const weekly = useData(`/tasks?${qs({ kind: 'weekly', week: ws, ...filters })}`);
  const oneoff = useData(`/tasks?${qs({ kind: 'oneoff', ...filters })}`);
  const cal = useData(isCal ? `/tasks?${qs({ ...(type !== 'all' && { kind: type }), from: monthStart(date), to: monthEnd(date), ...filters })}` : null);
  const late = useData(`/tasks?${qs({ to: addDays(me.today, -1), status: 'late' })}`);
  const ptasks = useData(`/project-tasks/open?${qs({ ...(filters.assignee && { user: filters.assignee }), ...(filters.business && { business: filters.business }) })}`);
  const rotP = useData('/routines/pending');
  const ptOpen = (ptasks.data || []).filter((t) => t.status !== 'done').length;
  const lateList = (late.data || []).filter((t) => t.due_date < me.today);

  // pontuais: em aberto + concluídas no dia escolhido (ou nos últimos 30 dias, se o filtro for "Pontuais")
  const recent = (t) => t.completed_at && new Date(t.completed_at) > new Date(Date.now() - 30 * 864e5);
  const doneOn = (t) => t.completed_at && new Date(t.completed_at).toLocaleDateString('sv-SE') === date;
  const oneoffAll = (oneoff.data || []).filter((t) => t.status !== 'cancelled');
  const oneoffShown = oneoffAll.filter((t) => t.status !== 'done' || (type === 'oneoff' ? showAllDone || recent(t) : doneOn(t)));

  // não realizadas ficam na aba própria ("Não realizadas"), fora desta lista
  const notLate = (l) => (filters.status === 'late' ? l : l.filter((t) => t.status !== 'late'));
  const lists = { daily: notLate(daily.data || []), weekly: notLate(weekly.data || []), oneoff: notLate(oneoffShown) };
  const loaded = daily.data && weekly.data && oneoff.data;
  const tasks = type === 'all' ? [...lists.daily, ...lists.weekly, ...lists.oneoff] : lists[type] || [];
  const openCount = (l) => l.filter((t) => !['done', 'cancelled'].includes(t.status)).length;

  const valid = tasks.filter((t) => t.status !== 'cancelled');
  const done = valid.filter((t) => t.status === 'done').length;
  const shiftDays = (n) => setDate(isCal ? addDays(n < 0 ? monthStart(date) : monthEnd(date), n < 0 ? -1 : 1) : addDays(date, n));

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>Tarefas</h1>
          <p className="muted">
            {isCal ? fmtMonth(date) : <>{fmtDateLong(date)}{date === me.today && ' · hoje'} · semana de {fmtDate(ws)} a {fmtDate(addDays(ws, 6))}</>}
          </p>
        </div>
        <div className="row gap wrap">
          <div className="date-nav">
            <button className="icon-btn" onClick={() => shiftDays(-1)}><Icon name="left" /></button>
            <input type="date" value={date} onChange={(e) => e.target.value && setDate(e.target.value)} />
            <button className="icon-btn" onClick={() => shiftDays(1)}><Icon name="right" /></button>
            {date !== me.today && <button className="btn sm" onClick={() => setDate(me.today)}>Hoje</button>}
          </div>
          {isGroup
            ? <button className="btn primary" onClick={() => setCreatingGroup(true)}><Icon name="plus" /> Nova tarefa em grupo</button>
            : <button className="btn primary" onClick={() => setCreating(true)}><Icon name="plus" /> Nova tarefa</button>}
        </div>
      </div>

      <div className="type-chips">
        {TYPES.map(([k, l]) => (
          <button key={k} className={type === k ? 'on' : ''} onClick={() => setType(k)}>
            {l} {k === 'group' ? groupsOpen.data && <b title="em andamento">{groupsOpen.data.length}</b>
              : k === 'projeto' ? ptasks.data && <b title="em aberto">{ptOpen}</b>
              : k === 'rotina' ? rotP.data && rotP.data.total > 0 && <b title="suas pendentes hoje / total pendente hoje" className={rotP.data.mine ? 'hot' : ''}>{rotP.data.mine}/{rotP.data.total}</b>
              : loaded && <b title="em aberto">{k === 'all' ? openCount(lists.daily) + openCount(lists.weekly) + openCount(lists.oneoff) + ptOpen : openCount(lists[k])}</b>}
          </button>
        ))}
      </div>

      {type === 'rotina' ? <RoutineView date={date} /> : type === 'projeto' ? <ProjectTasksBlock data={ptasks.data} full /> : isGroup ? <GroupsView creating={creatingGroup} setCreating={setCreatingGroup} /> : (<>
      <div className="toolbar">
        <Segmented value={view} onChange={changeView} options={[['table', 'Tabela', 'list'], ['kanban', 'Kanban', 'kanban'], ['calendar', 'Calendário', 'calendar']]} />
        {view === 'table' && (
          <select value={group} onChange={(e) => setGroup(e.target.value)} className="sm">
            <option value="business">Agrupar por empresa</option><option value="kind">Agrupar por tipo</option><option value="status">Agrupar por status</option><option value="deadline">Agrupar por prazo</option>
            {isAdmin && <option value="assignee">Agrupar por colaborador</option>}
            <option value="team">Agrupar por equipe</option><option value="channel">Agrupar por canal</option>
          </select>
        )}
        <TaskFilters filters={filters} setFilters={setFilters} extra={type === 'oneoff' && (
          <label className="check small"><input type="checkbox" checked={showAllDone} onChange={(e) => setShowAllDone(e.target.checked)} /> todas as concluídas</label>
        )} />
      </div>

      {!isCal && type === 'all' && rotP.data?.mine > 0 && (
        <p className="rot-banner" onClick={() => setType('rotina')}>Você tem <b>{rotP.data.mine}</b> item(ns) da rotina diária pendente(s) hoje — clique para fazer.</p>
      )}
      {!isCal && lateList.length > 0 && (
        <p className="muted small" style={{ margin: '-4px 0 10px' }}>
          {lateList.length} tarefa(s) não realizada(s) em dias anteriores estão na aba <Link to="/nao-realizadas">Não realizadas</Link>.
        </p>
      )}

      {!isCal && loaded && (
        <div className="summary-strip">
          <div><small>Concluídas</small><b>{done}/{valid.length}</b></div>
          <div className="grow"><Progress value={valid.length ? (done / valid.length) * 100 : 0} /></div>
        </div>
      )}

      {isCal ? (!cal.data ? <Loading /> : <CalendarView tasks={notLate(cal.data)} month={date} onPickDay={(d) => { setDate(d); changeView('table'); }} />)
        : !loaded ? <Loading />
        : view === 'table' ? <TaskTable tasks={tasks} groupBy={group} showDate={type !== 'daily'} />
        : <Kanban tasks={tasks} />}
      {!isCal && type === 'all' && ptasks.data?.length > 0 && <ProjectTasksBlock data={ptasks.data} />}

      </>)}
      {creating && (
        <TaskForm
          initial={{ kind: type === 'all' ? 'daily' : type, due_date: type === 'weekly' ? addDays(ws, 4) : type === 'oneoff' ? addDays(date, 7) : date }}
          onClose={() => setCreating(false)} />
      )}
    </div>
  );
}
