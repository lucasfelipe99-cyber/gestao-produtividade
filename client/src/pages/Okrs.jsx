import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, useData, toast, emitLocal, toISODate } from '../lib.js';
import { Icon, Avatar, Modal, Field, Loading, Empty } from '../ui.jsx';
import { useApp } from '../App.jsx';
import { usePeople } from './Ads.jsx';

const KIND = { number: 'Número', percent: '%', money: 'R$', tasks: 'Por tarefas' };
const curPeriod = () => { const d = new Date(); return `${d.getFullYear()}-Q${Math.floor(d.getMonth() / 3) + 1}`; };
export const periodLabel = (p) => { const [y, k] = p.split('-'); return k === 'A' ? `Ano ${y}` : k[0] === 'S' ? `${k[1]}º sem/${y}` : `${k[1]}º tri/${y}`; };
function periodOptions(extra = []) {
  const y = new Date().getFullYear();
  const list = [];
  for (const Y of [y - 1, y, y + 1]) { for (let qn = 1; qn <= 4; qn++) list.push(`${Y}-Q${qn}`); list.push(`${Y}-S1`, `${Y}-S2`, `${Y}-A`); }
  return [...new Set([...list, ...extra])].sort();
}
const fmtVal = (v, k) => {
  const n = Number(v);
  if (k === 'money') return n.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL', maximumFractionDigits: 0 });
  if (k === 'percent') return `${n.toLocaleString('pt-BR', { maximumFractionDigits: 1 })}%`;
  return n.toLocaleString('pt-BR', { maximumFractionDigits: 2 });
};
const pace = (prog, exp) => (prog >= exp - 10 ? ['No ritmo', '#00c875'] : prog >= exp - 25 ? ['Atenção', '#fdab3d'] : ['Atrasado', '#e2445c']);

function Bar({ value, expected, color }) {
  return (
    <span className="okr-bar" title={expected != null ? `${value}% concluído · esperado para hoje: ${expected}%` : `${value}%`}>
      <span className="trk"><i style={{ width: `${Math.min(100, value)}%`, background: color }} />{expected != null && <em style={{ left: `${expected}%` }} />}</span>
      <b>{value}%</b>
    </span>
  );
}

export default function Okrs() {
  const { me, businesses, isAdmin } = useApp();
  const people = usePeople();
  const [period, setPeriod] = useState(curPeriod());
  const [biz, setBiz] = useState('');
  const { data } = useData(`/okrs?period=${period}${biz && biz !== 'geral' ? `&business=${biz}` : ''}`);
  const [creating, setCreating] = useState(false);
  const objs = (data?.objectives || []).filter((o) => biz !== 'geral' || !o.business_id);
  const avg = objs.length ? Math.round(objs.reduce((a, o) => a + o.progress, 0) / objs.length) : 0;
  const late = objs.filter((o) => pace(o.progress, o.expected)[0] === 'Atrasado').length;
  return (
    <div>
      <div className="page-head">
        <div><h1>OKRs</h1><p className="muted">Objetivos e resultados-chave — as tarefas e os projetos ligados a cada resultado-chave mostram o andamento</p></div>
        <button className="btn primary" onClick={() => setCreating(true)}><Icon name="plus" size={15} /> Novo objetivo</button>
      </div>
      <div className="row gap wrap" style={{ marginBottom: 12 }}>
        <select value={period} onChange={(e) => setPeriod(e.target.value)}>{periodOptions(data?.periods || []).map((p) => <option key={p} value={p}>{periodLabel(p)}</option>)}</select>
        <select value={biz} onChange={(e) => setBiz(e.target.value)}><option value="">Todos</option><option value="geral">Gerais (sem cliente)</option>{businesses.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select>
      </div>
      {!data ? <Loading /> : (<>
        <div className="ads-kpis" style={{ marginBottom: 12 }}>
          <div className="kp"><small>Objetivos</small><b>{objs.length}</b><span>{objs.reduce((a, o) => a + o.krs.length, 0)} resultado(s)-chave</span></div>
          <div className="kp" style={{ '--kc': '#579bfc' }}><small>Progresso médio</small><b>{avg}%</b><span>esperado hoje: {objs[0]?.expected ?? 0}%</span></div>
          <div className="kp" style={{ '--kc': '#00c875' }}><small>No ritmo</small><b>{objs.filter((o) => pace(o.progress, o.expected)[0] === 'No ritmo').length}</b></div>
          <div className="kp" style={{ '--kc': '#e2445c' }}><small>Atrasados</small><b>{late}</b></div>
        </div>
        {!objs.length ? <Empty>Nenhum objetivo em {periodLabel(period)}. Crie o primeiro em “Novo objetivo”.</Empty>
          : objs.map((o) => <Objective key={o.id} o={o} people={people} me={me} isAdmin={isAdmin} />)}
      </>)}
      {creating && <NewObjective onClose={() => setCreating(false)} people={people} period={period} biz={biz} />}
    </div>
  );
}

function Objective({ o, people, me, isAdmin }) {
  const [adding, setAdding] = useState(false);
  const [open, setOpen] = useState(null);
  const canManage = isAdmin || o.owner_id === me.id || o.created_by === me.id;
  const [pl, pc] = pace(o.progress, o.expected);
  const call = async (path, method, body) => { try { await api(path, { method, body }); emitLocal(); } catch (e) { toast(e.message, 'error'); } };
  return (
    <div className="okr-card" style={{ '--c': o.business_color || '#323338' }}>
      <div className="okr-head">
        <div className="grow">
          <div className="okr-meta"><span className="pj-client"><i />{o.business_name || 'Geral'}</span><span className="muted small">{periodLabel(o.period)}</span>
            {o.owner_name && <span className="row gap-s small"><Avatar name={o.owner_name} id={o.owner_id} size={18} />{o.owner_name.split(' ')[0]}</span>}</div>
          {canManage ? <input className="okr-title" defaultValue={o.title} onBlur={(e) => e.target.value.trim() && e.target.value !== o.title && call(`/okrs/${o.id}`, 'PATCH', { title: e.target.value })} /> : <h3 className="okr-title">{o.title}</h3>}
          {o.description && <p className="small muted" style={{ margin: '2px 0 0' }}>{o.description}</p>}
        </div>
        <div className="okr-side">
          <span className="pill sm" style={{ background: pc }}>{pl}</span>
          <Bar value={o.progress} expected={o.expected} color={pc} />
          {canManage && <button className="link small danger-link" onClick={() => confirm('Arquivar este objetivo? As tarefas continuam, só perdem o vínculo visível aqui.') && call(`/okrs/${o.id}`, 'PATCH', { archived: true })}>Arquivar</button>}
        </div>
      </div>
      <div className="okr-krs">
        {o.krs.map((k, i) => {
          const [, kc] = pace(k.progress, o.expected);
          return (
            <React.Fragment key={k.id}>
              <div className="okr-kr">
                <span className="kr-n">KR{i + 1}</span>
                <div className="grow">
                  <input className="kr-title" defaultValue={k.title} onBlur={(e) => e.target.value.trim() && e.target.value !== k.title && call(`/okr-krs/${k.id}`, 'PATCH', { title: e.target.value })} />
                  <div className="small muted">
                    {k.kind === 'tasks' ? <>{k.tasks_done} de {k.tasks_total} tarefa(s) concluída(s){k.projects ? ` · ${k.projects} projeto(s)` : ''}</>
                      : <>de {fmtVal(k.start_value, k.kind)} para <b>{fmtVal(k.target_value, k.kind)}</b>{k.unit ? ` ${k.unit}` : ''} · atualizado {new Date(k.updated_at).toLocaleDateString('pt-BR')}</>}
                    {' · '}<button className="link small" onClick={() => setOpen(open === k.id ? null : k.id)}>{open === k.id ? 'fechar' : `tarefas ligadas${k.kind !== 'tasks' && k.tasks_total ? ` (${k.tasks_total})` : ''}`}</button>
                  </div>
                </div>
                {k.kind !== 'tasks' && (
                  <label className="kr-cur" title="Valor atual">Atual
                    <input type="number" defaultValue={Number(k.current_value)} onBlur={(e) => Number(e.target.value) !== Number(k.current_value) && call(`/okr-krs/${k.id}`, 'PATCH', { current_value: e.target.value })} />
                  </label>
                )}
                <span className="kind-chip">{KIND[k.kind]}</span>
                <select className="cell-sel kr-owner" value={k.owner_id || ''} onChange={(e) => call(`/okr-krs/${k.id}`, 'PATCH', { owner_id: e.target.value || null })}>
                  <option value="">— dono —</option>{people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
                <Bar value={k.progress} color={kc} />
                {canManage && <button className="icon-mini" title="Excluir resultado-chave (as tarefas ligadas ficam sem objetivo)" onClick={() => confirm(`Excluir o resultado-chave "${k.title}"? As tarefas ligadas continuam, só ficam sem objetivo.`) && call(`/okr-krs/${k.id}`, 'DELETE')}>✕</button>}
              </div>
              {open === k.id && <KrItems id={k.id} />}
            </React.Fragment>
          );
        })}
        {adding ? <KrForm onCancel={() => setAdding(false)} onSave={async (f) => { await call(`/okrs/${o.id}/krs`, 'POST', f); setAdding(false); }} people={people} />
          : <button className="link small" style={{ padding: '6px 4px' }} onClick={() => setAdding(true)}>+ Resultado-chave</button>}
      </div>
    </div>
  );
}

function KrItems({ id }) {
  const { data } = useData(`/okr-krs/${id}/items`);
  const { openTask } = useApp();
  if (!data) return <div className="kr-items"><Loading /></div>;
  const none = !data.tasks.length && !data.ptasks.length;
  const st = (s) => (s === 'done' ? '✓' : '○');
  return (
    <div className="kr-items">
      {none && <p className="muted small">Nenhuma tarefa ligada. Ligue em “Objetivo (OKR)” ao criar/editar uma tarefa, ou no cabeçalho de um projeto (todas as tarefas do projeto passam a contar).</p>}
      {data.projects.length > 0 && <div className="small"><b>Projetos:</b> {data.projects.map((p) => <Link key={p.id} to={`/projetos/${p.id}`} style={{ marginRight: 10 }}>📁 {p.name}</Link>)}</div>}
      {data.ptasks.map((t) => <div key={'p' + t.id} className={'kr-item' + (t.status === 'done' ? ' done' : '')}><span>{st(t.status)}</span><Link to={`/projetos/${t.project_id}`}>{t.title}</Link><small className="muted">{t.project_name}{t.due_date ? ` · ${t.due_date.slice(8, 10)}/${t.due_date.slice(5, 7)}` : ''}</small></div>)}
      {data.tasks.map((t) => <div key={'t' + t.id} className={'kr-item' + (t.status === 'done' ? ' done' : '')}><span>{st(t.status)}</span><button className="link" onClick={() => openTask(t.id)}>{t.title}</button><small className="muted">{t.assignee_name}{t.due_date ? ` · ${t.due_date.slice(8, 10)}/${t.due_date.slice(5, 7)}` : ''}</small></div>)}
    </div>
  );
}

function KrForm({ onSave, onCancel, people, initial }) {
  const [f, setF] = useState(initial || { title: '', kind: 'number', start_value: '0', target_value: '', unit: '', owner_id: '' });
  const s = (k) => (e) => setF({ ...f, [k]: e.target.value });
  return (
    <div className="kr-form">
      <input placeholder="Resultado-chave (ex.: Aumentar o faturamento no ML)" value={f.title} onChange={s('title')} style={{ flex: 2 }} />
      <select value={f.kind} onChange={s('kind')}>{Object.entries(KIND).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
      {f.kind !== 'tasks' && <><input type="number" placeholder="De" value={f.start_value} onChange={s('start_value')} style={{ width: 100 }} /><input type="number" placeholder="Meta" value={f.target_value} onChange={s('target_value')} style={{ width: 110 }} />
        {f.kind === 'number' && <input placeholder="unidade" value={f.unit} onChange={s('unit')} style={{ width: 90 }} />}</>}
      <select value={f.owner_id} onChange={s('owner_id')}><option value="">— dono —</option>{people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
      {onSave && <><button className="btn primary sm" disabled={!f.title.trim() || (f.kind !== 'tasks' && f.target_value === '')} onClick={() => onSave(f)}>Adicionar</button><button className="btn sm" onClick={onCancel}>Cancelar</button></>}
    </div>
  );
}

function NewObjective({ onClose, people, period, biz }) {
  const { me, businesses } = useApp();
  const [f, setF] = useState({ title: '', business_id: biz && biz !== 'geral' ? biz : '', period, owner_id: String(me.id), description: '' });
  const [krs, setKrs] = useState([{ title: '', kind: 'number', start_value: '0', target_value: '', unit: '', owner_id: '' }]);
  const [busy, setBusy] = useState(false);
  const s = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const setKr = (i, k, v) => setKrs(krs.map((x, j) => (j === i ? { ...x, [k]: v } : x)));
  const save = async () => {
    setBusy(true);
    try { await api('/okrs', { method: 'POST', body: { ...f, krs: krs.filter((k) => k.title.trim()) } }); toast('Objetivo criado', 'success'); emitLocal(); onClose(); }
    catch (e) { toast(e.message, 'error'); } finally { setBusy(false); }
  };
  return (
    <Modal title="Novo objetivo" onClose={onClose} wide footer={<><button className="btn" onClick={onClose}>Cancelar</button><button className="btn primary" disabled={busy || !f.title.trim()} onClick={save}>Criar objetivo</button></>}>
      <Field label="Objetivo (onde queremos chegar)"><input value={f.title} onChange={s('title')} placeholder="Ex.: Ser referência em baterias no Mercado Livre" /></Field>
      <div className="grid3">
        <Field label="Cliente"><select value={f.business_id} onChange={s('business_id')}><option value="">Geral (sem cliente)</option>{businesses.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select></Field>
        <Field label="Período"><select value={f.period} onChange={s('period')}>{periodOptions().map((p) => <option key={p} value={p}>{periodLabel(p)}</option>)}</select></Field>
        <Field label="Dono do objetivo"><select value={f.owner_id} onChange={s('owner_id')}>{people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>
      </div>
      <Field label="Resultados-chave (como vamos medir)" hint="Número, % ou R$: você atualiza o valor atual. “Por tarefas”: o progresso vem das tarefas e projetos ligados a ele.">
        <div className="col gap-s">
          {krs.map((k, i) => (
            <div key={i} className="kr-form">
              <input placeholder={`KR${i + 1}`} value={k.title} onChange={(e) => setKr(i, 'title', e.target.value)} style={{ flex: 2 }} />
              <select value={k.kind} onChange={(e) => setKr(i, 'kind', e.target.value)}>{Object.entries(KIND).map(([x, l]) => <option key={x} value={x}>{l}</option>)}</select>
              {k.kind !== 'tasks' && <><input type="number" placeholder="De" value={k.start_value} onChange={(e) => setKr(i, 'start_value', e.target.value)} style={{ width: 100 }} />
                <input type="number" placeholder="Meta" value={k.target_value} onChange={(e) => setKr(i, 'target_value', e.target.value)} style={{ width: 110 }} /></>}
              <select value={k.owner_id} onChange={(e) => setKr(i, 'owner_id', e.target.value)}><option value="">— dono —</option>{people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
              {krs.length > 1 && <button className="icon-mini" onClick={() => setKrs(krs.filter((_, j) => j !== i))}>✕</button>}
            </div>
          ))}
          <button className="link small" style={{ alignSelf: 'flex-start' }} onClick={() => setKrs([...krs, { title: '', kind: 'number', start_value: '0', target_value: '', unit: '', owner_id: '' }])}>+ outro resultado-chave</button>
        </div>
      </Field>
      <Field label="Descrição (opcional)"><textarea rows={2} value={f.description} onChange={s('description')} /></Field>
    </Modal>
  );
}
