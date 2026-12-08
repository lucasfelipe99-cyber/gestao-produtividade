// Versão Consultoria: Resumo, Anúncios, Tarefas dos alunos e Minha conta (aluno).
// Os dados vêm da API do Mercado Livre do app da consultoria (sem margem), em tabelas próprias.
import React, { useEffect, useMemo, useState } from 'react';
import { useData, api, toast, emitLocal, fmtDate, fmtDateTime } from '../lib.js';
import { Loading, Empty, Card, Modal, Field, Icon } from '../ui.jsx';
import { useApp } from '../App.jsx';
import AllTasks from './AllTasks.jsx';

const brl = (v) => (v == null ? '—' : Number(v).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL', maximumFractionDigits: 0 }));
const num = (v) => (v == null ? '—' : Math.round(v).toLocaleString('pt-BR'));
const pc = (v) => (v == null || !isFinite(v) ? '—' : `${v.toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%`);
const iso = (d) => d.toLocaleDateString('sv-SE', { timeZone: 'America/Sao_Paulo' });
const hoje = () => iso(new Date());
const mais = (s, n) => { const d = new Date(s + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const fimDoMes = (ym) => { const [y, m] = ym.split('-').map(Number); return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10); };
const mesAnt = (ym) => { const [y, m] = ym.split('-').map(Number); return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`; };

// períodos: mês atual (comparado com os mesmos dias do mês anterior), mês passado, últimos 30 e 7 dias
function periodo(k) {
  const h = hoje(), ym = h.slice(0, 7);
  if (k === 'mes') {
    const dia = Number(h.slice(8)); const ant = mesAnt(ym); const fimAnt = fimDoMes(ant);
    const pto = `${ant}-${String(Math.min(dia, Number(fimAnt.slice(8)))).padStart(2, '0')}`;
    return { from: `${ym}-01`, to: h, pfrom: `${ant}-01`, pto, nome: `1 a ${dia} deste mês · comparado com 1 a ${dia} do mês anterior` };
  }
  if (k === 'mes_passado') { const a = mesAnt(ym); const b = mesAnt(a); return { from: `${a}-01`, to: fimDoMes(a), pfrom: `${b}-01`, pto: fimDoMes(b), nome: 'mês passado · comparado com o mês anterior a ele' }; }
  const n = k === '7' ? 7 : 30;
  return { from: mais(h, -(n - 1)), to: h, nome: `últimos ${n} dias · comparado com os ${n} dias anteriores` };
}

function Delta({ c, p, k, pp, menorMelhor, neutro }) {
  if (!c || !p || c[k] == null || p[k] == null) return null;
  let d, txt;
  if (pp) { d = c[k] - p[k]; if (Math.abs(d) < 0.05) return null; txt = `${d > 0 ? '+' : ''}${d.toFixed(1).replace('.', ',')} p.p.`; }
  else { if (!p[k]) return null; d = (c[k] - p[k]) / Math.abs(p[k]); if (Math.abs(d) < 0.005) return null; txt = `${d > 0 ? '▲' : '▼'} ${Math.abs(d * 100).toFixed(0)}%`; }
  const bom = menorMelhor ? d < 0 : d > 0;
  return <small className={'pn-d ' + (neutro ? '' : bom ? 'up' : 'down')}>{txt}</small>;
}
function Celulas({ c, p }) {
  if (!c) return <td colSpan={9} className="muted small">Sem números neste período{p ? '' : ' (conecte a conta do Mercado Livre)'}.</td>;
  return (<>
    <td>{num(c.vendas)}<Delta c={c} p={p} k="vendas" /></td>
    <td>{num(c.visitas)}<Delta c={c} p={p} k="visitas" /></td>
    <td><b>{pc(c.conversao)}</b><Delta c={c} p={p} k="conversao" pp /></td>
    <td>{brl(c.faturamento)}<Delta c={c} p={p} k="faturamento" /></td>
    <td>{brl(c.cancelamento)} <span className="muted">{pc(c.cancelamento_pct)}</span><Delta c={c} p={p} k="cancelamento_pct" pp menorMelhor /></td>
    <td>{c.ads_fat == null ? <span className="muted" title="Sem acesso à publicidade nesta conta">—</span> : brl(c.ads_fat)}<Delta c={c} p={p} k="ads_fat" /></td>
    <td>{c.ads_invest == null ? <span className="muted">—</span> : brl(c.ads_invest)}<Delta c={c} p={p} k="ads_invest" neutro /></td>
    <td><b>{pc(c.acos)}</b><Delta c={c} p={p} k="acos" pp menorMelhor /></td>
    <td><b>{pc(c.tacos)}</b><Delta c={c} p={p} k="tacos" pp menorMelhor /></td>
  </>);
}

// aviso da volta do Mercado Livre (?ml=ok|erro&msg=…)
function useRetornoML() {
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    if (!q.get('ml')) return;
    toast(q.get('msg') || (q.get('ml') === 'ok' ? 'Conta conectada' : 'Não conectou'), q.get('ml') === 'ok' ? 'success' : 'error');
    window.history.replaceState(null, '', window.location.pathname);
  }, []);
}

export function ConsResumo() {
  useRetornoML();
  const [per, setPer] = useState('mes');
  const [aberto, setAberto] = useState({});
  const p = useMemo(() => periodo(per), [per]);
  const qs = new URLSearchParams(Object.fromEntries(Object.entries({ from: p.from, to: p.to, pfrom: p.pfrom, pto: p.pto }).filter(([, v]) => v))).toString();
  const { data, error } = useData(`/cons/resumo?${qs}`, [qs]);
  if (error) return <div className="page"><Empty>{error}</Empty></div>;
  if (!data) return <Loading />;
  const linhas = [...data.linhas].sort((a, b) => (b.atual?.faturamento || 0) - (a.atual?.faturamento || 0));
  return (
    <div className="page">
      <div className="page-head"><div><h1>Resumo</h1><p className="muted">Consultoria · números do Mercado Livre de cada aluno ({p.nome})</p></div></div>
      <div className="card table-wrap">
        <div className="row gap wrap pn-kh">
          <div className="mini-seg">
            {[['mes', 'Este mês'], ['mes_passado', 'Mês passado'], ['30', '30 dias'], ['7', '7 dias']].map(([k, l]) => <button key={k} type="button" className={per === k ? 'on' : ''} onClick={() => setPer(k)}>{l}</button>)}
          </div>
          <span className="muted small">{fmtDate(data.de)} a {fmtDate(data.ate)} · comparação: {fmtDate(data.anterior.de)} a {fmtDate(data.anterior.ate)} · clique no aluno para ver por conta</span>
        </div>
        <table className="workload-table pn-table pn-kpi">
          <thead><tr><th>Cliente</th><th>Vendas (qtd)</th><th>Visitas</th><th>Conversão</th><th>Faturamento bruto</th><th>Cancelamento</th><th>Faturamento ADS</th><th>Investimento ADS</th><th>ACOS</th><th>TACOS</th></tr></thead>
          <tbody>
            {linhas.map((l) => (
              <React.Fragment key={l.business_id}>
                <tr className="click" onClick={() => setAberto({ ...aberto, [l.business_id]: !aberto[l.business_id] })}>
                  <td><span className="row gap-s"><span className="muted">{aberto[l.business_id] ? '▾' : '▸'}</span><i className="dot" style={{ background: l.cor }} /><b>{l.cliente}</b>{!l.contas.length && <span className="tag">sem conta</span>}</span></td>
                  <Celulas c={l.atual} p={l.anterior} />
                </tr>
                {aberto[l.business_id] && l.contas.map((c) => (
                  <tr key={c.id} className="pn-sub">
                    <td style={{ paddingLeft: 34 }}><span className="chan" style={{ background: '#ffcb00', color: 'var(--tx-333333)' }}>Mercado Livre</span> {c.nickname || c.ml_user_id}{!c.ativa && <span className="muted small"> (desconectada)</span>}</td>
                    <Celulas c={c.atual} p={c.anterior} />
                  </tr>
                ))}
              </React.Fragment>
            ))}
            {linhas.length > 1 && <tr className="pn-tot"><td><b>Total</b></td><Celulas c={data.total.atual} p={data.total.anterior} /></tr>}
          </tbody>
        </table>
        {!linhas.length && <Empty>Nenhum aluno de consultoria por aqui ainda. Cadastre o cliente como Consultoria (Configurações → Clientes) e conecte a conta do Mercado Livre.</Empty>}
        <p className="muted small" style={{ padding: '0 12px 10px' }}>Vendas = unidades vendidas (sem as canceladas). Faturamento bruto = todos os pedidos do período, inclusive os cancelados. Cancelamento = valor cancelado (% do bruto). Conversão = pedidos ÷ visitas. ACOS = investimento ADS ÷ faturamento ADS. TACOS = investimento ADS ÷ faturamento bruto. Ads só aparece se a conta tiver publicidade e o app tiver acesso.</p>
      </div>
      <ContasML />
    </div>
  );
}

// contas do Mercado Livre conectadas (por aluno): conectar, atualizar agora e desconectar
function ContasML({ soDoAluno }) {
  const { me, businesses } = useApp();
  const { data } = useData('/cons/contas');
  const [biz, setBiz] = useState('');
  const conectar = async (businessId) => {
    try { const r = await api('/cons/ml/conectar', { method: 'POST', body: { business_id: businessId } }); window.location.href = r.url; } catch (e) { toast(e.message, 'error'); }
  };
  const atualizar = async (c) => { try { await api(`/cons/contas/${c.id}/atualizar`, { method: 'POST' }); toast('Lendo os números do Mercado Livre… pode levar alguns minutos', 'success'); setTimeout(emitLocal, 3000); } catch (e) { toast(e.message, 'error'); } };
  const desconectar = async (c) => {
    if (!confirm(`Desconectar ${c.nickname || c.ml_user_id}? O sistema para de ler esta conta; os números já lidos continuam aqui.`)) return;
    try { await api(`/cons/contas/${c.id}/desconectar`, { method: 'POST' }); emitLocal(); } catch (e) { toast(e.message, 'error'); }
  };
  if (!data) return null;
  const aluno = me.role === 'client';
  const lista = data.contas.filter((c) => c.ativa || !soDoAluno);
  return (
    <Card title="Contas do Mercado Livre">
      {!data.configurada && <p className="small" style={{ color: 'var(--tx-b26a00)', marginTop: -6 }}>O app do Mercado Livre da Consultoria ainda não foi configurado no servidor. Assim que as chaves forem cadastradas, o botão Conectar passa a funcionar.</p>}
      <table className="simple">
        <thead><tr>{!aluno && <th>Aluno</th>}<th>Conta</th><th>Situação</th><th>Última leitura</th><th>Ads</th><th /></tr></thead>
        <tbody>
          {lista.map((c) => (
            <tr key={c.id} className={c.ativa ? '' : 'muted'}>
              {!aluno && <td>{c.cliente}</td>}
              <td><b>{c.nickname || c.ml_user_id}</b></td>
              <td>{c.status === 'lendo' ? '⏳ lendo…' : c.status === 'erro' ? <span style={{ color: 'var(--tx-d83a52)' }} title={c.erro}>⚠ erro</span> : c.ativa ? <span className="tag ok">conectada</span> : 'desconectada'}{c.erro && c.status !== 'erro' && <div className="small muted" title={c.erro}>com avisos</div>}</td>
              <td className="small">{c.ultima_leitura ? fmtDateTime(c.ultima_leitura) : '—'}</td>
              <td className="small">{c.ads_ok == null ? '—' : c.ads_ok ? 'sim' : <span className="muted" title="A conta não tem publicidade ou o app não tem acesso">sem acesso</span>}</td>
              <td className="row gap-s">{c.ativa && <button className="btn sm" onClick={() => atualizar(c)}>Atualizar agora</button>}{c.ativa && !aluno && <button className="btn sm" onClick={() => desconectar(c)}>Desconectar</button>}</td>
            </tr>
          ))}
          {!lista.length && <tr><td colSpan={6} className="muted">Nenhuma conta conectada ainda.</td></tr>}
        </tbody>
      </table>
      <div className="row gap-s" style={{ marginTop: 10 }}>
        {aluno ? <button className="btn primary" onClick={() => conectar(me.business_id)}>Conectar Mercado Livre</button> : (<>
          <select value={biz} onChange={(e) => setBiz(e.target.value)}><option value="">Escolha o aluno…</option>{businesses.filter((b) => b.tipo === 'consultoria').map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select>
          <button className="btn primary" disabled={!biz} onClick={() => conectar(Number(biz))}>Conectar Mercado Livre</button>
          <span className="small muted">Abre o Mercado Livre para o dono da conta autorizar. Faça junto com o aluno, ou peça para ele conectar pelo login dele.</span>
        </>)}
      </div>
    </Card>
  );
}

export function ConsAnuncios() {
  const [busca, setBusca] = useState('');
  const [st, setSt] = useState('ativos');
  const { data, error } = useData('/cons/anuncios');
  if (error) return <div className="page"><Empty>{error}</Empty></div>;
  if (!data) return <Loading />;
  const b = busca.trim().toLowerCase();
  const lista = data.filter((a) => (st === 'todos' || (st === 'ativos' ? ['active', 'paused'].includes(a.status) : a.status === st))
    && (!b || `${a.titulo} ${a.ml_id} ${a.sku || ''} ${a.cliente}`.toLowerCase().includes(b)));
  const ST = { active: ['Ativo', 'ok'], paused: ['Pausado', 'warn'], closed: ['Finalizado', ''], under_review: ['Em revisão', 'warn'], inactive: ['Inativo', ''] };
  return (
    <div className="page">
      <div className="page-head"><div><h1>Anúncios</h1><p className="muted">Consultoria · anúncios do Mercado Livre dos alunos, com vendas e visitas dos últimos 30 dias</p></div></div>
      <div className="row gap wrap mb">
        <input className="grow" placeholder="Buscar por título, MLB, SKU ou aluno" value={busca} onChange={(e) => setBusca(e.target.value)} />
        <div className="mini-seg">{[['ativos', 'Ativos e pausados'], ['active', 'Ativos'], ['paused', 'Pausados'], ['closed', 'Finalizados'], ['todos', 'Todos']].map(([k, l]) => <button key={k} type="button" className={st === k ? 'on' : ''} onClick={() => setSt(k)}>{l}</button>)}</div>
        <span className="muted small">{lista.length} anúncio(s)</span>
      </div>
      <div className="card table-wrap">
        <table className="workload-table">
          <thead><tr><th>Anúncio</th><th>Aluno</th><th>Status</th><th>Preço</th><th>Estoque</th><th>Visitas 30d</th><th>Vendas 30d</th><th>Faturamento 30d</th><th>Conversão</th></tr></thead>
          <tbody>
            {lista.slice(0, 1000).map((a) => (
              <tr key={`${a.conta_id}-${a.ml_id}`}>
                <td><span className="row gap-s">{a.thumb && <img src={a.thumb} alt="" style={{ width: 36, height: 36, objectFit: 'cover', borderRadius: 4 }} />}<span><a href={a.link} target="_blank" rel="noreferrer"><b>{a.titulo}</b> ↗</a><div className="small muted">{a.ml_id}{a.sku ? ` · SKU ${a.sku}` : ''}</div></span></span></td>
                <td className="small">{a.cliente}<div className="muted">{a.nickname}</div></td>
                <td><span className={'tag ' + (ST[a.status]?.[1] || '')}>{ST[a.status]?.[0] || a.status}</span></td>
                <td>{brl(a.preco)}</td>
                <td>{num(a.estoque)}</td>
                <td>{num(a.visitas_30)}</td>
                <td>{num(a.vendas_30)}</td>
                <td>{brl(a.faturamento_30)}</td>
                <td>{a.visitas_30 ? pc((a.vendas_30 / a.visitas_30) * 100) : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {!lista.length && <Empty>Nenhum anúncio. Os anúncios aparecem depois que a conta do Mercado Livre do aluno é conectada.</Empty>}
      </div>
    </div>
  );
}

// tarefas: a equipe vê as dela (as de sempre) e as dos alunos; o aluno vê só as dele e marca como feita
export function ConsTarefas() {
  const { me } = useApp();
  const [aba, setAba] = useState('alunos');
  if (me.role === 'client') return <div className="page"><div className="page-head"><div><h1>Minhas tarefas</h1><p className="muted">O que a equipe combinou com você. Marque quando fizer.</p></div></div><TarefasAlunos /></div>;
  return (
    <div>
      <div className="page" style={{ paddingBottom: 0 }}>
        <div className="mini-seg">
          <button type="button" className={aba === 'alunos' ? 'on' : ''} onClick={() => setAba('alunos')}>Tarefas dos alunos</button>
          <button type="button" className={aba === 'equipe' ? 'on' : ''} onClick={() => setAba('equipe')}>Tarefas da equipe</button>
        </div>
      </div>
      {aba === 'equipe' ? <AllTasks /> : <div className="page"><TarefasAlunos equipe /></div>}
    </div>
  );
}

function TarefasAlunos({ equipe }) {
  const { businesses } = useApp();
  const { data } = useData('/cons/tarefas');
  const [nova, setNova] = useState(null);
  const [verFeitas, setVerFeitas] = useState(false);
  const alunos = businesses.filter((b) => b.tipo === 'consultoria');
  const marcar = async (t) => { try { await api(`/cons/tarefas/${t.id}`, { method: 'PATCH', body: { feita: !t.feita_em } }); emitLocal(); } catch (e) { toast(e.message, 'error'); } };
  const arquivar = async (t) => { if (!confirm('Tirar esta tarefa da lista?')) return; try { await api(`/cons/tarefas/${t.id}`, { method: 'PATCH', body: { arquivar: true } }); emitLocal(); } catch (e) { toast(e.message, 'error'); } };
  if (!data) return <Loading />;
  const lista = data.filter((t) => verFeitas || !t.feita_em);
  const grupos = {};
  for (const t of lista) (grupos[t.cliente] = grupos[t.cliente] || []).push(t);
  const atrasada = (t) => !t.feita_em && t.prazo && t.prazo.slice(0, 10) < hoje();
  return (
    <>
      <div className="row gap-s mb">
        {equipe && <button className="btn primary" onClick={() => setNova({ business_id: alunos.length === 1 ? alunos[0].id : '', titulo: '', prazo: '', descricao: '' })}><Icon name="plus" /> Nova tarefa para aluno</button>}
        <label className="check small"><input type="checkbox" checked={verFeitas} onChange={(e) => setVerFeitas(e.target.checked)} /> mostrar as feitas</label>
      </div>
      {Object.entries(grupos).map(([cli, ts]) => (
        <Card key={cli} title={equipe ? cli : null}>
          <ul className="simple-list">
            {ts.map((t) => (
              <li key={t.id} style={{ alignItems: 'flex-start' }}>
                <input type="checkbox" checked={!!t.feita_em} onChange={() => marcar(t)} style={{ marginTop: 3 }} />
                <span className="grow">
                  <b style={{ textDecoration: t.feita_em ? 'line-through' : 'none' }}>{t.titulo}</b>
                  {t.prazo && <span className={'small ' + (atrasada(t) ? '' : 'muted')} style={atrasada(t) ? { color: 'var(--tx-d83a52)' } : undefined}> · prazo {fmtDate(t.prazo.slice(0, 10))}</span>}
                  {t.descricao && <div className="small muted" style={{ whiteSpace: 'pre-wrap' }}>{t.descricao}</div>}
                  {t.feita_em && <div className="small muted">feita {fmtDateTime(t.feita_em)}{t.feita_por_nome ? ` por ${t.feita_por_nome}` : ''}</div>}
                </span>
                {equipe && <button className="icon-btn sm" title="Editar" onClick={() => setNova({ ...t, prazo: t.prazo ? t.prazo.slice(0, 10) : '' })}><Icon name="edit" size={14} /></button>}
                {equipe && <button className="icon-btn sm" title="Tirar da lista" onClick={() => arquivar(t)}><Icon name="trash" size={14} /></button>}
              </li>
            ))}
          </ul>
        </Card>
      ))}
      {!lista.length && <Empty>{equipe ? 'Nenhuma tarefa aberta para os alunos.' : 'Nenhuma tarefa para você agora.'}</Empty>}
      {nova && <TarefaForm t={nova} alunos={alunos} onClose={() => setNova(null)} />}
    </>
  );
}

function TarefaForm({ t, alunos, onClose }) {
  const [f, setF] = useState(t);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const salvar = async () => {
    try {
      if (t.id) await api(`/cons/tarefas/${t.id}`, { method: 'PATCH', body: { titulo: f.titulo, descricao: f.descricao, prazo: f.prazo } });
      else await api('/cons/tarefas', { method: 'POST', body: { business_id: Number(f.business_id), titulo: f.titulo, descricao: f.descricao, prazo: f.prazo } });
      emitLocal(); onClose();
    } catch (e) { toast(e.message, 'error'); }
  };
  return (
    <Modal title={t.id ? 'Editar tarefa do aluno' : 'Nova tarefa para aluno'} onClose={onClose} footer={<button className="btn primary" onClick={salvar}>Salvar</button>}>
      {!t.id && <Field label="Aluno"><select value={f.business_id} onChange={set('business_id')}><option value="">Escolha…</option>{alunos.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select></Field>}
      <Field label="Tarefa"><input value={f.titulo} onChange={set('titulo')} /></Field>
      <Field label="Prazo (opcional)"><input type="date" value={f.prazo || ''} onChange={set('prazo')} /></Field>
      <Field label="Detalhes (opcional)"><textarea rows={4} value={f.descricao || ''} onChange={set('descricao')} /></Field>
    </Modal>
  );
}

// aluno: as contas dele do Mercado Livre
export function MinhaConta() {
  useRetornoML();
  const { me } = useApp();
  return (
    <div className="page">
      <div className="page-head"><div><h1>Minha conta</h1><p className="muted">{me.business_name} · conecte a sua conta do Mercado Livre para os números aparecerem no Resumo e em Anúncios.</p></div></div>
      <ContasML soDoAluno />
    </div>
  );
}
