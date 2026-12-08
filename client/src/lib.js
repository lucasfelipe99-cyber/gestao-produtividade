import { useEffect, useState, useCallback, useRef } from 'react';

// ---------- API ----------
// cliente ativo no seletor do topo (como no Marketplace Dashboard): o servidor mostra só os dados dele
let ACTIVE_CLIENT = (() => { try { return localStorage.getItem('cliente.ativo') || ''; } catch { return ''; } })();
export const getActiveClient = () => ACTIVE_CLIENT;
export function setActiveClient(id) {
  ACTIVE_CLIENT = id ? String(id) : '';
  try { localStorage.setItem('cliente.ativo', ACTIVE_CLIENT); } catch { /* */ }
  listeners.forEach((fn) => fn('local'));
}
// versão no topo: Assessoria (o sistema completo de sempre), Consultoria (simplificada) ou Todos
let ACTIVE_MODE = (() => { try { return localStorage.getItem('modo.ativo') || 'assessoria'; } catch { return 'assessoria'; } })();
const modeListeners = new Set();
export const getActiveMode = () => ACTIVE_MODE;
export const onModo = (fn) => { modeListeners.add(fn); return () => modeListeners.delete(fn); };
export function setActiveMode(m) {
  if (m === ACTIVE_MODE) return;
  ACTIVE_MODE = m;
  try { localStorage.setItem('modo.ativo', m); } catch { /* */ }
  // trocou a versão: o cliente escolhido pode não existir nela
  ACTIVE_CLIENT = ''; try { localStorage.setItem('cliente.ativo', ''); } catch { /* */ }
  modeListeners.forEach((fn) => fn(m));
  listeners.forEach((fn) => fn('local'));
}
export async function api(path, { method = 'GET', body } = {}) {
  const headers = {};
  if (body) headers['Content-Type'] = 'application/json';
  if (ACTIVE_CLIENT) headers['X-Client'] = ACTIVE_CLIENT;
  if (ACTIVE_MODE && ACTIVE_MODE !== 'assessoria') headers['X-Modo'] = ACTIVE_MODE;
  const res = await fetch('/api' + path, {
    method,
    credentials: 'same-origin',
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = res.headers.get('content-type')?.includes('json') ? await res.json() : null;
  if (!res.ok) {
    const err = new Error(data?.error || 'Erro de comunicação com o servidor');
    err.status = res.status;
    throw err;
  }
  return data;
}

// ---------- Tempo real ----------
const listeners = new Set();
let source;
export function connectLive() {
  if (source) return;
  source = new EventSource('/api/stream');
  // o servidor diz o tipo da mudança (gc = agentes, ads = anúncios, …): cada tela só recarrega o que for dela
  source.onmessage = (e) => { let t = 'changed'; try { t = JSON.parse(e.data).type || 'changed'; } catch { /* */ } listeners.forEach((fn) => fn(t)); };
}
export function disconnectLive() { source?.close(); source = null; }
export function onLive(fn) { listeners.add(fn); return () => listeners.delete(fn); }
export function emitLocal() { listeners.forEach((fn) => fn('local')); }

// Busca dados e refaz automaticamente quando algo muda no servidor.
// live: lista de tipos de mudança que fazem esta busca recarregar (ex.: ['gc']). Sem ela, recarrega em qualquer mudança,
// menos as dos agentes (gc) e dos anúncios (ads), que são muitas e pesadas: só as telas que mostram isso pedem.
// Mudanças feitas nesta tela (emitLocal) e a troca de cliente sempre recarregam.
const IGNORA_POR_PADRAO = ['gc', 'ads'];
export function useData(path, deps = [], { live } = {}) {
  const liveRef = useRef(live);
  liveRef.current = live;
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(true);
  const pathRef = useRef(path);
  pathRef.current = path;
  const load = useCallback(async () => {
    if (!pathRef.current) return;
    try {
      const d = await api(pathRef.current);
      setData(d); setError(null);
    } catch (e) { setError(e.message); } finally { setLoading(false); }
  }, []);
  useEffect(() => { setLoading(true); load(); }, [path, ...deps]); // eslint-disable-line
  useEffect(() => {
    let t;
    const off = onLive((tipo) => {
      const l = liveRef.current;
      if (tipo && tipo !== 'local' && (l ? !l.includes(tipo) : IGNORA_POR_PADRAO.includes(tipo))) return;
      clearTimeout(t); t = setTimeout(load, 250);
    });
    return () => { off(); clearTimeout(t); };
  }, [load]);
  return { data, error, loading, reload: load, setData };
}

export function useTick(ms = 1000, enabled = true) {
  const [, set] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    const id = setInterval(() => set((x) => x + 1), ms);
    return () => clearInterval(id);
  }, [ms, enabled]);
}

// ---------- Toasts ----------
const toastListeners = new Set();
export function toast(message, type = 'info') { toastListeners.forEach((fn) => fn({ id: Math.random(), message, type })); }
export function onToast(fn) { toastListeners.add(fn); return () => toastListeners.delete(fn); }

// ---------- Rótulos e cores (padrão Monday) ----------
export const STATUS = {
  not_started: { label: 'Não iniciada', color: '#c4c4c4' },
  in_progress: { label: 'Em andamento', color: '#fdab3d' },
  paused: { label: 'Pausada', color: '#a25ddc' },
  done: { label: 'Concluída', color: '#00c875' },
  late: { label: 'Não realizada', color: '#5f6377' },
  cancelled: { label: 'Cancelada', color: '#676879' },
};
export const STATUS_ORDER = ['late', 'in_progress', 'paused', 'not_started', 'done', 'cancelled'];
export const KIND = { daily: 'Diária', weekly: 'Semanal', oneoff: 'Pontual' };
export const PRIORITY = {
  urgent: { label: 'Urgente', color: '#333333' },
  high: { label: 'Alta', color: '#401694' },
  medium: { label: 'Média', color: '#5559df' },
  low: { label: 'Baixa', color: '#579bfc' },
};
export const ACTIONS = {
  created: 'criou a tarefa', created_by_recurrence: 'gerou pela recorrência', started: 'iniciou a tarefa', resumed: 'retomou a tarefa',
  reopened: 'reabriu a tarefa', paused: 'pausou a tarefa', finished: 'finalizou a tarefa', manual_time: 'lançou horário manual',
  status_changed: 'alterou o status', updated: 'editou a tarefa', cancelled: 'cancelou a tarefa', deleted: 'excluiu a tarefa',
  rolled_over: 'transferiu para o próximo dia útil', marked_late: 'marcou como não realizada',
  note_added: 'registrou uma observação', time_removed: 'removeu um registro de tempo',
  subtask_added: 'adicionou a subtarefa', subtask_started: 'iniciou a subtarefa', subtask_finished: 'concluiu a subtarefa',
  subtask_reopened: 'reabriu a subtarefa', subtask_removed: 'removeu a subtarefa',
  series_updated: 'aplicou as alterações às próximas ocorrências de', recurrence_stopped: 'encerrou uma recorrência',
  partner_added: 'adicionou um parceiro em', partner_delivered: 'concluiu sua entrega para', partner_removed: 'removeu uma entrega de parceiro de',
  removed_from_day: 'tirou do dia a tarefa',
};
export const FIELD = {
  title: 'Nome', description: 'Descrição', assignee_id: 'Responsável', team_id: 'Equipe', category_id: 'Categoria', shared: 'Compartilhada',
  business_id: 'Empresa', channel_id: 'Canal',
  priority: 'Prioridade', status: 'Status', due_date: 'Data', scheduled_time: 'Horário', estimated_minutes: 'Tempo estimado', notes: 'Observações', kind: 'Tipo',
};
export const PALETTE = ['#0073ea', '#00c875', '#fdab3d', '#e2445c', '#a25ddc', '#579bfc', '#ff642e', '#037f4c', '#ffcb00', '#bb3354', '#784bd1', '#66ccff'];

// ---------- Datas e durações ----------
const pad = (n) => String(n).padStart(2, '0');
export const toISODate = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const parseDate = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
export const addDays = (s, n) => { const d = parseDate(s); d.setDate(d.getDate() + n); return toISODate(d); };
export const weekStart = (s) => { const d = parseDate(s); const w = d.getDay(); d.setDate(d.getDate() + (w === 0 ? -6 : 1 - w)); return toISODate(d); };
export const monthStart = (s) => s.slice(0, 8) + '01';
export const monthEnd = (s) => { const d = parseDate(monthStart(s)); d.setMonth(d.getMonth() + 1); d.setDate(0); return toISODate(d); };
const WD = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];
const MONTHS = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
export const fmtDate = (s) => (s ? `${s.slice(8, 10)}/${s.slice(5, 7)}` : '—');
export const fmtDateFull = (s) => (s ? `${s.slice(8, 10)}/${s.slice(5, 7)}/${s.slice(0, 4)}` : '—');
export const fmtWeekday = (s) => WD[parseDate(s).getDay()];
export const fmtMonth = (s) => `${MONTHS[parseDate(s).getMonth()]} ${s.slice(0, 4)}`;
export const fmtDateLong = (s) => { const d = parseDate(s); return `${WD[d.getDay()]}, ${d.getDate()} de ${MONTHS[d.getMonth()]}`; };
export const fmtDateTime = (iso) => { if (!iso) return '—'; const d = new Date(iso); return `${pad(d.getDate())}/${pad(d.getMonth() + 1)} ${pad(d.getHours())}:${pad(d.getMinutes())}`; };
export const fmtTime = (t) => (t ? t.slice(0, 5) : '');
export function fmtDur(sec) {
  sec = Math.max(0, Math.round(sec || 0));
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60);
  if (h) return `${h}h ${pad(m)}m`;
  if (m) return `${m}m`;
  return sec ? `${sec}s` : '0m';
}
export const fmtMin = (min) => fmtDur((min || 0) * 60);
export function fmtClock(sec) {
  sec = Math.max(0, Math.floor(sec));
  return `${pad(Math.floor(sec / 3600))}:${pad(Math.floor((sec % 3600) / 60))}:${pad(sec % 60)}`;
}
export const liveSeconds = (t) => (t.tracked_seconds || 0) + (t.active_started_at ? Math.max(0, (Date.now() - new Date(t.active_started_at)) / 1000) : 0);
export const toLocalInput = (d) => `${toISODate(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
export const initials = (name = '') => name.split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0].toUpperCase()).join('');
export const colorFor = (id) => PALETTE[(id || 0) % PALETTE.length];
export const pctColor = (p, target = 90) => (p >= target ? '#00c875' : p >= target * 0.7 ? '#fdab3d' : '#e2445c');

// Abas que o administrador pode liberar para cada colaborador
export const TABS = [
  ['anuncios', 'Anúncios e Produtos por canal'], ['contas', 'Agentes'], ['projetos', 'Projetos'],
  ['tarefas', 'Tarefas'], ['clientes', 'Clientes (comentários e reuniões)'],
];
export const CLIENT_TABS = [['resumo', 'Resumo'], ['anuncios', 'Anúncios e Produtos por canal'], ['projetos', 'Projetos']];
// abas da versão Consultoria (o administrador escolhe quais cada colaborador vê)
export const CONS_TABS = [['resumo', 'Resumo'], ['anuncios', 'Anúncios'], ['tarefas', 'Tarefas'], ['clientes', 'Clientes']];
export const ALUNO_TABS = ['resumo', 'anuncios', 'tarefas', 'conta'];
export const canTab = (me, tab) => {
  if (me.modo === 'consultoria') {
    if (me.role === 'client') return ALUNO_TABS.includes(tab);
    if (!CONS_TABS.some(([k]) => k === tab)) return false;
    return me.role === 'admin' || (me.tabs_consultoria || []).includes(tab);
  }
  if (me.role === 'admin') return true;
  if (me.role === 'client') return (me.allowed_tabs || CLIENT_TABS.map(([k]) => k)).includes(tab);
  return tab === 'resumo' || !me.allowed_tabs || me.allowed_tabs.includes(tab);
};
export const COMMON_CHANNELS = [
  ['Mercado Livre', '#ffcb00'], ['Shopee', '#ff642e'], ['Amazon', '#232f3e'], ['Magalu', '#0086ff'], ['Americanas', '#e60014'],
  ['Shein', '#222222'], ['TikTok Shop', '#fe2c55'], ['Loja própria', '#00c875'],
];

// cor de texto que vem por parâmetro: no modo noturno usa a versão clara (tema-cores.css), senão a própria cor
export const corTexto = (c) => (c ? `var(--tx-${String(c).replace('#', '').toLowerCase()}, ${c})` : 'var(--text)');
