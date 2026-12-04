import React, { useState } from 'react';
import { api, toast, emitLocal, PRIORITY, useData } from '../lib.js';
import { Modal, Field, Avatar } from '../ui.jsx';
import { useApp } from '../App.jsx';
import { NewRoutineModal } from '../pages/Routines.jsx';

// Tarefa única e simples: nome, cliente/canal/conta, pessoas marcadas, prazo, prioridade e (opcional) repetição
export default function TaskForm({ initial = {}, onClose, onSaved }) {
  const { activeUsers, categories, teams, me, businesses, channels, isAdmin } = useApp();
  const editing = !!initial.id;
  const directory = useData(!isAdmin ? '/users/directory' : null);
  const accounts = useData('/client-accounts');
  const people = isAdmin ? activeUsers : directory.data || [];
  const startPeople = editing ? [initial.assignee_id, ...(initial.member_ids || [])].filter(Boolean) : [me.id];
  const [f, setF] = useState({
    title: '', description: '', business_id: '', channel_id: '', account_id: '', priority: 'medium',
    due_date: me.today, start_date: me.today, scheduled_time: '', recurrence: '', notes: '', kr_id: '', category_id: '', team_id: '',
    ...Object.fromEntries(Object.entries(initial).filter(([, v]) => v != null)),
    scheduled_time: initial.scheduled_time ? initial.scheduled_time.slice(0, 5) : '',
  });
  const [who, setWho] = useState(startPeople);
  const [more, setMore] = useState(!!(initial.kr_id || initial.category_id || initial.scheduled_time || initial.notes));
  const [busy, setBusy] = useState(false);
  const [asRoutine, setAsRoutine] = useState(false);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const acc = accounts.data || [];
  const bizAcc = acc.filter((a) => String(a.business_id) === String(f.business_id));
  const chOpts = f.business_id && bizAcc.length ? channels.filter((c) => bizAcc.some((a) => a.channel_id === c.id)) : channels;
  const accOpts = bizAcc.filter((a) => !f.channel_id || String(a.channel_id) === String(f.channel_id));
  const pickBiz = (v) => setF({ ...f, business_id: v, channel_id: '', account_id: '' });
  const pickCh = (v) => { const l = acc.filter((a) => String(a.business_id) === String(f.business_id) && String(a.channel_id) === String(v)); setF({ ...f, channel_id: v, account_id: l.length === 1 ? String(l[0].id) : '' }); };
  const pickAcc = (v) => { const a = acc.find((x) => String(x.id) === String(v)); setF({ ...f, account_id: v, channel_id: a ? String(a.channel_id) : f.channel_id }); };
  const togglePerson = (id) => setWho(who.includes(id) ? who.filter((x) => x !== id) : [...who, id]);

  const save = async () => {
    if (!f.title.trim()) return toast('Informe o nome da tarefa', 'error');
    if (!who.length) return toast('Marque pelo menos uma pessoa', 'error');
    setBusy(true);
    // o primeiro marcado é o responsável principal; colaborador sempre fica como responsável das tarefas que cria
    const main = isAdmin ? who[0] : editing ? initial.assignee_id : me.id;
    const body = {
      title: f.title, description: f.description, business_id: f.business_id || null, channel_id: f.channel_id || null, account_id: f.account_id || null,
      member_ids: who.filter((x) => x !== main), priority: f.priority, due_date: f.due_date,
      ...(!f.recurrence && initial.kind !== 'daily' ? { start_date: f.start_date || null } : {}), scheduled_time: f.scheduled_time || null,
      kr_id: f.kr_id || null, category_id: f.category_id || null,
    };
    if (isAdmin) { body.assignee_id = main; body.team_id = f.team_id || null; }
    if (!editing) { body.kind = f.recurrence ? 'daily' : 'oneoff'; body.recurrence = f.recurrence || null; body.notes = f.notes; }
    if (editing && initial.recurrence_id) body.apply_to_series = !!f.apply_to_series;
    try {
      const t = editing ? await api(`/tasks/${initial.id}`, { method: 'PATCH', body }) : await api('/tasks', { method: 'POST', body });
      toast(editing ? 'Tarefa atualizada' : t.generated ? `Tarefa criada · repetições programadas nos próximos 3 meses` : 'Tarefa criada', 'success');
      emitLocal(); onSaved?.(t); onClose();
    } catch (e) { toast(e.message, 'error'); } finally { setBusy(false); }
  };

  if (asRoutine) return <NewRoutineModal onClose={onClose} />;
  return (
    <Modal title={editing ? 'Editar tarefa' : 'Nova tarefa'} onClose={onClose} wide
      footer={<><button className="btn" onClick={onClose}>Cancelar</button><button className="btn primary" disabled={busy} onClick={save}>{editing ? 'Salvar alterações' : 'Criar tarefa'}</button></>}>
      <div className="grid-form tf">
        {!editing && (
          <div className="tf-kind">
            <button type="button" className="on"><b>Tarefa</b><small>Uma coisa a fazer, com prazo (pode repetir)</small></button>
            <button type="button" onClick={() => setAsRoutine(true)}><b>Rotina diária</b><small>Repete todo dia em cada cliente (ou canal) e pede apontamento ao concluir</small></button>
          </div>
        )}
        <Field label="O que precisa ser feito? *"><input autoFocus value={f.title} onChange={set('title')} placeholder="Ex.: Atualizar preços no Mercado Livre" /></Field>
        <Field label="Detalhes (opcional)"><textarea rows={2} value={f.description} onChange={set('description')} /></Field>

        <div className="tf-row3">
          <Field label="Cliente">
            <select value={f.business_id || ''} onChange={(e) => pickBiz(e.target.value)}>
              <option value="">— nenhum —</option>{businesses.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select>
          </Field>
          <Field label="Canal">
            <select value={f.channel_id || ''} onChange={(e) => pickCh(e.target.value)}>
              <option value="">— todos / nenhum —</option>{chOpts.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </Field>
          <Field label="Conta do cliente">
            <select value={f.account_id || ''} onChange={(e) => pickAcc(e.target.value)} disabled={!f.business_id || !accOpts.length}>
              <option value="">{!f.business_id ? 'escolha o cliente' : accOpts.length ? '— qualquer conta —' : 'sem contas cadastradas'}</option>
              {accOpts.map((a) => <option key={a.id} value={a.id}>{f.channel_id ? a.name : `${a.channel_name} · ${a.name}`}</option>)}
            </select>
          </Field>
        </div>

        <Field label={`Pessoas (${who.length}) — clique para marcar quem participa`}>
          <div className="tf-people">
            {[...people].sort((a, b) => (a.id === me.id ? -1 : b.id === me.id ? 1 : a.name.localeCompare(b.name))).map((p) => (
              <button type="button" key={p.id} className={'tf-person' + (who.includes(p.id) ? ' on' : '')} onClick={() => togglePerson(p.id)}
                disabled={!isAdmin && editing && p.id === initial.assignee_id}>
                <Avatar id={p.id} name={p.name} size={20} />{p.id === me.id ? 'Eu' : p.name.split(' ').slice(0, 2).join(' ')}{who[0] === p.id && isAdmin && who.length > 1 ? <small>principal</small> : null}
              </button>
            ))}
          </div>
        </Field>

        <div className="tf-row4">
          {f.recurrence || initial.kind === 'daily'
            ? <Field label="Data"><input type="date" value={f.due_date} onChange={set('due_date')} /><small className="muted">diária: começa e termina no mesmo dia</small></Field>
            : <Field label="Início"><input type="date" value={f.start_date || ''} max={f.due_date || undefined} onChange={set('start_date')} /></Field>}
          {!(f.recurrence || initial.kind === 'daily') && <Field label="Finalização (prazo)"><input type="date" value={f.due_date} min={f.start_date || undefined} onChange={set('due_date')} /></Field>}
          <Field label="Prioridade">
            <select value={f.priority} onChange={set('priority')} style={{ minWidth: 0 }}>{Object.entries(PRIORITY).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}</select>
          </Field>
          {!editing ? (
            <Field label="Repetir">
              <select value={f.recurrence} onChange={set('recurrence')}>
                <option value="">Não repete</option><option value="daily">Todo dia útil</option><option value="weekly">Toda semana</option><option value="monthly">Todo mês</option>
              </select>
            </Field>
          ) : <span />}
        </div>
        {editing && initial.recurrence_id && (
          <label className="check"><input type="checkbox" checked={!!f.apply_to_series} onChange={(e) => setF({ ...f, apply_to_series: e.target.checked })} /> Aplicar também às próximas repetições desta tarefa</label>
        )}

        <button type="button" className="link small tf-more" onClick={() => setMore(!more)}>{more ? '▾ Menos opções' : '▸ Mais opções (horário, OKR, categoria, observações)'}</button>
        {more && (<>
          <div className="tf-row3">
            <Field label="Horário"><input type="time" value={f.scheduled_time} onChange={set('scheduled_time')} /></Field>
            <Field label="Categoria">
              <select value={f.category_id || ''} onChange={set('category_id')}><option value="">—</option>{categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
            </Field>
            {isAdmin ? (
              <Field label="Equipe">
                <select value={f.team_id || ''} onChange={set('team_id')}><option value="">—</option>{teams.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select>
              </Field>
            ) : <span />}
          </div>
          <Field label="Objetivo (OKR)"><OkrSelect value={f.kr_id || ''} onChange={(v) => setF({ ...f, kr_id: v })} business={f.business_id} /></Field>
          {!editing && <Field label="Observações"><textarea rows={2} value={f.notes} onChange={set('notes')} /></Field>}
        </>)}
      </div>
    </Modal>
  );
}

// seletor de resultado-chave (agrupado por objetivo)
export function OkrSelect({ value, onChange, business, className }) {
  const { data } = useData('/okr-options');
  const list = (data || []).filter((k) => !business || !k.business_id || String(k.business_id) === String(business) || String(k.id) === String(value));
  const byObj = new Map();
  for (const k of list) { const l = byObj.get(k.objective_id) || []; l.push(k); byObj.set(k.objective_id, l); }
  return (
    <select className={className} value={value || ''} onChange={(e) => onChange(e.target.value ? Number(e.target.value) : null)}>
      <option value="">— sem objetivo —</option>
      {[...byObj.values()].map((ks) => (
        <optgroup key={ks[0].objective_id} label={`${ks[0].objective_title} (${ks[0].period.replace('-Q', ' · T').replace('-S', ' · S').replace('-A', ' · ano')})`}>
          {ks.map((k) => <option key={k.id} value={k.id}>{k.title}</option>)}
        </optgroup>
      ))}
    </select>
  );
}
