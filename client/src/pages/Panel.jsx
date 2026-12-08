// Painel do gestor: acompanhamento geral da equipe e dos clientes
import React, { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useData, fmtDate, fmtDateLong, fmtDateTime, canTab, api, toast, emitLocal } from '../lib.js';
import { Avatar, Loading, Empty } from '../ui.jsx';
import { useApp } from '../App.jsx';
import { scoreOf, weightsFor, curveOf, prioOf } from './Ads.jsx';

const pct = (a, b) => (b ? Math.round((a / b) * 100) : null);
const tone = (p) => (p == null ? '#c3c6d4' : p >= 90 ? '#00c875' : p >= 60 ? '#fdab3d' : '#e2445c');
const brl = (v) => (v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL', maximumFractionDigits: 0 });
const WD = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];

function Ratio({ done, total, empty = '—' }) {
  if (!total) return <span className="muted">{empty}</span>;
  const p = pct(done, total);
  return <span className="pn-ratio" title={`${done} de ${total}`}><i><b style={{ width: `${p}%`, background: tone(p) }} /></i>{done}/{total}</span>;
}
const Num = ({ v, bad }) => (v ? <b style={{ color: bad ? '#e2445c' : undefined }}>{v}</b> : <span className="muted">0</span>);


// ---------- indicadores de vendas por cliente ----------
const fmtN = (v) => Math.round(v || 0).toLocaleString('pt-BR');
const fmtP = (v) => (v == null || !isFinite(v) ? '—' : `${(v * 100).toLocaleString('pt-BR', { maximumFractionDigits: 1, minimumFractionDigits: 1 })}%`);
const MONTHS = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
const mLabel = (m) => `${MONTHS[Number(m.slice(5)) - 1]}/${m.slice(0, 4)}`;
function agg(list) {
  const t = { qty: 0, gross: 0, cancel: 0, margem: 0, ads_rev: 0, ads_cost: 0, visits: 0, qty_v: 0 };
  for (const r of list) for (const k in t) t[k] += r[k] || 0;
  const liq = t.gross + t.cancel;
  return {
    qty: t.qty, visits: t.visits, conv: t.visits ? t.qty_v / t.visits : null, bruto: t.gross, cancel: Math.abs(t.cancel), cancelP: t.gross ? Math.abs(t.cancel) / t.gross : null,
    margem: t.margem, margemP: liq ? t.margem / liq : null, adsRev: t.ads_rev, adsCost: Math.abs(t.ads_cost),
    acos: t.ads_rev ? Math.abs(t.ads_cost) / t.ads_rev : null, tacos: liq ? Math.abs(t.ads_cost) / liq : null, has: list.length > 0,
  };
}
// variação contra o mês anterior; "lowerBetter" deixa verde quando cai (cancelamento, ACOS, TACOS, investimento fica neutro)
function Delta({ cur, prev, k, pp, lowerBetter, neutral }) {
  if (!prev?.has || cur[k] == null || prev[k] == null) return null;
  let d, txt;
  if (pp) { d = cur[k] - prev[k]; if (Math.abs(d) < 0.0005) return null; txt = `${d > 0 ? '+' : ''}${(d * 100).toFixed(1).replace('.', ',')} p.p.`; }
  else { if (!prev[k]) return null; d = (cur[k] - prev[k]) / Math.abs(prev[k]); if (Math.abs(d) < 0.005) return null; txt = `${d > 0 ? '▲' : '▼'} ${Math.abs(d * 100).toFixed(0)}%`; }
  const good = lowerBetter ? d < 0 : d > 0;
  return <small className={'pn-d ' + (neutral ? '' : good ? 'up' : 'down')}>{txt}</small>;
}
function KpiCells({ c, p }) {
  return (<>
    <td>{fmtN(c.qty)}<Delta cur={c} prev={p} k="qty" /></td>
    <td>{c.visits ? fmtN(c.visits) : <span className="muted">—</span>}<Delta cur={c} prev={p} k="visits" /></td>
    <td>{c.conv != null ? <b>{fmtP(c.conv)}</b> : <span className="muted">—</span>}<Delta cur={c} prev={p} k="conv" pp /></td>
    <td>{brl(c.bruto)}<Delta cur={c} prev={p} k="bruto" /></td>
    <td>{brl(c.margem)} <span className="muted">{fmtP(c.margemP)}</span><Delta cur={c} prev={p} k="margemP" pp /></td>
    <td>{brl(c.cancel)} <span className="muted">{fmtP(c.cancelP)}</span><Delta cur={c} prev={p} k="cancelP" pp lowerBetter /></td>
    <td>{c.adsRev ? brl(c.adsRev) : <span className="muted">—</span>}<Delta cur={c} prev={p} k="adsRev" /></td>
    <td>{c.adsCost ? brl(c.adsCost) : <span className="muted">—</span>}<Delta cur={c} prev={p} k="adsCost" neutral /></td>
    <td><b>{fmtP(c.acos)}</b><Delta cur={c} prev={p} k="acos" pp lowerBetter /></td>
    <td><b>{fmtP(c.tacos)}</b><Delta cur={c} prev={p} k="tacos" pp lowerBetter /></td>
  </>);
}
function SalesKpis({ clients, channels, openAll }) {
  const [month, setMonth] = useState('');
  const [open, setOpen] = useState(() => (openAll ? Object.fromEntries(clients.map((c) => [c.id, true])) : {}));
  const { data } = useData(`/client-kpis${month ? `?month=${month}` : ''}`);
  if (!data) return <Loading />;
  if (data.all === false && !data.rows.length) return <div className="card pad muted small">Nenhum cliente seu com vendas neste mês. Os indicadores aparecem para os clientes em que você é responsável (anúncio ou estratégico) em Configurações.</div>;
  if (!data.month) return <div className="card pad muted small">Ainda não há vendas importadas. Importe o relatório consolidado (Anúncios → Importar vendas) ou ligue o cliente ao Marketplace Dashboard.</div>;
  const cur = data.rows.filter((r) => r.per === 'cur'), prev = data.rows.filter((r) => r.per === 'prev');
  const by = (l, b, ch) => l.filter((r) => r.business_id === b && (ch == null || r.channel_id === ch));
  const list = clients.map((c) => ({ c, cur: agg(by(cur, c.id)), prev: agg(by(prev, c.id)) })).filter((x) => x.cur.has || x.prev.has)
    .sort((a, b) => b.cur.bruto - a.cur.bruto);
  const tot = { cur: agg(cur), prev: agg(prev) };
  const chName = (id) => channels.find((c) => c.id === id);
  const partial = data.upto && data.upto < 28;
  return (
    <div className="card table-wrap">
      <div className="row gap wrap pn-kh">
        <select className="sm" value={data.month} onChange={(e) => setMonth(e.target.value)}>{data.months.map((m) => <option key={m} value={m}>{mLabel(m)}</option>)}</select>
        <span className="muted small">{data.ref ? `vendas até ${fmtDate(data.ref)}` : ''} · comparação com {partial ? `1 a ${data.upto} do mês anterior` : 'o mês anterior'} · clique no cliente para ver por canal</span>
      </div>
      <table className="workload-table pn-table pn-kpi">
        <thead><tr><th>Cliente</th><th>Vendas (qtd)</th><th>Visitas</th><th>Conversão</th><th>Faturamento bruto</th><th>Gross margin</th><th>Cancelamento</th><th>Faturamento ADS</th><th>Investimento ADS</th><th>ACOS</th><th>TACOS</th></tr></thead>
        <tbody>
          {list.map(({ c, cur: k, prev: p }) => {
            const chs = [...new Set(by(cur, c.id).concat(by(prev, c.id)).map((r) => r.channel_id))];
            return (
              <React.Fragment key={c.id}>
                <tr className="click" onClick={() => setOpen({ ...open, [c.id]: !open[c.id] })}>
                  <td><span className="row gap-s"><span className="muted">{open[c.id] ? '▾' : '▸'}</span><i className="dot" style={{ background: c.color }} /><b>{c.name}</b></span></td>
                  <KpiCells c={k} p={p} />
                </tr>
                {open[c.id] && chs.map((ch) => {
                  const x = chName(ch);
                  return (
                    <tr key={ch ?? 'x'} className="pn-sub">
                      <td style={{ paddingLeft: 34 }}>{x ? <span className="chan" style={{ background: x.color }}>{x.name}</span> : 'Sem canal'}</td>
                      <KpiCells c={agg(by(cur, c.id, ch))} p={agg(by(prev, c.id, ch))} />
                    </tr>
                  );
                })}
              </React.Fragment>
            );
          })}
          {list.length > 1 && <tr className="pn-tot"><td><b>Total</b></td><KpiCells c={tot.cur} p={tot.prev} /></tr>}
        </tbody>
      </table>
      {!list.length && <Empty>Sem vendas neste mês.</Empty>}
      <p className="muted small" style={{ padding: '0 12px 10px' }}>Gross margin = faturamento − cancelamentos − impostos − comissões − frete − ADS − custos (% sobre o faturamento líquido). Conversão = vendas ÷ visitas (só onde o marketplace informa visitas). ACOS = investimento ADS ÷ faturamento ADS. TACOS = investimento ADS ÷ faturamento total.</p>
    </div>
  );
}

export default function PanelRoute() {
  const { me } = useApp();
  return me.role === 'client' ? <ClientResumo /> : <Panel />;
}

// Resumo do login de cliente: só os dados dele (indicadores de vendas, anúncios e projetos)
function ClientResumo() {
  const { me, channels, businesses } = useApp();
  const seeAds = canTab(me, 'anuncios'), seeProj = canTab(me, 'projetos');
  const adsD = useData(seeAds ? '/ads' : null, [], { live: ['ads'] });
  const sales = useData(seeAds ? '/sales/summary' : null, [], { live: ['ads', 'changed'] });
  const projects = useData(seeProj ? '/projects' : null);
  const ad = useMemo(() => {
    const d = adsD.data; if (!d?.ads) return null;
    const rows = d.ads.map((a) => ({ ...a, ...scoreOf(a, weightsFor(d, a.channel_id, a.classification)) }));
    const sc = rows.filter((r) => r.score != null);
    return { n: rows.length, live: rows.filter((r) => r.ad_code).length, noid: rows.filter((r) => !r.ad_code).length,
      avg: sc.length ? Math.round(sc.reduce((x, r) => x + r.score, 0) / sc.length) : null, done: rows.filter((r) => r.score === 100).length };
  }, [adsD.data]);
  const act = (projects.data || []).filter((p) => !['concluido', 'cancelado'].includes(p.status));
  return (
    <div className="page panel-g">
      <div className="page-head"><div><h1>Resumo — {me.business_name}</h1><p className="muted">Acompanhamento do trabalho e dos resultados da sua empresa</p></div></div>
      {ad && (
        <div className="ads-kpis">
          <div className="kp" style={{ '--kc': '#579bfc' }}><small>Anúncios</small><b>{ad.n}</b><span>{ad.live} no ar · {ad.noid} em criação</span></div>
          <div className="kp" style={{ '--kc': tone(ad.avg) }}><small>Qualidade média dos anúncios</small><b>{ad.avg ?? '—'}</b><span>{ad.done} com checklist completo</span></div>
          {seeProj && <div className="kp" style={{ '--kc': '#a25ddc' }}><small>Projetos em andamento</small><b>{act.length}</b><span>{(projects.data || []).length - act.length} concluído(s)</span></div>}
        </div>
      )}
      {canTab(me, 'resumo') && (<><h3 className="pn-h">Indicadores de vendas</h3><SalesKpis clients={businesses} channels={channels} openAll /></>)}
      {seeProj && act.length > 0 && (<>
        <h3 className="pn-h">Projetos</h3>
        <div className="card pad">
          {act.map((p) => (
            <Link key={p.id} to={`/projetos/${p.id}`} className="pn-li row gap-s pn-proj">
              <span className="grow small"><b>{p.name}</b>{p.due_date ? <span className="muted"> · até {fmtDate(p.due_date)}</span> : ''}</span>
              {p.tasks_late > 0 && <span className="tag danger">{p.tasks_late} atrasada(s)</span>}
              <Ratio done={p.tasks_done} total={p.tasks_total} empty="sem tarefas" />
            </Link>
          ))}
        </div>
      </>)}
      {sales.data && null}
    </div>
  );
}

function Panel() {
  const { me, channels, isAdmin } = useApp();
  const { data } = useData('/manager-panel');
  const seeAds = canTab(me, 'anuncios');
  const adsD = useData(seeAds ? '/ads' : null, [], { live: ['ads'] });
  const sales = useData(seeAds ? '/sales/summary' : null, [], { live: ['ads', 'changed'] });

  // métricas de anúncios por cliente (mesma regra da planilha de Anúncios)
  const adStats = useMemo(() => {
    const d = adsD.data; if (!d?.ads) return null;
    const sd = sales.data || { ads: {}, ref: {}, settings: { a: 80, b: 95 } };
    const rows = d.ads.map((a) => {
      const sc = scoreOf(a, weightsFor(d, a.channel_id, a.classification));
      const v = sd.ads?.[a.id];
      return { ...a, ...sc, fat: v?.fat || 0, hasSales: !!sd.ref?.[a.business_id] };
    });
    const cv = curveOf(rows.filter((r) => r.hasSales), (r) => `b${r.business_id}`, sd.settings || { a: 80, b: 95 });
    for (const r of rows) { r.curva = r.hasSales ? cv.get(r.id) : null; r.prio = prioOf(r.curva, r.score); }
    // colaborador: só os anúncios em que ele é responsável (anúncio ou estratégico do canal)
    const own = (r) => {
      const o = d.owners.find((x) => x.business_id === r.business_id && x.channel_id === r.channel_id);
      return (r.responsible_id || o?.ad_user_id) === me.id || o?.user_id === me.id;
    };
    const by = {};
    for (const r of rows) {
      if (me.role === 'member' && !own(r)) continue;
      const x = (by[r.business_id] = by[r.business_id] || { n: 0, sum: 0, cnt: 0, urg: 0, noid: 0, aPend: 0, fat: 0, skus: new Map() });
      x.n++; if (r.score != null) { x.sum += r.score; x.cnt++; }
      if (r.prio === 1) x.urg++;
      if (!r.ad_code) x.noid++;
      if (String(r.curva || '').startsWith('A') && r.pending > 0) x.aPend++;
      x.fat += r.fat;
      const k = (r.sku || '').trim().toLowerCase();
      if (k) { const m = x.skus.get(k) || { live: new Set(), any: new Set() }; m.any.add(r.channel_id); if (r.ad_code) m.live.add(r.channel_id); x.skus.set(k, m); }
    }
    // faltas entre canais: SKU no ar em pelo menos um canal do cliente e sem anúncio no ar em outro
    const chOf = {};
    for (const a of d.accounts) if (a.active) (chOf[a.business_id] = chOf[a.business_id] || new Set()).add(a.channel_id);
    for (const [b, x] of Object.entries(by)) {
      const chs = new Set([...(chOf[b] || []), ...[...x.skus.values()].flatMap((m) => [...m.any])]);
      x.gaps = 0;
      for (const m of x.skus.values()) if (m.live.size) for (const c of chs) if (!m.live.has(c)) x.gaps++;
      x.avg = x.cnt ? Math.round(x.sum / x.cnt) : null;
    }
    return { by, hasSales: Object.keys(sd.ref || {}).length > 0, month: sd.month };
  }, [adsD.data, sales.data, isAdmin, me.id]);

  if (!data) return <Loading />;
  const name = (id) => data.users.find((x) => x.id === id)?.name || '—';
  const cname = (id) => data.clients.find((x) => x.id === id)?.name || '—';
  const chName = (id) => channels.find((c) => c.id === id)?.name || '';
  const sumBy = (list, key, field) => { const o = {}; for (const r of list) if (r[key] != null) o[r[key]] = (o[r[key]] || 0) + r[field]; return o; };
  const tUser = (f) => sumBy(data.tasks, 'uid', f);
  const tBiz = (f) => sumBy(data.tasks.filter((r) => r.uid != null), 'business_id', f);
  const T = { hoje: tUser('hoje'), hf: tUser('hoje_feitas'), late: tUser('atrasadas'), open: tUser('abertas'), f7: tUser('feitas7') };
  const P = { open: sumBy(data.ptasks, 'uid', 'abertas'), late: sumBy(data.ptasks, 'uid', 'atrasadas') };
  const PB = { open: sumBy(data.ptasks, 'business_id', 'abertas'), late: sumBy(data.ptasks, 'business_id', 'atrasadas') };
  const vol = new Map(data.vol.map((v) => [v.uid, v]));
  const last = new Map(data.last.map((v) => [v.uid, v.at]));
  const rotToday = data.rotDays[data.rotDays.length - 1] || { total: 0, done: 0 };
  const rotWeek = data.rotDays.reduce((a, d) => [a[0] + d.done, a[1] + d.total], [0, 0]);
  const lateTasksN = data.lateTasks.length, lateProjN = data.lateProj.length;
  const ab = adStats?.by || {};
  const totAds = Object.values(ab).reduce((a, x) => ({ urg: a.urg + x.urg, noid: a.noid + x.noid, gaps: a.gaps + x.gaps, fat: a.fat + x.fat, aPend: a.aPend + x.aPend }), { urg: 0, noid: 0, gaps: 0, fat: 0, aPend: 0 });
  const maxDay = Math.max(1, ...data.rotDays.map((d) => d.total));
  const people = data.users.filter((x) => data.rotUser[x.id] || T.open[x.id] || T.late[x.id] || P.open[x.id] || vol.get(x.id) || T.f7[x.id] || x.role !== 'admin');
  // colaborador: só os clientes em que ele tem algo (rotina, tarefa, projeto ou anúncio)
  const clients = data.all ? data.clients : data.clients.filter((c) => ab[c.id] || data.rotBiz[c.id] || data.tasks.some((t) => t.business_id === c.id) || data.ptasks.some((t) => t.business_id === c.id));
  const missedBy = {};
  for (const m of data.missed) for (const id of m.resp.length ? m.resp : [0]) (missedBy[id] = missedBy[id] || []).push(m);

  return (
    <div className="page panel-g">
      <div className="page-head">
        <div><h1>Resumo</h1><p className="muted">{fmtDateLong(data.today)} · {data.all ? 'visão geral da equipe e dos clientes' : 'o seu dia: rotina, tarefas, projetos e anúncios'}</p></div>
      </div>

      <div className="ads-kpis">
        <div className="kp" style={{ '--kc': tone(pct(rotToday.done, rotToday.total)) }}><small>Rotina diária hoje</small><b>{rotToday.total ? `${pct(rotToday.done, rotToday.total)}%` : '—'}</b><span>{rotToday.done} de {rotToday.total} itens</span></div>
        <div className="kp" style={{ '--kc': tone(pct(rotWeek[0], rotWeek[1])) }}><small>Rotina — últimos 7 dias</small><b>{rotWeek[1] ? `${pct(rotWeek[0], rotWeek[1])}%` : '—'}</b><span>{data.missed.length} item(ns) não feito(s) ontem</span></div>
        {data.incidents?.length > 0 && <div className="kp" style={{ '--kc': '#e2445c' }}><small>Intercorrências em aberto</small><b>{data.incidents.length}</b><span>informadas na rotina diária</span></div>}
        <div className="kp" style={{ '--kc': lateTasksN ? '#e2445c' : '#00c875' }}><small>Tarefas atrasadas</small><b>{lateTasksN}</b><span>{lateProjN} de projetos</span></div>
        {seeAds && <div className="kp" style={{ '--kc': '#e2445c' }}><small>Anúncios urgentes</small><b>{adStats ? totAds.urg : '…'}</b><span>{adStats ? `${totAds.aPend} curva A com pendência` : ''}</span></div>}
        {seeAds && <div className="kp" style={{ '--kc': '#fdab3d' }}><small>Faltas entre canais</small><b>{adStats ? totAds.gaps : '…'}</b><span>{adStats ? `${totAds.noid} anúncio(s) sem ID` : ''}</span></div>}
        {adStats?.hasSales && data.all && <div className="kp" style={{ '--kc': '#579bfc' }}><small>Faturamento {adStats.month ? adStats.month.slice(5) + '/' + adStats.month.slice(0, 4) : 'do mês'}</small><b style={{ fontSize: 20 }}>{brl(totAds.fat)}</b><span>clientes com vendas importadas</span></div>}
      </div>

      {(<><h3 className="pn-h">{data.all ? 'Indicadores de vendas por cliente' : 'Indicadores de vendas dos seus clientes'}</h3><SalesKpis clients={data.clients} channels={channels} /></>)}

      <div className="card pad pn-days" style={{ marginTop: 12 }}>
        <b className="small">Rotina diária — últimos 7 dias</b>
        <div className="pn-bars">
          {data.rotDays.map((d) => {
            const p = pct(d.done, d.total);
            return (
              <div key={d.day} className="pn-bar" title={`${fmtDate(d.day)}: ${d.done}/${d.total}`}>
                <span className="small">{p == null ? '—' : `${p}%`}</span>
                <i style={{ height: `${(d.total / maxDay) * 70 + 4}px` }}><b style={{ height: `${p || 0}%`, background: tone(p) }} /></i>
                <small>{WD[new Date(d.day + 'T12:00').getDay()]} {d.day.slice(8)}</small>
              </div>
            );
          })}
        </div>
      </div>

      <h3 className="pn-h">{data.all ? 'Equipe' : 'Você'}</h3>
      <div className="card table-wrap">
        <table className="workload-table pn-table">
          <thead><tr><th>Pessoa</th><th>Rotina hoje</th><th>Rotina 7 dias</th><th>Tarefas hoje</th><th>Atrasadas</th><th>Em aberto</th><th>Concluídas 7 dias</th><th>Projetos (abertas · atrasadas)</th><th>Anúncios hoje · 7 dias</th><th>Última atividade</th></tr></thead>
          <tbody>
            {people.map((x) => {
              const r = data.rotUser[x.id] || { today: [0, 0], week: [0, 0] };
              const v = vol.get(x.id);
              const la = last.get(x.id);
              const stale = !la || Date.now() - new Date(la) > 2 * 864e5;
              return (
                <tr key={x.id}>
                  <td><span className="row gap-s"><Avatar id={x.id} name={x.name} size={24} />{x.name}</span></td>
                  <td><Ratio done={r.today[1]} total={r.today[0]} /></td>
                  <td>{r.week[0] ? <b style={{ color: tone(pct(r.week[1], r.week[0])) }}>{pct(r.week[1], r.week[0])}%</b> : <span className="muted">—</span>}</td>
                  <td><Ratio done={T.hf[x.id] || 0} total={T.hoje[x.id] || 0} /></td>
                  <td><Num v={T.late[x.id]} bad /></td>
                  <td><Num v={T.open[x.id]} /></td>
                  <td><Num v={T.f7[x.id]} /></td>
                  <td><Num v={P.open[x.id]} /> · <Num v={P.late[x.id]} bad /></td>
                  <td><Num v={v?.hoje} /> · <Num v={v?.semana} /></td>
                  <td className={stale ? 'pn-stale' : 'small'}>{la ? fmtDateTime(la) : 'sem registro'}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <h3 className="pn-h">{data.all ? 'Clientes' : 'Seus clientes'}</h3>
      <div className="card table-wrap">
        <table className="workload-table pn-table">
          <thead><tr><th>Cliente</th><th>Anúncios</th><th>Pontuação média</th><th>Urgentes</th><th>Curva A com pendência</th><th>Sem ID</th><th>Faltas entre canais</th><th>Rotina hoje</th><th>Tarefas (abertas · atrasadas)</th><th>Projetos (abertas · atrasadas)</th>{adStats?.hasSales && data.all && <th>Faturamento</th>}</tr></thead>
          <tbody>
            {clients.map((c) => {
              const a = ab[c.id];
              const rb = data.rotBiz[c.id] || [0, 0];
              return (
                <tr key={c.id}>
                  <td><span className="row gap-s"><i className="dot" style={{ background: c.color }} /><b>{c.name}</b></span></td>
                  <td>{a ? a.n : adStats || !seeAds ? <span className="muted">—</span> : '…'}</td>
                  <td>{a?.avg != null ? <b style={{ color: tone(a.avg) }}>{a.avg}</b> : '—'}</td>
                  <td><Num v={a?.urg} bad /></td>
                  <td><Num v={a?.aPend} bad /></td>
                  <td><Num v={a?.noid} /></td>
                  <td>{a?.gaps ? <Link to="/produtos" onClick={() => { try { localStorage.setItem('prod.biz', String(c.id)); } catch { /* */ } }}><b style={{ color: 'var(--tx-d83a52)' }}>{a.gaps}</b></Link> : <span className="muted">0</span>}</td>
                  <td><Ratio done={rb[1]} total={rb[0]} /></td>
                  <td><Num v={tBiz('abertas')[c.id]} /> · <Num v={tBiz('atrasadas')[c.id]} bad /></td>
                  <td><Num v={PB.open[c.id]} /> · <Num v={PB.late[c.id]} bad /></td>
                  {adStats?.hasSales && data.all && <td>{a?.fat ? brl(a.fat) : <span className="muted">—</span>}</td>}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <h3 className="pn-h">Precisa de atenção</h3>
      {data.incidents?.length > 0 && (
        <div className="card pad pn-inc">
          <b>⚠ Intercorrências em aberto</b> <span className="muted small">({data.incidents.length})</span>
          {data.incidents.map((k) => (
            <div key={k.id} className="pn-li row gap-s">
              <Avatar id={k.user_id} name={k.user_name} size={20} />
              <span className="grow small"><b>{k.title}</b> · {k.business_name}{k.channel_name ? ` · ${k.channel_name}` : ''} <span className="muted">· {fmtDate(k.day)} · {k.user_name}</span>
                <div>{k.note}</div>
                {k.nfiles > 0 && <span className="muted small">📎 {k.nfiles} print(s) — veja em Tarefas → Apontamentos</span>}
              </span>
              {data.all && <button className="btn sm" onClick={async () => {
                const r = window.prompt('Como foi resolvida? (opcional)');
                if (r === null) return;
                try { await api(`/routine-checks/${k.id}/resolve`, { method: 'PATCH', body: { resolved: true, resolution: r } }); emitLocal(); toast('Intercorrência resolvida'); } catch (e) { toast(e.message, 'error'); }
              }}>Resolver</button>}
            </div>
          ))}
        </div>
      )}
      <div className="pn-grid">
        <div className="card pad">
          <b>Rotina não feita ontem</b> <span className="muted small">({data.missed.length})</span>
          {!data.missed.length ? <p className="muted small">Tudo feito ontem. 👏</p> : Object.entries(missedBy).map(([id, list]) => (
            <div key={id} className="pn-li">
              <span className="row gap-s"><Avatar id={Number(id)} name={Number(id) ? name(Number(id)) : null} size={20} /><b className="small">{Number(id) ? name(Number(id)) : 'Sem responsável'}</b> <span className="muted small">{list.length}</span></span>
              <div className="small muted">{list.slice(0, 6).map((m) => `${m.routine} — ${cname(m.business_id)}${m.channel_id ? ' · ' + chName(m.channel_id) : ''}`).join(' · ')}{list.length > 6 ? ` · +${list.length - 6}` : ''}</div>
            </div>
          ))}
        </div>
        <div className="card pad">
          <b>Tarefas atrasadas</b> <span className="muted small">({lateTasksN})</span>
          {!lateTasksN ? <p className="muted small">Nenhuma tarefa atrasada.</p> : data.lateTasks.slice(0, 15).map((t) => (
            <div key={t.id} className="pn-li row gap-s">
              <Avatar id={t.assignee_id} name={t.assignee_name} size={20} />
              <span className="grow small">{t.title}{t.business_name ? <span className="muted"> · {t.business_name}</span> : ''}</span>
              <span className="tag danger">{fmtDate(t.due_date)}</span>
            </div>
          ))}
          {lateTasksN > 15 && <p className="muted small">+{lateTasksN - 15} — veja em <Link to="/tarefas">Tarefas</Link>.</p>}
        </div>
        <div className="card pad">
          <b>Projetos</b> <span className="muted small">({data.projects.length} ativos · {lateProjN} tarefa(s) atrasada(s))</span>
          {!data.projects.length ? <p className="muted small">Nenhum projeto ativo.</p> : data.projects.slice(0, 12).map((p) => (
            <Link key={p.id} to={`/projetos/${p.id}`} className="pn-li row gap-s pn-proj">
              <span className="grow small"><b>{p.name}</b><span className="muted"> · {cname(p.business_id)}{p.due_date ? ` · até ${fmtDate(p.due_date)}` : ''}</span></span>
              {p.atrasadas > 0 && <span className="tag danger">{p.atrasadas} atrasada(s)</span>}
              <Ratio done={p.feitas} total={p.total} empty="sem tarefas" />
            </Link>
          ))}
        </div>
      </div>
      {!clients.length && <Empty>{data.all ? 'Nenhum cliente cadastrado.' : 'Nenhum cliente com rotina, tarefa ou anúncio seu.'}</Empty>}
    </div>
  );
}
