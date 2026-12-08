import React, { useState } from 'react';
import { api, toast, emitLocal, PALETTE, TABS, COMMON_CHANNELS, CLIENT_TABS, CONS_TABS, useData } from '../lib.js';
import { Card, Avatar, Modal, Field, Icon } from '../ui.jsx';
import { useApp } from '../App.jsx';
import RoutineBuilder from '../components/RoutineBuilder.jsx';

// section: 'clientes' (clientes e acessos), 'usuarios' (equipe), 'cadastros' (listas gerais) ou tudo (página /equipe)
export default function Team({ section }) {
  const { users, teams, categories, me, businesses: bizModo, channels } = useApp();
  // Configurações mostra os clientes dos dois tipos (Assessoria e Consultoria), qualquer que seja o modo do topo
  const todosTipos = useData(me.role === 'admin' ? '/businesses?todos_tipos=1' : null);
  const businesses = todosTipos.data || bizModo;
  const show = (k) => !section || section === k;
  const addCommon = async () => {
    const have = new Set(channels.map((c) => c.name.toLowerCase()));
    const todo = COMMON_CHANNELS.filter(([n]) => !have.has(n.toLowerCase()));
    for (const [name, color] of todo) await api('/channels', { method: 'POST', body: { name, color } });
    emitLocal(); toast(todo.length ? `${todo.length} canais adicionados` : 'Os canais comuns já estão cadastrados', 'success');
  };
  const [editUser, setEditUser] = useState(null);
  const [routine, setRoutine] = useState(false);
  const [clearing, setClearing] = useState(false);
  return (
    <div className={section ? '' : 'page'}>
      {!section && (
      <div className="page-head">
        <div><h1>Equipe e cadastros</h1><p className="muted">Usuários, permissões, equipes e categorias de atividade</p></div>
      </div>)}
      {show('cadastros') && (
        <div className="row gap wrap" style={{ marginBottom: 12, justifyContent: 'flex-end' }}>
          <button className="btn danger" onClick={() => setClearing(true)}><Icon name="trash" /> Limpar atividades</button>
          <button className="btn" onClick={() => setRoutine(true)}><Icon name="repeat" /> Montar rotina em lote</button>
        </div>
      )}
      {show('clientes') && <ClientsAdmin users={users} businesses={businesses} onEdit={setEditUser} />}
      {show('usuarios') && (
      <Card title={`Usuários da equipe (${users.filter((u) => u.role !== 'client').length})`} actions={<button className="btn sm primary" onClick={() => setEditUser({})}><Icon name="plus" size={14} /> Novo usuário</button>}>
        <div className="table-scroll">
          <table className="simple">
            <thead><tr><th>Nome</th><th>E-mail</th><th>Perfil</th><th>Equipe</th><th>Clientes</th><th>Abas liberadas</th><th>Situação</th><th /></tr></thead>
            <tbody>
              {users.filter((u) => u.role !== 'client').map((u) => (
                <tr key={u.id} className={u.active ? '' : 'inactive'}>
                  <td><span className="row gap-s"><Avatar name={u.name} id={u.id} size={26} />{u.name}{u.id === me.id && <span className="tag">você</span>}</span></td>
                  <td>{u.email}</td>
                  <td><span className={'tag ' + (u.role === 'admin' ? 'primary' : '')}>{u.role === 'admin' ? 'Administrador' : 'Colaborador'}</span></td>
                  <td>{u.team_name || '—'}</td>
                  <td className="small">{u.role === 'admin' || u.all_clients !== false ? <span className="muted">Todos</span>
                    : (u.business_ids || []).length ? businesses.filter((b) => u.business_ids.includes(b.id)).map((b) => b.name).join(', ') : <span className="tag danger">nenhum</span>}</td>
                  <td className="small">{u.role === 'admin' || !u.allowed_tabs ? <span className="muted">Todas</span>
                    : TABS.filter(([k]) => u.allowed_tabs.includes(k)).map(([, l]) => l).join(', ')}</td>
                  <td>{u.active ? <span className="tag ok">Ativo</span> : <span className="tag">Inativo</span>}</td>
                  <td><button className="icon-btn sm" onClick={() => setEditUser(u)}><Icon name="edit" size={14} /></button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>)}
      {show('cadastros') && (<>
      <div className="grid-2 cards">
        <SimpleList title="Canais de marketplace" path="channels" items={channels} withColor noun="canal"
          extra={<button className="btn sm" onClick={addCommon}>Adicionar canais comuns</button>} />
      </div>
      <div className="grid-2 cards">
        <SimpleList title="Equipes" path="teams" items={teams} noun="equipe" />
        <SimpleList title="Categorias de atividade" path="categories" items={categories} withColor noun="categoria" />
      </div>
      </>)}
      {editUser && <UserForm user={editUser} teams={teams} businesses={businesses} onClose={() => setEditUser(null)} />}
      {routine && <RoutineBuilder onClose={() => setRoutine(false)} />}
      {clearing && <ClearTasks users={users} onClose={() => setClearing(false)} />}
    </div>
  );
}

function UserForm({ user, teams, businesses: bizModo, onClose }) {
  // os dois tipos (Assessoria e Consultoria), sem o filtro do modo do topo: salvar nunca tira o acesso a clientes do outro tipo
  const todos = useData('/businesses?todos_tipos=1');
  const businesses = todos.data || bizModo;
  const editing = !!user.id;
  const isClient = (user.role || '') === 'client';
  const [f, setF] = useState({ name: user.name || '', email: user.email || '', password: '', role: user.role || 'member', team_id: user.team_id || '', active: user.active ?? true,
    tabs: user.allowed_tabs || (isClient ? CLIENT_TABS : TABS).map(([k]) => k),
    business_id: user.business_id || '', all_clients: user.all_clients !== false, business_ids: user.business_ids || [], tabs_consultoria: user.tabs_consultoria || [] });
  const toggleCons = (k) => setF({ ...f, tabs_consultoria: f.tabs_consultoria.includes(k) ? f.tabs_consultoria.filter((x) => x !== k) : [...f.tabs_consultoria, k] });
  const toggleBiz = (id) => setF({ ...f, business_ids: f.business_ids.includes(id) ? f.business_ids.filter((x) => x !== id) : [...f.business_ids, id] });
  const toggleTab = (k) => setF({ ...f, tabs: f.tabs.includes(k) ? f.tabs.filter((x) => x !== k) : [...f.tabs, k] });
  const set = (k) => (e) => setF({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });
  const save = async () => {
    try {
      if (f.role !== 'admin' && !f.tabs.length) return toast('Libere ao menos uma aba', 'error');
      if (f.role === 'client' && !f.business_id) return toast('Escolha o cliente deste acesso', 'error');
      if (f.role === 'member' && !f.all_clients && !f.business_ids.length) return toast('Marque pelo menos um cliente (ou deixe "Todos os clientes")', 'error');
      const { tabs, ...rest } = f;
      const body = { ...rest, team_id: f.team_id || null, allowed_tabs: f.role === 'admin' ? null : tabs };
      if (f.role !== 'client') delete body.business_id;
      if (f.role !== 'member') { delete body.all_clients; delete body.business_ids; delete body.tabs_consultoria; }
      if (!todos.data) delete body.business_ids; // a lista completa ainda não carregou: não regrava os clientes
      if (editing && !body.password) delete body.password;
      if (editing) await api(`/users/${user.id}`, { method: 'PATCH', body }); else await api('/users', { method: 'POST', body });
      emitLocal(); toast(editing ? 'Usuário atualizado' : f.role === 'client' ? 'Acesso do cliente criado. Envie o e-mail e a senha ao cliente.' : 'Usuário criado. Envie o e-mail e a senha ao colaborador.', 'success'); onClose();
    } catch (e) { toast(e.message, 'error'); }
  };
  return (
    <Modal title={f.role === 'client' ? (editing ? 'Editar acesso do cliente' : 'Novo acesso de cliente') : editing ? 'Editar usuário' : 'Novo usuário'} onClose={onClose} footer={<button className="btn primary" onClick={save}>Salvar</button>}>
      <Field label="Nome"><input value={f.name} onChange={set('name')} /></Field>
      <Field label="E-mail (login)"><input type="email" value={f.email} onChange={set('email')} /></Field>
      <Field label={editing ? 'Nova senha (deixe em branco para manter)' : 'Senha inicial (mín. 6 caracteres)'}><input type="text" value={f.password} onChange={set('password')} /></Field>
      {f.role === 'client' ? (<>
        <Field label="Cliente (só verá os dados deste cliente)">
          <select value={f.business_id} onChange={set('business_id')}><option value="">Escolha…</option>{businesses.map((b) => <option key={b.id} value={b.id}>{b.name}{b.tipo === 'consultoria' ? ' (Consultoria — aluno)' : ''}</option>)}</select>
        </Field>
        <div className="field">
          <span>Abas liberadas para o cliente (somente visualização)</span>
          <div className="tabs-grid">
            {CLIENT_TABS.map(([k, l]) => <label key={k} className="check"><input type="checkbox" checked={f.tabs.includes(k)} onChange={() => toggleTab(k)} /> {l}</label>)}
          </div>
          <small className="muted">O cliente só vê os dados dele e não consegue alterar nada.</small>
        </div>
      </>) : (
      <div className="grid-2">
        <Field label="Perfil">
          <select value={f.role} onChange={set('role')}><option value="member">Colaborador</option><option value="admin">Administrador</option></select>
        </Field>
        <Field label="Equipe">
          <select value={f.team_id} onChange={set('team_id')}><option value="">—</option>{teams.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select>
        </Field>
      </div>)}
      {f.role === 'member' && (
        <div className="field">
          <span>Clientes que o colaborador pode ver</span>
          <div className="mini-seg" style={{ margin: '4px 0 8px' }}>
            <button type="button" className={f.all_clients ? 'on' : ''} onClick={() => setF({ ...f, all_clients: true })}>Todos os clientes</button>
            <button type="button" className={!f.all_clients ? 'on' : ''} onClick={() => setF({ ...f, all_clients: false })}>Só os selecionados</button>
          </div>
          {!f.all_clients && <div className="tabs-grid">{businesses.map((b) => <label key={b.id} className="check"><input type="checkbox" checked={f.business_ids.includes(b.id)} onChange={() => toggleBiz(b.id)} /> {b.name} {b.tipo === 'consultoria' && <span className="tipo-tag consultoria">Consultoria</span>}</label>)}</div>}
          <small className="muted">{f.all_clients ? 'Vê todos os clientes, inclusive os que forem cadastrados depois.' : 'Não vê nada dos outros clientes: anúncios, vendas, projetos, OKRs, rotina e resumo.'}</small>
        </div>
      )}
      {f.role === 'member' ? (
        <div className="field">
          <span>Abas que o colaborador pode acessar</span>
          <div className="tabs-grid">
            {TABS.map(([k, l]) => (
              <label key={k} className="check"><input type="checkbox" checked={f.tabs.includes(k)} onChange={() => toggleTab(k)} /> {l}</label>
            ))}
          </div>
          <small className="muted">Em todas as abas o colaborador vê apenas as próprias tarefas e tempos.</small>
          <span style={{ marginTop: 12, display: 'block' }}>Abas na Consultoria</span>
          <div className="tabs-grid">
            {CONS_TABS.map(([k, l]) => <label key={k} className="check"><input type="checkbox" checked={f.tabs_consultoria.includes(k)} onChange={() => toggleCons(k)} /> {l}</label>)}
          </div>
          <small className="muted">{f.tabs_consultoria.length ? 'Vê a versão Consultoria com estas abas (só os clientes de consultoria liberados acima).' : 'Sem nenhuma marcada, não tem acesso à versão Consultoria.'}</small>
        </div>
      ) : f.role === 'admin' ? <p className="muted small" style={{ margin: 0 }}>Administradores acessam todas as abas e dados.</p> : null}
      {editing && <label className="check"><input type="checkbox" checked={f.active} onChange={set('active')} /> Usuário ativo (pode acessar o sistema)</label>}
    </Modal>
  );
}

function SimpleList({ title, path, items, withColor, noun, hint, extra }) {
  const [name, setName] = useState('');
  const [color, setColor] = useState(PALETTE[items.length % PALETTE.length]);
  const add = async () => {
    if (!name.trim()) return;
    try { await api(`/${path}`, { method: 'POST', body: { name, color } }); setName(''); setColor(PALETTE[(items.length + 1) % PALETTE.length]); emitLocal(); } catch (e) { toast(e.message, 'error'); }
  };
  const rename = async (it) => {
    const n = prompt('Novo nome', it.name);
    if (!n) return;
    try { await api(`/${path}/${it.id}`, { method: 'PATCH', body: { name: n } }); emitLocal(); } catch (e) { toast(e.message, 'error'); }
  };
  const recolor = async (it, c) => { await api(`/${path}/${it.id}`, { method: 'PATCH', body: { name: it.name, color: c } }); emitLocal(); };
  const remove = async (it) => {
    if (!confirm(`Excluir "${it.name}"? As tarefas vinculadas ficarão sem ${noun}.`)) return;
    try { await api(`/${path}/${it.id}`, { method: 'DELETE' }); emitLocal(); } catch (e) { toast(e.message, 'error'); }
  };
  return (
    <Card title={title} actions={extra}>
      {hint && <p className="muted small" style={{ marginTop: -6 }}>{hint}</p>}
      <div className="row gap-s mb">
        {withColor && <input type="color" value={color} onChange={(e) => setColor(e.target.value)} className="color" />}
        <input className="grow" value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && add()} placeholder={`Adicionar ${noun}`} />
        <button className="btn primary" onClick={add}><Icon name="plus" /></button>
      </div>
      <ul className="simple-list">
        {items.map((it) => (
          <li key={it.id}>
            {withColor && <input type="color" value={it.color} onChange={(e) => recolor(it, e.target.value)} className="color sm" />}
            <span className="grow">{it.name}</span>
            <button className="icon-btn sm" onClick={() => rename(it)}><Icon name="edit" size={14} /></button>
            <button className="icon-btn sm" onClick={() => remove(it)}><Icon name="trash" size={14} /></button>
          </li>
        ))}
        {!items.length && <li className="muted">Nenhum cadastro ainda.</li>}
      </ul>
    </Card>
  );
}

function ClearTasks({ users, onClose }) {
  const [userId, setUserId] = useState('');
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    try {
      const r = await api('/admin/clear-tasks', { method: 'POST', body: { confirm: text, user_id: userId || null } });
      emitLocal(); toast(`Limpeza concluída: ${r.tasks} tarefas, ${r.recurrences} rotinas e ${r.time_entries} registros de tempo removidos`, 'success'); onClose();
    } catch (e) { toast(e.message, 'error'); } finally { setBusy(false); }
  };
  const who = users.find((u) => u.id === Number(userId))?.name;
  return (
    <Modal title="Limpar atividades" onClose={onClose}
      footer={<><button className="btn" onClick={onClose}>Cancelar</button>
        <button className="btn danger-solid" disabled={text !== 'LIMPAR' || busy} onClick={run}>{busy ? 'Limpando…' : 'Limpar definitivamente'}</button></>}>
      <div className="warn-box danger">
        Remove <b>definitivamente</b> as tarefas, rotinas recorrentes, subtarefas, observações e registros de tempo {who ? <>de <b>{who}</b></> : <>de <b>todos os colaboradores</b></>}.
        Usuários, empresas, canais, categorias, equipes e metas são mantidos. Não é possível desfazer.
      </div>
      <Field label="De quem">
        <select value={userId} onChange={(e) => setUserId(e.target.value)}>
          <option value="">Todos os colaboradores</option>
          {users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
        </select>
      </Field>
      <Field label="Digite LIMPAR para confirmar"><input value={text} onChange={(e) => setText(e.target.value)} placeholder="LIMPAR" /></Field>
    </Modal>
  );
}

// acessos dos clientes (login do cliente, só leitura), agrupados por cliente — como no Marketplace Dashboard
function ClientAccess({ users, businesses, onEdit }) {
  const by = businesses.map((b) => ({ b, list: users.filter((u) => u.business_id === b.id) }));
  const tabs = (u) => (u.allowed_tabs ? CLIENT_TABS.filter(([k]) => u.allowed_tabs.includes(k)).map(([, l]) => l).join(', ') : 'Todas');
  return (
    <Card title={`Acessos dos clientes (${users.length})`} actions={<button className="btn sm primary" onClick={() => onEdit({ role: 'client' })}><Icon name="plus" size={14} /> Novo acesso de cliente</button>}>
      <p className="muted small" style={{ marginTop: -6 }}>Login para o cliente acompanhar o trabalho: ele entra com e-mail e senha e vê <b>só os dados dele</b>, nas abas liberadas, sem poder alterar nada.</p>
      <div className="table-scroll">
        <table className="simple">
          <thead><tr><th>Cliente</th><th>Nome</th><th>E-mail</th><th>Abas</th><th>Situação</th><th /></tr></thead>
          <tbody>
            {by.map(({ b, list }) => (list.length ? list : [null]).map((u, i) => (
              <tr key={u ? u.id : 'b' + b.id} className={u && !u.active ? 'inactive' : ''}>
                <td>{i === 0 && <span className="row gap-s"><i className="dot" style={{ background: b.color, width: 9, height: 9, borderRadius: 3, display: 'inline-block' }} /><b>{b.name}</b></span>}</td>
                {u ? (<>
                  <td>{u.name}</td><td>{u.email}</td><td className="small">{tabs(u)}</td>
                  <td>{u.active ? <span className="tag ok">Ativo</span> : <span className="tag">Inativo</span>}</td>
                  <td><button className="icon-btn sm" onClick={() => onEdit(u)}><Icon name="edit" size={14} /></button></td>
                </>) : (<>
                  <td colSpan={4} className="muted small">sem acesso</td>
                  <td><button className="link small" onClick={() => onEdit({ role: 'client', business_id: b.id })}>+ criar</button></td>
                </>)}
              </tr>
            )))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

// Clientes e acessos (como no Marketplace Dashboard): cada cliente com seus canais, quem da equipe vê e os logins do cliente
function ClientsAdmin({ users, businesses, onEdit }) {
  const ads = useData('/ads');
  const [team, setTeam] = useState(null);
  const [name, setName] = useState('');
  const [tipoNovo, setTipoNovo] = useState('assessoria');
  const members = users.filter((u) => u.role === 'member' && u.active);
  const admins = users.filter((u) => u.role === 'admin' && u.active);
  const add = async () => {
    if (!name.trim()) return;
    try { await api('/businesses', { method: 'POST', body: { name: name.trim(), color: PALETTE[businesses.length % PALETTE.length], tipo: tipoNovo } }); setName(''); emitLocal(); toast(tipoNovo === 'consultoria' ? 'Aluno de Consultoria cadastrado' : 'Cliente cadastrado', 'success'); }
    catch (e) { toast(e.message, 'error'); }
  };
  const archive = async (b) => {
    if (!confirm(`Tirar o cliente ${b.name}? Ele some das telas e os logins dele param de funcionar, mas nada é apagado (dá para restaurar em Canais dos clientes).`)) return;
    try { await api(`/businesses/${b.id}`, { method: 'DELETE' }); emitLocal(); } catch (e) { toast(e.message, 'error'); }
  };
  const mudarTipo = async (b, tipo) => {
    const msg = tipo === 'consultoria'
      ? `Passar ${b.name} para Consultoria? Ele sai da Assessoria (agentes, envios, Drive, Ads) e passa a aparecer só na versão Consultoria. Nada é apagado: dá para voltar depois.`
      : `Passar ${b.name} para Assessoria? Ele volta para o sistema completo. Nada é apagado.`;
    if (!confirm(msg)) return;
    try { await api(`/businesses/${b.id}`, { method: 'PATCH', body: { tipo } }); emitLocal(); toast(`${b.name} agora é ${tipo === 'consultoria' ? 'Consultoria' : 'Assessoria'}`, 'success'); } catch (e) { toast(e.message, 'error'); }
  };
  const d = ads.data;
  return (
    <Card title={`Clientes (${businesses.length})`}>
      <p className="muted small" style={{ marginTop: -6 }}>Cada cliente só enxerga os próprios dados. Aqui você define <b>quem da equipe vê cada cliente</b> e cria o <b>login do cliente</b> (somente visualização).</p>
      <div className="row gap-s mb">
        <input className="grow" value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && add()} placeholder="Nome do novo cliente" />
        <select value={tipoNovo} onChange={(e) => setTipoNovo(e.target.value)} title="Tipo de produto"><option value="assessoria">Assessoria</option><option value="consultoria">Consultoria</option></select>
        <button className="btn primary" onClick={add}><Icon name="plus" /> Novo cliente</button>
      </div>
      <div className="table-scroll">
        <table className="simple cl-admin">
          <thead><tr><th>Cliente</th><th>Tipo</th><th>Canais</th><th>Anúncios</th><th>Equipe com acesso</th><th>Login do cliente</th><th /></tr></thead>
          <tbody>
            {businesses.map((b) => {
              const chs = d ? [...new Set(d.accounts.filter((a) => a.business_id === b.id && a.active).map((a) => a.channel_id))].length : '…';
              const nAds = d ? d.ads.filter((a) => a.business_id === b.id).length : '…';
              const allM = members.filter((u) => u.all_clients !== false);
              const some = members.filter((u) => u.all_clients === false && (u.business_ids || []).includes(b.id));
              const logins = users.filter((u) => u.role === 'client' && u.business_id === b.id);
              return (
                <tr key={b.id}>
                  <td><span className="row gap-s"><i style={{ background: b.color, width: 10, height: 10, borderRadius: 3, display: 'inline-block' }} /><b>{b.name}</b></span></td>
                  <td><select value={b.tipo || 'assessoria'} onChange={(e) => mudarTipo(b, e.target.value)} style={{ fontSize: 12 }}><option value="assessoria">Assessoria</option><option value="consultoria">Consultoria</option></select></td>
                  <td>{b.tipo === 'consultoria' ? '—' : chs}</td>
                  <td>{b.tipo === 'consultoria' ? '—' : nAds}</td>
                  <td className="small">
                    <span title={[...admins, ...allM].map((u) => u.name).join(', ')}>{admins.length + allM.length} com acesso a todos</span>
                    {some.length > 0 && <div><b>+ {some.map((u) => u.name.split(' ')[0]).join(', ')}</b></div>}
                    <div><button className="link small" onClick={() => setTeam(b)}>gerenciar equipe</button></div>
                  </td>
                  <td className="small">
                    {logins.map((u) => <div key={u.id} className={u.active ? '' : 'muted'}><button className="link small" onClick={() => onEdit(u)}>{u.email}</button>{u.active ? '' : ' (inativo)'}</div>)}
                    <button className="link small" onClick={() => onEdit({ role: 'client', business_id: b.id })}>{b.tipo === 'consultoria' ? '+ criar login do aluno' : '+ criar login'}</button>
                  </td>
                  <td><button className="icon-btn sm" title="Tirar cliente (arquivar)" onClick={() => archive(b)}><Icon name="trash" size={14} /></button></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {team && <ClientTeam b={team} members={members} onClose={() => setTeam(null)} />}
    </Card>
  );
}

// quem da equipe vê este cliente
function ClientTeam({ b, members, onClose }) {
  const toggle = async (u, on) => {
    const ids = new Set(u.business_ids || []);
    on ? ids.add(b.id) : ids.delete(b.id);
    try { await api(`/users/${u.id}`, { method: 'PATCH', body: { business_ids: [...ids] } }); emitLocal(); } catch (e) { toast(e.message, 'error'); }
  };
  const restrict = async (u) => {
    try { await api(`/users/${u.id}`, { method: 'PATCH', body: { all_clients: false, business_ids: [b.id] } }); emitLocal(); toast(`${u.name} agora vê só os clientes selecionados`); } catch (e) { toast(e.message, 'error'); }
  };
  return (
    <Modal title={`Equipe com acesso — ${b.name}`} onClose={onClose} footer={<button className="btn" onClick={onClose}>Fechar</button>}>
      <p className="muted small" style={{ marginTop: 0 }}>Administradores veem todos os clientes. Colaboradores com "todos os clientes" também; os demais só veem os clientes marcados.</p>
      <table className="simple">
        <tbody>
          {members.map((u) => (
            <tr key={u.id}>
              <td><span className="row gap-s"><Avatar name={u.name} id={u.id} size={22} />{u.name}</span></td>
              <td className="small">{u.all_clients !== false
                ? <span className="muted">vê todos os clientes · <button className="link small" onClick={() => restrict(u)}>restringir a clientes selecionados</button></span>
                : <label className="check"><input type="checkbox" checked={(u.business_ids || []).includes(b.id)} onChange={(e) => toggle(u, e.target.checked)} /> pode ver {b.name}</label>}</td>
            </tr>
          ))}
          {!members.length && <tr><td className="muted">Nenhum colaborador ativo.</td></tr>}
        </tbody>
      </table>
    </Modal>
  );
}
