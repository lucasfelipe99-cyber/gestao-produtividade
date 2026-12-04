// Rotina diária: tarefas que se repetem em todos os clientes; concluir exige um apontamento em texto
import React, { useState } from 'react';
import { api, useData, toast, emitLocal, fmtDate, fmtDateTime, addDays } from '../lib.js';
import { Icon, Avatar, Modal, Field, Loading, Empty, Segmented, Progress } from '../ui.jsx';
import { useApp } from '../App.jsx';
import { usePeople } from './Ads.jsx';

const WD = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
const WHO = { estrategico: 'Responsável estratégico do cliente/canal', anuncio: 'Responsável pelo anúncio do cliente/canal', fixo: 'Uma pessoa fixa', qualquer: 'Qualquer pessoa da equipe' };
const ls = (k, d) => { try { return localStorage.getItem(k) || d; } catch { return d; } };
const save = (k, v) => { try { localStorage.setItem(k, v); } catch { /* */ } };

export default function RoutineView({ date, person, embedded }) {
  const { me, isAdmin } = useApp();
  const people = usePeople();
  const { data } = useData(`/routines?day=${date}`);
  const [who, setWho] = useState(() => ls('rot.who', isAdmin ? 'all' : 'mine'));
  const [by, setBy] = useState(() => ls('rot.by', 'routine'));
  const [biz, setBiz] = useState('');
  const [open, setOpen] = useState(null);
  const [collapsed, setCollapsed] = useState(() => ls('rot.collapsed', '') === '1');
  const [manage, setManage] = useState(false);
  const [hist, setHist] = useState(false);
  if (!data) return <Loading />;

  const pname = (id) => people.find((p) => p.id === id)?.name || '';
  const rt = new Map(data.routines.map((r) => [r.id, r]));
  const cl = new Map(data.clients.map((c) => [c.id, c]));
  const chName = (id) => data.channels.find((c) => c.channel_id === id)?.name || '';
  const pid = embedded ? (person === 'all' ? null : Number(person) || me.id) : who === 'all' ? null : me.id;
  const mine = (it, id = me.id) => it.resp.includes(id) || (it.check && it.check.user_id === id) || rt.get(it.routine_id).who === 'qualquer';
  const items = data.items.filter((it) => (!pid || mine(it, pid)) && (!biz || it.business_id === Number(biz)));
  const doneN = items.filter((it) => it.check).length;
  const future = date > data.today;

  const groups = by === 'routine'
    ? data.routines.map((r) => ({ key: 'r' + r.id, title: r.title, sub: r.description, list: items.filter((it) => it.routine_id === r.id), label: (it) => cl.get(it.business_id)?.name + (it.channel_id ? ` · ${chName(it.channel_id)}` : '') }))
    : data.clients.map((c) => ({ key: 'c' + c.id, title: c.name, color: c.color, list: items.filter((it) => it.business_id === c.id), label: (it) => rt.get(it.routine_id)?.title + (it.channel_id ? ` · ${chName(it.channel_id)}` : '') }));

  const renderGroup = (g) => {
          const d = g.list.filter((it) => it.check).length;
          return (
            <div key={g.key} className="rot-group">
              <div className="rot-head">
                {g.color && <i className="dot" style={{ background: g.color }} />}
                <b>{g.title}</b>
                <span className={'rot-count' + (d === g.list.length ? ' ok' : '')}>{d}/{g.list.length}</span>
                {g.sub && <span className="muted small grow rot-sub">{g.sub}</span>}
              </div>
              <div className="rot-items">
                {g.list.map((it) => {
                  const k = it.check;
                  return (
                    <button key={`${it.routine_id}:${it.business_id}:${it.channel_id || 0}`} className={'rot-item' + (k ? ' done' : '') + (k?.incident ? (k.incident_resolved_at ? ' inc-ok' : ' inc') : '') + (mine(it) ? ' me' : '')} onClick={() => setOpen(it)}
                      title={k ? `${k.user_name} · ${fmtDateTime(k.created_at)}\n${k.note}` : `Pendente${it.resp.length ? ' · ' + it.resp.map(pname).join(', ') : ''}`}>
                      <span className="ck">{k ? (k.incident ? '!' : '✓') : ''}</span>
                      <span className="rot-l">{g.label(it)}</span>
                      {k ? <span className="rot-note">{k.files?.length ? `📎${k.files.length} ` : ''}{k.note}</span>
                        : it.resp.length ? <span className="rot-resp">{it.resp.slice(0, 2).map((id) => <Avatar key={id} id={id} name={pname(id)} size={20} />)}</span> : null}
                    </button>
                  );
                })}
              </div>
            </div>
          );
        };

  if (embedded) {
    const pend = items.length - doneN;
    return (
      <div className="rot-embed">
        <div className="sec-title">
          <h3 style={{ cursor: 'pointer' }} onClick={() => { setCollapsed(!collapsed); save('rot.collapsed', collapsed ? '0' : '1'); }}>{collapsed ? '▸' : '▾'} Rotina diária</h3>
          {items.length > 0 && <span className={'rot-count' + (pend ? '' : ' ok')}>{pend ? `${pend} pendente(s)` : 'tudo feito'} · {doneN}/{items.length}</span>}
          <span className="grow" />
          <button className="btn sm" onClick={() => setHist(true)}><Icon name="history" size={14} /> Apontamentos</button>
          <button className="btn sm" onClick={() => setManage(true)}><Icon name="filter" size={14} /> {isAdmin ? 'Gerenciar rotinas' : 'Minhas rotinas'}</button>
        </div>
        {!items.length && <p className="muted small">{data.routines.length ? 'Nenhuma rotina sua neste dia.' : 'Nenhuma rotina diária criada ainda.'} Para criar: "Nova tarefa" → "Rotina diária", ou o botão ao lado.</p>}
        {!collapsed && future && items.length > 0 && <p className="muted small">Dia futuro: só dá para concluir no próprio dia.</p>}
        {!collapsed && groups.filter((g) => g.list.length).map(renderGroup)}
        {open && <CheckModal it={open} r={rt.get(open.routine_id)} label={`${cl.get(open.business_id)?.name}${open.channel_id ? ' · ' + chName(open.channel_id) : ''}`} date={date} future={future} pname={pname} onClose={() => setOpen(null)} />}
        {manage && <ManageRoutines data={data} people={people} onClose={() => setManage(false)} />}
        {hist && <History data={data} people={people} onClose={() => setHist(false)} />}
      </div>
    );
  }

  return (
    <div>
      <div className="toolbar">
        <Segmented value={who} onChange={(v) => { setWho(v); save('rot.who', v); }} options={[['mine', 'Minhas', 'users'], ['all', 'Todas', 'list']]} />
        <select className="sm" value={by} onChange={(e) => { setBy(e.target.value); save('rot.by', e.target.value); }}>
          <option value="routine">Agrupar por rotina</option><option value="client">Agrupar por cliente</option>
        </select>
        <select className="sm" value={biz} onChange={(e) => setBiz(e.target.value)}>
          <option value="">Todos os clientes</option>{data.clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
        <span className="grow" />
        <button className="btn sm" onClick={() => setHist(true)}><Icon name="history" size={14} /> Histórico de apontamentos</button>
        <button className="btn sm" onClick={() => setManage(true)}><Icon name="filter" size={14} /> {isAdmin ? 'Gerenciar rotinas' : 'Minhas rotinas'}</button>
      </div>

      {!data.routines.length ? (
        <Empty>Nenhuma rotina diária criada ainda.{isAdmin ? ' Clique em "Gerenciar rotinas" para criar a primeira (ex.: "Responder perguntas", "Conferir ADS").' : ' Um administrador cria as rotinas.'}</Empty>
      ) : (<>
        <div className="summary-strip">
          <div><small>Feitas {date === data.today ? 'hoje' : `em ${fmtDate(date)}`}</small><b>{doneN}/{items.length}</b></div>
          <div className="grow"><Progress value={items.length ? (doneN / items.length) * 100 : 0} /></div>
        </div>
        {future && <p className="muted small">Dia futuro: dá para ver o que vai ter, mas só dá para concluir no próprio dia.</p>}
        {!items.length && <Empty>{who === 'mine' ? 'Nenhuma rotina sua neste dia. Troque para "Todas" para ver as da equipe.' : 'Nenhuma rotina neste dia.'}</Empty>}
        {groups.filter((g) => g.list.length).map(renderGroup)}
      </>)}

      {open && <CheckModal it={open} r={rt.get(open.routine_id)} label={`${cl.get(open.business_id)?.name}${open.channel_id ? ' · ' + chName(open.channel_id) : ''}`} date={date} future={future} pname={pname} onClose={() => setOpen(null)} />}
      {manage && <ManageRoutines data={data} people={people} onClose={() => setManage(false)} />}
      {hist && <History data={data} people={people} onClose={() => setHist(false)} />}
    </div>
  );
}

// imagem → JPEG reduzido (prints ficam leves no banco); PDF vai como está
const MAX_SIDE = 1800;
async function prepFile(file) {
  const read = (f) => new Promise((ok, err) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = err; r.readAsDataURL(f); });
  if (file.type === 'application/pdf') return { name: file.name, mime: file.type, data: await read(file) };
  if (!file.type.startsWith('image/')) throw new Error('Envie imagem (print) ou PDF');
  const url = await read(file);
  const img = await new Promise((ok, err) => { const i = new Image(); i.onload = () => ok(i); i.onerror = err; i.src = url; });
  const k = Math.min(1, MAX_SIDE / Math.max(img.width, img.height));
  const c = document.createElement('canvas'); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
  const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(img, 0, 0, c.width, c.height);
  return { name: (file.name || 'print').replace(/\.\w+$/, '') + '.jpg', mime: 'image/jpeg', data: c.toDataURL('image/jpeg', 0.82), preview: c.toDataURL('image/jpeg', 0.5) };
}

// miniaturas dos anexos (clique abre em tamanho real)
export function FileThumbs({ files, onRemove }) {
  if (!files?.length) return null;
  return (
    <div className="rot-files">
      {files.map((f) => (
        <span key={f.id || f.key} className="rot-file">
          {f.id ? (
            <a href={`/api/routine-files/${f.id}`} target="_blank" rel="noreferrer" title={f.name}>
              {f.mime === 'application/pdf' ? <span className="rot-pdf">PDF</span> : <img src={`/api/routine-files/${f.id}`} alt={f.name} loading="lazy" />}
            </a>
          ) : f.mime === 'application/pdf' ? <span className="rot-pdf">PDF</span> : <img src={f.preview} alt={f.name} />}
          {onRemove && <button type="button" title="Remover" onClick={() => onRemove(f)}>×</button>}
        </span>
      ))}
    </div>
  );
}

function CheckModal({ it, r, label, date, future, pname, onClose }) {
  const { me, isAdmin } = useApp();
  const k = it.check;
  const canEdit = !k || isAdmin || k.user_id === me.id;
  const [note, setNote] = useState(k?.note || '');
  const [incident, setIncident] = useState(!!k?.incident);
  const [saved, setSaved] = useState(k?.files || []); // já gravados
  const [pending, setPending] = useState([]); // ainda não enviados
  const [busy, setBusy] = useState(false);
  const [resolution, setResolution] = useState(k?.incident_resolution || '');
  const editable = canEdit && !future;

  const addFiles = async (list) => {
    const out = [];
    for (const f of list) {
      if (saved.length + pending.length + out.length >= 10) { toast('Máximo de 10 anexos', 'error'); break; }
      try { out.push({ ...(await prepFile(f)), key: Math.random() }); } catch (e) { toast(e.message, 'error'); }
    }
    setPending((p) => [...p, ...out]);
  };
  const onPaste = (e) => {
    const imgs = [...(e.clipboardData?.items || [])].filter((x) => x.type.startsWith('image/')).map((x) => x.getAsFile()).filter(Boolean);
    if (imgs.length) { e.preventDefault(); addFiles(imgs); toast(`${imgs.length} print(s) colado(s)`); }
  };
  const removeSaved = async (f) => {
    if (!window.confirm('Remover este anexo?')) return;
    try { await api(`/routine-files/${f.id}`, { method: 'DELETE' }); setSaved((l) => l.filter((x) => x.id !== f.id)); emitLocal(); } catch (e) { toast(e.message, 'error'); }
  };
  const submit = async () => {
    if (note.trim().length < 3) return toast(incident ? 'Descreva a intercorrência' : 'Escreva o apontamento do que foi visto', 'error');
    setBusy(true);
    try {
      const row = await api('/routine-checks', { method: 'POST', body: { routine_id: it.routine_id, business_id: it.business_id, channel_id: it.channel_id, day: date, note, incident } });
      let fail = 0;
      for (const f of pending) {
        try { await api(`/routine-checks/${row.id}/files`, { method: 'POST', body: { name: f.name, mime: f.mime, data: f.data } }); } catch { fail++; }
      }
      emitLocal();
      toast(fail ? `Salvo, mas ${fail} anexo(s) não subiram` : incident ? 'Intercorrência informada — os administradores foram avisados' : k ? 'Apontamento atualizado' : 'Concluída', fail ? 'error' : 'success');
      onClose();
    } catch (e) { toast(e.message, 'error'); } finally { setBusy(false); }
  };
  const undo = async () => {
    if (!window.confirm('Desfazer a conclusão? O apontamento e os prints anexados serão removidos.')) return;
    try { await api(`/routine-checks/${k.id}`, { method: 'DELETE' }); emitLocal(); onClose(); } catch (e) { toast(e.message, 'error'); }
  };
  const resolve = async (on) => {
    try { await api(`/routine-checks/${k.id}/resolve`, { method: 'PATCH', body: { resolved: on, resolution } }); emitLocal(); toast(on ? 'Intercorrência marcada como resolvida' : 'Intercorrência reaberta'); onClose(); }
    catch (e) { toast(e.message, 'error'); }
  };

  return (
    <Modal title={`${r.title} — ${label}`} onClose={onClose} wide footer={<>
      {k && canEdit && <button className="btn danger" onClick={undo}>Desfazer</button>}
      <span className="grow" />
      <button className="btn" onClick={onClose}>Fechar</button>
      {editable && <button className={'btn ' + (incident ? 'danger-solid' : 'primary')} disabled={busy} onClick={submit}>{busy ? 'Salvando…' : incident ? (k?.incident ? 'Salvar intercorrência' : 'Informar intercorrência') : k ? 'Salvar apontamento' : 'Concluir'}</button>}
    </>}>
      <div onPaste={editable ? onPaste : undefined}>
        {r.description && <p className="muted" style={{ whiteSpace: 'pre-wrap', marginTop: 0 }}>{r.description}</p>}
        <p className="small muted">{fmtDate(date)}{it.resp.length ? ` · responsável: ${it.resp.map(pname).join(', ')}` : ''}</p>
        {k && <p className="small">Concluída por <b>{k.user_name}</b> em {fmtDateTime(k.created_at)}{k.updated_at !== k.created_at ? ` · editada ${fmtDateTime(k.updated_at)}` : ''}</p>}

        {editable && (
          <div className="rot-mode">
            <button type="button" className={!incident ? 'on' : ''} onClick={() => setIncident(false)}>✓ Tudo certo — concluir</button>
            <button type="button" className={incident ? 'on bad' : ''} onClick={() => setIncident(true)}>⚠ Informar intercorrência</button>
          </div>
        )}
        {!editable && k?.incident && <p className="rot-inc-tag">⚠ Intercorrência</p>}

        <Field label={incident ? 'O que aconteceu? Descreva a intercorrência (obrigatório)' : 'Apontamento — o que foi visto neste ponto (obrigatório)'}>
          <textarea rows={5} autoFocus value={note} disabled={!editable} onChange={(e) => setNote(e.target.value)} className={incident ? 'rot-inc-text' : ''}
            placeholder={incident ? 'Ex.: conta com anúncio pausado por denúncia; cliente sem estoque do SKU X; mediação aberta com prazo até amanhã…' : 'Ex.: 3 perguntas respondidas, 1 reclamação sobre prazo encaminhada ao cliente; ADS com ACOS 12%…'} />
        </Field>

        <div className="field">
          <label>Prints / anexos {saved.length + pending.length > 0 && <span className="muted">({saved.length + pending.length})</span>}</label>
          <FileThumbs files={[...saved, ...pending]} onRemove={editable ? (f) => (f.id ? removeSaved(f) : setPending((l) => l.filter((x) => x.key !== f.key))) : null} />
          {editable && (
            <div className="rot-drop" onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); addFiles([...e.dataTransfer.files]); }}>
              <label className="btn sm">📎 Anexar print<input type="file" accept="image/*,application/pdf" multiple hidden onChange={(e) => { addFiles([...e.target.files]); e.target.value = ''; }} /></label>
              <span className="muted small">ou cole com <b>Ctrl+V</b> aqui na janela, ou arraste a imagem</span>
            </div>
          )}
          {!editable && !saved.length && <p className="muted small">Sem anexos.</p>}
        </div>

        {k?.incident && (
          <div className="rot-resolve">
            {k.incident_resolved_at ? (
              <p className="small"><b>✓ Resolvida</b> por {k.resolved_name || '—'} em {fmtDateTime(k.incident_resolved_at)}{k.incident_resolution ? ` — ${k.incident_resolution}` : ''}</p>
            ) : <p className="small"><b>Em aberto</b> — aguardando o gestor.</p>}
            {isAdmin && (k.incident_resolved_at
              ? <button className="btn sm" onClick={() => resolve(false)}>Reabrir</button>
              : <div className="row gap"><input placeholder="Como foi resolvida (opcional)" value={resolution} onChange={(e) => setResolution(e.target.value)} style={{ flex: 1 }} /><button className="btn sm primary" onClick={() => resolve(true)}>Marcar como resolvida</button></div>)}
          </div>
        )}
      </div>
    </Modal>
  );
}

function ManageRoutines({ data, people, onClose }) {
  const { isAdmin } = useApp();
  const [edit, setEdit] = useState(null);
  const pname = (id) => people.find((p) => p.id === id)?.name || '—';
  const toggle = async (r) => { try { await api(`/routines/${r.id}`, { method: 'PATCH', body: { active: !r.active } }); emitLocal(); } catch (e) { toast(e.message, 'error'); } };
  if (edit) return <RoutineForm r={edit === 'new' ? null : edit} data={data} people={people} onClose={() => setEdit(null)} />;
  return (
    <Modal title={isAdmin ? 'Rotinas diárias' : 'Minhas rotinas (criadas por você)'} wide onClose={onClose} footer={<><span className="grow" /><button className="btn primary" onClick={() => setEdit('new')}><Icon name="plus" size={14} /> Nova rotina</button></>}>
      <p className="muted small" style={{ marginTop: 0 }}>Cada rotina aparece todos os dias marcados, em cada cliente (ou em cada canal de cada cliente). Para concluir, a pessoa precisa escrever o que foi visto.</p>
      {!data.all_routines.length ? <Empty>Nenhuma rotina ainda.</Empty> : (
        <table className="workload-table rot-table">
          <thead><tr><th>Rotina</th><th>Onde</th><th>Quem faz</th><th>Dias</th><th /></tr></thead>
          <tbody>{data.all_routines.map((r) => (
            <tr key={r.id}>
              <td style={{ opacity: r.active ? 1 : 0.55 }}><b>{r.title}</b>{!r.active && <span className="muted small"> (pausada)</span>}{r.description && <div className="muted small">{r.description.slice(0, 90)}</div>}</td>
              <td className="small">{r.scope === 'canal' ? 'Cada canal' : 'Cada cliente'}{r.business_ids ? ` · ${r.business_ids.length} cliente(s)` : ' · todos os clientes'}{r.channel_ids ? ` · ${r.channel_ids.length} canal(is)` : ''}</td>
              <td className="small">{r.who === 'fixo' ? pname(r.user_id) : WHO[r.who]}</td>
              <td className="small">{r.weekdays.map((d) => WD[d]).join(', ')}</td>
              <td className="nowrap"><button className="btn sm" onClick={() => setEdit(r)}>Editar</button> <button className="btn sm" onClick={() => toggle(r)}>{r.active ? 'Pausar' : 'Reativar'}</button></td>
            </tr>
          ))}</tbody>
        </table>
      )}
    </Modal>
  );
}

function RoutineForm({ r, data, people, onClose }) {
  const { channels, me, isAdmin } = useApp();
  const [f, setF] = useState(() => ({ title: r?.title || '', description: r?.description || '', scope: r?.scope || 'cliente', who: r?.who || (isAdmin ? 'estrategico' : 'fixo'), user_id: r?.user_id || (isAdmin ? '' : me.id),
    weekdays: r?.weekdays || [1, 2, 3, 4, 5], business_ids: r?.business_ids || [], channel_ids: r?.channel_ids || [] }));
  const set = (k, v) => setF({ ...f, [k]: v });
  const tog = (k, v) => set(k, f[k].includes(v) ? f[k].filter((x) => x !== v) : [...f[k], v]);
  const usedCh = [...new Set(data.channels.map((c) => c.channel_id))];
  const chs = channels.filter((c) => usedCh.includes(c.id));
  const submit = async () => {
    try {
      const body = { ...f, user_id: f.who === 'fixo' ? f.user_id : null };
      await api(r ? `/routines/${r.id}` : '/routines', { method: r ? 'PATCH' : 'POST', body });
      emitLocal(); toast(r ? 'Rotina atualizada' : 'Rotina criada'); onClose();
    } catch (e) { toast(e.message, 'error'); }
  };
  return (
    <Modal title={r ? 'Editar rotina' : 'Nova rotina diária'} wide onClose={onClose} footer={<><span className="grow" /><button className="btn" onClick={onClose}>Voltar</button><button className="btn primary" onClick={submit}>Salvar</button></>}>
      <Field label="Nome da rotina"><input value={f.title} autoFocus onChange={(e) => set('title', e.target.value)} placeholder="Ex.: Responder perguntas e mensagens" /></Field>
      <Field label="O que deve ser visto (instrução)"><textarea rows={3} value={f.description} onChange={(e) => set('description', e.target.value)} placeholder="Ex.: Conferir perguntas sem resposta, reclamações e mediações abertas." /></Field>
      <div className="row gap wrap">
        <Field label="Repetir em">
          <select value={f.scope} onChange={(e) => set('scope', e.target.value)}><option value="cliente">Cada cliente (1 por cliente)</option><option value="canal">Cada canal de cada cliente</option></select>
        </Field>
        <Field label="Quem faz">
          <select value={f.who} onChange={(e) => set('who', e.target.value)}>{Object.entries(WHO).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
        </Field>
        {f.who === 'fixo' && <Field label="Pessoa"><select value={f.user_id} onChange={(e) => set('user_id', e.target.value)}><option value="">Escolha…</option>{people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>}
      </div>
      <Field label="Dias da semana">
        <div className="row gap wrap">{WD.map((l, i) => <label key={i} className="check small"><input type="checkbox" checked={f.weekdays.includes(i)} onChange={() => tog('weekdays', i)} /> {l}</label>)}</div>
      </Field>
      <Field label={`Clientes (${f.business_ids.length ? f.business_ids.length + ' escolhido(s)' : 'nenhum marcado = todos, inclusive os que entrarem depois'})`}>
        <div className="row gap wrap">{data.clients.map((c) => <label key={c.id} className="check small"><input type="checkbox" checked={f.business_ids.includes(c.id)} onChange={() => tog('business_ids', c.id)} /> {c.name}</label>)}</div>
      </Field>
      <Field label={`Canais (${f.channel_ids.length ? f.channel_ids.length + ' escolhido(s)' : 'nenhum marcado = todos'})`}>
        <div className="row gap wrap">{chs.map((c) => <label key={c.id} className="check small"><input type="checkbox" checked={f.channel_ids.includes(c.id)} onChange={() => tog('channel_ids', c.id)} /> {c.name}</label>)}</div>
      </Field>
      <p className="muted small">"Quem faz" usa os responsáveis cadastrados em Configurações → canais de cada cliente. Cada pessoa vê as suas em "Minhas".</p>
    </Modal>
  );
}

export function History({ data, people, onClose, initial = {} }) {
  const { isAdmin } = useApp();
  const [f, setF] = useState({ from: addDays(data.today, -6), to: data.today, routine: '', business: '', user: '', incident: '', ...initial });
  const qs = new URLSearchParams(Object.entries(f).filter(([, v]) => v)).toString();
  const h = useData(`/routine-history?${qs}`);
  const set = (k, v) => setF({ ...f, [k]: v });
  return (
    <Modal title="Histórico de apontamentos" wide onClose={onClose}>
      <div className="row gap wrap" style={{ marginBottom: 10 }}>
        <input type="date" value={f.from} onChange={(e) => set('from', e.target.value)} /> até <input type="date" value={f.to} onChange={(e) => set('to', e.target.value)} />
        <select value={f.routine} onChange={(e) => set('routine', e.target.value)}><option value="">Todas as rotinas</option>{data.routines.map((r) => <option key={r.id} value={r.id}>{r.title}</option>)}</select>
        <select value={f.business} onChange={(e) => set('business', e.target.value)}><option value="">Todos os clientes</option>{data.clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
        {isAdmin && <select value={f.user} onChange={(e) => set('user', e.target.value)}><option value="">Todas as pessoas</option>{people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>}
        <select value={f.incident} onChange={(e) => set('incident', e.target.value)}><option value="">Todos os apontamentos</option><option value="1">Só intercorrências</option><option value="open">Intercorrências em aberto</option></select>
      </div>
      {!h.data ? <Loading /> : !h.data.length ? <Empty>Nenhum apontamento nesse período.</Empty> : (
        <div className="rot-hist">{h.data.map((k) => (
          <div key={k.id} className={'rot-hist-row' + (k.incident ? ' inc' : '')}>
            <div className="small">{k.incident && <span className="rot-inc-tag sm">{k.incident_resolved_at ? '✓ intercorrência resolvida' : '⚠ intercorrência'}</span>} <b>{fmtDate(k.day)}</b> · {k.business_name}{k.channel_name ? ` · ${k.channel_name}` : ''} · <b>{k.title}</b> · <span className="muted">{k.user_name} às {fmtDateTime(k.created_at).slice(-5)}</span></div>
            <div className="rot-hist-note">{k.note}</div>
            {k.incident_resolution && <div className="small muted">Resolução ({k.resolved_name}): {k.incident_resolution}</div>}
            <FileThumbs files={k.files} />
          </div>
        ))}</div>
      )}
    </Modal>
  );
}

// abre o formulário de nova rotina a partir de qualquer tela (ex.: "Nova tarefa" → "Rotina diária")
export function NewRoutineModal({ onClose }) {
  const { me } = useApp();
  const people = usePeople();
  const { data } = useData(`/routines?day=${me.today}`);
  if (!data) return null;
  return <RoutineForm r={null} data={data} people={people} onClose={onClose} />;
}
