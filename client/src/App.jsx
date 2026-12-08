import React, { createContext, useContext, useEffect, useState, useCallback } from 'react';
import { Routes, Route, NavLink, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { api, connectLive, disconnectLive, useData, onToast, toast, useTick, fmtClock, fmtDate, STATUS, emitLocal, canTab, getActiveClient, setActiveClient, getActiveMode, setActiveMode, onModo } from './lib.js';
import { Icon, Avatar, Modal, Field } from './ui.jsx';
import Login from './pages/Login.jsx';
import Panel from './pages/Panel.jsx';
import Contas, { AGENTS } from './pages/Contas.jsx';
import AllTasks from './pages/AllTasks.jsx';
import Clients from './pages/Clients.jsx';
import Ads from './pages/Ads.jsx';
import Settings from './pages/Settings.jsx';
import Projects, { ProjectDetail } from './pages/Projects.jsx';
import { ProductsPage } from './pages/Skus.jsx';
import TaskDrawer from './components/TaskDrawer.jsx';
import { ConsResumo, ConsAnuncios, ConsTarefas, MinhaConta } from './pages/Consultoria.jsx';

const Ctx = createContext(null);
export const useApp = () => useContext(Ctx);

export default function App() {
  const [me, setMe] = useState(undefined);
  const loadMe = useCallback(() => api('/me').then(setMe).catch(() => setMe(null)), []);
  useEffect(() => { loadMe(); }, [loadMe]);
  useEffect(() => onModo(() => loadMe()), [loadMe]); // trocou Assessoria/Consultoria/Todos: menu e abas mudam
  useEffect(() => { if (me) { connectLive(); return () => disconnectLive(); } }, [me?.id]); // eslint-disable-line

  if (me === undefined) return <div className="splash"><div className="spinner" /></div>;
  return (
    <>
      <Toasts />
      {me ? <Shell me={me} onLogout={() => setMe(null)} /> : <Login onLogin={loadMe} />}
    </>
  );
}

// identifica acesso pelo celular: mostra o selo e usa o layout de celular (dá para trocar para a versão computador)
const IS_PHONE = typeof navigator !== 'undefined' && (/Android|iPhone|iPod|Mobile|Windows Phone/i.test(navigator.userAgent) || (navigator.maxTouchPoints > 1 && Math.min(window.screen.width, window.screen.height) < 768));
function DeviceBadge() {
  const [desk, setDesk] = useState(() => { try { return localStorage.getItem('force-desktop') === '1'; } catch { return false; } });
  useEffect(() => {
    document.documentElement.classList.toggle('is-mobile', IS_PHONE && !desk);
    try { localStorage.setItem('force-desktop', desk ? '1' : '0'); } catch { /* */ }
  }, [desk]);
  if (!IS_PHONE) return null;
  return (
    <button className={'device-badge' + (desk ? ' desk' : '')} onClick={() => setDesk(!desk)} title={desk ? 'Voltar para o layout de celular' : 'Mudar para a versão computador'}>
      {desk ? '🖥 Versão computador' : '📱 Celular'}
    </button>
  );
}

function Shell({ me, onLogout }) {
  const users = useData('/users');
  const categories = useData('/categories');
  const teams = useData('/teams');
  const businesses = useData('/businesses');
  const channels = useData('/channels');
  const [openTask, setOpenTask] = useState(null);
  const [menu, setMenu] = useState(false);
  const loc = useLocation();
  useEffect(() => setMenu(false), [loc.pathname]);
  const isAdmin = me.role === 'admin';
  const readOnly = me.role === 'client';
  const ctx = {
    me, isAdmin, readOnly,
    users: users.data || [], activeUsers: (users.data || []).filter((u) => u.active && u.role !== 'client'),
    categories: categories.data || [], teams: teams.data || [],
    businesses: businesses.data || [], channels: channels.data || [],
    openTask: (id) => setOpenTask(id),
  };
  const logout = async () => { await api('/auth/logout', { method: 'POST' }); onLogout(); };
  // menu enxuto: a planilha de anúncios é o ambiente principal
  const cons = me.modo === 'consultoria';
  const ALL = cons ? [
    // versão Consultoria: Resumo, Anúncios, Tarefas, Clientes (e Configurações para o administrador)
    ['/resumo', 'dashboard', 'Resumo', 'resumo', <ConsResumo />],
    ['/anuncios', 'list', 'Anúncios', 'anuncios', <ConsAnuncios />],
    ['/tarefas', 'today', 'Tarefas', 'tarefas', <ConsTarefas />],
    ...(readOnly ? [['/conta', 'key', 'Minha conta', 'conta', <MinhaConta />]] : [['/clientes', 'chat', 'Clientes', 'clientes', <Clients />]]),
    ...(isAdmin ? [['/configuracoes', 'filter', 'Configurações', null, <Settings />]] : []),
  ] : [
    ['/resumo', 'dashboard', 'Resumo', 'resumo', <Panel />],
    ['/anuncios', 'list', 'Anúncios', 'anuncios', <Ads />],
    ['/agentes', 'share', 'Agentes', 'contas', <Contas />, AGENTS],
    ['/produtos', 'kanban', 'Produtos por canal', 'anuncios', <ProductsPage />],
    ['/projetos', 'target', 'Projetos', 'projetos', <Projects />],
    ['/tarefas', 'today', 'Tarefas', 'tarefas', <AllTasks />],
    ['/clientes', 'chat', 'Clientes', 'clientes', <Clients />],
    ...(isAdmin ? [['/configuracoes', 'filter', 'Configurações', null, <Settings />]] : []),
  ];
  // telas sem item no menu (abertas por link)
  const HIDDEN = [
    ['/projetos/:id', 'projetos', <ProjectDetail />],
  ].filter(([, tab]) => !tab || canTab(me, tab));
  const nav = ALL.filter(([, , , tab]) => !tab || canTab(me, tab));
  const home = nav[0]?.[0] || '/';
  return (
    <Ctx.Provider value={ctx}>
      <div className={'shell' + (menu ? ' menu-open' : '') + (readOnly ? ' read-only' : '')}>
        <aside className="sidebar">
          <div className="brand">
            <div className="logo"><Icon name="check" /></div>
            <div><b>Gestão de Demandas</b><small>{readOnly ? me.business_name : me.company_name}</small></div>
          </div>
          <nav>
            {nav.map(([to, icon, label, , , kids]) => (
              <React.Fragment key={to}>
                <NavLink to={kids ? `${to}/${kids[0][0]}` : to} end={to === '/'} className={() => ((kids ? loc.pathname.startsWith(to) : loc.pathname === to || loc.pathname.startsWith(to + '/')) ? 'active' : '')}>
                  <Icon name={icon} /> <span>{label}</span>{kids && <small className="nav-caret">{loc.pathname.startsWith(to) ? '▾' : '▸'}</small>}
                </NavLink>
                {kids && loc.pathname.startsWith(to) && (
                  <div className="nav-sub">
                    {kids.map(([k, l]) => <NavLink key={k} to={`${to}/${k}`} className={({ isActive }) => (isActive ? 'active' : '')}>{l}</NavLink>)}
                  </div>
                )}
              </React.Fragment>
            ))}
          </nav>
          <div className="sidebar-foot">
            <UserMenu me={me} onLogout={logout} />
          </div>
        </aside>
        <div className="backdrop" onClick={() => setMenu(false)} />
        <main>
          <header className="topbar">
            <button className="icon-btn burger" onClick={() => setMenu(true)} aria-label="Menu"><Icon name="menu" /></button>
            {!readOnly && me.pode_consultoria && <ModePicker me={me} />}
            {!readOnly && <ClientPicker key={me.modo} />}
            {!readOnly && <ActiveTimer />}
            {readOnly && <span className="ro-badge">{me.modo === 'consultoria' ? `Área do aluno — ${me.business_name}` : `👁 Acesso de visualização — ${me.business_name}`}</span>}
            <div className="grow" />
            <DeviceBadge />
            <Alerts />
          </header>
          <div className="content">
            <ErrorBoundary key={loc.pathname + loc.search}>
            <Routes>
              {nav.map(([to, , , , el, kids]) => <Route key={to} path={kids ? `${to}/:aba?` : to} element={el} />)}
              <Route path="/contas" element={<Navigate to="/agentes/anuncios" replace />} />
              {HIDDEN.map(([to, , el]) => <Route key={to} path={to} element={el} />)}
              <Route path="/gestor" element={<Navigate to="/resumo" replace />} />
              <Route path="/grupo" element={<Navigate to="/tarefas?tipo=group" replace />} />
              <Route path="/diarias" element={<Navigate to="/tarefas?tipo=daily" replace />} />
              <Route path="/semanais" element={<Navigate to="/tarefas?tipo=weekly" replace />} />
              <Route path="/pontuais" element={<Navigate to="/tarefas?tipo=oneoff" replace />} />
              <Route path="*" element={<Navigate to={home} />} />
            </Routes>
            </ErrorBoundary>
          </div>
        </main>
      </div>
      {openTask && <TaskDrawer id={openTask} onClose={() => setOpenTask(null)} />}
    </Ctx.Provider>
  );
}

// versão no topo: Assessoria (o sistema completo), Consultoria (simplificada) ou Todos; depois escolhe o cliente
function ModePicker({ me }) {
  const cur = me.modo || getActiveMode();
  const OPC = [['assessoria', 'Assessoria'], ['consultoria', 'Consultoria'], ['todos', 'Todos']];
  return (
    <div className="mode-picker" role="group" aria-label="Versão">
      {OPC.map(([k, l]) => <button key={k} type="button" className={cur === k ? 'on' : ''} onClick={() => setActiveMode(k)}>{l}</button>)}
    </div>
  );
}

// seletor de cliente no topo (igual ao Marketplace Dashboard): escolhido um cliente, todas as telas mostram só os dados dele
function ClientPicker() {
  const all = useData('/businesses?selector=1');
  const [cur, setCur] = useState(getActiveClient());
  const list = all.data || [];
  useEffect(() => { if (all.data && cur && !list.some((b) => String(b.id) === cur)) { setActiveClient(''); setCur(''); } }, [all.data]); // eslint-disable-line
  if (list.length < 2 && !cur) return null;
  const b = list.find((x) => String(x.id) === cur);
  const pick = (v) => { setCur(v); setActiveClient(v); };
  return (
    <label className={'client-picker' + (cur ? ' on' : '')} style={b ? { '--c': b.color } : undefined}>
      <span>Cliente</span>
      {b && <i />}
      <select value={cur} onChange={(e) => pick(e.target.value)}>
        <option value="">Todos os clientes</option>
        {list.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
      </select>
      {cur && <button type="button" title="Ver todos os clientes" onClick={(e) => { e.preventDefault(); pick(''); }}>✕</button>}
    </label>
  );
}

// modo noturno: liga no botão e fica guardado neste navegador (padrão: claro)
function BotaoTema() {
  const [t, setT] = useState(() => document.documentElement.dataset.tema || 'claro');
  const trocar = () => { const n = t === 'escuro' ? 'claro' : 'escuro'; document.documentElement.dataset.tema = n; try { localStorage.setItem('tema', n); } catch { /* */ } setT(n); };
  return <button className="icon-btn" title={t === 'escuro' ? 'Modo claro' : 'Modo noturno'} onClick={trocar}><Icon name={t === 'escuro' ? 'sol' : 'lua'} /></button>;
}
function UserMenu({ me, onLogout }) {
  const [pw, setPw] = useState(false);
  const [form, setForm] = useState({ current: '', next: '' });
  const save = async () => {
    try { await api('/me/password', { method: 'POST', body: form }); toast('Senha alterada', 'success'); setPw(false); setForm({ current: '', next: '' }); }
    catch (e) { toast(e.message, 'error'); }
  };
  return (
    <>
      <div className="me">
        <Avatar name={me.name} id={me.id} />
        <div className="me-info"><b>{me.name}</b><small>{me.role === 'admin' ? 'Administrador' : me.role === 'client' ? 'Cliente' : 'Colaborador'}</small></div>
        <BotaoTema />
        <button className="icon-btn" title="Alterar senha" onClick={() => setPw(true)}><Icon name="key" /></button>
        <button className="icon-btn" title="Sair" onClick={onLogout}><Icon name="logout" /></button>
      </div>
      {pw && (
        <Modal title="Alterar senha" onClose={() => setPw(false)} footer={<button className="btn primary" onClick={save}>Salvar</button>}>
          <Field label="Senha atual"><input type="password" value={form.current} onChange={(e) => setForm({ ...form, current: e.target.value })} /></Field>
          <Field label="Nova senha (mín. 6 caracteres)"><input type="password" value={form.next} onChange={(e) => setForm({ ...form, next: e.target.value })} /></Field>
        </Modal>
      )}
    </>
  );
}

function ActiveTimer() {
  const { openTask } = useApp();
  const { data } = useData('/timer/active');
  useTick(1000, !!data);
  if (!data) return null; // cronômetro desativado: só aparece se ainda houver algum rodando de antes
  const secs = data.tracked_seconds + (Date.now() - new Date(data.started_at)) / 1000;
  const act = async (a) => { try { await api(`/tasks/${data.task_id}/${a}`, { method: 'POST' }); emitLocal(); } catch (e) { toast(e.message, 'error'); } };
  return (
    <div className="timer-chip running">
      <span className="pulse" />
      <button className="link" onClick={() => openTask(data.task_id)} title={data.title}>{data.title}{data.subtask_title ? ` › ${data.subtask_title}` : ''}</button>
      <b className="mono">{fmtClock(secs)}</b>
      <button className="icon-btn sm" title="Pausar" onClick={() => act('pause')}><Icon name="pause" /></button>
      <button className="icon-btn sm ok" title="Finalizar" onClick={() => act('finish')}><Icon name="check" /></button>
    </div>
  );
}

function Alerts() {
  const { openTask, me } = useApp();
  const { data } = useData('/alerts');
  const [open, setOpen] = useState(false);
  const list = data || [];
  const overdue = list.filter((a) => a.level === 'overdue').length;
  const LABEL = { overdue: 'Não realizada', today: 'Vence hoje', tomorrow: 'Vence amanhã', reminder: 'Lembrete' };
  const navigate = useNavigate();
  // avisos do time (ex.: fotos e vídeos prontos de um SKU): toast + notificação uma vez; contam no sino até abrir
  const readSeen = () => { try { return JSON.parse(localStorage.getItem('notices-seen') || '[]'); } catch { return []; } };
  const [seenTick, setSeenTick] = useState(0);
  const seen = readSeen();
  const notices = list.filter((a) => a.level === 'notice');
  const personal = list.filter((a) => a.level === 'personal');
  const unreadP = personal.filter((a) => !a.read_at);
  const taskAlerts = list.filter((a) => !['notice', 'personal'].includes(a.level));
  const unseen = notices.filter((n) => !seen.includes(n.notice_id) && n.created_by !== me?.id);
  const markSeen = () => { try { localStorage.setItem('notices-seen', JSON.stringify([...new Set([...readSeen(), ...notices.map((n) => n.notice_id)])].slice(-200))); } catch { /* */ } setSeenTick(seenTick + 1); };
  const countBadge = taskAlerts.length + unseen.length + unreadP.length;
  const readPersonal = () => { if (unreadP.length) api('/notifications/read', { method: 'POST' }).then(() => emitLocal()).catch(() => {}); };
  // aviso na hora do lembrete (toast + notificação do navegador, uma vez por lembrete)
  useTick(30000);
  useEffect(() => {
    const now = new Date();
    const hm = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    for (const r of list.filter((a) => a.level === 'reminder')) {
      const due = r.remind_date < me.today || (r.remind_date === me.today && (!r.remind_time || r.remind_time <= hm));
      const key = `rem-notified-${r.note_id}-${r.remind_date}`;
      let seen = false;
      try { seen = !!localStorage.getItem(key); } catch { /* sem armazenamento */ }
      if (!due || seen) continue;
      try { localStorage.setItem(key, '1'); } catch { /* */ }
      toast(`🔔 Lembrete: ${r.title}`, 'info');
      try { if (typeof Notification !== 'undefined' && Notification.permission === 'granted') new Notification('Lembrete', { body: r.title }); } catch { /* */ }
    }
    for (const n of unreadP) {
      const key = `pn-toast-${n.pn_id}`;
      let shown = false;
      try { shown = !!localStorage.getItem(key); } catch { /* */ }
      if (shown) continue;
      try { localStorage.setItem(key, '1'); } catch { /* */ }
      toast(`${n.title}${n.body ? ' — ' + n.body : ''}`, 'info');
      try { if (typeof Notification !== 'undefined' && Notification.permission === 'granted') new Notification(n.title, { body: n.body || '' }); } catch { /* */ }
    }
    for (const n of unseen) {
      const key = `notice-toast-${n.notice_id}`;
      let shown = false;
      try { shown = !!localStorage.getItem(key); } catch { /* */ }
      if (shown) continue;
      try { localStorage.setItem(key, '1'); } catch { /* */ }
      toast(`${n.title}${n.body ? ' — ' + n.body : ''}`, 'success');
      try { if (typeof Notification !== 'undefined' && Notification.permission === 'granted') new Notification(n.title, { body: n.body || '' }); } catch { /* */ }
    }
  });
  return (
    <div className="alerts">
      <button className="icon-btn" onClick={() => { if (!open) { markSeen(); readPersonal(); } setOpen(!open); }} aria-label="Alertas">
        <Icon name="bell" />{countBadge > 0 && <span className={'badge' + (unreadP.length || overdue ? ' red' : unseen.length ? ' green' : '')}>{countBadge}</span>}
      </button>
      {open && (
        <>
          <div className="click-away" onClick={() => setOpen(false)} />
          <div className="dropdown alerts-list">
            {personal.length > 0 && (<>
              <h4>Para você</h4>
              {personal.map((n) => (
                <button key={'p' + n.pn_id} className={'alert-item' + (n.read_at ? '' : ' unread')} onClick={() => { if (n.link) navigate(n.link); setOpen(false); }}>
                  <span className={'dot ' + (n.pn_kind === 'nudge' ? 'overdue' : 'notice')} />
                  <span className="grow"><b>{n.title}</b><small>{n.body}</small>
                    <small>{new Date(n.created_at).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}</small></span>
                </button>
              ))}
            </>)}
            {notices.length > 0 && (<>
              <h4>Avisos do time</h4>
              {notices.map((n) => (
                <button key={'n' + n.notice_id} className="alert-item" onClick={() => { navigate('/tarefas?tipo=group'); setOpen(false); }}>
                  <span className="dot notice" />
                  <span className="grow"><b>{n.title}</b><small>{n.body}</small>
                    <small>{new Date(n.created_at).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}</small></span>
                </button>
              ))}
            </>)}
            <h4>Alertas de prazo</h4>
            {!taskAlerts.length && <p className="muted pad">Nenhuma tarefa vencida ou próxima do vencimento.</p>}
            {taskAlerts.filter((a) => a.kind === 'ptask').map((a) => (
              <button key={'pt' + a.ptask_id} className="alert-item" onClick={() => { navigate(`/projetos/${a.project_id}`); setOpen(false); }}>
                <span className={'dot ' + a.level} />
                <span className="grow"><b>{a.title}</b><small>{LABEL[a.level] === 'Não realizada' ? 'Atrasada' : LABEL[a.level]} · prazo {fmtDate(a.due_date)} · projeto {a.project_name}</small></span>
                <span className="pill xs" style={{ background: '#579bfc' }}>Projeto</span>
              </button>
            ))}
            {taskAlerts.filter((a) => a.kind !== 'ptask').map((a) => (
              <button key={(a.level === 'reminder' ? 'r' : 't') + (a.note_id || a.id)} className="alert-item" onClick={() => { if (a.id) openTask(a.id); setOpen(false); }}>
                <span className={'dot ' + a.level} />
                <span className="grow">
                  <b>{a.title}</b>
                  <small>{a.level === 'reminder'
                    ? `Lembrete · ${a.remind_date === me.today ? 'hoje' : fmtDate(a.remind_date)}${a.remind_time ? ' às ' + a.remind_time : ''}`
                    : <>{LABEL[a.level]} · {a.kind === 'daily' ? 'planejada ' + fmtDate(a.planned_date) : (a.kind === 'oneoff' ? 'pontual · prazo ' : 'prazo ') + fmtDate(a.due_date)}{a.assignee_name ? ' · ' + a.assignee_name : ''}</>}</small>
                </span>
                <span className="pill xs" style={{ background: STATUS[a.status].color }}>{STATUS[a.status].label}</span>
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

function Toasts() {
  const [items, setItems] = useState([]);
  useEffect(() => onToast((t) => {
    setItems((x) => [...x, t]);
    setTimeout(() => setItems((x) => x.filter((i) => i.id !== t.id)), 4500);
  }), []);
  return <div className="toasts">{items.map((t) => <div key={t.id} className={'toast ' + t.type}>{t.message}</div>)}</div>;
}

// se algo quebrar numa tela, mostra um aviso em vez de deixar tudo em branco
class ErrorBoundary extends React.Component {
  constructor(p) { super(p); this.state = { err: null }; }
  static getDerivedStateFromError(err) { return { err }; }
  componentDidCatch(err) { console.error(err); }
  render() {
    if (!this.state.err) return this.props.children;
    return (
      <div className="page"><div className="warn-box" style={{ padding: 16 }}>
        <b>Ops, algo deu errado nesta tela.</b>
        <p className="small muted" style={{ margin: '6px 0 10px' }}>{String(this.state.err?.message || this.state.err)}</p>
        <button className="btn sm" onClick={() => this.setState({ err: null })}>Tentar de novo</button>{' '}
        <button className="btn sm" onClick={() => window.location.reload()}>Recarregar a página</button>
      </div></div>
    );
  }
}
