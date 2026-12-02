import React, { useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, useData, toast, emitLocal, toISODate, fmtDate } from '../lib.js';
import { Icon, Avatar, Modal, Field, Loading, Empty } from '../ui.jsx';
import { useApp } from '../App.jsx';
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
        <button className="btn primary" onClick={() => setCreating(true)}><Icon name="plus" size={15} /> Novo projeto</button>
      </div>
      <div className="ads-kpis" style={{ marginBottom: 12 }}>
        <div className="kp"><small>Projetos ativos</small><b>{active.length}</b></div>
        <div className="kp" style={{ '--kc': '#e2445c' }}><small>Com tarefas atrasadas</small><b>{active.filter((p) => p.tasks_late).length}</b><span>{active.reduce((a, p) => a + p.tasks_late, 0)} tarefa(s)</span></div>
        <div className="kp" style={{ '--kc': '#fdab3d' }}><small>Prazo vencido</small><b>{active.filter((p) => p.due_date && p.due_date < today()).length}</b></div>
        <div className="kp" style={{ '--kc': '#00c875' }}><small>Concluídos</small><b>{data.filter((p) => p.status === 'concluido').length}</b></div>
      </div>
      <div className="mini-seg" style={{ marginBottom: 12 }}>
        <button className={tab === 'projetos' ? 'on' : ''} onClick={() => setTab('projetos')}>Projetos</button>
        <button className={tab === 'minhas' ? 'on' : ''} onClick={() => setTab('minhas')}>Minhas tarefas</button>
      </div>
      {tab === 'minhas' ? <MyTasks me={me} people={people} /> : (<>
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
      </div>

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
      <input type="date" className={'pj-date' + (isLate ? ' late' : '')} value={t.due_date || ''} title={isLate ? 'Atrasada' : 'Prazo'} onChange={(e) => call(`/project-tasks/${t.id}`, 'PATCH', { due_date: e.target.value })} />
      <select className="cell-sel pj-move" value="" title="Mover para outra etapa" onChange={(e) => e.target.value && call(`/project-tasks/${t.id}`, 'PATCH', { stage_id: e.target.value })}>
        <option value="">⇄</option>{stages.filter((s) => s.id !== t.stage_id).map((s) => <option key={s.id} value={s.id}>Mover para: {s.name}</option>)}</select>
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
