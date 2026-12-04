import React, { useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, useData, toast, emitLocal, toISODate, fmtDate } from '../lib.js';
import { Icon, Avatar, Modal, Field, Loading, Empty } from '../ui.jsx';
import { useApp } from '../App.jsx';
import { OkrSelect } from '../components/TaskForm.jsx';
import { usePeople, weightsFor, scoreOf, levelOf, CHECKS, CURVE, curveOf } from './Ads.jsx';

export const PSTATUS = {
  planejado: ['Planejado', '#579bfc'], andamento: ['Em andamento', '#fdab3d'], pausado: ['Pausado', '#9aa0b4'],
  concluido: ['Concluído', '#00c875'], cancelado: ['Cancelado', '#c4c4c4'],
};
const today = () => toISODate(new Date());
const late = (d, st) => d && st !== 'done' && d < today();
const pct = (d, t) => (t ? Math.round((d / t) * 100) : 0);
const fmtFull = (d) => (d ? `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}` : '—');

function Progress({ done, total, color = '#00c875' }) {
  const p = pct(done, total);
  return <span className="pj-prog" title={`${done} de ${total} tarefas`}><span className="trk"><i style={{ width: `${p}%`, background: color }} /></span><b>{p}%</b></span>;
}

// ---------------- lista de projetos ----------------
export default function Projects() {
  const { me, businesses } = useApp();
  const people = usePeople();
  const { data } = useData('/projects');
  const [tab, setTab] = useState('projetos');
  const [biz, setBiz] = useState('');
  const [st, setSt] = useState('ativos');
  const [owner, setOwner] = useState('');
  const [creating, setCreating] = useState(false);
  const [wa, setWa] = useState(false);
  const nav = useNavigate();
  if (!data) return <Loading />;
  const list = data.filter((p) => (!biz || p.business_id === Number(biz))
    && (st === 'todos' || (st === 'ativos' ? !['concluido', 'cancelado'].includes(p.status) : p.status === st))
    && (!owner || p.owner_id === Number(owner)));
  const active = data.filter((p) => !['concluido', 'cancelado'].includes(p.status));
  return (
    <div>
      <div className="page-head">
        <div><h1>Projetos</h1><p className="muted">Projetos por cliente: etapas, tarefas com responsável e prazo, e os anúncios envolvidos</p></div>
        <div className="row gap-s">
          <button className="btn wa-btn" onClick={() => setWa(true)}><WaIcon /> Cobrança no WhatsApp</button>
          <button className="btn primary" onClick={() => setCreating(true)}><Icon name="plus" size={15} /> Novo projeto</button>
        </div>
      </div>
      <div className="ads-kpis" style={{ marginBottom: 12 }}>
        <div className="kp"><small>Projetos ativos</small><b>{active.length}</b></div>
        <div className="kp" style={{ '--kc': '#e2445c' }}><small>Com tarefas atrasadas</small><b>{active.filter((p) => p.tasks_late).length}</b><span>{active.reduce((a, p) => a + p.tasks_late, 0)} tarefa(s)</span></div>
        <div className="kp" style={{ '--kc': '#fdab3d' }}><small>Prazo vencido</small><b>{active.filter((p) => p.due_date && p.due_date < today()).length}</b></div>
        <div className="kp" style={{ '--kc': '#00c875' }}><small>Concluídos</small><b>{data.filter((p) => p.status === 'concluido').length}</b></div>
      </div>
      <div className="mini-seg" style={{ marginBottom: 12 }}>
        <button className={tab === 'projetos' ? 'on' : ''} onClick={() => setTab('projetos')}>Projetos</button>
        <button className={tab === 'gantt' ? 'on' : ''} onClick={() => setTab('gantt')}>Cronograma (Gantt)</button>
        <button className={tab === 'minhas' ? 'on' : ''} onClick={() => setTab('minhas')}>Minhas tarefas</button>
      </div>
      {tab === 'gantt' ? <Gantt /> : tab === 'minhas' ? <MyTasks me={me} people={people} /> : (<>
        <div className="ads-filters" style={{ marginBottom: 12 }}>
          <select value={biz} onChange={(e) => setBiz(e.target.value)}><option value="">Todos os clientes</option>{businesses.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select>
          <select value={st} onChange={(e) => setSt(e.target.value)}>
            <option value="ativos">Ativos</option><option value="todos">Todos</option>{Object.entries(PSTATUS).map(([k, [l]]) => <option key={k} value={k}>{l}</option>)}
          </select>
          <select value={owner} onChange={(e) => setOwner(e.target.value)}><option value="">Todos os responsáveis</option>{people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
        </div>
        {!list.length ? <Empty>Nenhum projeto {data.length ? 'com esses filtros' : 'ainda — crie o primeiro em "Novo projeto"'}.</Empty> : (
          <div className="pj-grid">
            {list.map((p) => (
              <Link key={p.id} to={`/projetos/${p.id}`} className="pj-card" style={{ '--c': p.business_color || '#0073ea' }}>
                <div className="pj-top"><span className="pj-client"><i />{p.business_name}</span><span className="pill sm" style={{ background: PSTATUS[p.status][1] }}>{PSTATUS[p.status][0]}</span></div>
                <h3>{p.name}</h3>
                <Progress done={p.tasks_done} total={p.tasks_total} />
                <div className="pj-stages">{p.stages.map((s) => <span key={s.id} title={`${s.name}: ${s.done}/${s.total}`} className={s.total && s.done === s.total ? 'full' : s.done ? 'part' : ''}>{s.name}</span>)}</div>
                <div className="pj-foot">
                  {p.owner_name && <span className="row gap-s"><Avatar name={p.owner_name} id={p.owner_id} size={20} />{p.owner_name.split(' ')[0]}</span>}
                  <span className={p.due_date && p.due_date < today() && !['concluido', 'cancelado'].includes(p.status) ? 'late' : 'muted'}>Prazo {fmtFull(p.due_date)}</span>
                  {p.tasks_late > 0 && <span className="late">{p.tasks_late} atrasada(s)</span>}
                  {p.ads_count > 0 && <span className="muted">{p.ads_count} anúncio(s)</span>}
                </div>
              </Link>
            ))}
          </div>
        )}
      </>)}
      {creating && <NewProject onClose={() => setCreating(false)} people={people} onCreated={(id) => nav(`/projetos/${id}`)} />}
      {wa && <WhatsCobranca onClose={() => setWa(false)} people={people} business={biz} />}
    </div>
  );
}

function MyTasks({ me, people }) {
  const { isAdmin } = useApp();
  const [who, setWho] = useState('');
  const { data } = useData(`/projects/my-tasks${who ? `?user=${who}` : ''}`);
  const toggle = async (t) => { try { await api(`/project-tasks/${t.id}`, { method: 'PATCH', body: { status: 'done' } }); toast('Tarefa concluída', 'success'); emitLocal(); } catch (e) { toast(e.message, 'error'); } };
  return (
    <div>
      {isAdmin && <select value={who} onChange={(e) => setWho(e.target.value)} style={{ marginBottom: 10 }}><option value="">Minhas tarefas</option>{people.filter((p) => p.id !== me.id).map((p) => <option key={p.id} value={p.id}>Tarefas de {p.name}</option>)}</select>}
      {!data ? <Loading /> : !data.length ? <Empty>Nenhuma tarefa de projeto em aberto.</Empty> : (
        <div className="card">
          {data.map((t) => (
            <div key={t.id} className={'pj-task' + (late(t.due_date, t.status) ? ' is-late' : '')}>
              <button className="pj-check" title="Concluir" onClick={() => toggle(t)} />
              <div className="grow"><b>{t.title}</b><div className="small muted"><Link to={`/projetos/${t.project_id}`}>{t.project_name}</Link> · {t.business_name}{t.stage_name ? ` · ${t.stage_name}` : ''}</div></div>
              <span className={late(t.due_date, t.status) ? 'late' : 'muted'}>{t.due_date ? fmtFull(t.due_date) : 'sem prazo'}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function NewProject({ onClose, people, onCreated }) {
  const { me, businesses } = useApp();
  const { data: tpls } = useData('/projects/templates');
  const [f, setF] = useState({ business_id: '', name: '', template: 'entrada', owner_id: String(me.id), start_date: today(), due_date: '', description: '' });
  const [busy, setBusy] = useState(false);
  const s = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const save = async () => {
    setBusy(true);
    try { const r = await api('/projects', { method: 'POST', body: f }); toast('Projeto criado', 'success'); emitLocal(); onClose(); onCreated(r.id); }
    catch (e) { toast(e.message, 'error'); } finally { setBusy(false); }
  };
  return (
    <Modal title="Novo projeto" onClose={onClose} wide footer={<><button className="btn" onClick={onClose}>Cancelar</button><button className="btn primary" disabled={busy || !f.business_id || !f.name.trim()} onClick={save}>Criar projeto</button></>}>
      <div className="grid2">
        <Field label="Cliente"><select value={f.business_id} onChange={s('business_id')}><option value="">Escolha…</option>{businesses.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select></Field>
        <Field label="Nome do projeto"><input value={f.name} onChange={s('name')} placeholder="Ex.: Black Friday 2026" /></Field>
        <Field label="Responsável pelo projeto"><select value={f.owner_id} onChange={s('owner_id')}>{people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>
        <div className="grid2"><Field label="Início"><input type="date" value={f.start_date} onChange={s('start_date')} /></Field><Field label="Prazo final"><input type="date" value={f.due_date} onChange={s('due_date')} /></Field></div>
      </div>
      <Field label="Modelo (etapas e tarefas iniciais — dá para editar tudo depois)">
        <div className="tpl-grid">
          {(tpls || []).map((t) => (
            <label key={t.key} className={'tpl' + (f.template === t.key ? ' on' : '')}>
              <input type="radio" checked={f.template === t.key} onChange={() => setF({ ...f, template: t.key })} />
              <b>{t.name}</b><small>{t.stages.map((x) => x.name).join(' → ')}</small>
            </label>
          ))}
        </div>
      </Field>
      <Field label="Descrição / objetivo"><textarea rows={3} value={f.description} onChange={s('description')} /></Field>
    </Modal>
  );
}

// ---------------- detalhe do projeto ----------------
export function ProjectDetail() {
  const { id } = useParams();
  const { me, isAdmin, channels } = useApp();
  const people = usePeople();
  const { data: p, reload } = useData(`/projects/${id}`);
  const ads = useData('/ads');
  const sales = useData('/sales/summary');
  const [linking, setLinking] = useState(false);
  const [newStage, setNewStage] = useState('');
  const [view, setView] = useState(() => { try { return localStorage.getItem(`pj.view.${me.id}`) || 'lista'; } catch { return 'lista'; } });
  const changeView = (v) => { setView(v); try { localStorage.setItem(`pj.view.${me.id}`, v); } catch { /* */ } };
  const [wa, setWa] = useState(false);
  const nudgeAll = async () => { const r = await call(`/projects/${p.id}/nudge`, 'POST'); if (r) toast(r.notified ? `Cobrança enviada no sistema para ${r.notified} pessoa(s)` : 'Ninguém com tarefa atrasada ou vencendo hoje', r.notified ? 'success' : 'info'); };
  const nav = useNavigate();
  const call = async (path, method, body) => { try { const r = await api(path, { method, body }); emitLocal(); return r; } catch (e) { toast(e.message, 'error'); reload(); return null; } };
  const canManage = p && (isAdmin || p.owner_id === me.id || p.created_by === me.id);
  const linked = useMemo(() => {
    if (!p || !ads.data) return [];
    const sd = sales.data || { ads: {}, ref: {}, settings: { a: 80, b: 95 } };
    const rows = ads.data.ads.filter((a) => a.business_id === p.business_id).map((a) => { const sc = scoreOf(a, weightsFor(ads.data, a.channel_id, a.classification)); const v = sd.ads[a.id]; return { ...a, ...sc, fat: v?.fat || 0 }; });
    const cv = sd.ref[p.business_id] ? curveOf(rows, (r) => r.business_id, sd.settings || { a: 80, b: 95 }) : new Map();
    return rows.filter((a) => p.ad_ids.includes(a.id)).map((a) => ({ ...a, curva: cv.get(a.id) || null }));
  }, [p, ads.data, sales.data]);
  if (!p) return <Loading />;
  const total = p.tasks.length, doneN = p.tasks.filter((t) => t.status === 'done').length;
  const stages = [...p.stages, ...(p.tasks.some((t) => !t.stage_id) ? [{ id: null, name: 'Sem etapa' }] : [])];
  const avgScore = linked.length ? Math.round(linked.filter((a) => a.score != null).reduce((x, a) => x + a.score, 0) / Math.max(1, linked.filter((a) => a.score != null).length)) : null;
  return (
    <div className="pj-detail">
      <div className="row gap-s small" style={{ marginBottom: 6 }}><Link to="/projetos">← Projetos</Link><span className="muted">/ {p.business_name}</span></div>
      <div className="pj-head" style={{ '--c': p.business_color || '#0073ea' }}>
        <div className="grow">
          {canManage ? <input className="pj-title" defaultValue={p.name} onBlur={(e) => e.target.value.trim() && e.target.value !== p.name && call(`/projects/${p.id}`, 'PATCH', { name: e.target.value })} /> : <h1>{p.name}</h1>}
          <div className="pj-meta">
            <span className="pj-client"><i />{p.business_name}</span>
            <select disabled={!canManage} value={p.status} onChange={(e) => call(`/projects/${p.id}`, 'PATCH', { status: e.target.value })} className="st-sel" style={{ '--sc': PSTATUS[p.status][1] }}>
              {Object.entries(PSTATUS).map(([k, [l]]) => <option key={k} value={k}>{l}</option>)}</select>
            <label>Responsável <select disabled={!canManage} value={p.owner_id || ''} onChange={(e) => call(`/projects/${p.id}`, 'PATCH', { owner_id: e.target.value || null })}><option value="">—</option>{people.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
            <label>Início <input type="date" disabled={!canManage} value={p.start_date || ''} onChange={(e) => call(`/projects/${p.id}`, 'PATCH', { start_date: e.target.value })} /></label>
            <label title="As tarefas do projeto contam no progresso deste resultado-chave">🎯 OKR <OkrSelect value={p.kr_id || ''} business={p.business_id} onChange={(v) => canManage && call(`/projects/${p.id}`, 'PATCH', { kr_id: v })} /></label>
            <label className={p.due_date && p.due_date < today() && !['concluido', 'cancelado'].includes(p.status) ? 'late' : ''}>Prazo <input type="date" disabled={!canManage} value={p.due_date || ''} onChange={(e) => call(`/projects/${p.id}`, 'PATCH', { due_date: e.target.value })} /></label>
          </div>
        </div>
        <div className="pj-side">
          <Progress done={doneN} total={total} />
          <small className="muted">{doneN} de {total} tarefas · {p.tasks.filter((t) => late(t.due_date, t.status)).length} atrasada(s)</small>
          {canManage && <button className="link small danger-link" onClick={async () => { if (confirm('Arquivar este projeto? Ele sai da lista, mas fica guardado.')) { await call(`/projects/${p.id}`, 'PATCH', { archived: true }); nav('/projetos'); } }}>Arquivar projeto</button>}
        </div>
      </div>
      <textarea className="pj-desc" placeholder="Descrição / objetivo do projeto…" defaultValue={p.description || ''} disabled={!canManage} rows={2}
        onBlur={(e) => e.target.value !== (p.description || '') && call(`/projects/${p.id}`, 'PATCH', { description: e.target.value })} />

      <div className="pj-toolbar">
        <div className="mini-seg"><button className={view === 'lista' ? 'on' : ''} onClick={() => changeView('lista')}>Lista por etapa</button><button className={view === 'kanban' ? 'on' : ''} onClick={() => changeView('kanban')}>Kanban</button></div>
        <span className="grow" />
        <button className="btn sm" onClick={nudgeAll} title="Manda uma notificação no sistema para quem tem tarefa atrasada ou vencendo hoje"><Icon name="bell" size={14} /> Cobrar atrasadas no sistema</button>
        <button className="btn sm wa-btn" onClick={() => setWa(true)}><WaIcon /> Cobrança no WhatsApp</button>
      </div>
      {view === 'kanban' ? <Kanban p={p} people={people} call={call} /> : (
      <div className="pj-stages-list">
        {stages.map((s, si) => {
          const ts = p.tasks.filter((t) => (t.stage_id || null) === s.id);
          const d = ts.filter((t) => t.status === 'done').length;
          return (
            <div key={s.id ?? 'none'} className="pj-stage">
              <div className="pj-stage-head">
                <span className="pj-num">{s.id ? si + 1 : '–'}</span>
                {s.id ? <input className="pj-stage-name" defaultValue={s.name} onBlur={(e) => e.target.value.trim() && e.target.value !== s.name && call(`/project-stages/${s.id}`, 'PATCH', { name: e.target.value })} /> : <b>{s.name}</b>}
                <Progress done={d} total={ts.length} color={ts.length && d === ts.length ? '#00c875' : '#579bfc'} />
                {s.id && <label className="small muted">Prazo da etapa <input type="date" value={s.due_date || ''} onChange={(e) => call(`/project-stages/${s.id}`, 'PATCH', { due_date: e.target.value })} /></label>}
                <span className="grow" />
                {s.id && <><button className="icon-mini" title="Subir etapa" onClick={() => call(`/project-stages/${s.id}`, 'PATCH', { move: -1 })}>▲</button><button className="icon-mini" title="Descer etapa" onClick={() => call(`/project-stages/${s.id}`, 'PATCH', { move: 1 })}>▼</button></>}
                {s.id && canManage && <button className="icon-mini" title="Excluir etapa (as tarefas passam para a primeira etapa)" onClick={() => confirm(`Excluir a etapa "${s.name}"? As tarefas dela não se perdem: passam para outra etapa.`) && call(`/project-stages/${s.id}`, 'DELETE')}>✕</button>}
              </div>
              {ts.map((t) => <TaskRow key={t.id} t={t} people={people} call={call} stages={p.stages} />)}
              {s.id && <AddTask onAdd={(title) => call(`/projects/${p.id}/tasks`, 'POST', { title, stage_id: s.id })} />}
            </div>
          );
        })}
        <div className="pj-add-stage">
          <input placeholder="+ Nova etapa (Enter)" value={newStage} onChange={(e) => setNewStage(e.target.value)}
            onKeyDown={async (e) => { if (e.key === 'Enter' && newStage.trim()) { await call(`/projects/${p.id}/stages`, 'POST', { name: newStage }); setNewStage(''); } }} />
        </div>
      </div>)}

      <div className="card pad pj-ads">
        <div className="row gap wrap" style={{ marginBottom: 8 }}>
          <h3 style={{ margin: 0 }}>Anúncios do projeto</h3>
          <span className="muted small">{linked.length} anúncio(s){avgScore != null ? ` · pontuação média ${avgScore}` : ''} · faturamento no mês {linked.reduce((x, a) => x + a.fat, 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL', maximumFractionDigits: 0 })}</span>
          <span className="grow" />
          <button className="btn sm" onClick={() => setLinking(true)}><Icon name="plus" size={14} /> Ligar anúncios</button>
        </div>
        {!linked.length ? <p className="muted small">Ligue os anúncios envolvidos (por SKU ou escolhendo na lista) para acompanhar o checklist e as vendas deles aqui.</p> : (
          <div className="sheet-wrap" style={{ maxHeight: 420, minHeight: 0 }}>
            <table className="sheet pj-ad-table">
              <thead><tr><th>Canal</th><th>SKU</th><th>Anúncio</th><th>Curva</th><th>Faturamento</th><th>Pontuação</th>{CHECKS.map(([k, l, , pl]) => <th key={k} className="chk-h" style={{ '--pc': { estrutura: '#579bfc', publicidade: '#00c875', comercial: '#fdab3d' }[pl] }} title={l}>{l}</th>)}<th /></tr></thead>
              <tbody>{linked.map((a) => {
                const ch = channels.find((c) => c.id === a.channel_id); const lv = levelOf(a.score);
                return (
                  <tr key={a.id}>
                    <td>{ch && <span className="chan" style={{ background: ch.color }}>{ch.name}</span>}</td>
                    <td className="mono">{a.sku}</td>
                    <td className="mono small">{a.link ? <a href={a.link} target="_blank" rel="noreferrer">{a.ad_code || 'link'}</a> : a.ad_code || <span className="muted">sem ID</span>}</td>
                    <td>{a.curva ? <span className="curve" style={{ '--cc': CURVE[a.curva][1] }}>{a.curva === 'S' ? '—' : a.curva}</span> : '—'}</td>
                    <td className="num">{a.fat ? a.fat.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL', maximumFractionDigits: 0 }) : '—'}</td>
                    <td><b style={{ color: lv?.[2] }}>{a.score ?? '—'}</b></td>
                    {CHECKS.map(([k]) => { const s = a.checks?.[k]?.s; return <td key={k} className="ck-c"><span className={'ck' + (s === 'ok' ? ' ok' : s === 'na' ? ' na' : ' pend')}>{s === 'ok' ? '✓' : s === 'na' ? 'N/A' : ''}</span></td>; })}
                    <td><button className="icon-mini" title="Tirar do projeto" onClick={() => call(`/projects/${p.id}/ads/${a.id}`, 'DELETE')}>✕</button></td>
                  </tr>
                );
              })}</tbody>
            </table>
          </div>
        )}
        {linked.length > 0 && <p className="muted small" style={{ margin: '6px 0 0' }}>O checklist é marcado na aba Anúncios — aqui é só o acompanhamento.</p>}
      </div>
      {wa && <WhatsCobranca onClose={() => setWa(false)} people={people} project={p} />}
      {linking && <LinkAds p={p} ads={ads.data} onClose={() => setLinking(false)} channels={channels} />}
    </div>
  );
}

function TaskRow({ t, people, call, stages }) {
  const [open, setOpen] = useState(false);
  const isLate = late(t.due_date, t.status);
  return (
    <div className={'pj-task' + (t.status === 'done' ? ' done' : '') + (isLate ? ' is-late' : '')}>
      <button className={'pj-check' + (t.status === 'done' ? ' on' : t.status === 'doing' ? ' doing' : '')} title={t.status === 'done' ? 'Reabrir' : 'Concluir'}
        onClick={() => call(`/project-tasks/${t.id}`, 'PATCH', { status: t.status === 'done' ? 'todo' : 'done' })}>{t.status === 'done' ? '✓' : ''}</button>
      <div className="grow">
        <input className="pj-task-title" defaultValue={t.title} onBlur={(e) => e.target.value.trim() && e.target.value !== t.title && call(`/project-tasks/${t.id}`, 'PATCH', { title: e.target.value })} />
        {t.status === 'done' && t.done_by_name && <small className="muted"> feito por {t.done_by_name.split(' ')[0]} em {fmtDate(String(t.done_at).slice(0, 10))}</small>}
        {(open || t.notes) && <textarea className="pj-notes" rows={open ? 2 : 1} placeholder="Observações…" defaultValue={t.notes || ''} onBlur={(e) => e.target.value !== (t.notes || '') && call(`/project-tasks/${t.id}`, 'PATCH', { notes: e.target.value })} />}
      </div>
      {t.status !== 'done' && <button className={'pj-doing' + (t.status === 'doing' ? ' on' : '')} onClick={() => call(`/project-tasks/${t.id}`, 'PATCH', { status: t.status === 'doing' ? 'todo' : 'doing' })}>{t.status === 'doing' ? 'Fazendo' : 'A fazer'}</button>}
      <Assignees ids={t.assignee_ids || []} people={people} onChange={(ids) => call(`/project-tasks/${t.id}`, 'PATCH', { assignee_ids: ids })} />
      <input type="date" className="pj-date pj-start" value={t.start_date || ''} max={t.due_date || undefined} title="Início" onChange={(e) => call(`/project-tasks/${t.id}`, 'PATCH', { start_date: e.target.value })} />
      <span className="muted small">→</span>
      <input type="date" className={'pj-date' + (isLate ? ' late' : '')} value={t.due_date || ''} min={t.start_date || undefined} title={isLate ? 'Atrasada' : 'Finalização (prazo)'} onChange={(e) => call(`/project-tasks/${t.id}`, 'PATCH', { due_date: e.target.value })} />
      {t.original_due_date && t.due_date && t.due_date > t.original_due_date && <span className="tag warn" title={`Prazo original ${fmtFull(t.original_due_date)} · adiada ${t.postpone_count || 1} vez(es)`}>adiada</span>}
      <select className="cell-sel pj-move" value="" title="Mover para outra etapa" onChange={(e) => e.target.value && call(`/project-tasks/${t.id}`, 'PATCH', { stage_id: e.target.value })}>
        <option value="">⇄</option>{stages.filter((s) => s.id !== t.stage_id).map((s) => <option key={s.id} value={s.id}>Mover para: {s.name}</option>)}</select>
      {t.status !== 'done' && (t.assignee_ids || []).length > 0 && <NudgeBtn t={t} />}
      <button className="icon-mini" title="Observações" onClick={() => setOpen(!open)}>✎</button>
      <button className="icon-mini" title="Excluir tarefa" onClick={() => confirm('Excluir esta tarefa?') && call(`/project-tasks/${t.id}`, 'DELETE')}>✕</button>
    </div>
  );
}

function AddTask({ onAdd }) {
  const [v, setV] = useState('');
  return <input className="pj-add-task" placeholder="+ Adicionar tarefa (Enter)" value={v} onChange={(e) => setV(e.target.value)}
    onKeyDown={async (e) => { if (e.key === 'Enter' && v.trim()) { await onAdd(v.trim()); setV(''); } }} />;
}

function LinkAds({ p, ads, onClose, channels }) {
  const [mode, setMode] = useState('sku');
  const [skus, setSkus] = useState('');
  const [q, setQ] = useState('');
  const [sel, setSel] = useState(new Set());
  const [busy, setBusy] = useState(false);
  const pool = (ads?.ads || []).filter((a) => a.business_id === p.business_id && !p.ad_ids.includes(a.id));
  const qn = q.trim().toLowerCase();
  const shown = pool.filter((a) => !qn || [a.sku, a.ad_code, a.title].some((x) => (x || '').toLowerCase().includes(qn))).slice(0, 300);
  const save = async () => {
    setBusy(true);
    try {
      const r = await api(`/projects/${p.id}/ads`, { method: 'POST', body: mode === 'sku' ? { skus } : { ad_ids: [...sel] } });
      toast(`${r.added} anúncio(s) ligado(s) ao projeto`, 'success'); emitLocal(); onClose();
    } catch (e) { toast(e.message, 'error'); } finally { setBusy(false); }
  };
  return (
    <Modal title="Ligar anúncios ao projeto" onClose={onClose} wide
      footer={<><button className="btn" onClick={onClose}>Cancelar</button><button className="btn primary" disabled={busy || (mode === 'sku' ? !skus.trim() : !sel.size)} onClick={save}>Ligar</button></>}>
      <div className="mini-seg" style={{ marginBottom: 10 }}>
        <button className={mode === 'sku' ? 'on' : ''} onClick={() => setMode('sku')}>Por lista de SKUs</button>
        <button className={mode === 'pick' ? 'on' : ''} onClick={() => setMode('pick')}>Escolher na lista</button>
      </div>
      {mode === 'sku' ? (
        <Field label={`SKUs (um por linha, ou separados por vírgula) — liga todos os anúncios desses SKUs em todos os canais de ${p.business_name}`}>
          <textarea rows={8} value={skus} onChange={(e) => setSkus(e.target.value)} placeholder={'YTX14-BS\n12MVA12'} />
        </Field>
      ) : (<>
        <input placeholder="Buscar SKU, ID ou produto…" value={q} onChange={(e) => setQ(e.target.value)} style={{ width: '100%', marginBottom: 8 }} />
        <div className="link-list">
          {shown.map((a) => { const ch = channels.find((c) => c.id === a.channel_id); return (
            <label key={a.id} className="check"><input type="checkbox" checked={sel.has(a.id)} onChange={() => { const s = new Set(sel); s.has(a.id) ? s.delete(a.id) : s.add(a.id); setSel(s); }} />
              {ch && <span className="chan" style={{ background: ch.color }}>{ch.name}</span>} <span className="mono">{a.sku || '—'}</span> <span className="mono muted small">{a.ad_code || 'sem ID'}</span> <span className="ellip small">{a.title}</span></label>
          ); })}
          {!shown.length && <p className="muted small">Nenhum anúncio encontrado.</p>}
        </div>
        <small className="muted">{sel.size} selecionado(s)</small>
      </>)}
    </Modal>
  );
}

// vários responsáveis por tarefa
function Assignees({ ids, people, onChange }) {
  const [open, setOpen] = useState(false);
  const name = (id) => people.find((p) => p.id === id)?.name || '?';
  const toggle = (id) => onChange(ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]);
  return (
    <span className="pj-ass menu-wrap">
      <button className="pj-ass-btn" onClick={() => setOpen(!open)} title={ids.length ? ids.map(name).join(', ') : 'Escolher responsáveis'}>
        {ids.length ? <span className="ava-stack">{ids.slice(0, 4).map((id) => <Avatar key={id} name={name(id)} id={id} size={22} />)}{ids.length > 4 && <i>+{ids.length - 4}</i>}</span> : <span className="muted small">+ responsável</span>}
        {ids.length === 1 && <span className="small">{name(ids[0]).split(' ')[0]}</span>}
      </button>
      {open && (
        <div className="pop-menu right ass-menu" onMouseLeave={() => setOpen(false)}>
          <small className="muted">Responsáveis (pode marcar vários)</small>
          {people.map((p) => <label key={p.id} className="check"><input type="checkbox" checked={ids.includes(p.id)} onChange={() => toggle(p.id)} /> <Avatar name={p.name} id={p.id} size={18} /> {p.name}</label>)}
          {ids.length > 0 && <button className="link small" onClick={() => onChange([])}>Tirar todos</button>}
        </div>
      )}
    </span>
  );
}

const WaIcon = () => <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2zm0 18.2c-1.5 0-3-.4-4.3-1.2l-.3-.2-3 .8.8-2.9-.2-.3A8.2 8.2 0 1 1 12 20.2zm4.5-6.1c-.2-.1-1.5-.7-1.7-.8-.2-.1-.4-.1-.6.1l-.8 1c-.1.2-.3.2-.5.1a6.7 6.7 0 0 1-3.3-2.9c-.3-.4.2-.4.7-1.3.1-.2 0-.3 0-.4l-.8-1.8c-.2-.5-.4-.4-.6-.4h-.5a1 1 0 0 0-.7.3 3 3 0 0 0-.9 2.2 5.2 5.2 0 0 0 1.1 2.8 11.9 11.9 0 0 0 4.6 4c1.7.7 2.3.8 3.2.7.5-.1 1.5-.6 1.7-1.2.2-.6.2-1.1.2-1.2-.1-.1-.2-.2-.5-.3z"/></svg>;

function NudgeBtn({ t }) {
  const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true);
    try { const r = await api(`/project-tasks/${t.id}/nudge`, { method: 'POST', body: {} }); toast(r.notified ? `Cobrança enviada para ${r.notified} pessoa(s)` : 'Você é o único responsável por esta tarefa', r.notified ? 'success' : 'info'); }
    catch (e) { toast(e.message, 'error'); } finally { setBusy(false); }
  };
  return <button className="icon-mini nudge" disabled={busy} title="Cobrar os responsáveis (notificação no sistema)" onClick={go}>🔔</button>;
}

// ---------------- Kanban ----------------
const KCOLS = [['todo', 'A fazer', '#c4c4c4'], ['doing', 'Fazendo', '#fdab3d'], ['done', 'Feito', '#00c875']];
function dueChip(d, st) {
  if (!d) return null;
  const t = today();
  const cls = st === 'done' ? 'ok' : d < t ? 'late' : d === t ? 'today' : '';
  const label = st !== 'done' && d < t ? `Atrasada · ${fmtDate(d)}` : d === t && st !== 'done' ? 'Vence hoje' : fmtDate(d);
  return <span className={'due-chip ' + cls}>📅 {label}</span>;
}
function Kanban({ p, people, call }) {
  const [drag, setDrag] = useState(null);
  const [over, setOver] = useState(null);
  const [who, setWho] = useState('');
  const [stage, setStage] = useState('');
  const name = (id) => people.find((x) => x.id === id)?.name || '?';
  const tasks = p.tasks.filter((t) => (!who || (who === 'none' ? !(t.assignee_ids || []).length : (t.assignee_ids || []).includes(Number(who)))) && (!stage || String(t.stage_id) === stage));
  const sortT = (a, b) => (a.due_date || '9999') .localeCompare(b.due_date || '9999') || a.position - b.position;
  const drop = (st) => { if (drag && drag.status !== st) call(`/project-tasks/${drag.id}`, 'PATCH', { status: st }); setDrag(null); setOver(null); };
  return (
    <div>
      <div className="row gap-s wrap" style={{ marginBottom: 8 }}>
        <select className="sm" value={who} onChange={(e) => setWho(e.target.value)}><option value="">Todas as pessoas</option><option value="none">Sem responsável</option>{people.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select>
        <select className="sm" value={stage} onChange={(e) => setStage(e.target.value)}><option value="">Todas as etapas</option>{p.stages.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select>
        <span className="muted small">Arraste os cartões entre as colunas. Ordenados pelo prazo.</span>
      </div>
      <div className="kanban">
        {KCOLS.map(([st, label, color]) => {
          const list = tasks.filter((t) => t.status === st).sort(sortT);
          return (
            <div key={st} className={'kcol' + (over === st ? ' over' : '')} style={{ '--kc': color }}
              onDragOver={(e) => { e.preventDefault(); setOver(st); }} onDragLeave={() => setOver(null)} onDrop={() => drop(st)}>
              <div className="kcol-head"><b>{label}</b><span>{list.length}</span>{st !== 'done' && <small className="late">{list.filter((t) => late(t.due_date, t.status)).length || ''}{list.some((t) => late(t.due_date, t.status)) ? ' atrasada(s)' : ''}</small>}</div>
              <div className="kcol-body">
                {list.map((t) => {
                  const ids = t.assignee_ids || [];
                  const stg = p.stages.find((s) => s.id === t.stage_id);
                  return (
                    <div key={t.id} className={'kcard' + (late(t.due_date, t.status) ? ' is-late' : '')} draggable onDragStart={() => setDrag(t)} onDragEnd={() => { setDrag(null); setOver(null); }}>
                      {stg && <span className="kstage">{stg.name}</span>}
                      <b className={t.status === 'done' ? 'strike' : ''}>{t.title}</b>
                      {t.notes && <small className="muted kn">{t.notes}</small>}
                      <div className="kfoot">
                        {dueChip(t.due_date, t.status)}
                        <span className="grow" />
                        {t.status !== 'done' && ids.length > 0 && <NudgeBtn t={t} />}
                        <span className="ava-stack" title={ids.map(name).join(', ')}>{ids.slice(0, 3).map((id) => <Avatar key={id} name={name(id)} id={id} size={22} />)}{ids.length > 3 && <i>+{ids.length - 3}</i>}</span>
                      </div>
                      <div className="kmove">
                        {KCOLS.filter(([k]) => k !== st).map(([k, l]) => <button key={k} className="link small" onClick={() => call(`/project-tasks/${t.id}`, 'PATCH', { status: k })}>→ {l}</button>)}
                        <input type="date" value={t.due_date || ''} title="Prazo" onChange={(e) => call(`/project-tasks/${t.id}`, 'PATCH', { due_date: e.target.value })} />
                      </div>
                    </div>
                  );
                })}
                {!list.length && <p className="muted small kempty">Arraste uma tarefa para cá</p>}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ---------------- cobrança pronta para o grupo do WhatsApp ----------------
function WhatsCobranca({ onClose, people, project, business }) {
  const { businesses } = useApp();
  const [days, setDays] = useState(3);
  const [biz, setBiz] = useState(business || '');
  const qs = project ? `project=${project.id}` : biz ? `business=${biz}` : '';
  const { data } = useData(`/project-due-tasks?days=${days}${qs ? '&' + qs : ''}`);
  const [edited, setEdited] = useState(null);
  const name = (id) => (people.find((x) => x.id === id)?.name || '?').split(' ')[0];
  const t0 = today();
  const text = useMemo(() => {
    if (!data) return '';
    const hoje = `${t0.slice(8, 10)}/${t0.slice(5, 7)}`;
    const groups = new Map();
    for (const t of data) {
      const ids = t.assignee_ids?.length ? t.assignee_ids : [0];
      for (const id of ids) { const l = groups.get(id) || []; l.push(t); groups.set(id, l); }
    }
    const title = project ? `${project.name} (${project.business_name})` : biz ? `Projetos — ${businesses.find((b) => b.id === Number(biz))?.name}` : 'Projetos';
    if (!data.length) return `✅ *${title}*\nNenhuma tarefa atrasada ou vencendo até ${days ? `daqui ${days} dia(s)` : 'hoje'}. Bom trabalho, time!`;
    const line = (t) => {
      const icon = t.due_date < t0 ? '🔴' : t.due_date === t0 ? '🟡' : '⚪';
      const when = t.due_date < t0 ? `atrasada desde ${fmtDate(t.due_date)}` : t.due_date === t0 ? 'vence hoje' : `vence ${fmtDate(t.due_date)}`;
      return `${icon} ${t.title} — _${when}_${project ? '' : ` · ${t.project_name}`}`;
    };
    const order = [...groups.keys()].sort((a, b) => (a === 0) - (b === 0) || name(a).localeCompare(name(b)));
    const late = data.filter((t) => t.due_date < t0).length, hj = data.filter((t) => t.due_date === t0).length;
    let out = `📋 *Cobrança — ${title}*\n_${hoje}_ · 🔴 ${late} atrasada(s) · 🟡 ${hj} para hoje\n`;
    for (const id of order) out += `\n*${id === 0 ? 'Sem responsável' : name(id)}*\n${groups.get(id).map(line).join('\n')}\n`;
    out += `\nAtualizem no sistema quando concluírem 🙏\n${window.location.origin}${project ? `/projetos/${project.id}` : '/projetos'}`;
    return out;
  }, [data, days, project, biz]); // eslint-disable-line
  const msg = edited ?? text;
  const copy = async () => { try { await navigator.clipboard.writeText(msg); toast('Mensagem copiada — cole no grupo do WhatsApp', 'success'); } catch { toast('Não consegui copiar — selecione o texto e copie', 'error'); } };
  return (
    <Modal title="Cobrança no WhatsApp" onClose={onClose} wide
      footer={<><button className="btn" onClick={onClose}>Fechar</button><button className="btn" onClick={copy}>Copiar mensagem</button>
        <a className="btn primary wa-solid" href={`https://wa.me/?text=${encodeURIComponent(msg)}`} target="_blank" rel="noreferrer"><WaIcon /> Abrir no WhatsApp</a></>}>
      <p className="muted small" style={{ marginTop: 0 }}>O sistema monta a cobrança com as tarefas de cada pessoa. Clique em <b>Abrir no WhatsApp</b> e escolha o grupo do time (ou copie e cole). Dá para editar o texto antes.</p>
      <div className="row gap wrap" style={{ marginBottom: 8 }}>
        {!project && <select value={biz} onChange={(e) => { setBiz(e.target.value); setEdited(null); }}><option value="">Todos os clientes</option>{businesses.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select>}
        <div className="mini-seg">{[[0, 'Atrasadas e hoje'], [3, '+ próximos 3 dias'], [7, '+ próximos 7 dias']].map(([d, l]) => <button key={d} className={days === d ? 'on' : ''} onClick={() => { setDays(d); setEdited(null); }}>{l}</button>)}</div>
        {edited != null && <button className="link small" onClick={() => setEdited(null)}>Desfazer edições</button>}
      </div>
      {!data ? <Loading /> : <textarea className="wa-text" rows={16} value={msg} onChange={(e) => setEdited(e.target.value)} />}
    </Modal>
  );
}

// tarefas de projeto dentro da aba Tarefas (por cliente)
export function ProjectTasksBlock({ data, full }) {
  const { me } = useApp();
  const people = usePeople();
  const name = (id) => people.find((x) => x.id === id)?.name || '?';
  if (!data) return <Loading />;
  if (!data.length) return full ? <Empty>Nenhuma tarefa de projeto em aberto.</Empty> : null;
  const set = async (t, body) => { try { await api(`/project-tasks/${t.id}`, { method: 'PATCH', body }); emitLocal(); } catch (e) { toast(e.message, 'error'); } };
  const byBiz = new Map();
  for (const t of data) { const l = byBiz.get(t.business_id) || []; l.push(t); byBiz.set(t.business_id, l); }
  return (
    <div className="pt-block">
      {!full && <h3 className="pt-title">Tarefas de projetos <small className="muted">{data.filter((t) => t.status !== 'done').length} em aberto</small></h3>}
      {[...byBiz.values()].map((list) => (
        <div key={list[0].business_id} className="card pt-group" style={{ '--c': list[0].business_color || '#0073ea' }}>
          <div className="pt-group-head"><i />{list[0].business_name}<small className="muted">{list.filter((t) => t.status !== 'done').length} em aberto</small></div>
          {list.map((t) => {
            const ids = t.assignee_ids || [];
            return (
              <div key={t.id} className={'pj-task' + (t.status === 'done' ? ' done' : '') + (late(t.due_date, t.status) ? ' is-late' : '')}>
                <button className={'pj-check' + (t.status === 'done' ? ' on' : t.status === 'doing' ? ' doing' : '')} title={t.status === 'done' ? 'Reabrir' : 'Concluir'}
                  onClick={() => set(t, { status: t.status === 'done' ? 'todo' : 'done' })}>{t.status === 'done' ? '✓' : ''}</button>
                <div className="grow">
                  <span className={'pt-name' + (t.status === 'done' ? ' strike' : '')}>{t.title}</span>
                  <div className="small muted"><Link to={`/projetos/${t.project_id}`}>📁 {t.project_name}</Link>{t.stage_name ? ` · ${t.stage_name}` : ''}</div>
                </div>
                {t.status !== 'done' && <button className={'pj-doing' + (t.status === 'doing' ? ' on' : '')} onClick={() => set(t, { status: t.status === 'doing' ? 'todo' : 'doing' })}>{t.status === 'doing' ? 'Fazendo' : 'A fazer'}</button>}
                {dueChip(t.due_date, t.status)}
                <span className="ava-stack" title={ids.map(name).join(', ')}>{ids.slice(0, 3).map((id) => <Avatar key={id} name={id === me.id ? me.name : name(id)} id={id} size={22} />)}{ids.length > 3 && <i>+{ids.length - 3}</i>}</span>
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}

// ---------------- Gantt geral por cliente ----------------
const DAY = 864e5;
const dnum = (d) => Math.floor(new Date(`${String(d).slice(0, 10)}T12:00:00`).getTime() / DAY);
const dstr = (n) => new Date(n * DAY + 12 * 3600e3).toISOString().slice(0, 10);
const MES = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
// Cronograma (painel de gestão): quem está devendo o quê.
// Cada ação tem a barra do prazo atual (roxa) e a do prazo original (cinza): dá para ver quem vive adiando.
const ST_LABEL = { todo: 'A iniciar', doing: 'Em andamento', late: 'Atrasadas', done: 'Concluídas' };
const ST_COLOR = { todo: '#c3c6d4', doing: '#579bfc', late: '#e2445c', done: '#00c875' };
function Donut({ counts, onPick, active }) {
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  let acc = 0;
  const R = 52, C = 2 * Math.PI * R;
  return (
    <div className="gx-donut">
      <svg viewBox="0 0 140 140" width="140" height="140">
        <circle cx="70" cy="70" r={R} fill="none" stroke="#eef0f4" strokeWidth="22" />
        {total > 0 && Object.keys(ST_LABEL).map((k) => {
          const v = counts[k] || 0; if (!v) return null;
          const len = (v / total) * C; const off = acc; acc += len;
          return <circle key={k} cx="70" cy="70" r={R} fill="none" stroke={ST_COLOR[k]} strokeWidth={active === k ? 28 : 22} strokeDasharray={`${len} ${C - len}`} strokeDashoffset={-off}
            transform="rotate(-90 70 70)" style={{ cursor: 'pointer' }} onClick={() => onPick(k)}><title>{ST_LABEL[k]}: {v}</title></circle>;
        })}
        <text x="70" y="66" textAnchor="middle" fontSize="24" fontWeight="700" fill="#323338">{total}</text>
        <text x="70" y="86" textAnchor="middle" fontSize="11" fill="#676879">ações</text>
      </svg>
      <div className="gx-legend">
        {Object.keys(ST_LABEL).map((k) => (
          <button key={k} className={active === k ? 'on' : ''} onClick={() => onPick(k)}>
            <i style={{ background: ST_COLOR[k] }} />{ST_LABEL[k]}<b>{counts[k] || 0}</b>
          </button>
        ))}
      </div>
    </div>
  );
}

function Gantt() {
  const { businesses, me, isAdmin } = useApp();
  const people = usePeople();
  const [all, setAll] = useState(false);
  const { data } = useData(`/projects-gantt${all ? '?all=1' : ''}`);
  const [biz, setBiz] = useState('');
  const [who, setWho] = useState('');
  const [pick, setPick] = useState('');
  const [zoom, setZoom] = useState(() => { try { return localStorage.getItem('gantt.zoom') || 'semana'; } catch { return 'semana'; } });
  const [closed, setClosed] = useState({});
  const nav = useNavigate();
  const scroller = React.useRef(null);
  React.useEffect(() => { const el = scroller.current?.querySelector('.g-today'); if (el && scroller.current) scroller.current.scrollLeft = Math.max(0, el.offsetLeft - 200); }, [data, zoom, biz]);
  if (!data) return <Loading />;
  const T = dnum(today());
  const name = (id) => (people.find((p) => p.id === id)?.name || '?').split(' ')[0];
  const projects = (data.projects || []).filter((p) => !biz || p.business_id === Number(biz));
  // todas as ações (tarefas de projeto + tarefas avulsas com cliente), no mesmo formato
  const norm = (t, src, extra) => {
    const due = t.due_date ? dnum(t.due_date) : null;
    const orig = t.original_due_date ? dnum(t.original_due_date) : due;
    const created = dnum(String(t.created_at).slice(0, 10));
    const start = t.start_date ? dnum(t.start_date) : due != null ? Math.min(created, due) : created;
    const done = src === 'p' ? t.status === 'done' : t.status === 'done';
    const doing = src === 'p' ? t.status === 'doing' : ['in_progress', 'paused'].includes(t.status);
    const st = done ? 'done' : due != null && due < T ? 'late' : doing || start <= T ? 'doing' : 'todo';
    return { ...t, ...extra, src, due, orig, start, st, delay: due != null && orig != null ? due - orig : 0, ids: (t.assignee_ids || []).filter(Boolean) };
  };
  const items = [];
  for (const p of projects) for (const t of p.tasks) items.push(norm(t, 'p', { project: p, business_id: p.business_id, business_name: p.business_name, business_color: p.business_color }));
  for (const t of data.loose || []) if (!biz || t.business_id === Number(biz)) items.push(norm(t, 't', {}));
  const shown = items.filter((t) => !who || t.ids.includes(Number(who)));
  const counts = { todo: 0, doing: 0, late: 0, done: 0 };
  for (const t of shown) counts[t.st]++;
  const lateList = shown.filter((t) => t.st === 'late').sort((a, b) => a.due - b.due);
  // semana atual (segunda a domingo)
  const dow = (new Date(T * DAY + 12 * 3600e3).getUTCDay() + 6) % 7;
  const w0 = T - dow, w1 = w0 + 6;
  const week = shown.filter((t) => t.due != null && t.due >= w0 && t.due <= w1 && t.st !== 'done' || (t.st === 'done' && t.due >= w0 && t.due <= w1)).sort((a, b) => a.due - b.due);
  const DOW = ['seg', 'ter', 'qua', 'qui', 'sex', 'sáb', 'dom'];

  // grupos: cliente → objetivo (OKR ligado) ou projeto → ações
  const groups = [];
  const gkey = new Map();
  const addTo = (key, mk, t) => { if (!gkey.has(key)) { const g = mk(); gkey.set(key, g); groups.push(g); } gkey.get(key).items.push(t); };
  for (const t of shown.filter((x) => x.due != null || x.src === 'p')) {
    const p = t.project;
    if (p) addTo(`p${p.id}`, () => ({ key: `p${p.id}`, bid: p.business_id, bname: p.business_name, color: p.business_color, title: p.objective_title || p.name,
      sub: p.objective_title ? `Projeto: ${p.name}${p.kr_title ? ` · KR: ${p.kr_title}` : ''}` : 'Projeto', link: `/projetos/${p.id}`, items: [] }), t);
    else addTo(t.objective_title ? `o${t.objective_id}` : `t${t.business_id}`, () => ({ key: t.objective_title ? `o${t.objective_id}` : `t${t.business_id}`, bid: t.business_id, bname: t.business_name, color: t.business_color,
      title: t.objective_title || 'Tarefas avulsas', sub: t.objective_title ? 'Objetivo (OKR)' : 'Tarefas com prazo deste cliente', items: [] }), t);
  }
  groups.sort((a, b) => a.bname.localeCompare(b.bname) || a.title.localeCompare(b.title));
  for (const g of groups) g.items.sort((a, b) => (a.due ?? 1e9) - (b.due ?? 1e9) || a.start - b.start);
  if (!groups.length && !items.length) return <Empty>Nenhuma ação com prazo {biz ? 'deste cliente' : ''} para mostrar no cronograma.</Empty>;

  const allD = shown.flatMap((t) => [t.start, t.due, t.orig].filter((x) => x != null));
  const min = Math.min(T - 3, ...allD) - 2;
  const max = Math.max(T + 14, ...allD) + 4;
  const px = { dia: 30, semana: 12, mes: 4 }[zoom];
  const W = (max - min + 1) * px;
  const x = (n) => (n - min) * px;
  const months = []; const ticks = [];
  for (let n = min; n <= max; n++) {
    const d = new Date(n * DAY + 12 * 3600e3);
    if (d.getUTCDate() === 1 || n === min) months.push({ n, label: `${MES[d.getUTCMonth()]}/${String(d.getUTCFullYear()).slice(2)}` });
    if (zoom === 'dia' || (zoom === 'semana' && d.getUTCDay() === 1) || (zoom === 'mes' && [1, 15].includes(d.getUTCDate()))) ticks.push({ n, label: String(d.getUTCDate()), wk: d.getUTCDay() === 0 || d.getUTCDay() === 6 });
  }
  if (months.length > 1 && (months[1].n - months[0].n) * px < 60) months.shift(); // evita rótulos de mês sobrepostos
  const setZ = (z) => { setZoom(z); try { localStorage.setItem('gantt.zoom', z); } catch { /* */ } };
  const situ = (t) => (t.st === 'done' ? 'concluída' : t.st === 'late' ? `atrasada ${T - t.due} dia(s)` : t.delay > 0 ? `adiada ${t.delay} dia(s)` : t.st === 'doing' ? 'em andamento' : t.due != null ? 'no prazo' : 'sem prazo');
  const whoTxt = (t) => (t.ids.length ? t.ids.map(name).join(', ') : 'sem responsável');
  const bizGroups = [];
  for (const g of groups) { const last = bizGroups[bizGroups.length - 1]; if (last && last.bid === g.bid) last.list.push(g); else bizGroups.push({ bid: g.bid, bname: g.bname, color: g.color, list: [g] }); }
  const openItem = (t) => (t.src === 'p' ? nav(`/projetos/${t.project.id}`) : null);

  return (
    <div className="gx">
      <div className="row gap wrap" style={{ marginBottom: 10 }}>
        <select value={biz} onChange={(e) => setBiz(e.target.value)}><option value="">Todos os clientes</option>{businesses.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select>
        <select value={who} onChange={(e) => setWho(e.target.value)}><option value="">Todas as pessoas</option>{people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
        <div className="mini-seg">{[['dia', 'Dia'], ['semana', 'Semana'], ['mes', 'Mês']].map(([k, l]) => <button key={k} className={zoom === k ? 'on' : ''} onClick={() => setZ(k)}>{l}</button>)}</div>
        <label className="check small"><input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} /> incluir concluídos</label>
      </div>

      <div className="gx-top">
        <div className="card pad">
          <b className="small">Status das ações</b>
          <Donut counts={counts} active={pick} onPick={(k) => setPick(pick === k ? '' : k)} />
          {pick && (
            <div className="gx-list">
              <b className="small">{ST_LABEL[pick]} ({shown.filter((t) => t.st === pick).length})</b>
              {(pick === 'late' ? lateList : shown.filter((t) => t.st === pick)).slice(0, 40).map((t) => (
                <div key={t.src + t.id} className="gx-li" onClick={() => openItem(t)}>
                  <span className="grow"><b>{t.title}</b><small className="muted"> · {t.business_name}{t.project ? ` · ${t.project.name}` : ''}</small></span>
                  <small>{whoTxt(t)}</small>
                  {pick === 'late' && <span className="tag danger">há {T - t.due} dia(s)</span>}
                  {t.delay > 0 && <span className="tag warn">adiada {t.delay}d{t.postpone_count > 1 ? ` · ${t.postpone_count}x` : ''}</span>}
                </div>
              ))}
            </div>
          )}
        </div>
        <div className="card pad">
          <b className="small">Tarefas da semana</b> <span className="muted small">{fmtFull(dstr(w0)).slice(0, 5)} a {fmtFull(dstr(w1)).slice(0, 5)}</span>
          {!week.length ? <p className="muted small">Nenhuma ação com prazo nesta semana.</p> : (
            <div className="gx-week">
              {[...new Set(week.map((t) => t.due))].map((d) => (
                <div key={d}>
                  <div className={'gx-day' + (d === T ? ' today' : d < T ? ' past' : '')}>{DOW[(d - w0)]} {fmtFull(dstr(d)).slice(0, 5)}{d === T ? ' · hoje' : ''}</div>
                  {week.filter((t) => t.due === d).map((t) => (
                    <div key={t.src + t.id} className={'gx-li' + (t.st === 'done' ? ' done' : t.st === 'late' ? ' late' : '')} onClick={() => openItem(t)}>
                      <i className="gx-dot" style={{ background: ST_COLOR[t.st] }} />
                      <span className="grow">{t.title}<small className="muted"> · {t.business_name}</small></span>
                      <small>{whoTxt(t)}</small>
                    </div>
                  ))}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      <div className="row gap wrap small muted" style={{ margin: '12px 0 6px' }}>
        <span><i className="gx-sw cur" /> Prazo atual</span><span><i className="gx-sw orig" /> Prazo original</span><span><i className="gx-sw late" /> Atrasada</span><span><i className="gx-sw done" /> Concluída</span><span>· linha vermelha = hoje · objetivo → ações → responsável → prazo</span>
      </div>
      <div className="gantt gx-gantt">
        <div className="g-left">
          <div className="g-hrow" />
          {bizGroups.map((bg) => (
            <React.Fragment key={bg.bid}>
              <div className="g-row g-client" style={{ '--c': bg.color }}><i />{bg.bname}</div>
              {bg.list.map((g) => (
                <React.Fragment key={g.key}>
                  <div className="g-row gx-obj">
                    <button className="icon-mini" onClick={() => setClosed({ ...closed, [g.key]: !closed[g.key] })}>{closed[g.key] ? '▸' : '▾'}</button>
                    <span className="ellip">{g.link ? <Link to={g.link}><b>{g.title}</b></Link> : <b>{g.title}</b>}<small className="muted"> {g.sub}</small></span>
                    <small>{g.items.filter((t) => t.st === 'done').length}/{g.items.length}</small>
                  </div>
                  {!closed[g.key] && g.items.map((t) => (
                    <div key={t.src + t.id} className="g-row gx-act" onClick={() => openItem(t)}>
                      <span className="ellip"><b>{t.title}</b></span>
                      <small className={t.st === 'late' ? 'late' : t.delay > 0 ? 'warn' : 'muted'}>{whoTxt(t)} · {situ(t)}</small>
                    </div>
                  ))}
                </React.Fragment>
              ))}
            </React.Fragment>
          ))}
        </div>
        <div className="g-right" ref={scroller}>
          <div style={{ width: W, minWidth: '100%', position: 'relative' }}>
            <div className="g-hrow g-head">
              {months.map((m) => <span key={m.n} className="g-month" style={{ left: x(m.n) }}>{m.label}</span>)}
              {ticks.map((tk) => <span key={tk.n} className={'g-tick' + (tk.wk ? ' wk' : '')} style={{ left: x(tk.n), width: zoom === 'dia' ? px : undefined }}>{tk.label}</span>)}
            </div>
            <div className="g-body">
              {ticks.map((tk) => <span key={tk.n} className={'g-grid' + (tk.wk && zoom === 'dia' ? ' wk' : '')} style={{ left: x(tk.n), width: zoom === 'dia' ? px : 1 }} />)}
              <span className="g-today" style={{ left: x(T) + px / 2 }} title={`Hoje · ${fmtFull(today())}`} />
              {bizGroups.map((bg) => (
                <React.Fragment key={bg.bid}>
                  <div className="g-row g-client-band" />
                  {bg.list.map((g) => (
                    <React.Fragment key={g.key}>
                      <div className="g-row gx-obj-band" />
                      {!closed[g.key] && g.items.map((t) => (
                        <div key={t.src + t.id} className="g-row gx-act-band">
                          {t.due != null ? (<>
                            <div className={'gx-bar cur ' + t.st} style={{ left: x(t.start), width: Math.max(px, (t.due - t.start + 1) * px) }}
                              title={`${t.title}\n${whoTxt(t)}\nInício ${fmtFull(dstr(t.start))} · prazo atual ${fmtFull(dstr(t.due))}${t.delay ? ` · prazo original ${fmtFull(dstr(t.orig))} (adiada ${t.delay} dia(s)${t.postpone_count > 1 ? `, ${t.postpone_count} vezes` : ''})` : ''}`} />
                            <div className="gx-bar orig" style={{ left: x(t.start), width: Math.max(px, (t.orig - t.start + 1) * px) }} />
                          </>) : <span className="muted small" style={{ position: 'absolute', left: x(T) + 6, top: 10 }}>sem prazo</span>}
                        </div>
                      ))}
                    </React.Fragment>
                  ))}
                </React.Fragment>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
