import React, { useState } from 'react';
import { api, toast, emitLocal, useData, fmtDate } from '../lib.js';
import { Icon, Avatar, Loading, Empty, Modal, Field } from '../ui.jsx';
import { useApp } from '../App.jsx';

const pad2 = (n) => String(n).padStart(2, '0');
const when = (iso) => {
  const d = new Date(iso), now = new Date();
  const hm = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  if (d.toDateString() === now.toDateString()) return `hoje ${hm}`;
  return `${pad2(d.getDate())}/${pad2(d.getMonth() + 1)} ${hm}`;
};
const ago = (iso) => {
  if (!iso) return '';
  const m = Math.round((Date.now() - new Date(iso)) / 60000);
  if (m < 60) return `há ${Math.max(1, m)} min`;
  if (m < 1440) return `há ${Math.round(m / 60)} h`;
  return `há ${Math.round(m / 1440)} d`;
};

export default function Clients() { return <ClientWall tabs={null} />; }

const PRIO = { alta: ['Prioridade alta', 'p-alta'], media: ['Prioridade média', 'p-media'], baixa: ['Prioridade baixa', 'p-baixa'] };
function EditCell({ value, onSave, placeholder, strong }) {
  const [editing, setEditing] = useState(false);
  const [v, setV] = useState(value || '');
  if (editing) {
    return (
      <textarea className="board-edit" autoFocus rows={3} value={v} placeholder={placeholder} onChange={(e) => setV(e.target.value)}
        onBlur={async () => { setEditing(false); if ((v || '') !== (value || '')) await onSave(v); }}
        onKeyDown={(e) => { if (e.key === 'Escape') { setV(value || ''); setEditing(false); } if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) e.currentTarget.blur(); }} />
    );
  }
  return (
    <div className={'board-cell' + (value ? '' : ' blank') + (strong ? ' strong' : '')} onClick={() => { setV(value || ''); setEditing(true); }} title="Clique para editar">
      {value || <span className="muted">{placeholder}</span>}
    </div>
  );
}
function BoardList({ items, empty }) {
  if (!items?.length) return <span className="muted board-none">{empty}</span>;
  return <ul className="board-list">{items.map((t, k) => <li key={k}>{t}</li>)}</ul>;
}
function ClientBoard({ tabs }) {
  const { data } = useData('/client-board');
  const [hideEmpty, setHideEmpty] = useState(true);
  if (!data) return <div className="page"><Loading /></div>;
  const save = async (id, body) => { try { await api(`/client-board/${id}`, { method: 'PUT', body }); emitLocal(); } catch (e) { toast(e.message, 'error'); } };
  const saveFoco = async (foco) => { try { await api('/client-board-foco', { method: 'PUT', body: { foco } }); emitLocal(); } catch (e) { toast(e.message, 'error'); } };
  const rows = data.rows.filter((r) => !hideEmpty || !r.empty);
  const gen = new Date(data.generated_at);
  const printPdf = () => {
    const t = document.title; document.title = `Acompanhamento de Clientes ${gen.toLocaleDateString('pt-BR').replace(/\//g, '-')}`;
    document.body.classList.add('printing-board');
    setTimeout(() => { window.print(); document.title = t; document.body.classList.remove('printing-board'); }, 50);
  };
  return (
    <div className="page client-board-page">
      <div className="page-head no-print">
        <div>
          <h1>Acompanhamento de clientes</h1>
          <p className="muted">Montado automaticamente com os dados do sistema: tarefas, SKUs, curva ABC, mural de comentários e lembretes de cada cliente. Atualiza sozinho.</p>
        </div>
        <div className="row gap wrap">{tabs}</div>
      </div>
      <div className="board-sheet">
        <div className="row gap" style={{ alignItems: 'flex-end' }}>
          <div className="grow">
            <h2 className="board-title">Acompanhamento de Clientes – Resumo</h2>
            <p className="muted board-sub">Atualizado em {gen.toLocaleDateString('pt-BR')} às {gen.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}
              {data.last_activity && ` · última atividade ${new Date(data.last_activity).toLocaleDateString('pt-BR')}`}</p>
          </div>
          <label className="check small no-print"><input type="checkbox" checked={hideEmpty} onChange={(e) => setHideEmpty(e.target.checked)} /> esconder clientes sem atividade</label>
          <button className="btn sm primary no-print" onClick={printPdf}><Icon name="download" size={14} /> Baixar PDF</button>
        </div>
        <table className="board-table">
          <thead><tr><th style={{ width: '16%' }}>Cliente</th><th style={{ width: '30%' }}>Situação atual</th><th style={{ width: '29%' }}>Principais pontos</th><th>Próximo passo</th></tr></thead>
          <tbody>
            {!rows.length && <tr><td colSpan={4} className="muted">Nenhum cliente com atividade ainda.</td></tr>}
            {rows.map((r) => (
              <tr key={r.business_id}>
                <td>
                  <b className="board-client"><i style={{ background: r.color }} />{r.name}</b>
                  <select className={'prio-select ' + (PRIO[r.prioridade]?.[1] || 'p-none')} value={r.prioridade || ''} onChange={(e) => save(r.business_id, { prioridade: e.target.value || null })}>
                    <option value="">+ prioridade</option><option value="alta">Prioridade alta</option><option value="media">Prioridade média</option><option value="baixa">Prioridade baixa</option>
                  </select>
                </td>
                <td><BoardList items={r.situacao} empty="Sem atividade registrada" /></td>
                <td><BoardList items={r.pontos} empty="Sem comentários ou pendências — registre no mural (aba Clientes)" /></td>
                <td><BoardList items={r.proximo} empty="Sem tarefas ou lembretes futuros cadastrados" /></td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="board-foco">
          <b>Foco das próximas semanas:</b>
          <EditCell value={data.foco} placeholder="Escreva o foco das próximas semanas…" onSave={saveFoco} />
        </div>
        <p className="muted small no-print board-help">
          De onde vêm os dados: <b>Situação</b> = tarefas concluídas nos últimos 7 dias, tarefas em aberto e não realizadas, andamento da Gestão de SKU e faturamento da curva ABC ·
          <b> Principais pontos</b> = última reunião/comentário do cliente na aba Clientes (o fixado vem primeiro), pendências e o que foi feito ·
          <b> Próximo passo</b> = próximas tarefas com prazo (semanais, pontuais e enviadas) e lembretes do cliente.
        </p>
      </div>
    </div>
  );
}

// Mural de clientes: comentários gerais e pontos das reuniões de time, por empresa
function ClientWall({ tabs }) {
  const { businesses } = useApp();
  const [transcricao, setTranscricao] = useState(false);
  const [sel, setSel] = useState(() => { try { return localStorage.getItem('clientSel') || 'all'; } catch { return 'all'; } });
  const [onlyMeetings, setOnlyMeetings] = useState(false);
  const [search, setSearch] = useState('');
  const choose = (v) => { setSel(v); try { localStorage.setItem('clientSel', v); } catch { /* */ } };
  const summary = useData('/client-posts/summary');
  const { data } = useData(`/client-posts?business=${sel}${onlyMeetings ? '&kind=meeting' : ''}${search.trim() ? '&q=' + encodeURIComponent(search.trim()) : ''}`);
  const stat = (id) => (summary.data || []).find((s) => (s.business_id ?? null) === id) || {};
  const total = (summary.data || []).reduce((a, s) => a + s.posts, 0);
  const current = sel === 'all' ? null : sel === 'general' ? { name: 'Geral (todos os clientes)', color: 'var(--tx-676879)' } : businesses.find((b) => String(b.id) === String(sel));
  const bizOf = (id) => businesses.find((b) => b.id === id);

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>Clientes</h1>
          <p className="muted">Comentários gerais e pontos das reuniões de time, por cliente. Toda a equipe vê e participa.</p>
        </div>
        <div className="row gap wrap">{tabs}</div>
      </div>
      <div className="clients">
        <aside className="client-list">
          <button className={sel === 'all' ? 'on' : ''} onClick={() => choose('all')}>
            <i style={{ background: '#0073ea' }} /><span className="grow">Todos</span><b>{total || ''}</b>
          </button>
          <button className={sel === 'general' ? 'on' : ''} onClick={() => choose('general')}>
            <i style={{ background: '#676879' }} /><span className="grow">Geral<small>assuntos de todos os clientes</small></span><b>{stat(null).posts || ''}</b>
          </button>
          <div className="client-sep">Empresas</div>
          {businesses.map((b) => {
            const s = stat(b.id);
            return (
              <button key={b.id} className={String(sel) === String(b.id) ? 'on' : ''} onClick={() => choose(String(b.id))}>
                <i style={{ background: b.color }} />
                <span className="grow">{b.name}<small>{s.last_at ? `última ${ago(s.last_at)}` : 'sem comentários'}{s.meetings ? ` · ${s.meetings} reunião(ões)` : ''}</small></span>
                <b>{s.posts || ''}</b>
              </button>
            );
          })}
          {!businesses.length && <p className="muted small" style={{ padding: 8 }}>Cadastre as empresas em Equipe e cadastros.</p>}
        </aside>

        <section className="client-feed">
          <div className="row gap wrap" style={{ marginBottom: 12 }}>
            <h2 className="client-title">{current ? <><i style={{ background: current.color }} />{current.name}</> : 'Todos os clientes'}</h2>
            <span className="grow" />
            <input className="sm" placeholder="Buscar nos comentários…" value={search} onChange={(e) => setSearch(e.target.value)} style={{ width: 220 }} />
            <label className="check small"><input type="checkbox" checked={onlyMeetings} onChange={(e) => setOnlyMeetings(e.target.checked)} /> só reuniões</label>
            <button className="btn primary sm" onClick={() => setTranscricao(true)}><Icon name="note" size={14} /> Subir transcrição (PDF)</button>
          </div>
          {transcricao && <Transcricao businessId={/^\d+$/.test(String(sel)) ? Number(sel) : null} businesses={businesses} onClose={() => setTranscricao(false)} />}
          <PostComposer key={sel} business={sel} businesses={businesses} />
          {!data ? <Loading /> : !data.length ? <Empty>Nenhum comentário ainda{current ? ` para ${current.name}` : ''}. Escreva o primeiro acima.</Empty> : (
            <ul className="updates">
              {data.map((p) => <Post key={p.id} p={p} biz={sel === 'all' ? bizOf(p.business_id) || (p.business_id ? null : { name: 'Geral', color: 'var(--tx-676879)' }) : null} businesses={businesses} />)}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}

function PostComposer({ business, businesses }) {
  const { me } = useApp();
  const fixed = business !== 'all';
  const empty = { body: '', kind: 'comment', meeting_date: me.today, business_id: fixed && business !== 'general' ? business : '' };
  const [f, setF] = useState(empty);
  const [focus, setFocus] = useState(false);
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const isMeeting = f.kind === 'meeting';
  const post = async () => {
    if (!f.body.trim()) return;
    setBusy(true);
    try {
      await api('/client-posts', { method: 'POST', body: { ...f, body: f.body.trim(), business_id: f.business_id || null } });
      emitLocal(); setF({ ...empty, kind: f.kind, business_id: f.business_id });
    } catch (e) { toast(e.message, 'error'); } finally { setBusy(false); }
  };
  const open = focus || f.body || isMeeting;
  return (
    <div className={'composer' + (open ? ' open' : '') + (isMeeting ? ' meeting' : '')}>
      <div className="row gap-s">
        <div className="mini-seg">
          <button className={!isMeeting ? 'on' : ''} onClick={() => setF({ ...f, kind: 'comment' })}>Comentário</button>
          <button className={isMeeting ? 'on' : ''} onClick={() => setF({ ...f, kind: 'meeting' })}>Pontos de reunião</button>
        </div>
        {isMeeting && <label className="small row gap-s">Reunião de <input type="date" className="sm" value={f.meeting_date} onChange={set('meeting_date')} /></label>}
      </div>
      <textarea rows={open ? (isMeeting ? 6 : 3) : 1} value={f.body} onChange={set('body')} onFocus={() => setFocus(true)} onBlur={() => setFocus(false)}
        placeholder={isMeeting ? 'Pontos discutidos, decisões e próximos passos (um por linha)…' : 'Escreva um comentário sobre o cliente…'}
        onKeyDown={(e) => (e.ctrlKey || e.metaKey) && e.key === 'Enter' && post()} />
      {open && (
        <div className="row gap-s wrap">
          {!fixed && (
            <select className="sm" value={f.business_id} onChange={set('business_id')}>
              <option value="">Geral (todos os clientes)</option>
              {businesses.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select>
          )}
          <span className="grow" />
          <small className="muted hide-sm">Ctrl + Enter publica</small>
          <button className="btn primary sm" disabled={busy || !f.body.trim()} onMouseDown={(e) => e.preventDefault()} onClick={post}>Publicar</button>
        </div>
      )}
    </div>
  );
}

function Post({ p, biz, businesses, reply }) {
  const { me, isAdmin } = useApp();
  const [editing, setEditing] = useState(false);
  const [f, setF] = useState({ body: p.body, kind: p.kind, meeting_date: p.meeting_date || me.today, business_id: p.business_id || '' });
  const [answer, setAnswer] = useState('');
  const [replying, setReplying] = useState(false);
  const mine = p.author_id === me.id;
  const edited = new Date(p.updated_at) - new Date(p.created_at) > 60000;
  const call = async (method, body) => { try { await api(`/client-posts/${p.id}`, { method, body }); emitLocal(); return true; } catch (e) { toast(e.message, 'error'); return false; } };
  const save = async () => { if (!f.body.trim()) return toast('O comentário não pode ficar vazio', 'error'); if (await call('PATCH', reply ? { body: f.body } : { ...f, business_id: f.business_id || null })) setEditing(false); };
  const del = () => confirm(reply ? 'Excluir esta resposta?' : 'Excluir este comentário e as respostas?') && call('DELETE');
  const sendReply = async () => {
    if (!answer.trim()) return;
    try { await api('/client-posts', { method: 'POST', body: { parent_id: p.id, body: answer.trim() } }); setAnswer(''); setReplying(false); emitLocal(); } catch (e) { toast(e.message, 'error'); }
  };
  return (
    <li className={'update' + (p.pinned ? ' pinned' : '') + (p.kind === 'meeting' ? ' is-meeting' : '') + (reply ? ' reply' : '')}>
      <Avatar name={p.author_name} id={p.author_id} size={reply ? 26 : 32} />
      <div className="grow">
        <div className="update-head">
          <b>{p.author_name || 'Usuário removido'}</b>
          <span className="muted">{when(p.created_at)}{edited && ' · editado'}</span>
          {p.kind === 'meeting' && <span className="tag meeting-tag"><Icon name="users" size={12} /> Reunião {fmtDate(p.meeting_date)}</span>}
          {p.pinned && <span className="tag warn">Fixado</span>}
          {biz && <span className="cat small"><i style={{ background: biz.color }} />{biz.name}</span>}
          <span className="grow" />
          {!editing && (
            <span className="update-actions">
              {!reply && <button className="icon-btn sm" title={p.pinned ? 'Desafixar' : 'Fixar no topo'} onClick={() => call('PATCH', { pinned: !p.pinned })}><Icon name="target" size={14} /></button>}
              {(mine || isAdmin) && <button className="icon-btn sm" title="Editar" onClick={() => setEditing(true)}><Icon name="edit" size={14} /></button>}
              {(mine || isAdmin) && <button className="icon-btn sm" title="Excluir" onClick={del}><Icon name="trash" size={14} /></button>}
            </span>
          )}
        </div>
        {editing ? (
          <div className="inline-form" style={{ marginTop: 6 }}>
            <textarea rows={p.kind === 'meeting' ? 6 : 3} value={f.body} onChange={(e) => setF({ ...f, body: e.target.value })} autoFocus />
            <div className="row gap-s wrap">
              {!reply && (<>
                <select className="sm" value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}><option value="comment">Comentário</option><option value="meeting">Pontos de reunião</option></select>
                {f.kind === 'meeting' && <input type="date" className="sm" value={f.meeting_date} onChange={(e) => setF({ ...f, meeting_date: e.target.value })} />}
                <select className="sm" value={f.business_id} onChange={(e) => setF({ ...f, business_id: e.target.value })}>
                  <option value="">Geral</option>{businesses.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                </select>
              </>)}
              <span className="grow" />
              <button className="btn sm" onClick={() => setEditing(false)}>Cancelar</button>
              <button className="btn primary sm" onClick={save}>Salvar</button>
            </div>
          </div>
        ) : <p className="update-body">{p.body}</p>}
        {p.reuniao_id && <a className="small" style={{ display: 'block', margin: '4px 0' }} href={`/api/reunioes/${p.reuniao_id}/arquivo`} target="_blank" rel="noreferrer">📄 Transcrição: {p.reuniao_arquivo || 'arquivo'}</a>}
        {!reply && (
          <>
            {p.replies?.length > 0 && <ul className="updates replies">{p.replies.map((r) => <Post key={r.id} p={r} reply businesses={businesses} />)}</ul>}
            {replying ? (
              <div className="reply-box">
                <textarea rows={2} autoFocus value={answer} onChange={(e) => setAnswer(e.target.value)} placeholder="Responder…"
                  onKeyDown={(e) => (e.ctrlKey || e.metaKey) && e.key === 'Enter' && sendReply()} />
                <div className="row gap-s"><span className="grow" /><button className="btn sm" onClick={() => setReplying(false)}>Cancelar</button><button className="btn primary sm" disabled={!answer.trim()} onClick={sendReply}>Responder</button></div>
              </div>
            ) : <button className="link small" onClick={() => setReplying(true)}>Responder{p.replies?.length ? ` (${p.replies.length})` : ''}</button>}
          </>
        )}
      </div>
    </li>
  );
}

// ---------- transcrição da reunião (PDF): o Claude resume no padrão e sugere as tarefas; você define para quem vai cada uma e lança ----------
const hojeISO = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'America/Sao_Paulo' });
const maisDias = (n) => { const d = new Date(hojeISO() + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const linhas = (a) => (Array.isArray(a) ? a.join('\n') : String(a || ''));
const lista = (t) => String(t || '').split('\n').map((x) => x.replace(/^[-•*\s]+/, '').trim()).filter(Boolean);
const lerArquivo = (f) => new Promise((ok, erro) => { const r = new FileReader(); r.onload = () => ok(String(r.result)); r.onerror = () => erro(new Error('Não consegui ler o arquivo')); r.readAsDataURL(f); });
const PRIO_OPC = [['urgent', 'Urgente'], ['high', 'Alta'], ['medium', 'Média'], ['low', 'Baixa']];

function Transcricao({ businessId, businesses, onClose }) {
  const { me } = useApp();
  const dir = useData('/users/directory');
  const equipe = dir.data || [];
  const [biz, setBiz] = useState(businessId ? String(businessId) : '');
  const [arq, setArq] = useState(null);
  const [fase, setFase] = useState('arquivo'); // arquivo | lendo | previa | lancando
  const [r, setR] = useState(null);          // { id, data, contexto, decisoes, atencao, passos, tarefas }
  const cliente = businesses.find((b) => String(b.id) === String(biz));
  const consultoria = cliente?.tipo === 'consultoria';

  const analisar = async () => {
    if (!biz) return toast('Escolha o cliente da reunião', 'error');
    if (!arq) return toast('Escolha o arquivo da transcrição', 'error');
    if (arq.size > 20 * 1024 * 1024) return toast('Arquivo acima de 20 MB', 'error');
    setFase('lendo');
    try {
      const base64 = await lerArquivo(arq);
      const out = await api('/reunioes/analisar', { method: 'POST', body: { business_id: Number(biz), nome: arq.name, mime: arq.type, base64 } });
      const a = out.analise || {};
      setR({
        id: out.id, data: /^\d{4}-\d{2}-\d{2}$/.test(a.data_reuniao || '') ? a.data_reuniao : hojeISO(),
        participantes: (a.participantes || []).join(', '),
        contexto: a.resumo?.contexto || '', decisoes: linhas(a.resumo?.decisoes), atencao: linhas(a.resumo?.pontos_atencao), passos: linhas(a.resumo?.proximos_passos),
        tarefas: (a.tarefas || []).map((t, i) => ({ k: i, incluir: true, titulo: t.titulo, detalhe: t.detalhe || '', citado: t.responsavel_citado, lado: t.lado, trecho: t.trecho,
          prioridade: t.prioridade || 'medium', prazo: maisDias(t.prazo_dias || 7), para: '' })),
      });
      setFase('previa');
    } catch (e) { toast(e.message, 'error'); setFase('arquivo'); }
  };
  const setT = (k, v) => setR({ ...r, tarefas: r.tarefas.map((t) => (t.k === k ? { ...t, ...v } : t)) });
  const sugestao = (t) => {
    if (t.lado === 'cliente' && consultoria) return { v: 'aluno', l: 'Aluno' };
    if (!t.citado) return null;
    const n = t.citado.toLowerCase().split(/\s+/)[0];
    const u = equipe.find((x) => x.name.toLowerCase().split(/\s+/)[0] === n);
    return u ? { v: String(u.id), l: u.name } : null;
  };
  const incluidas = r ? r.tarefas.filter((t) => t.incluir) : [];
  const faltam = incluidas.filter((t) => !t.para || !t.titulo.trim() || !t.prazo).length;

  const lancar = async () => {
    if (faltam) return toast(`Defina para quem vai ${faltam === 1 ? 'a tarefa' : `as ${faltam} tarefas`} (e o prazo)`, 'error');
    if (incluidas.some((t) => t.prazo <= hojeISO())) return toast('O prazo precisa ser depois de hoje', 'error');
    setFase('lancando');
    const nome = (id) => equipe.find((u) => String(u.id) === String(id))?.name || 'Aluno';
    const cab = `Reunião de ${r.data.split('-').reverse().join('/')} com ${cliente.name}`;
    const feitas = [], erros = [];
    for (const t of incluidas) {
      const desc = `${t.detalhe}\n\n— ${cab} (transcrição: ${arq?.name || 'arquivo'})${t.trecho ? `\nTrecho: "${t.trecho}"` : ''}`;
      try {
        if (t.para === 'aluno') {
          const x = await api('/cons/tarefas', { method: 'POST', body: { business_id: Number(biz), titulo: t.titulo, descricao: desc, prazo: t.prazo } });
          feitas.push({ tipo: 'aluno', id: x.id, titulo: t.titulo, para: 'Aluno', prazo: t.prazo });
        } else {
          const base = { title: t.titulo, description: desc, kind: 'oneoff', business_id: Number(biz), due_date: t.prazo, priority: t.prioridade };
          const body = Number(t.para) === me.id ? { ...base, ...(me.role === 'admin' ? { assignee_id: me.id } : {}) } : { ...base, request_to: Number(t.para) };
          const x = await api('/tasks', { method: 'POST', body });
          feitas.push({ tipo: 'equipe', id: x.id, titulo: t.titulo, para: nome(t.para), prazo: t.prazo });
        }
      } catch (e) { erros.push(`${t.titulo}: ${e.message}`); }
    }
    // o resumo no padrão vira "Pontos de reunião" no histórico do cliente
    const sec = (titulo, txt) => (lista(txt).length ? `\n\n${titulo}\n${lista(txt).map((x) => `• ${x}`).join('\n')}` : '');
    const corpo = `Resumo da reunião${r.participantes ? ` · participantes: ${r.participantes}` : ''}\n\nContexto\n${r.contexto.trim()}`
      + sec('Decisões', r.decisoes) + sec('Pontos de atenção', r.atencao) + sec('Próximos passos', r.passos)
      + (feitas.length ? `\n\nTarefas lançadas\n${feitas.map((f) => `• ${f.titulo} — ${f.para}, até ${f.prazo.split('-').reverse().slice(0, 2).join('/')}`).join('\n')}` : '');
    try {
      const post = await api('/client-posts', { method: 'POST', body: { business_id: Number(biz), kind: 'meeting', meeting_date: r.data, body: corpo } });
      await api(`/reunioes/${r.id}/lancada`, { method: 'POST', body: { post_id: post.id, lancadas: feitas } });
    } catch (e) { erros.push(`Resumo: ${e.message}`); }
    emitLocal();
    if (erros.length) { toast(`Lançado com ${erros.length} problema(s): ${erros.join(' | ')}`, 'error'); setFase('previa'); setR({ ...r, tarefas: r.tarefas.map((t) => (feitas.some((f) => f.titulo === t.titulo) ? { ...t, incluir: false } : t)) }); return; }
    toast(`Reunião registrada e ${feitas.length} tarefa(s) lançada(s)`, 'success'); onClose();
  };

  if (fase === 'arquivo' || fase === 'lendo') return (
    <Modal title="Subir transcrição da reunião" onClose={onClose} footer={<button className="btn primary" disabled={fase === 'lendo'} onClick={analisar}>{fase === 'lendo' ? 'Lendo a reunião…' : 'Analisar'}</button>}>
      <Field label="Cliente da reunião">
        <select value={biz} onChange={(e) => setBiz(e.target.value)} disabled={fase === 'lendo'}><option value="">Escolha…</option>{businesses.map((b) => <option key={b.id} value={b.id}>{b.name}{b.tipo === 'consultoria' ? ' (Consultoria)' : ''}</option>)}</select>
      </Field>
      <Field label="Transcrição (PDF ou .txt, até 20 MB)"><input type="file" accept="application/pdf,.pdf,text/plain,.txt" disabled={fase === 'lendo'} onChange={(e) => setArq(e.target.files?.[0] || null)} /></Field>
      <p className="small muted">{fase === 'lendo' ? 'O Claude está lendo a transcrição. Pode levar até 1 minuto…' : 'O Claude lê a reunião, monta o resumo no padrão e sugere as tarefas. Nada é lançado antes de você revisar e definir para quem vai cada tarefa.'}</p>
    </Modal>
  );

  return (
    <Modal wide title={`Prévia · reunião com ${cliente?.name || ''}`} onClose={() => fase !== 'lancando' && confirm('Fechar sem lançar? A análise fica guardada, mas nada é lançado.') && onClose()}
      footer={<><span className="small muted" style={{ marginRight: 'auto' }}>{faltam ? `Falta definir para quem vai ${faltam} tarefa(s)` : `${incluidas.length} tarefa(s) prontas`}</span>
        <button className="btn primary" disabled={fase === 'lancando' || !!faltam} onClick={lancar}>{fase === 'lancando' ? 'Lançando…' : `Lançar resumo e ${incluidas.length} tarefa(s)`}</button></>}>
      <div className="grid-2">
        <Field label="Data da reunião"><input type="date" value={r.data} onChange={(e) => setR({ ...r, data: e.target.value })} /></Field>
        <Field label="Participantes"><input value={r.participantes} onChange={(e) => setR({ ...r, participantes: e.target.value })} /></Field>
      </div>
      <Field label="Contexto"><textarea rows={3} value={r.contexto} onChange={(e) => setR({ ...r, contexto: e.target.value })} /></Field>
      <div className="grid-2">
        <Field label="Decisões (uma por linha)"><textarea rows={4} value={r.decisoes} onChange={(e) => setR({ ...r, decisoes: e.target.value })} /></Field>
        <Field label="Pontos de atenção (um por linha)"><textarea rows={4} value={r.atencao} onChange={(e) => setR({ ...r, atencao: e.target.value })} /></Field>
      </div>
      <Field label="Próximos passos (um por linha)"><textarea rows={3} value={r.passos} onChange={(e) => setR({ ...r, passos: e.target.value })} /></Field>

      <h3 style={{ margin: '14px 0 6px' }}>Tarefas ({incluidas.length} de {r.tarefas.length})</h3>
      <p className="small muted" style={{ marginTop: 0 }}>Defina para quem vai cada tarefa. O prazo vem com 7 dias e pode ser encurtado.{consultoria ? ' Como é Consultoria, a tarefa pode ir para a lista do aluno.' : ''}</p>
      {r.tarefas.map((t) => { const sg = sugestao(t); return (
        <div key={t.k} className="card" style={{ padding: 10, marginBottom: 8, opacity: t.incluir ? 1 : 0.5, outline: t.incluir && !t.para ? '1px solid #fdab3d' : 'none' }}>
          <div className="row gap-s" style={{ alignItems: 'flex-start' }}>
            <input type="checkbox" checked={t.incluir} onChange={(e) => setT(t.k, { incluir: e.target.checked })} title="Lançar esta tarefa" style={{ marginTop: 8 }} />
            <div className="grow">
              <input value={t.titulo} onChange={(e) => setT(t.k, { titulo: e.target.value })} style={{ width: '100%', fontWeight: 600 }} />
              <textarea rows={2} value={t.detalhe} onChange={(e) => setT(t.k, { detalhe: e.target.value })} style={{ width: '100%', marginTop: 4 }} />
              {t.trecho && <div className="small muted">“{t.trecho}”</div>}
              {t.incluir && <div className="row gap-s wrap" style={{ marginTop: 6, alignItems: 'center' }}>
                <select value={t.para} onChange={(e) => setT(t.k, { para: e.target.value })} style={{ borderColor: t.para ? undefined : '#fdab3d' }}>
                  <option value="">Para quem vai?</option>
                  {consultoria && <option value="aluno">Aluno (lista do aluno)</option>}
                  {equipe.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
                </select>
                {!t.para && (sg ? <button type="button" className="btn sm" onClick={() => setT(t.k, { para: sg.v })}>Citado: {t.citado || 'cliente'} → usar {sg.l}</button>
                  : <span className="small" style={{ color: 'var(--tx-b26a00)' }}>{t.citado ? `Citado "${t.citado}" — identifique quem é` : 'Ninguém foi citado — identifique quem faz'}</span>)}
                <label className="small row gap-s">Prazo <input type="date" value={t.prazo} min={maisDias(1)} max={maisDias(7)} onChange={(e) => setT(t.k, { prazo: e.target.value })} /></label>
                {t.para !== 'aluno' && <select value={t.prioridade} onChange={(e) => setT(t.k, { prioridade: e.target.value })}>{PRIO_OPC.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>}
              </div>}
            </div>
          </div>
        </div>
      ); })}
      <button className="btn sm" onClick={() => setR({ ...r, tarefas: [...r.tarefas, { k: Date.now(), incluir: true, titulo: '', detalhe: '', citado: null, lado: null, trecho: null, prioridade: 'medium', prazo: maisDias(7), para: '' }] })}><Icon name="plus" size={14} /> Adicionar tarefa</button>
    </Modal>
  );
}
