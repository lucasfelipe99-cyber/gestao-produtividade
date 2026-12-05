import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { useData, addDays, weekStart, fmtDate, fmtDateLong, fmtMonth, monthStart, monthEnd } from '../lib.js';
import { Icon, Segmented, Loading, Progress } from '../ui.jsx';
import { useApp } from '../App.jsx';
import { TaskTable, Kanban, CalendarView, TaskFilters, qs } from '../components/Tasks.jsx';
import TaskForm from '../components/TaskForm.jsx';
import { GroupsView } from './Groups.jsx';
import { ProjectTasksBlock } from './Projects.jsx';
import RoutineView from './Routines.jsx';

const ls = (k, v) => { try { if (v === undefined) return localStorage.getItem(k); localStorage.setItem(k, v); } catch { /* */ } return null; };

// Aba única: tudo o que a pessoa tem para fazer — rotina diária, tarefas, tarefas de projeto e em grupo.
// Colaborador vê só as suas; administrador começa vendo as suas e pode escolher outra pessoa ou a equipe toda.
export default function AllTasks() {
  const { me, isAdmin } = useApp();
  const [date, setDate] = useState(me.today);
  const [view, setView] = useState(() => ls('tasksView') || 'table');
  const [group, setGroup] = useState('business');
  const [filters, setFilters] = useState(() => (isAdmin ? { assignee: String(me.id) } : {}));
  const [creating, setCreating] = useState(false);
  const [showGroups, setShowGroups] = useState(false);
  const [creatingGroup, setCreatingGroup] = useState(false);
  const changeView = (v) => { setView(v); ls('tasksView', v); };
  const ws = weekStart(date);
  const isCal = view === 'calendar';
  const person = isAdmin ? (filters.assignee || 'all') : String(me.id);

  const daily = useData(`/tasks?${qs({ kind: 'daily', from: date, to: date, ...filters })}`);
  const weekly = useData(`/tasks?${qs({ kind: 'weekly', week: ws, ...filters })}`);
  const oneoff = useData(`/tasks?${qs({ kind: 'oneoff', ...filters })}`);
  const cal = useData(isCal ? `/tasks?${qs({ from: monthStart(date), to: monthEnd(date), ...filters })}` : null);
  const late = useData(`/tasks?${qs({ to: addDays(me.today, -1), status: 'late', ...(isAdmin && filters.assignee && { assignee: filters.assignee }) })}`);
  const ptasks = useData(`/project-tasks/open?${qs({ ...(person !== 'all' && person !== 'none' && { user: person }), ...(filters.business && { business: filters.business }) })}`);
  const groupsOpen = useData('/groups?status=open');
  const lateList = (late.data || []).filter((t) => t.due_date < me.today);

  // pontuais: em aberto + as concluídas no dia escolhido
  const doneOn = (t) => t.completed_at && new Date(t.completed_at).toLocaleDateString('sv-SE') === date;
  const oneoffShown = (oneoff.data || []).filter((t) => t.status !== 'cancelled' && (t.status !== 'done' || doneOn(t)));
  // atrasadas de dias anteriores aparecem junto, no topo (a tela antiga "Não realizadas" saiu)
  const notLate = (l) => l;
  const loaded = daily.data && weekly.data && oneoff.data;
  const seen = new Set();
  const tasks = [...(isCal ? [] : lateList), ...(daily.data || []), ...(weekly.data || []), ...oneoffShown].filter((t) => !seen.has(t.id) && seen.add(t.id));
  const valid = tasks.filter((t) => t.status !== 'cancelled');
  const done = valid.filter((t) => t.status === 'done').length;
  const shiftDays = (n) => setDate(isCal ? addDays(n < 0 ? monthStart(date) : monthEnd(date), n < 0 ? -1 : 1) : addDays(date, n));
  const nGroups = groupsOpen.data?.length || 0;

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>{isAdmin && person !== String(me.id) ? 'Tarefas' : 'Minhas tarefas'}</h1>
          <p className="muted">{isCal ? fmtMonth(date) : <>{fmtDateLong(date)}{date === me.today && ' · hoje'}</>}</p>
        </div>
        <div className="row gap wrap">
          <div className="date-nav">
            <button className="icon-btn" onClick={() => shiftDays(-1)}><Icon name="left" /></button>
            <input type="date" value={date} onChange={(e) => e.target.value && setDate(e.target.value)} />
            <button className="icon-btn" onClick={() => shiftDays(1)}><Icon name="right" /></button>
            {date !== me.today && <button className="btn sm" onClick={() => setDate(me.today)}>Hoje</button>}
          </div>
          <button className="btn primary" onClick={() => setCreating(true)}><Icon name="plus" /> Nova tarefa</button>
        </div>
      </div>

      <div className="toolbar">
        <Segmented value={view} onChange={changeView} options={[['table', 'Lista', 'list'], ['kanban', 'Kanban', 'kanban'], ['calendar', 'Calendário', 'calendar']]} />
        <TaskFilters filters={filters} setFilters={setFilters} />
      </div>

      {!isCal && <RoutineView date={date} person={person} embedded />}

      <div className="sec-title">
        <h3>Tarefas</h3>
        {!isCal && loaded && <span className="muted small">{done}/{valid.length} concluídas</span>}
        {!isCal && loaded && <span className="grow" style={{ maxWidth: 260 }}><Progress value={valid.length ? (done / valid.length) * 100 : 0} /></span>}
        <span className="grow" />
        {view === 'table' && !isCal && (
          <select value={group} onChange={(e) => setGroup(e.target.value)} className="sm">
            <option value="business">Agrupar por cliente</option><option value="deadline">Agrupar por prazo</option><option value="status">Agrupar por status</option>
            {isAdmin && <option value="assignee">Agrupar por pessoa</option>}<option value="channel">Agrupar por canal</option>
          </select>
        )}
      </div>
      {!isCal && lateList.length > 0 && (
        <p className="muted small" style={{ margin: '-4px 0 10px' }}>{lateList.length} tarefa(s) atrasada(s) de dias anteriores aparecem na lista.</p>
      )}
      {isCal ? (!cal.data ? <Loading /> : <CalendarView tasks={notLate(cal.data)} month={date} onPickDay={(d) => { setDate(d); changeView('table'); }} />)
        : !loaded ? <Loading />
        : view === 'table' ? <TaskTable tasks={tasks} groupBy={group} showDate />
        : <Kanban tasks={tasks} />}

      {!isCal && ptasks.data?.length > 0 && <ProjectTasksBlock data={ptasks.data} />}

      {!isCal && nGroups > 0 && (
        <div style={{ marginTop: 16 }}>
          <button className="btn sm" onClick={() => setShowGroups(!showGroups)}>{showGroups ? '▾' : '▸'} Tarefas em grupo ({nGroups})</button>
          {showGroups && <div style={{ marginTop: 10 }}><GroupsView creating={creatingGroup} setCreating={setCreatingGroup} /></div>}
        </div>
      )}

      {creating && <TaskForm initial={{ due_date: date }} onClose={() => setCreating(false)} />}
    </div>
  );
}
