import React, { useEffect, useMemo, useRef, useState } from 'react';
import FaltaSubir from './FaltaSubir.jsx';
const VIVO_ST = ['ativo', 'pausado', 'inativo', 'em_revisao'];
const codigoReal = (c) => !!c && !/\s/.test(String(c).trim()) && String(c).trim().length >= 4;
export const adVivo = (r) => (r.plat_status ? VIVO_ST.includes(r.plat_status) : codigoReal(r.ad_code));
const FORA = (r) => (r.plat_status === 'excluido' ? 'Excluído na plataforma' : r.plat_status === 'nao_encontrado' ? 'Não existe mais na conta' : r.ad_code ? `Anotação: ${r.ad_code}` : 'Sem código de anúncio');
import StatusAnuncio from '../components/StatusAnuncio.jsx';
// SKU que a plataforma informa e que é diferente do daqui (não é trocado sozinho)
const nrm = (x) => String(x || '').replace(/[^A-Za-z0-9]/g, '').toLowerCase();
const skuDiferente = (r) => !!r.sku_api && !!nrm(r.sku_api) && nrm(r.sku_api) !== nrm(r.sku) && !['sku', 'semsku'].includes(nrm(r.sku_api));
import { api, useData, toast, emitLocal, fmtDateTime, corTexto } from '../lib.js';
import { Icon, Avatar, Modal, Field, Loading, Empty } from '../ui.jsx';
import { useApp } from '../App.jsx';
import { isNew } from './Skus.jsx';

// ---------------- definições ----------------
export const PILLARS = {
  estrutura: ['Estrutura do anúncio', '#579bfc'],
  publicidade: ['Publicidade e divulgação', '#00c875'],
  comercial: ['Estratégias comerciais', '#fdab3d'],
};
export const CHECKS = [
  ['anuncio', 'No ar', 'Anúncio no ar', 'estrutura'],
  ['titulo', 'Título', 'Título', 'estrutura'],
  ['descricao', 'Descrição', 'Descrição', 'estrutura'],
  ['ficha', 'Ficha téc.', 'Ficha técnica', 'estrutura'],
  ['categoria', 'Categoria', 'Categoria', 'estrutura'],
  ['capa', 'Capa', 'Foto de capa', 'estrutura'],
  ['ambientada', 'Ambient.', 'Foto ambientada', 'estrutura'],
  ['beneficios', 'Benef.', 'Foto de benefícios', 'estrutura'],
  ['objecao', 'Objeções', 'Foto de quebra de objeções', 'estrutura'],
  ['como_usar', 'Como usar', 'Foto de como usar', 'estrutura'],
  ['extra', 'Img. extra', 'Imagem extra explicativa', 'estrutura'],
  ['video', 'Vídeo', 'Vídeo', 'estrutura'],
  ['ads', 'ADS', 'ADS (publicidade paga)', 'publicidade'],
  ['afiliados', 'Afiliados', 'Afiliados', 'publicidade'],
  ['promocao', 'Promoção', 'Promoção', 'comercial'],
  ['cupom', 'Cupom', 'Cupom', 'comercial'],
  ['relampago', 'Relâmpago', 'Oferta relâmpago', 'comercial'],
];
export const CLASS = { alta: ['Alta performance', '#a25ddc'], estrategico: ['Estratégico', '#ff7a45'], geral: ['Geral', '#8a90a6'] };
const LEVELS = [[95, 'Excelente', '#037f4c'], [80, 'Muito bom', '#00c875'], [60, 'Bom', '#9cd326'], [40, 'Precisa melhorar', '#fdab3d'], [0, 'Crítico', '#e2445c']];
export const levelOf = (s) => (s == null ? null : LEVELS.find(([min]) => s >= min));
// grupos de colunas que cada pessoa pode recolher (como o agrupar do Excel)
const GROUPS = {
  vendas: ['Vendas do mês', '#037f4c'],
  ind: ['Pontuação', '#323338'],
  estrutura: ['Anúncio e alta performance', PILLARS.estrutura[1]],
  publicidade: ['Publicidade', PILLARS.publicidade[1]],
  comercial: ['Estratégias comerciais', PILLARS.comercial[1]],
  gestao: ['Gestão', '#676879'],
};
const groupOf = (k) => (['curva', 'fat', 'qty', 'visits', 'conv', 'margem'].includes(k) ? 'vendas' : ['score', 'prio'].includes(k) ? 'ind' : ['resp', 'estr', 'notes', 'upd'].includes(k) ? 'gestao' : CHECKS.find((c) => c[0] === k)?.[3] || null);
const PRIO = { 1: ['Urgente', '#e2445c'], 2: ['Alta', '#ff7a45'], 3: ['Média', '#fdab3d'], 4: ['Baixa', '#579bfc'], 5: ['Manutenção', '#00c875'] };
export const CURVE = { 'A+': ['A+', '#007a45'], 'A-': ['A-', '#00a35c'], 'B+': ['B+', '#e0901d'], 'B-': ['B-', '#fdab3d'], 'C+': ['C+', '#e2445c'], 'C-': ['C-', '#f08a9a'], S: ['Sem curva', '#9aa0b4'] };
// curvas que passam pela aprovação do gestor nos agentes (B- para baixo e sem curva os agentes seguem sozinhos)
export const CURVA_APROVA = new Set(['A+', 'A-', 'B+']);
const ABC_PADRAO = { ap: 50, a: 80, bp: 90, b: 95, cp: 98 };
const brl = (v) => (v == null ? '—' : v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL', maximumFractionDigits: v >= 1000 ? 0 : 2 }));
const intf = (v) => (v == null ? '—' : Math.round(v).toLocaleString('pt-BR'));
// curva ABC: ordena por faturamento; quem passa do limite fica na classe que estava sendo preenchida
export function curveOf(rows, keyFn, abc) {
  const groups = new Map();
  for (const r of rows) { const k = keyFn(r); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(r); }
  const out = new Map();
  for (const list of groups.values()) {
    const sold = list.filter((r) => r.fat > 0).sort((x, y) => y.fat - x.fat);
    const total = sold.reduce((a, r) => a + r.fat, 0);
    let cum = 0;
    const t = { ...ABC_PADRAO, ...abc };
    for (const r of sold) { const before = (cum / total) * 100; out.set(r.id, before < t.ap ? 'A+' : before < t.a ? 'A-' : before < t.bp ? 'B+' : before < t.b ? 'B-' : before < t.cp ? 'C+' : 'C-'); cum += r.fat; }
    for (const r of list) if (!out.has(r.id)) out.set(r.id, 'S');
  }
  return out;
}

export function weightsFor(data, channelId, cls) {
  const cfg = data.config || [];
  const pick = (ch, c) => cfg.find((x) => (x.channel_id || null) === ch && (x.classification || null) === c)?.weights;
  // itens novos do checklist entram com o peso padrão até alguém ajustar
  return { ...data.default_weights, ...(pick(channelId, cls) || pick(channelId, null) || pick(null, cls) || pick(null, null) || {}) };
}
export function scoreOf(ad, w) {
  let max = 0, got = 0, pending = 0;
  const pil = {};
  for (const [k, , , p] of CHECKS) {
    const wk = Number(w[k]) || 0; const st = ad.checks?.[k]?.s;
    if (!wk || st === 'na') continue;
    max += wk; pil[p] = pil[p] || [0, 0]; pil[p][1] += wk;
    if (st === 'ok') { got += wk; pil[p][0] += wk; } else if (st === 'm') { got += wk / 2; pil[p][0] += wk / 2; pending++; } else pending++; // M = existe, mas precisa melhorar: metade dos pontos
  }
  return { score: max ? Math.round((got / max) * 100) : null, pending, pillars: pil };
}
// prioridade (por enquanto só pela pontuação; depois entra a curva de vendas): nada feito = urgente
// prioridade: cruza a curva de vendas com a pontuação (sem vendas importadas, usa só a pontuação)
export const prioOf = (curve0, score) => {
  const curve = curve0 && curve0 !== 'S' ? curve0[0] : curve0;
  if (score == null || score >= 80) return 5;
  if (!curve) return score === 0 ? 1 : score < 40 ? 2 : 3;
  if (curve === 'A') return score < 60 ? 1 : 2;
  if (curve === 'B') return score < 40 ? 2 : 3;
  if (curve === 'C') return score < 40 ? 3 : 4;
  return score === 0 ? 3 : 4;
};
const ago = (iso) => { if (!iso) return '—'; const m = (Date.now() - new Date(iso)) / 6e4; return m < 1 ? 'agora' : m < 60 ? `${Math.round(m)} min` : m < 1440 ? `${Math.round(m / 60)} h` : fmtDateTime(iso); };
const LS = (k, d) => { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch { return d; } };
const saveLS = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* sem armazenamento */ } };

export function usePeople() {
  const { isAdmin, activeUsers } = useApp();
  const dir = useData(isAdmin ? null : '/users/directory');
  return isAdmin ? activeUsers : dir.data || [];
}
const fileToData = (file) => new Promise((ok, fail) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = fail; r.readAsDataURL(file); });

// ---------------- página ----------------
export default function Ads() {
  const { me, isAdmin, businesses, channels } = useApp();
  const people = usePeople();
  const { data, setData, reload } = useData('/ads', [], { live: ['ads', 'changed'] });
  const [month, setMonth] = useState('');
  const [scope, setScope] = useState(() => LS(`ads.scope.${me.id}`, 'client'));
  useEffect(() => saveLS(`ads.scope.${me.id}`, scope), [scope, me.id]);
  const sales = useData(`/sales/summary${month ? `?month=${month}` : ''}`, [month], { live: ['ads', 'changed'] });
  const fichas = useData('/product-sheets', [], { live: ['gc', 'ads'] });
  const [ficha, setFicha] = useState(null);
  const biz = 'all'; // o cliente vem do seletor do topo
  const [f, setF] = useState({ channel: '', account: '', resp: '', cls: '', level: '', prio: '', q: '', pending: false, missing: '', curva: '' });
  const [sort, setSort] = useState({ k: 'prio', dir: 1 });
  const [page, setPage] = useState(0);
  const [reord, setReord] = useState(0); // trava a ordem da lista enquanto a pessoa edita
  const order = useRef({ key: '', ids: null });
  const [sel, setSel] = useState(() => new Set());
  const [hidden, setHidden] = useState(() => LS('ads.hidden', []));
  const [modal, setModal] = useState(null);
  const [aba, setAba] = useState('lista');
  const [foraAr, setForaAr] = useState(false);
  // a tela sempre abre com os grupos (a partir de Vendas do mês) recolhidos: visão fechada primeiro
  const [folded, setFolded] = useState(() => Object.keys(GROUPS));
  const fold = (g) => setFolded(folded.includes(g) ? folded.filter((x) => x !== g) : [...folded, g]);
  useEffect(() => saveLS('ads.biz', biz), [biz]);
  useEffect(() => saveLS('ads.hidden', hidden), [hidden]);
  useEffect(() => { setPage(0); }, [biz, f, sort]);

  const ctx = useMemo(() => {
    if (!data) return null;
    const bizName = (id) => businesses.find((b) => b.id === id)?.name || '—';
    const ch = (id) => channels.find((c) => c.id === id) || { name: '—', color: 'var(--tx-c4c4c4)' };
    const acc = new Map((data.accounts || []).map((a) => [a.id, a]));
    const owner = (b, c) => data.owners.find((o) => o.business_id === b && o.channel_id === c)?.user_id || null;
    const adOwner = (b, c) => data.owners.find((o) => o.business_id === b && o.channel_id === c)?.ad_user_id || null;
    const pname = (id) => people.find((p) => p.id === id)?.name || '';
    const drive = new Map((data.skus || []).map((s) => [`${s.business_id}:${(s.sku || '').toLowerCase()}`, s]));
    const sd = sales.data || { ads: {}, ref: {}, settings: { a: 80, b: 95 } };
    const rows = data.ads.map((a) => {
      const w = weightsFor(data, a.channel_id, a.classification);
      const sc = scoreOf(a, w);
      const v = sd.ads[a.id];
      const hasSales = !!sd.ref[a.business_id];
      return { ...a, w, ...sc, hasSales, fat: v?.fat || 0, qty: v?.qty || 0, visits: v?.visits || 0, margem: v?.margem ?? null, conv: v?.visits ? (v.qty / v.visits) * 100 : null,
        owner: owner(a.business_id, a.channel_id), adOwner: adOwner(a.business_id, a.channel_id), sku_info: drive.get(`${a.business_id}:${(a.sku || '').toLowerCase()}`) };
    });
    const key = scope === 'acc' ? (r) => `a${r.account_id}` : scope === 'mkt' ? (r) => `${r.business_id}:${r.channel_id}` : (r) => `b${r.business_id}`;
    const cv = curveOf(rows.filter((r) => r.hasSales), key, sd.settings || { a: 80, b: 95 });
    for (const r of rows) { r.curva = r.hasSales ? cv.get(r.id) : null; r.prio = prioOf(r.curva, r.score); }
    // ficha do produto: uma por SKU de cada cliente
    const fk = (b, sku) => `${b}|${String(sku || '').trim().toLowerCase()}`;
    const fPronta = new Map((fichas.data?.fichas || []).map((x) => [`${x.business_id}|${x.sku_norm}`, x]));
    const fAberta = new Map((fichas.data?.abertos || []).map((x) => [`${x.business_id}|${x.sku_norm}`, x.stage]));
    const fichaDe = (r) => ({ pronta: fPronta.get(fk(r.business_id, r.sku)), aberta: fAberta.get(fk(r.business_id, r.sku)) });
    return { rows, bizName, ch, acc, owner, pname, sd, fichaDe, abrirFicha: (r) => setFicha(r) };
  }, [data, businesses, channels, people, sales.data, scope, fichas.data]);

  if (!data || !ctx) return <Loading />;
  if (!data.ready) return <Empty>A base de anúncios ainda está sendo preparada. Atualize a página em alguns instantes.</Empty>;

  // a lista mostra só o que está na plataforma (ativo, pausado, inativo, em revisão; sem leitura de status = tem código de anúncio).
  // Excluídos, não encontrados e linhas sem código ficam em "Mostrar fora do ar" (nada é apagado)
  const todosBiz = ctx.rows.filter((r) => biz === 'all' || r.business_id === Number(biz));
  const foraN = todosBiz.filter((r) => !adVivo(r) && (!f.channel || r.channel_id === Number(f.channel)) && (!f.account || r.account_id === Number(f.account))).length;
  const inBiz = todosBiz.filter((r) => adVivo(r) !== foraAr);
  const qn = f.q.trim().toLowerCase();
  const filtered = inBiz.filter((r) =>
    (!f.channel || r.channel_id === Number(f.channel))
    && (!f.account || r.account_id === Number(f.account))
    && (!f.resp || (f.resp === 'me' ? (r.responsible_id || r.adOwner) === me.id || r.owner === me.id : f.resp === 'none' ? !(r.responsible_id || r.adOwner) : (r.responsible_id || r.adOwner) === Number(f.resp) || r.owner === Number(f.resp)))
    && (!f.cls || r.classification === f.cls)
    && (!f.level || levelOf(r.score)?.[1] === f.level)
    && (!f.prio || r.prio === Number(f.prio))
    && (!f.curva || r.curva === f.curva || (f.curva === 'Apend' && String(r.curva || '').startsWith('A') && r.pending > 0) || (f.curva === 'aprova' && CURVA_APROVA.has(r.curva)) || (f.curva === 'auto' && r.curva && !CURVA_APROVA.has(r.curva)))
    && (!f.pending || r.pending > 0)
    && (!f.missing || (f.missing === 'noid' ? !r.ad_code : !r.checks?.[f.missing] || r.checks[f.missing].s === 'm'))
    && (!qn || [r.sku, r.ad_code, r.title, r.link, r.notes].some((v) => (v || '').toLowerCase().includes(qn))));
  const val = {
    prio: (r) => r.prio * 1e12 - (r.fat || 0) * 100 + (r.score ?? 101),
    curva: (r) => ({ 'A+': 0, 'A-': 1, 'B+': 2, 'B-': 3, 'C+': 4, 'C-': 5, S: 6 }[r.curva] ?? 7) * 1e12 - (r.fat || 0), fat: (r) => r.fat, qty: (r) => r.qty, visits: (r) => r.visits, conv: (r) => r.conv ?? -1, margem: (r) => r.margem ?? -1e12, score: (r) => r.score ?? -1, cliente: (r) => ctx.bizName(r.business_id), mkt: (r) => ctx.ch(r.channel_id).name,
    conta: (r) => ctx.acc.get(r.account_id)?.name || '', sku: (r) => (r.sku || '').toLowerCase(), ad: (r) => r.ad_code || '', cls: (r) => ({ alta: 0, estrategico: 1, geral: 2 }[r.classification]),
    resp: (r) => ctx.pname(r.responsible_id), upd: (r) => r.updated_at, notes: (r) => r.notes || '',
    ...Object.fromEntries(CHECKS.map(([k]) => [k, (r) => ({ ok: 0, m: 0.5, na: 2 }[r.checks?.[k]?.s] ?? 1)])),
  };
  const fresh = [...filtered].sort((a, b) => { const x = val[sort.k]?.(a), y = val[sort.k]?.(b); return (x > y ? 1 : x < y ? -1 : a.id - b.id) * sort.dir; });
  // A ordem só muda quando a pessoa troca cliente, filtro, ordenação ou clica em "Reordenar".
  // Editar um anúncio (colar o ID/link, marcar o checklist) não tira ele do lugar.
  const oKey = JSON.stringify([biz, f, sort, scope, month, reord]);
  if (order.current.key !== oKey || !order.current.ids) order.current = { key: oKey, ids: fresh.map((r) => r.id) };
  const byId = new Map(inBiz.map((r) => [r.id, r]));
  const kept = new Set(order.current.ids);
  const sorted = [...order.current.ids.map((id) => byId.get(id)).filter(Boolean), ...fresh.filter((r) => !kept.has(r.id))];
  const stale = sorted.length !== fresh.length || sorted.some((r, i) => r.id !== fresh[i].id);
  const PER = 100;
  const pages = Math.max(1, Math.ceil(sorted.length / PER));
  const shown = sorted.slice(page * PER, page * PER + PER);

  // ---- alterações ----
  const localChange = (ids, fn) => setData((d) => ({ ...d, ads: d.ads.map((a) => (ids.includes(a.id) ? fn(a) : a)) }));
  const patch = async (ad, body) => {
    localChange([ad.id], (a) => {
      const n = { ...a, ...body, updated_at: new Date().toISOString() };
      if (body.check) { const c = { ...a.checks }; if (body.check.state) c[body.check.key] = { s: body.check.state, by: me.id, name: me.name, at: new Date().toISOString() }; else delete c[body.check.key]; n.checks = c; delete n.check; }
      if ('ad' in body) { delete n.ad; }
      return n;
    });
    try { const row = await api(`/ads/${ad.id}`, { method: 'PATCH', body }); localChange([ad.id], () => row); }
    catch (e) { toast(e.message, 'error'); reload(); }
  };
  const bulk = async (change, label) => {
    const ids = [...sel];
    try { const r = await api('/ads/bulk', { method: 'POST', body: { ids, change } }); toast(`${r.updated} anúncio(s) ${label}`, 'success'); emitLocal(); }
    catch (e) { toast(e.message, 'error'); }
  };
  const toggleSel = (id) => { const s = new Set(sel); s.has(id) ? s.delete(id) : s.add(id); setSel(s); };
  const allShownSel = shown.length > 0 && shown.every((r) => sel.has(r.id));
  const setFilter = (k, v) => setF({ ...f, [k]: v });

  // ---- indicadores (respeitam os filtros) ----
  const ind = {
    total: filtered.length,
    noar: filtered.filter((r) => r.checks?.anuncio?.s === 'ok').length,
    alta: filtered.filter((r) => r.classification === 'alta').length,
    estr: filtered.filter((r) => r.classification === 'estrategico').length,
    geral: filtered.filter((r) => r.classification === 'geral').length,
    media: (() => { const s = filtered.filter((r) => r.score != null); return s.length ? Math.round(s.reduce((a, r) => a + r.score, 0) / s.length) : null; })(),
    criticos: filtered.filter((r) => r.score != null && r.score < 40).length,
    completos: filtered.filter((r) => r.pending === 0 && r.ad_code).length,
    pend: filtered.reduce((a, r) => a + r.pending, 0),
    urgentes: filtered.filter((r) => r.prio <= 2).length,
  };
  const pct = (n) => (ind.total ? Math.round((n / ind.total) * 100) : 0);
  const refs = Object.entries(ctx.sd.ref || {}).filter(([b]) => biz === 'all' || Number(b) === Number(biz)).map(([, v]) => v.ref).sort();
  const refTxt = refs.length ? `até ${refs[0].slice(8, 10)}/${refs[0].slice(5, 7)}${refs.length > 1 && refs[refs.length - 1] !== refs[0] ? ` (alguns até ${refs[refs.length - 1].slice(8, 10)}/${refs[refs.length - 1].slice(5, 7)})` : ''}` : 'sem vendas importadas';

  // marketplaces/contas existentes no recorte
  const chansHere = [...new Set(inBiz.map((r) => r.channel_id))].map((id) => ctx.ch(id) && { ...ctx.ch(id), id, n: inBiz.filter((r) => r.channel_id === id).length }).sort((a, b) => b.n - a.n);
  const accHere = (data.accounts || []).filter((a) => (biz === 'all' || a.business_id === Number(biz)) && (!f.channel || a.channel_id === Number(f.channel)));
  const bizCounts = (id) => ctx.rows.filter((r) => r.business_id === id).length;

  // ---- colunas ----
  const showClient = biz === 'all';
  const COLS = [
    ['cliente', 'Cliente', 120, true], ['mkt', 'Marketplace', 104, true], ['conta', 'Conta', 104, true], ['sku', 'SKU', 120, true], ['ad', 'Anúncio', 150, true],
    ['fichaprod', 'Ficha do produto', 112],
    ['curva', 'Curva', 60], ['fat', 'Faturamento', 104], ['qty', 'Unid.', 60], ['visits', 'Visitas', 70], ['conv', 'Conv.', 62], ['margem', 'Margem', 96],
    ['score', 'Pontuação', 92], ['prio', 'Prioridade', 92],
    ...CHECKS.map(([k, l, , p]) => [k, l, 62, false, p]),
    ['resp', 'Responsável', 130], ['estr', 'Estratégico', 110], ['notes', 'Observações', 220], ['upd', 'Última atualização', 120],
  ].filter(([k]) => (k !== 'cliente' || showClient) && !hidden.includes(k));
  // grupos recolhidos viram uma coluna estreita com o resumo
  const VIEW = [];
  for (const c of COLS) {
    const g = groupOf(c[0]);
    if (g && folded.includes(g)) { if (!VIEW.some((v) => v[0] === `grp:${g}`)) VIEW.push([`grp:${g}`, GROUPS[g][0], 54, false, null, g]); }
    else VIEW.push([c[0], c[1], c[2], !!c[3], c[4], g]);
  }
  const bands = [];
  for (const v of VIEW) {
    if (v[3]) continue;
    const g = v[5]; const last = bands[bands.length - 1];
    if (last && last.g === g) last.span++; else bands.push({ g, span: 1 });
  }
  let left = 34;
  const stick = {};
  for (const [k, , w, s] of COLS) if (s) { stick[k] = left; left += w; }
  const lastSticky = Object.keys(stick).pop();
  const th = (k, label, w, p) => (
    <th key={k} style={{ width: w, minWidth: w, left: stick[k], '--pc': p ? PILLARS[p][1] : undefined }}
      className={(k in stick ? 'stk' : '') + (k === lastSticky ? ' stk-last' : '') + (p ? ' chk-h' : '') + (sort.k === k ? ' sorted' : '')}
      onClick={() => setSort({ k, dir: sort.k === k ? -sort.dir : 1 })} title={p ? CHECKS.find((c) => c[0] === k)[2] + ' — clique para ordenar' : 'Clique para ordenar'}>
      {label}{sort.k === k ? (sort.dir > 0 ? ' ▲' : ' ▼') : ''}
    </th>
  );

  if (aba === 'falta') return (
    <div className="ads-page">
      <div className="ads-head"><h1>Anúncios</h1><div className="mini-seg" style={{ marginLeft: 12 }}><button className={aba === 'lista' ? 'on' : ''} onClick={() => setAba('lista')}>Anúncios</button><button className={aba === 'falta' ? 'on' : ''} onClick={() => setAba('falta')}>Falta subir</button></div><span className="grow" /></div>
      <FaltaSubir />
    </div>
  );
  return (
    <div className="ads-page">
      <div className="ads-head">
        <h1>Anúncios</h1><div className="mini-seg" style={{ marginLeft: 12 }}><button className={aba === 'lista' ? 'on' : ''} onClick={() => setAba('lista')}>Anúncios</button><button className={aba === 'falta' ? 'on' : ''} onClick={() => setAba('falta')}>Falta subir</button></div><span className="grow" />
        <div className="ads-actions">
          <button className="btn primary" onClick={() => setModal({ t: 'new' })}><Icon name="plus" size={15} /> Anúncio</button>
          <MoreMenu isAdmin={isAdmin} onPick={(t) => setModal({ t })} />
        </div>
      </div>

      <div className="ads-kpis">
        <Kp l="Anúncios" v={ind.total} />
        {ctx.sd.month && <Kp l={`Faturamento ${ctx.sd.month.slice(5)}/${ctx.sd.month.slice(0, 4)}`} v={brl(filtered.reduce((a, r) => a + r.fat, 0))} c="#037f4c" s={refTxt} />}
        {ctx.sd.month && <Kp l="Curva A com pendência" v={filtered.filter((r) => String(r.curva || '').startsWith('A') && r.pending > 0).length} s={`de ${filtered.filter((r) => String(r.curva || '').startsWith('A')).length} curva A`} c="#00a35c" onClick={() => setFilter('curva', f.curva === 'Apend' ? '' : 'Apend')} on={f.curva === 'Apend'} />}
        <Kp l="No ar" v={ind.noar} s={`${pct(ind.noar)}%`} />
        <Kp l="Pontuação média" v={ind.media ?? '—'} c={levelOf(ind.media)?.[2]} s={levelOf(ind.media)?.[1]} />
        <Kp l="Críticos" v={ind.criticos} c="#e2445c" onClick={() => setFilter('level', f.level === 'Crítico' ? '' : 'Crítico')} on={f.level === 'Crítico'} />
        <Kp l="Completos" v={`${pct(ind.completos)}%`} s={`${ind.completos} anúncio(s)`} />
        <Kp l="Pendências" v={ind.pend} c="#fdab3d" onClick={() => setFilter('pending', !f.pending)} on={f.pending} />
        <Kp l="Urgentes (nada feito)" v={filtered.filter((r) => r.prio === 1).length} c="#e2445c" onClick={() => setFilter('prio', f.prio === '1' ? '' : '1')} on={f.prio === '1'} />
      </div>

      {chansHere.length > 0 && (
        <div className="mkt-chips">
          <button className={!f.channel ? 'on' : ''} onClick={() => setF({ ...f, channel: '', account: '' })}>Consolidado</button>
          {chansHere.map((c) => <button key={c.id} className={String(f.channel) === String(c.id) ? 'on' : ''} onClick={() => setF({ ...f, channel: String(c.id), account: '' })}><span className="chan" style={{ background: c.color }}>{c.name}</span> {c.n}</button>)}
          {f.channel && accHere.length > 1 && (
            <select className="sm" value={f.account} onChange={(e) => setFilter('account', e.target.value)}>
              <option value="">Todas as contas</option>{accHere.map((a) => <option key={a.id} value={a.id}>{a.name}{showClient ? ` — ${ctx.bizName(a.business_id)}` : ''}</option>)}
            </select>
          )}
        </div>
      )}

      {ctx.sd.month && (
        <div className="sales-bar">
          <span>Vendas de</span>
          <select className="sm" value={ctx.sd.month} onChange={(e) => setMonth(e.target.value)}>{ctx.sd.months.map((m) => <option key={m} value={m}>{m.slice(5)}/{m.slice(0, 4)}</option>)}</select>
          <span className="muted">{refTxt}</span>
          <span className="sep" />
          <span>Curva ABC calculada por</span>
          <div className="mini-seg">{[['client', 'Cliente'], ['mkt', 'Marketplace'], ['acc', 'Conta']].map(([k, l]) => <button key={k} className={scope === k ? 'on' : ''} onClick={() => setScope(k)}>{l}</button>)}</div>
          <span className="muted small">A até {ctx.sd.settings?.a ?? 80}% do faturamento · B até {ctx.sd.settings?.b ?? 95}% · C o resto</span>
        </div>
      )}
      {foraAr && (
        <div className="gc-rules small" style={{ marginBottom: 8 }}>
          <b>Fora do ar</b>: não contam na lista nem nos indicadores e continuam guardados com histórico e marcações. Se voltar a ficar ativo na plataforma, volta sozinho para a lista. Linhas sem código também aparecem em <b>Falta subir</b>.{' '}
          {Object.entries(filtered.reduce((a, r) => { const k = FORA(r).startsWith('Anotação') ? 'Com anotação no lugar do código' : FORA(r); a[k] = (a[k] || 0) + 1; return a; }, {})).map(([k, n]) => `${k}: ${n}`).join(' · ')}
        </div>
      )}
      <div className="ads-filters">
        <input className="search" placeholder="Buscar SKU, anúncio, produto ou observação…" value={f.q} onChange={(e) => setFilter('q', e.target.value)} />
        <select value={f.resp} onChange={(e) => setFilter('resp', e.target.value)}>
          <option value="">Todos os responsáveis</option><option value="me">Meus anúncios</option><option value="none">Sem responsável</option>
          {people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
        {ctx.sd.month && <select value={f.curva} onChange={(e) => setFilter('curva', e.target.value)}>
          <option value="">Todas as curvas</option>{Object.entries(CURVE).map(([k, [l]]) => <option key={k} value={k}>Curva {l}</option>)}<option value="Apend">Curva A com pendência</option><option value="aprova">Vão para sua aprovação (A+, A-, B+)</option><option value="auto">Agentes seguem sozinhos (B- para baixo)</option>
        </select>}
        <select value={f.level} onChange={(e) => setFilter('level', e.target.value)}>
          <option value="">Todas as pontuações</option>{[...LEVELS].reverse().map(([min, l]) => <option key={l} value={l}>{l} ({min}+)</option>)}
        </select>
        <select value={f.prio} onChange={(e) => setFilter('prio', e.target.value)}>
          <option value="">Todas as prioridades</option>{Object.entries(PRIO).map(([k, [l]]) => <option key={k} value={k}>{l}</option>)}
        </select>
        <select value={f.missing} onChange={(e) => setFilter('missing', e.target.value)}>
          <option value="">Pendência: qualquer</option><option value="noid">Sem ID do anúncio</option>
          {CHECKS.map(([k, , l]) => <option key={k} value={k}>Falta: {l}</option>)}
        </select>
        <label className="check"><input type="checkbox" checked={f.pending} onChange={(e) => setFilter('pending', e.target.checked)} /> Só com pendências</label>
        {Object.values(f).some(Boolean) && <button className="link small" onClick={() => setF({ channel: '', account: '', resp: '', cls: '', level: '', prio: '', q: '', pending: false, missing: '', curva: '' })}>Limpar filtros</button>}
        <span className="grow" />
        <ColumnsMenu hidden={hidden} setHidden={setHidden} />
        {(foraN > 0 || foraAr) && <button className={'btn sm' + (foraAr ? ' primary' : '')} onClick={() => { setForaAr(!foraAr); setPage(0); }}>{foraAr ? 'Voltar para os anúncios no ar' : `Mostrar fora do ar (${foraN})`}</button>}
      </div>

      {sel.size > 0 && <BulkBar n={sel.size} people={people} isAdmin={isAdmin} total={sorted.length} onAll={() => setSel(new Set(sorted.map((r) => r.id)))} onClear={() => setSel(new Set())} bulk={bulk} onAvaliar={async () => {
        if (!confirm(`Pedir ao agente Avaliar anúncios para avaliar ${sel.size} anúncio(s)?`)) return;
        try { const r = await api('/eval-requests', { method: 'POST', body: { ad_ids: [...sel] } }); toast(r.pedidos.length > 1 ? `${r.total} anúncio(s) em ${r.pedidos.length} pedidos, um por cliente (${r.pedidos.map((p) => p.cliente).join(', ')})` : `${r.total} anúncio(s) na fila do agente — acompanhe em Agentes → Avaliar anúncios`, 'success'); emitLocal(); } catch (e) { toast(e.message, 'error'); }
      }} onFicha={async () => {
        try { const r = await api('/product-sheets/request', { method: 'POST', body: { ad_ids: [...sel] } }); toast(`${r.criados} ficha(s) pedida(s) ao agente Ficha técnica do produto${r.ja_abertos ? ` · ${r.ja_abertos} já estavam em produção` : ''}${r.sem_sku ? ` · ${r.sem_sku} anúncio(s) sem SKU` : ''}. Um pedido por SKU.`, 'success'); emitLocal(); } catch (e) { toast(e.message, 'error'); }
      }} />}
      {ficha && <FichaModal r={ficha} onClose={() => setFicha(null)} />}

      {!sorted.length ? <Empty>Nenhum anúncio {inBiz.length ? 'com esses filtros' : 'cadastrado ainda — use "+ Anúncio" ou "Importar anúncios"'}.</Empty> : (
        <div className="sheet-wrap">
          <table className="sheet" style={{ width: 34 + VIEW.reduce((x, v) => x + v[2], 0) }}>
            <colgroup><col style={{ width: 34 }} />{VIEW.map((v) => <col key={v[0]} style={{ width: v[2] }} />)}</colgroup>
            <thead><tr className="band-row">
              <th className="stk sel-c band-blank" style={{ left: 0 }} />
              {VIEW.filter((v) => v[3]).map(([k]) => <th key={k} className={'stk band-blank' + (k === lastSticky ? ' stk-last' : '')} style={{ left: stick[k] }} />)}
              {bands.map((b, i) => (
                <th key={i} colSpan={b.span} className={'band' + (b.g && folded.includes(b.g) ? ' folded' : '')} style={{ '--gc': b.g ? GROUPS[b.g][1] : '#c4c4c4' }}>
                  {b.g && <span className="band-in">
                    <button className="fold-btn" title={folded.includes(b.g) ? `Mostrar ${GROUPS[b.g][0]}` : `Recolher ${GROUPS[b.g][0]}`} onClick={() => fold(b.g)}>{folded.includes(b.g) ? '+' : '−'}</button>
                    {!folded.includes(b.g) && <span className="band-label">{GROUPS[b.g][0]}</span>}
                  </span>}
                </th>
              ))}
            </tr><tr>
              <th className="stk sel-c" style={{ left: 0, width: 34, minWidth: 34 }}><input type="checkbox" checked={allShownSel} onChange={() => { const s = new Set(sel); shown.forEach((r) => (allShownSel ? s.delete(r.id) : s.add(r.id))); setSel(s); }} /></th>
              {VIEW.map(([k, l, w, , p, g]) => (k.startsWith('grp:') ? <th key={k} className="grp-h" style={{ width: w, minWidth: w, '--gc': GROUPS[g][1] }} title={`${l} (recolhido) — clique para mostrar`} onClick={() => fold(g)}>+</th>
                : k === 'estr' ? <th key={k} style={{ width: w, minWidth: w }} title="Responsável pela parte estratégica deste cliente neste marketplace">{l}</th> : th(k, l, w, p)))}
            </tr></thead>
            <tbody>
              {shown.map((r) => <Row key={r.id} r={r} cols={VIEW} stick={stick} lastSticky={lastSticky} ctx={ctx} people={people} me={me} sel={sel.has(r.id)} onSel={() => toggleSel(r.id)} patch={patch} accounts={data.accounts} />)}
            </tbody>
          </table>
        </div>
      )}
      {stale && (
        <div className="reord-bar">
          <span className="muted small">A lista ficou parada no lugar enquanto você edita — alguns anúncios mudaram de prioridade.</span>
          <button className="btn sm" onClick={() => setReord(reord + 1)}>Reordenar agora</button>
        </div>
      )}
      {pages > 1 && (
        <div className="pager">
          <button className="btn sm" disabled={!page} onClick={() => setPage(page - 1)}><Icon name="left" size={14} /></button>
          <span>{page * PER + 1}–{Math.min(sorted.length, page * PER + PER)} de {sorted.length}</span>
          <button className="btn sm" disabled={page >= pages - 1} onClick={() => setPage(page + 1)}><Icon name="right" size={14} /></button>
        </div>
      )}
      <p className="muted small legend">Clique no quadradinho do checklist para alternar: <span className="ck ok">✓</span> feito → <span className="ck m">M</span> tem, mas precisa melhorar (metade dos pontos) → <span className="ck na">N/A</span> não se aplica (não conta na pontuação) → <span className="ck">&nbsp;</span> pendente. Passe o mouse para ver quem marcou.</p>

      {modal?.t === 'new' && <NewAd onClose={() => setModal(null)} biz={biz} accounts={data.accounts} people={people} />}
      {modal?.t === 'sales' && <ImportSales onClose={() => setModal(null)} biz={biz} />}
      {modal?.t === 'import' && <ImportAds onClose={() => setModal(null)} biz={biz} accounts={data.accounts} />}
      {modal?.t === 'accounts' && <Accounts onClose={() => setModal(null)} biz={biz} data={data} people={people} />}
      {modal?.t === 'weights' && <Weights onClose={() => setModal(null)} data={data} />}
      {modal?.t === 'imports' && <ImportsLog onClose={() => setModal(null)} />}
    </div>
  );
}

const Kp = ({ l, v, s, c, onClick, on }) => (
  <div className={'kp' + (onClick ? ' click' : '') + (on ? ' on' : '')} onClick={onClick} style={{ '--kc': corTexto(c) }}>
    <small>{l}</small><b>{v}</b>{s && <span>{s}</span>}
  </div>
);

function MoreMenu({ isAdmin, onPick }) {
  const [open, setOpen] = useState(false);
  return (
    <span className="menu-wrap">
      <button className="btn" onClick={() => setOpen(!open)}><Icon name="menu" size={15} /> Mais</button>
      {open && (
        <div className="pop-menu" onMouseLeave={() => setOpen(false)}>
          <button onClick={() => { onPick('accounts'); setOpen(false); }}>Canais e responsáveis dos clientes</button>
          <button onClick={() => { onPick('weights'); setOpen(false); }}>Pesos da pontuação</button>
          <button onClick={() => { onPick('imports'); setOpen(false); }}>Histórico de importações</button>
          <a href="/produtos">Produtos que faltam em algum canal</a>
          {isAdmin && <a href="/api/admin/backup" onClick={() => setOpen(false)}>Baixar cópia completa dos dados</a>}
        </div>
      )}
    </span>
  );
}

function ColumnsMenu({ hidden, setHidden }) {
  const [open, setOpen] = useState(false);
  const opts = [['cliente', 'Cliente'], ['conta', 'Conta'], ['fichaprod', 'Ficha do produto'], ['curva', 'Curva'], ['fat', 'Faturamento'], ['qty', 'Unidades'], ['visits', 'Visitas'], ['conv', 'Conversão'], ['margem', 'Margem'], ['score', 'Pontuação'], ['prio', 'Prioridade'], ...CHECKS.map(([k, , l]) => [k, l]), ['resp', 'Responsável'], ['estr', 'Estratégico'], ['notes', 'Observações'], ['upd', 'Última atualização']];
  return (
    <span className="menu-wrap">
      <button className="btn sm" onClick={() => setOpen(!open)}><Icon name="list" size={14} /> Colunas{hidden.length ? ` (${hidden.length} ocultas)` : ''}</button>
      {open && (
        <div className="pop-menu right cols" onMouseLeave={() => setOpen(false)}>
          {opts.map(([k, l]) => <label key={k} className="check"><input type="checkbox" checked={!hidden.includes(k)} onChange={() => setHidden(hidden.includes(k) ? hidden.filter((x) => x !== k) : [...hidden, k])} /> {l}</label>)}
          {hidden.length > 0 && <button className="link small" onClick={() => setHidden([])}>Mostrar todas</button>}
        </div>
      )}
    </span>
  );
}

// ---------------- linha ----------------
const Row = React.memo(function Row({ r, cols, stick, lastSticky, ctx, people, me, sel, onSel, patch, accounts }) {
  const lv = levelOf(r.score);
  const ch = ctx.ch(r.channel_id);
  const cell = (k, w, content, cls = '') => (
    <td key={k} style={{ left: stick[k], width: w, minWidth: w }} className={(k in stick ? 'stk ' : '') + (k === lastSticky ? 'stk-last ' : '') + cls}>{content}</td>
  );
  const accs = accounts.filter((a) => a.business_id === r.business_id && a.channel_id === r.channel_id && (a.active || a.id === r.account_id));
  return (
    <tr className={(sel ? 'sel ' : '') + (r.pending ? 'has-pend' : 'done')} style={{ '--lv': lv?.[2] || '#c4c4c4' }}>
      <td className="stk sel-c" style={{ left: 0 }}><input type="checkbox" checked={sel} onChange={onSel} /></td>
      {cols.map(([k, , w, , , g]) => {
        if (k.startsWith('grp:')) {
          if (g === 'vendas') return cell(k, w, r.curva ? <span className="curve" style={{ '--cc': CURVE[r.curva][1] }}>{r.curva === 'S' ? '—' : r.curva}</span> : '—', 'grp-c');
          if (g === 'ind') return cell(k, w, r.score == null ? '—' : <b style={{ color: lv[2] }}>{r.score}</b>, 'grp-c');
          if (g === 'gestao') return cell(k, w, <span className="small ellip">{(ctx.pname(r.responsible_id || r.adOwner) || '—').split(' ')[0]}</span>, 'grp-c');
          const keys = CHECKS.filter((c) => c[3] === g).map((c) => c[0]).filter((x) => (Number(r.w[x]) || 0) && r.checks?.[x]?.s !== 'na');
          const done = keys.filter((x) => r.checks?.[x]?.s === 'ok').length;
          return cell(k, w, <span className={'grp-sum' + (done === keys.length ? ' full' : '')} title={`${GROUPS[g][0]}: ${done} de ${keys.length} feitos`}>{done}/{keys.length}</span>, 'grp-c');
        }
        switch (k) {
          case 'cliente': return cell(k, w, <span className="ellip" title={ctx.bizName(r.business_id)}>{ctx.bizName(r.business_id)}</span>);
          case 'mkt': return cell(k, w, <span className="chan" style={{ background: ch.color }}>{ch.name}</span>);
          case 'conta': return cell(k, w, accs.length > 1
            ? <select className="cell-sel" value={r.account_id} onChange={(e) => patch(r, { account_id: Number(e.target.value) })}>{accs.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select>
            : <span className="ellip muted">{ctx.acc.get(r.account_id)?.name}</span>);
          case 'sku': return cell(k, w, <span className="sku-cell"><TextCell value={r.sku} onSave={(v) => patch(r, { sku: v })} mono placeholder="SKU" />
            {isNew(r.sku_info?.created_at) && <span className="novo-tag" title="SKU adicionado nos últimos 7 dias">NOVO</span>}
            {r.sku_info?.drive_link && <a className="drive-ic" href={r.sku_info.drive_link} target="_blank" rel="noreferrer" title="Pasta do Drive (fotos e vídeos)">📁</a>}
            {skuDiferente(r) && <button className="link small warn" title={`A plataforma informa o SKU "${r.sku_api}". O SKU daqui não foi trocado sozinho porque a ficha do produto e os agentes usam o SKU.${r.sku_manual ? ' (SKU corrigido à mão)' : ''} Clique para usar o da plataforma.`}
              onClick={() => { if (confirm(`Trocar o SKU "${r.sku || ''}" pelo da plataforma "${r.sku_api}"? A ficha do produto passa a ser a do SKU novo.`)) patch(r, { sku: r.sku_api }); }}>⚠ plataforma: {r.sku_api}</button>}</span>);
          case 'ad': return cell(k, w, <AdCell r={r} patch={patch} />, !r.ad_code ? 'miss' : '');
          case 'fichaprod': { const fi = ctx.fichaDe(r); return cell(k, w, !r.sku ? <span className="muted small">sem SKU</span>
            : <button className={'ficha-btn ' + (fi.pronta ? 'ok' : fi.aberta ? 'and' : '')} onClick={() => ctx.abrirFicha(r)} title="Ficha do produto (a mesma para todos os anúncios deste SKU)">
              {fi.pronta ? `✓ Ficha v${fi.pronta.versao}` : fi.aberta === 'aguardando_aprovacao' ? 'Aguardando você' : fi.aberta ? 'Em produção' : 'Sem ficha'}</button>); }
          case 'cls': return cell(k, w, <select className="cls-sel" style={{ '--cc': CLASS[r.classification][1] }} value={r.classification} onChange={(e) => patch(r, { classification: e.target.value })}>
            {Object.entries(CLASS).map(([v, [l]]) => <option key={v} value={v}>{l}</option>)}</select>);
          case 'score': return cell(k, w, r.score == null ? <span className="muted">—</span>
            : <span className="score" style={{ '--sc': lv[2] }} title={`${lv[1]}\n` + Object.entries(r.pillars).map(([p, [g, m]]) => `${PILLARS[p][0]}: ${g}/${m}`).join('\n') + `\n${r.pending} pendência(s)`}><b>{r.score}</b><i style={{ width: `${r.score}%` }} /></span>);
          case 'curva': return cell(k, w, r.curva ? <span className="curve" style={{ '--cc': CURVE[r.curva][1] }} title={r.curva === 'S' ? 'Sem curva (sem venda no mês)' : `Curva ${r.curva}${CURVA_APROVA.has(r.curva) ? ' — vai para sua aprovação nos agentes' : ' — os agentes seguem sem sua aprovação'}`}>{r.curva === 'S' ? '—' : r.curva}</span> : <span className="muted small">—</span>, 'num');
          case 'fat': return cell(k, w, r.hasSales ? <b className={r.fat ? '' : 'muted'}>{brl(r.fat)}</b> : <span className="muted">—</span>, 'num');
          case 'qty': return cell(k, w, r.hasSales ? intf(r.qty) : '—', 'num');
          case 'visits': return cell(k, w, r.hasSales ? intf(r.visits) : '—', 'num');
          case 'conv': return cell(k, w, r.conv == null ? <span className="muted">—</span> : `${r.conv.toFixed(1).replace('.', ',')}%`, 'num');
          case 'margem': return cell(k, w, r.margem == null ? <span className="muted">—</span> : <span style={{ color: r.margem < 0 ? '#d83a52' : '#037f4c' }} title={r.fat ? `${((r.margem / r.fat) * 100).toFixed(1).replace('.', ',')}% do faturamento` : ''}>{brl(r.margem)}</span>, 'num');
          case 'prio': return cell(k, w, <span className="prio" style={{ '--pc': PRIO[r.prio][1] }}>{PRIO[r.prio][0]}</span>);
          case 'resp': return cell(k, w, <select className={'cell-sel' + (r.responsible_id === me.id ? ' mine' : '')} value={r.responsible_id || ''} onChange={(e) => patch(r, { responsible_id: e.target.value ? Number(e.target.value) : null })}>
            <option value="">{r.adOwner ? `— ${(ctx.pname(r.adOwner) || '').split(' ')[0]} (do canal) —` : '— ninguém —'}</option>{people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>, !r.responsible_id && !r.adOwner ? 'miss' : '');
          case 'estr': return cell(k, w, r.owner ? <span className={'ellip small' + (r.owner === me.id ? ' mine' : '')}>{r.owner === me.id ? 'Você' : (ctx.pname(r.owner) || '').split(' ')[0]}</span> : <span className="muted small">—</span>);
          case 'notes': return cell(k, w, <TextCell value={r.notes} onSave={(v) => patch(r, { notes: v })} placeholder="Observações…" />);
          case 'upd': return cell(k, w, <span className="small muted" title={r.updated_at ? new Date(r.updated_at).toLocaleString('pt-BR') : ''}>{ago(r.updated_at)}</span>);
          default: {
            const st = r.checks?.[k];
            const wk = Number(r.w[k]) || 0;
            const next = !st ? 'ok' : st.s === 'ok' ? 'm' : st.s === 'm' ? 'na' : null;
            return cell(k, w, (
              <button className={'ck' + (st?.s === 'ok' ? ' ok' : st?.s === 'm' ? ' m' : st?.s === 'na' ? ' na' : wk ? ' pend' : '')}
                title={`${CHECKS.find((c) => c[0] === k)[2]} · ${wk} ponto(s)` + (st ? `\n${st.s === 'ok' ? 'Feito' : st.s === 'm' ? 'Tem, mas precisa melhorar (metade dos pontos)' : 'Não se aplica'} por ${st.name || '?'} em ${st.at ? new Date(st.at).toLocaleString('pt-BR') : '?'}` : '\nPendente')}
                onClick={() => patch(r, { check: { key: k, state: next } })}>{st?.s === 'ok' ? '✓' : st?.s === 'm' ? 'M' : st?.s === 'na' ? 'N/A' : ''}</button>
            ), 'ck-c');
          }
        }
      })}
    </tr>
  );
});

function TextCell({ value, onSave, placeholder, mono }) {
  const [v, setV] = useState(value || '');
  const ref = useRef(null);
  useEffect(() => { if (document.activeElement !== ref.current) setV(value || ''); }, [value]);
  const save = () => { if ((v || '').trim() !== (value || '')) onSave(v.trim() || null); };
  return <input ref={ref} className={'cell-in' + (mono ? ' mono' : '')} value={v} placeholder={placeholder} onChange={(e) => setV(e.target.value)} onBlur={save}
    onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') { setV(value || ''); setTimeout(() => e.target.blur()); } }} />;
}
function AdCell({ r, patch }) {
  const [edit, setEdit] = useState(false);
  const [v, setV] = useState('');
  if (edit) {
    return <input className="cell-in" autoFocus value={v} placeholder="Cole o link ou o ID" onChange={(e) => setV(e.target.value)}
      onBlur={() => { setEdit(false); if (v.trim() && v.trim() !== (r.link || r.ad_code)) patch(r, { ad: v.trim() }); }}
      onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') { setV(''); setEdit(false); } }} />;
  }
  return (
    <span className="ad-cell">
      {r.ad_code ? <span className="mono ellip" title={r.title || r.ad_code} onDoubleClick={() => { setV(r.link || r.ad_code); setEdit(true); }}>{r.ad_code}</span>
        : <button className="link small warn" onClick={() => { setV(''); setEdit(true); }}>+ ID / link</button>}
      {r.link && <a href={r.link} target="_blank" rel="noreferrer" title="Abrir anúncio">↗</a>}
      <StatusAnuncio s={r.plat_status} raw={r.plat_status_raw} em={r.plat_status_at} />
      {r.ad_code && <button className="icon-mini" title="Editar ID / link" onClick={() => { setV(r.link || r.ad_code); setEdit(true); }}>✎</button>}
    </span>
  );
}

function BulkBar({ n, total, people, isAdmin, onAll, onClear, bulk, onAvaliar, onFicha }) {
  const [key, setKey] = useState('');
  return (
    <div className="bulk-bar">
      <b>{n} selecionado(s)</b>
      {n < total && <button className="link small" onClick={onAll}>Selecionar todos os {total} filtrados</button>}
      <span className="sep" />
      <select value="" onChange={(e) => e.target.value && bulk({ responsible_id: e.target.value === 'none' ? null : Number(e.target.value) }, 'atualizados')}>
        <option value="">Responsável…</option><option value="none">— ninguém —</option>{people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
      </select>
      <select value={key} onChange={(e) => setKey(e.target.value)}>
        <option value="">Checklist…</option>{CHECKS.map(([k, , l]) => <option key={k} value={k}>{l}</option>)}
      </select>
      {key && <>
        <button className="btn xs" onClick={() => bulk({ check: { key, state: 'ok' } }, 'marcados como feito')}>✓ Feito</button>
        <button className="btn xs" onClick={() => bulk({ check: { key, state: 'm' } }, 'marcados como melhorar')}>M Melhorar</button>
        <button className="btn xs" onClick={() => bulk({ check: { key, state: 'na' } }, 'marcados como N/A')}>N/A</button>
        <button className="btn xs" onClick={() => bulk({ check: { key, state: null } }, 'voltaram para pendente')}>Pendente</button>
      </>}
      {isAdmin && <button className="btn xs" onClick={() => onAvaliar()}>Pedir avaliação ao agente</button>}
      <button className="btn xs" onClick={() => onFicha()}>Pedir ficha do produto</button>
      {isAdmin && <button className="btn xs danger" onClick={() => confirm(`Arquivar ${n} anúncio(s)? Eles saem da planilha, mas continuam guardados.`) && bulk({ archived: true }, 'arquivados')}>Arquivar</button>}
      <span className="grow" />
      <button className="link small" onClick={onClear}>Limpar seleção</button>
    </div>
  );
}

// ---------------- modais ----------------
function AccountPicker({ bizId, chId, accounts, value, onChange }) {
  const list = accounts.filter((a) => a.business_id === Number(bizId) && a.channel_id === Number(chId) && a.active);
  useEffect(() => { if (list.length && !list.some((a) => a.id === Number(value))) onChange(String(list[0].id)); }, [bizId, chId, accounts.length]); // eslint-disable-line
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)} disabled={!bizId || !chId}>
      {!list.length && <option value="">Conta principal (será criada)</option>}
      {list.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
    </select>
  );
}

function NewAd({ onClose, biz, accounts, people }) {
  const { businesses, channels } = useApp();
  const [f, setF] = useState({ business_id: biz !== 'all' ? String(biz) : '', channel_id: '', account_id: '', ad: '', sku: '', title: '', classification: 'geral', responsible_id: '' });
  const [busy, setBusy] = useState(false);
  const s = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const save = async () => {
    setBusy(true);
    try { await api('/ads', { method: 'POST', body: { ...f, account_id: f.account_id || null } }); toast('Anúncio cadastrado', 'success'); emitLocal(); onClose(); }
    catch (e) { toast(e.message, 'error'); } finally { setBusy(false); }
  };
  return (
    <Modal title="Novo anúncio" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancelar</button><button className="btn primary" disabled={busy || !f.business_id || !f.channel_id} onClick={save}>Cadastrar</button></>}>
      <div className="grid2">
        <Field label="Cliente"><select value={f.business_id} onChange={s('business_id')}><option value="">Escolha…</option>{businesses.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select></Field>
        <Field label="Marketplace"><select value={f.channel_id} onChange={s('channel_id')}><option value="">Escolha…</option>{channels.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
        <Field label="Conta"><AccountPicker bizId={f.business_id} chId={f.channel_id} accounts={accounts} value={f.account_id} onChange={(v) => setF((x) => ({ ...x, account_id: v }))} /></Field>
        <Field label="Classificação"><select value={f.classification} onChange={s('classification')}>{Object.entries(CLASS).map(([k, [l]]) => <option key={k} value={k}>{l}</option>)}</select></Field>
      </div>
      <Field label="Anúncio (link ou ID)" hint="Pode deixar em branco e preencher depois — o anúncio fica marcado como pendente."><input value={f.ad} onChange={s('ad')} placeholder="https://… ou MLB123…" /></Field>
      <div className="grid2">
        <Field label="SKU"><input value={f.sku} onChange={s('sku')} /></Field>
        <Field label="Responsável (anúncio e alta performance)"><select value={f.responsible_id} onChange={s('responsible_id')}><option value="">— ninguém —</option>{people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>
      </div>
      <Field label="Produto / título"><input value={f.title} onChange={s('title')} /></Field>
    </Modal>
  );
}

function Accounts({ onClose, biz, data, people }) {
  return <Modal title="Canais e responsáveis dos clientes" onClose={onClose} wide><AccountsPanel biz={biz} data={data} people={people} /></Modal>;
}
export function AccountsPanel({ biz, data, people }) {
  const { businesses, channels, isAdmin } = useApp();
  const [only, setOnly] = useState(biz && biz !== 'all' ? String(biz) : '');
  const [adding, setAdding] = useState({});
  const call = async (path, method, body) => { try { const r = await api(path, { method, body }); emitLocal(); return r; } catch (e) { toast(e.message, 'error'); return null; } };
  const accs = (bId, chId) => data.accounts.filter((a) => a.business_id === bId && a.channel_id === chId);
  const own = (bId, chId) => data.owners.find((o) => o.business_id === bId && o.channel_id === chId) || {};
  const adsOf = (bId, chId) => data.ads.filter((a) => a.business_id === bId && a.channel_id === chId);
  const count = (accId) => data.ads.filter((a) => a.account_id === accId).length;
  const active = (bId, chId) => accs(bId, chId).some((a) => a.active);
  const pname = (id) => people.find((p) => p.id === id)?.name || '—';
  const enable = async (bId, chId) => {
    const list = accs(bId, chId);
    if (list.length) { for (const a of list) await call(`/mkt-accounts/${a.id}`, 'PATCH', { active: true }); }
    else await call('/mkt-accounts', 'POST', { business_id: bId, channel_id: chId, name: 'Conta principal' });
  };
  const disable = async (bId, chId) => {
    const n = adsOf(bId, chId).length;
    if (!confirm(n ? `Tirar este canal do cliente? Os ${n} anúncio(s) continuam guardados na planilha; a conta só deixa de aparecer para novos cadastros.` : 'Tirar este canal do cliente?')) return;
    for (const a of accs(bId, chId).filter((x) => x.active)) await call(`/mkt-accounts/${a.id}`, 'PATCH', { active: false });
  };
  const setOwner = async (bId, chId, kind, userId) => {
    let apply = null;
    if (kind === 'anuncio' && userId) {
      const list = adsOf(bId, chId);
      const other = list.filter((a) => a.responsible_id !== Number(userId)).length;
      const empty = list.filter((a) => !a.responsible_id).length;
      if (other) {
        apply = confirm(`Passar os ${other} anúncio(s) deste canal para ${pname(Number(userId))}?\n\nOK = todos os anúncios do canal\nCancelar = só os que estão sem responsável (${empty})`) ? 'all' : 'empty';
      }
    }
    const r = await call('/client-channel-owner', 'PUT', { business_id: bId, channel_id: chId, user_id: userId || null, kind, apply });
    if (r?.applied) toast(`${r.applied} anúncio(s) passaram para ${pname(Number(userId))}`, 'success');
  };
  const list = businesses.filter((x) => !only || String(x.id) === only);
  return (
    <div>
      <div className="row gap wrap" style={{ marginBottom: 10 }}>
        <select value={only} onChange={(e) => setOnly(e.target.value)}><option value="">Todos os clientes</option>{businesses.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select>
        {isAdmin && <NewClient onCreated={(id) => setOnly(String(id))} />}
        <span className="muted small grow">Cada cliente tem seus próprios canais. Em cada canal: o <b>responsável pelo anúncio</b> (cadastro, anúncio no ar, fotos e vídeo) e o <b>responsável estratégico</b> (ADS, afiliados, promoção, cupom e oferta relâmpago). Um canal pode ter várias contas (ex.: conta principal e secundária).</span>
      </div>
      <div className="client-ch-list">
        {list.map((x) => {
          const on = channels.filter((c) => active(x.id, c.id));
          const off = channels.filter((c) => !active(x.id, c.id));
          return (
            <div key={x.id} className="client-ch" style={{ '--c': x.color }}>
              <div className="client-ch-head"><i /><b>{x.name}</b><small className="muted">{on.length} canal(is) · {data.ads.filter((a) => a.business_id === x.id).length} anúncio(s)</small>
                <span className="grow" />
                {isAdmin && <button className="link small danger-link" onClick={async () => { if (confirm(`Tirar o cliente ${x.name}? Ele some das telas, mas tudo dele (anúncios, SKUs, tarefas) continua guardado e pode ser restaurado aqui embaixo.`)) { try { await api(`/businesses/${x.id}`, { method: 'DELETE' }); toast(`${x.name} removido`, 'success'); emitLocal(); } catch (e) { toast(e.message, 'error'); } } }}>Remover cliente</button>}
                {isAdmin && off.length > 0 && (
                  <select className="sm" value="" onChange={(e) => e.target.value && enable(x.id, Number(e.target.value))}>
                    <option value="">+ Adicionar canal…</option>{off.map((c) => <option key={c.id} value={c.id}>{c.name}{accs(x.id, c.id).length ? ' (reativar)' : ''}</option>)}
                  </select>
                )}
              </div>
              {!on.length ? <p className="muted small" style={{ margin: '6px 0 2px' }}>Nenhum canal ainda — use "+ Adicionar canal".</p> : (
                <table className="acc-table">
                  <thead><tr><th style={{ width: 150 }}>Canal</th><th>Contas</th><th style={{ width: 200 }}>Responsável anúncio</th><th style={{ width: 200 }}>Responsável estratégico</th><th style={{ width: 30 }} /></tr></thead>
                  <tbody>
                    {on.map((c) => {
                      const o = own(x.id, c.id);
                      const k = `${x.id}:${c.id}`;
                      return (
                        <tr key={c.id}>
                          <td><span className="chan" style={{ background: c.color }}>{c.name}</span> <small className="muted">{adsOf(x.id, c.id).length}</small></td>
                          <td><div className="acc-list">
                            {accs(x.id, c.id).map((a) => (
                              <span key={a.id} className={'acc-pill' + (a.active ? '' : ' off')}>
                                {isAdmin ? <input defaultValue={a.name} onBlur={(e) => e.target.value.trim() && e.target.value !== a.name && call(`/mkt-accounts/${a.id}`, 'PATCH', { name: e.target.value })} /> : a.name}
                                <small>{count(a.id)}</small>
                                {isAdmin && accs(x.id, c.id).length > 1 && <button className="icon-mini" title={a.active ? 'Desativar conta' : 'Reativar conta'} onClick={() => call(`/mkt-accounts/${a.id}`, 'PATCH', { active: !a.active })}>{a.active ? '⏸' : '▶'}</button>}
                              </span>
                            ))}
                            {isAdmin && (adding[k] != null
                              ? <input className="sm" autoFocus placeholder="Nome da conta (Enter)" value={adding[k]} onChange={(e) => setAdding({ ...adding, [k]: e.target.value })}
                                onKeyDown={async (e) => { if (e.key === 'Enter' && adding[k].trim()) { await call('/mkt-accounts', 'POST', { business_id: x.id, channel_id: c.id, name: adding[k] }); setAdding({ ...adding, [k]: undefined }); } if (e.key === 'Escape') setAdding({ ...adding, [k]: undefined }); }}
                                onBlur={() => setAdding({ ...adding, [k]: undefined })} />
                              : <button className="link small" onClick={() => setAdding({ ...adding, [k]: '' })}>+ conta</button>)}
                          </div></td>
                          {['anuncio', 'estrategico'].map((kind) => {
                            const v = kind === 'anuncio' ? o.ad_user_id : o.user_id;
                            return <td key={kind}>{isAdmin
                              ? <select className="sm" value={v || ''} onChange={(e) => setOwner(x.id, c.id, kind, e.target.value)}><option value="">— ninguém —</option>{people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
                              : pname(v)}</td>;
                          })}
                          <td>{isAdmin && <button className="icon-mini" title="Tirar este canal do cliente" onClick={() => disable(x.id, c.id)}>✕</button>}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>
          );
        })}
      </div>
      {isAdmin && <Removed />}
    </div>
  );
}
const CLIENT_COLORS = ['#00c875', '#579bfc', '#fdab3d', '#e2445c', '#a25ddc', '#ff7a45', '#037f4c', '#0086c0', '#9cd326', '#784bd1'];
function NewClient({ onCreated }) {
  const { businesses } = useApp();
  const [name, setName] = useState('');
  const [color, setColor] = useState(CLIENT_COLORS[businesses.length % CLIENT_COLORS.length]);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    if (!name.trim()) return;
    setBusy(true);
    try { const r = await api('/businesses', { method: 'POST', body: { name: name.trim(), color } }); toast(`Cliente ${r.name} criado — agora adicione os canais dele`, 'success'); setName(''); emitLocal(); onCreated?.(r.id); }
    catch (e) { toast(e.message, 'error'); } finally { setBusy(false); }
  };
  return (
    <span className="new-client">
      <input type="color" value={color} onChange={(e) => setColor(e.target.value)} title="Cor do cliente" />
      <input placeholder="Nome do novo cliente" value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && save()} />
      <button className="btn primary sm" disabled={busy || !name.trim()} onClick={save}><Icon name="plus" size={14} /> Novo cliente</button>
    </span>
  );
}
function Removed() {
  const { data } = useData('/businesses?archived=1');
  if (!data?.length) return null;
  return (
    <div className="removed-box">
      <small className="muted">Clientes removidos (dados guardados):</small>
      {data.map((x) => <span key={x.id} className="acc-pill">{x.name} <button className="link small" onClick={async () => { try { await api(`/businesses/${x.id}`, { method: 'PATCH', body: { restore: true } }); toast(`${x.name} restaurado`, 'success'); emitLocal(); } catch (e) { toast(e.message, 'error'); } }}>Restaurar</button></span>)}
    </div>
  );
}

function Weights({ onClose, data }) {
  return <Modal title="Pesos da pontuação" onClose={onClose} wide footer={<button className="btn" onClick={onClose}>Fechar</button>}><WeightsPanel data={data} /></Modal>;
}
export function WeightsPanel({ data }) {
  const { channels, isAdmin } = useApp();
  const [scope, setScope] = useState({ channel_id: '', classification: '' });
  const own = (data.config || []).find((x) => String(x.channel_id || '') === scope.channel_id && (x.classification || '') === scope.classification);
  const base = weightsFor(data, scope.channel_id ? Number(scope.channel_id) : null, scope.classification || null);
  const [w, setW] = useState(base);
  useEffect(() => setW(weightsFor(data, scope.channel_id ? Number(scope.channel_id) : null, scope.classification || null)), [scope.channel_id, scope.classification, data]); // eslint-disable-line
  const total = (p) => CHECKS.filter((c) => c[3] === p).reduce((a, [k]) => a + (Number(w[k]) || 0), 0);
  const sum = CHECKS.reduce((a, [k]) => a + (Number(w[k]) || 0), 0);
  const save = async (reset) => {
    try { await api('/score-config', { method: 'PUT', body: { ...scope, weights: w, reset } }); toast(reset ? 'Ajuste removido — volta a usar o padrão' : 'Pesos salvos', 'success'); emitLocal(); }
    catch (e) { toast(e.message, 'error'); }
  };
  return (
    <div>
      <p className="muted small" style={{ marginTop: 0 }}>A pontuação vai de 0 a 100: soma os pesos dos itens feitos e divide pelo total dos itens que se aplicam. Itens marcados como <b>N/A</b> (ou com peso 0) não prejudicam a nota. O sistema usa o ajuste mais específico que existir: marketplace + classificação → marketplace → classificação → padrão.</p>
      <div className="grid2">
        <Field label="Marketplace"><select value={scope.channel_id} onChange={(e) => setScope({ ...scope, channel_id: e.target.value })}><option value="">Todos (padrão)</option>{channels.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
        <Field label="Classificação"><select value={scope.classification} onChange={(e) => setScope({ ...scope, classification: e.target.value })}><option value="">Todas (padrão)</option>{Object.entries(CLASS).map(([k, [l]]) => <option key={k} value={k}>{l}</option>)}</select></Field>
      </div>
      {!own && (scope.channel_id || scope.classification) && <p className="small warn-txt">Ainda não há ajuste para este recorte — mostrando os pesos que valem hoje. Ao salvar, cria um ajuste só para ele.</p>}
      <div className="weights-grid">
        {Object.entries(PILLARS).map(([p, [l, c]]) => (
          <div key={p} className="w-pillar" style={{ '--pc': c }}>
            <div className="w-head"><b>{l}</b><span>{total(p)} pts</span></div>
            {CHECKS.filter((x) => x[3] === p).map(([k, , lab]) => (
              <label key={k} className="w-row"><span>{lab}</span><input type="number" min="0" max="100" disabled={!isAdmin} value={w[k] ?? 0} onChange={(e) => setW({ ...w, [k]: e.target.value })} /></label>
            ))}
          </div>
        ))}
      </div>
      <p className="small">Total: <b>{sum}</b> pontos {sum !== 100 && <span className="muted">(não precisa somar 100 — a nota é sempre convertida para 0–100)</span>}</p>
      <p className="muted small">Níveis: {[...LEVELS].reverse().map(([m, l, c]) => <span key={l} className="lvl" style={{ '--lc': c }}>{l} {m}+</span>)}</p>
      <AbcSettings />
      {isAdmin && <div className="row gap-s">{own && (scope.channel_id || scope.classification) && <button className="btn" onClick={() => save(true)}>Remover este ajuste</button>}<span className="grow" /><button className="btn primary" onClick={() => save(false)}>Salvar pesos</button></div>}
    </div>
  );
}

export function ImportsLog({ onClose }) {
  const { data } = useData('/ads/imports', [], { live: ['ads', 'changed'] });
  return (
    <Modal title="Histórico de importações" onClose={onClose} wide>
      {!data ? <Loading /> : !data.length ? <Empty>Nenhuma importação ainda.</Empty> : (
        <table className="plain-table">
          <thead><tr><th>Quando</th><th>Tipo</th><th>Cliente / marketplace / conta</th><th>Arquivo</th><th>Resultado</th><th>Por</th></tr></thead>
          <tbody>{data.map((i) => (
            <tr key={i.id}><td>{fmtDateTime(i.created_at)}</td><td>{i.kind}</td><td>{i.business} · {i.channel} · {i.account}</td><td className="small">{i.filename}</td>
              <td className="small">{i.counts ? `${i.counts.novos} novos, ${i.counts.atualizar} atualizados, ${i.counts.iguais} iguais${i.counts.sem_id ? `, ${i.counts.sem_id} sem ID` : ''}` : '—'}</td><td>{i.user_name}</td></tr>
          ))}</tbody>
        </table>
      )}
    </Modal>
  );
}

const FIELD_LABEL = { ad_code: 'ID do anúncio *', link: 'Link do anúncio', sku: 'SKU', title: 'Produto / título', status: 'Status', price: 'Preço', stock: 'Estoque' };
export function ImportAds({ onClose, biz, accounts }) {
  const { businesses, channels, isAdmin } = useApp();
  const [f, setF] = useState({ business_id: biz !== 'all' ? String(biz) : '', channel_id: '', account_id: '' });
  const [file, setFile] = useState(null);
  const [pv, setPv] = useState(null);
  const [busy, setBusy] = useState(false);
  const run = async (extra = {}) => {
    if (!file || !f.business_id || !f.channel_id) return;
    setBusy(true);
    try {
      let accountId = f.account_id;
      if (!accountId) { // cria a conta principal se ainda não existir
        if (!isAdmin) throw new Error('Este cliente ainda não tem conta neste marketplace. Peça a um administrador para criar.');
        const a = await api('/mkt-accounts', { method: 'POST', body: { business_id: f.business_id, channel_id: f.channel_id, name: 'Conta principal' } });
        accountId = String(a.id); setF((x) => ({ ...x, account_id: accountId })); emitLocal();
      }
      const body = { ...f, account_id: accountId, filename: file.name, data: file.data, header_row: pv?.header_row, mapping: pv?.mapping, ...extra };
      setPv(await api('/ads/import/preview', { method: 'POST', body }));
    } catch (e) { toast(e.message, 'error'); } finally { setBusy(false); }
  };
  useEffect(() => { setPv(null); }, [f.business_id, f.channel_id, f.account_id]);
  useEffect(() => { if (file && !pv) run({ header_row: undefined, mapping: undefined }); }, [file, f.account_id]); // eslint-disable-line
  const pick = async (e) => { const x = e.target.files[0]; if (!x) return; setPv(null); setFile({ name: x.name, data: await fileToData(x) }); };
  const apply = async () => {
    setBusy(true);
    try {
      const r = await api('/ads/import/apply', { method: 'POST', body: { ...f, filename: file.name, data: file.data, header_row: pv.header_row, mapping: pv.mapping } });
      toast(`Importado: ${r.novos} novo(s), ${r.atualizar} atualizado(s), ${r.iguais} sem mudança`, 'success'); emitLocal(); onClose();
    } catch (e) { toast(e.message, 'error'); } finally { setBusy(false); }
  };
  const setMap = (field, idx) => { const m = { ...pv.mapping }; if (idx === '') delete m[field]; else m[field] = Number(idx); run({ mapping: m }); };
  return (
    <Modal title="Importar base de anúncios" onClose={onClose} wide
      footer={<><button className="btn" onClick={onClose}>Cancelar</button><button className="btn primary" disabled={busy || !pv?.ready || !(pv.counts.novos + pv.counts.atualizar)} onClick={apply}>
        {pv?.ready ? `Confirmar: ${pv.counts.novos} novo(s) e ${pv.counts.atualizar} atualização(ões)` : 'Confirmar importação'}</button></>}>
      <div className="grid3">
        <Field label="1. Cliente"><select value={f.business_id} onChange={(e) => setF({ ...f, business_id: e.target.value, account_id: '' })}><option value="">Escolha…</option>{businesses.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select></Field>
        <Field label="2. Marketplace"><select value={f.channel_id} onChange={(e) => setF({ ...f, channel_id: e.target.value, account_id: '' })}><option value="">Escolha…</option>{channels.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
        <Field label="3. Conta"><AccountPicker bizId={f.business_id} chId={f.channel_id} accounts={accounts} value={f.account_id} onChange={(v) => setF((x) => ({ ...x, account_id: v }))} /></Field>
      </div>
      <Field label="4. Arquivo (.xlsx ou .csv)" hint="Relatório de anúncios exportado do marketplace. A combinação cliente + marketplace + conta + ID do anúncio identifica cada anúncio.">
        <input type="file" accept=".xlsx,.csv,.txt" disabled={!f.business_id || !f.channel_id} onChange={pick} />
      </Field>
      {busy && !pv && <Loading />}
      {pv && (<>
        {pv.sheets?.length > 1 && <Field label="Aba do arquivo"><select onChange={(e) => run({ sheet: Number(e.target.value), header_row: undefined, mapping: undefined })}>{pv.sheets.map((s, k) => <option key={k} value={k}>{s}</option>)}</select></Field>}
        <div className="imp-block">
          <b>5. Relacionar colunas</b> <small className="muted">— a linha de títulos é a {pv.header_row + 1}ª. Se estiver errada, clique na linha certa na amostra abaixo. O relacionamento fica salvo para as próximas importações deste marketplace.</small>
          <div className="map-grid">
            {pv.fields.map((fl) => (
              <label key={fl}><span>{FIELD_LABEL[fl]}</span>
                <select value={pv.mapping[fl] ?? ''} onChange={(e) => setMap(fl, e.target.value)}>
                  <option value="">— não importar —</option>{pv.headers.map((h, k) => <option key={k} value={k}>{h || `(coluna ${k + 1})`}</option>)}
                </select></label>
            ))}
          </div>
          <div className="sample-wrap"><table className="sample">
            <tbody>{pv.sample_rows.map((r, k) => (
              <tr key={k} className={k === pv.header_row ? 'hdr' : k < pv.header_row ? 'skip' : ''} onClick={() => k !== pv.header_row && run({ header_row: k, mapping: undefined })} title="Clique para usar esta linha como títulos">
                <th>{k + 1}</th>{r.slice(0, 14).map((c, j) => <td key={j}>{String(c).slice(0, 40)}</td>)}</tr>
            ))}</tbody>
          </table></div>
        </div>
        {!pv.ready ? <p className="warn-txt">Relacione a coluna do <b>ID do anúncio</b> (ou do link) para continuar.</p> : (
          <div className="imp-block">
            <b>6. Prévia e validação</b>
            <div className="imp-counts">
              <span className="ok">{pv.counts.novos} novos</span><span className="up">{pv.counts.atualizar} serão atualizados</span><span>{pv.counts.iguais} sem mudança</span>
              {pv.counts.sem_id > 0 && <span className="bad">{pv.counts.sem_id} linha(s) sem ID — ignoradas</span>}
              {pv.counts.repetidos_no_arquivo > 0 && <span className="warn" title={pv.dup_codes.join(', ')}>{pv.counts.repetidos_no_arquivo} ID(s) repetidos no arquivo (variações) — juntados em um</span>}
              {pv.counts.duplicados_no_sistema > 0 && <span className="bad">{pv.counts.duplicados_no_sistema} ID(s) duplicados no sistema — revise</span>}
              {pv.counts.no_sistema_fora_do_arquivo > 0 && <span>{pv.counts.no_sistema_fora_do_arquivo} anúncio(s) da conta não estão no arquivo (nada muda neles)</span>}
            </div>
            <p className="muted small">Atualizar nunca apaga checklist, classificação, responsável ou observações — só completa SKU, título, link e os dados do relatório.</p>
            <table className="plain-table small"><thead><tr><th>Linha</th><th>ID</th><th>SKU</th><th>Produto</th><th>Ação</th></tr></thead>
              <tbody>{pv.preview.map((r) => <tr key={r.line}><td>{r.line}</td><td className="mono">{r.code}</td><td>{r.sku}</td><td className="ellip" style={{ maxWidth: 300 }}>{r.title}</td><td><span className={'act ' + r.action}>{r.action}</span></td></tr>)}</tbody></table>
          </div>
        )}
      </>)}
    </Modal>
  );
}

const normName = (t) => String(t ?? '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
const yesterdayMonth = () => new Date(Date.now() - 3 * 3600 * 1000 - 86400000).toISOString().slice(0, 7);

export function ImportSales({ onClose, biz }) {
  const { businesses, channels } = useApp();
  const [b, setB] = useState(biz !== 'all' ? String(biz) : '');
  const [file, setFile] = useState(null);
  // origem das vendas: arquivo ou o Marketplace Dashboard (sem subir a base duas vezes)
  const bizRow = businesses.find((x) => String(x.id) === String(b));
  const [src, setSrc] = useState(bizRow?.dashboard_tenant ? 'dashboard' : 'file');
  const [tenant, setTenant] = useState('');
  const [month, setMonth] = useState(yesterdayMonth());
  const [dash, setDash] = useState(null);
  useEffect(() => {
    if (src !== 'dashboard' || dash) return;
    api('/dashboard/tenants').then(setDash).catch((e) => { toast(e.message, 'error'); setDash({ enabled: false, tenants: [] }); });
  }, [src]); // eslint-disable-line
  useEffect(() => {
    // escolhe sozinho o cliente do Dashboard: o já vinculado ou o de mesmo nome
    if (!dash || !bizRow) return;
    const linked = bizRow.dashboard_tenant && dash.tenants.find((t) => t.slug === bizRow.dashboard_tenant);
    const byName = dash.tenants.find((t) => normName(t.name) === normName(bizRow.name));
    const pick = linked || byName || {};
    setTenant(pick.slug || '');
    if (pick.lastSale) setMonth(pick.lastSale.slice(0, 7)); // abre no mês da última venda importada no Dashboard
  }, [dash, b]); // eslint-disable-line
  useEffect(() => { if (bizRow?.dashboard_tenant) setSrc('dashboard'); }, [b]); // eslint-disable-line
  const [pv, setPv] = useState(null);
  const [map, setMap] = useState({});
  const [chMap, setChMap] = useState({});
  const [create, setCreate] = useState(true);
  const [busy, setBusy] = useState(false);
  const ready = () => !!b && (src === 'dashboard' ? !!(tenant && month) : !!file);
  const body = (extra = {}) => (src === 'dashboard'
    ? { business_id: b, source: 'dashboard', tenant, month, filename: `Dashboard ${month}`, account_map: map, channel_map: chMap, ...extra }
    : { business_id: b, filename: file.name, data: file.data, account_map: map, channel_map: chMap, ...extra });
  const preview = async (m = map, cm = chMap) => {
    if (!ready()) return;
    setBusy(true);
    try { const r = await api('/sales/preview', { method: 'POST', body: { ...body(), account_map: m, channel_map: cm } }); setPv(r); setMap(Object.fromEntries(r.sources.map((x) => [x.key, x.account]))); }
    catch (e) { toast(e.message, 'error'); setPv(null); } finally { setBusy(false); }
  };
  useEffect(() => { setPv(null); if (ready()) preview({}, chMap); }, [file, b, src, tenant, month]); // eslint-disable-line
  const pick = async (e) => { const x = e.target.files[0]; if (!x) return; setFile({ name: x.name, data: await fileToData(x) }); };
  const apply = async () => {
    setBusy(true);
    try {
      const r = await api('/sales/apply', { method: 'POST', body: body({ create_missing: create }) });
      toast(`Vendas importadas (${r.periodo}): ${brl(r.faturamento)} · ${r.anuncios_criados} anúncio(s) novo(s)${r.substituidas ? ' · período anterior substituído' : ''}`, 'success');
      emitLocal(); onClose();
    } catch (e) { toast(e.message, 'error'); } finally { setBusy(false); }
  };
  const fmtD = (d) => `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}`;
  return (
    <Modal title="Importar base de vendas" onClose={onClose} wide
      footer={<><button className="btn" onClick={onClose}>Cancelar</button><button className="btn primary" disabled={busy || !pv} onClick={apply}>{pv ? `Confirmar importação de ${fmtD(pv.from)} a ${fmtD(pv.to)}` : 'Confirmar importação'}</button></>}>
      <p className="muted small" style={{ marginTop: 0 }}>Formato padrão: <b>relatório consolidado</b> (colunas Marketplace, Marketplace venda, SKU, Id anúncio, Data, Categoria, Sub Categoria, Valor completo, Type). Um arquivo pode ter vários marketplaces e contas. Reimportar um período <b>substitui</b> as vendas daquele período (não duplica) e nunca mexe no checklist, responsáveis ou observações.</p>
      <div className="row gap-s" style={{ marginBottom: 10 }}>
        <label className="check"><input type="radio" name="src" checked={src === 'file'} onChange={() => setSrc('file')} /> Arquivo</label>
        <label className="check"><input type="radio" name="src" checked={src === 'dashboard'} onChange={() => setSrc('dashboard')} /> Puxar do Marketplace Dashboard</label>
      </div>
      <div className="grid2">
        <Field label="Cliente"><select value={b} onChange={(e) => setB(e.target.value)}><option value="">Escolha…</option>{businesses.map((x) => <option key={x.id} value={x.id}>{x.name}{x.dashboard_tenant ? ' · Dashboard' : ''}</option>)}</select></Field>
        {src === 'file'
          ? <Field label="Arquivo (.xlsx ou .csv)"><input type="file" accept=".xlsx,.csv,.txt" disabled={!b} onChange={pick} /></Field>
          : <div className="grid2">
              <Field label="Cliente no Dashboard"><select value={tenant} disabled={!b || !dash?.enabled} onChange={(e) => { setTenant(e.target.value); const t = dash.tenants.find((x) => x.slug === e.target.value); if (t?.lastSale) setMonth(t.lastSale.slice(0, 7)); }}>
                <option value="">{dash ? (dash.enabled ? 'Escolha…' : 'Ligação não configurada') : 'Carregando…'}</option>
                {(dash?.tenants || []).map((t) => <option key={t.slug} value={t.slug}>{t.name}{t.demo ? ' (demonstração)' : ''}{t.lastSale ? ` · até ${t.lastSale.slice(8, 10)}/${t.lastSale.slice(5, 7)}` : ''}</option>)}</select></Field>
              <Field label="Mês"><input type="month" value={month} disabled={!b} onChange={(e) => setMonth(e.target.value)} /></Field>
            </div>}
      </div>
      {src === 'dashboard' && (
        <p className="muted small" style={{ margin: '6px 0 0' }}>
          Puxa as vendas que já foram importadas no Dashboard (sempre até ontem) — não precisa subir o arquivo aqui.{' '}
          {bizRow?.dashboard_tenant
            ? <>Este cliente já está vinculado e <b>sincroniza sozinho a cada 3 horas</b>{bizRow.dashboard_synced_at ? ` (última: ${fmtDateTime(bizRow.dashboard_synced_at)}${bizRow.dashboard_sync?.erro ? ' — erro: ' + bizRow.dashboard_sync.erro : bizRow.dashboard_sync?.periodo ? ' — ' + bizRow.dashboard_sync.periodo : ''})` : ''}.{' '}
                <button className="btn sm" type="button" disabled={busy} onClick={async () => {
                  setBusy(true);
                  try {
                    const r = await api('/dashboard/sync', { method: 'POST', body: { business_id: b } });
                    const ok = r.results.filter((x) => !x.erro && !x.sem_vendas);
                    const err = r.results.find((x) => x.erro);
                    if (err) toast('Erro ao sincronizar ' + err.mes + ': ' + err.erro, 'error');
                    else toast(ok.length ? `Sincronizado: ${ok.map((x) => `${x.periodo} (${brl(x.faturamento)})`).join(' · ')}` : 'Ainda não há vendas deste mês no Dashboard', 'success');
                    emitLocal(); onClose();
                  } catch (e) { toast(e.message, 'error'); } finally { setBusy(false); }
                }}>Sincronizar agora</button>{' '}
                <button className="btn sm" type="button" onClick={async () => { try { await api('/dashboard/unlink', { method: 'POST', body: { business_id: b } }); toast('Vínculo removido: o cliente não sincroniza mais sozinho', 'success'); emitLocal(); } catch (e) { toast(e.message, 'error'); } }}>Desvincular</button></>
            : <>Ao confirmar, o cliente fica vinculado e passa a <b>sincronizar sozinho a cada 3 horas</b>.</>}
        </p>
      )}
      {busy && !pv && <Loading />}
      {pv && (<>
        <div className="imp-counts">
          <span className="up">Período: {fmtD(pv.from)} a {fmtD(pv.to)}</span><span>{pv.lines.toLocaleString('pt-BR')} linhas lidas</span>
          <span className="ok">Faturamento: {brl(pv.sources.reduce((a, x) => a + x.faturamento, 0))}</span>
          {pv.existing.n > 0 && <span className="warn">Já existem vendas neste período ({brl(pv.existing.fat)}) — serão substituídas</span>}
          {pv.unknown_metrics.length > 0 && <span className="warn" title={pv.unknown_metrics.map((x) => x.k).join('\n')}>{pv.unknown_metrics.length} tipo(s) de linha não reconhecido(s) — ignorados</span>}
        </div>
        {pv.unknown_channels.length > 0 && (
          <div className="imp-block"><b>Marketplaces não encontrados no cadastro</b>
            {pv.unknown_channels.map((n) => <label key={n} className="row gap-s" style={{ marginTop: 6 }}><span style={{ minWidth: 160 }}>{n}</span>
              <select value={chMap[n] || ''} onChange={(e) => { const cm = { ...chMap, [n]: e.target.value }; setChMap(cm); preview(map, cm); }}><option value="">— ignorar —</option>{channels.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>)}
          </div>
        )}
        <div className="imp-block">
          <b>Contas do relatório → contas do sistema</b> <small className="muted">(fica salvo para os próximos meses)</small>
          <table className="plain-table small" style={{ marginTop: 6 }}>
            <thead><tr><th>Marketplace</th><th>Conta no relatório</th><th>Conta no sistema</th><th>Faturamento</th><th>Unid.</th><th>Anúncios</th></tr></thead>
            <tbody>{pv.sources.map((x) => (
              <tr key={x.key}><td>{x.mkt}</td><td>{x.source}</td>
                <td><select value={map[x.key] ?? ''} onChange={(e) => { const m = { ...map, [x.key]: e.target.value === 'new' ? 'new' : Number(e.target.value) }; setMap(m); preview(m); }}>
                  {x.options.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}<option value="new">+ Criar conta "{x.source}"</option></select></td>
                <td>{brl(x.faturamento)}</td><td>{intf(x.unidades)}</td><td>{x.anuncios}</td></tr>
            ))}</tbody>
          </table>
        </div>
        {pv.mistura ? (
          <div className="imp-block" style={{ borderLeft: '3px solid var(--warn, #d97706)', paddingLeft: 10 }}>
            <b>Vendas de outro cliente barradas</b>
            <p className="small" style={{ margin: '6px 0' }}><b>{intf(pv.mistura.linhas)}</b> linha(s) ({brl(pv.mistura.faturamento)}) têm anúncios que são de outro cliente. Elas não entram aqui: ficam guardadas na quarentena.</p>
            <table className="plain-table small"><thead><tr><th>Conta do relatório</th><th>É de</th><th>Anúncios</th><th>Faturamento</th></tr></thead>
              <tbody>{pv.mistura.contas.map((c) => <tr key={c.conta}><td>{c.conta}</td><td>{c.outro_cliente}</td><td>{c.anuncios}</td><td>{brl(c.faturamento)}</td></tr>)}</tbody></table>
          </div>
        ) : null}
        <div className="imp-block">
          <b>Vínculo com os anúncios</b>
          {pv.unmatched_count ? (<>
            <p className="small" style={{ margin: '6px 0' }}><b>{pv.unmatched_count}</b> anúncio(s) com venda ainda não estão na planilha de Anúncios.</p>
            <label className="check"><input type="checkbox" checked={create} onChange={(e) => setCreate(e.target.checked)} /> Cadastrar esses anúncios na planilha (com ID, SKU e descrição do relatório)</label>
            <details style={{ marginTop: 6 }}><summary className="small">Ver lista</summary>
              <table className="plain-table small"><thead><tr><th>Marketplace</th><th>Conta</th><th>ID</th><th>SKU</th><th>Produto</th><th>Faturamento</th></tr></thead>
                <tbody>{pv.unmatched.map((m) => <tr key={m.mkt + m.source + m.code}><td>{m.mkt}</td><td>{m.source}</td><td className="mono">{m.code}</td><td>{m.sku}</td><td className="ellip" style={{ maxWidth: 260 }}>{m.title}</td><td>{brl(m.gross)}</td></tr>)}</tbody></table>
            </details>
          </>) : <p className="small ok-txt" style={{ margin: '6px 0' }}>Todos os anúncios com venda já estão na planilha.</p>}
        </div>
      </>)}
    </Modal>
  );
}

function AbcSettings() {
  const { isAdmin } = useApp();
  const { data } = useData('/sales/summary', [], { live: ['ads', 'changed'] });
  const cur = { ...ABC_PADRAO, ...(data?.settings || {}) };
  const [v, setV] = useState(null);
  const val = v || cur;
  const save = async () => { try { await api('/company-settings', { method: 'PUT', body: { abc: { ap: Number(val.ap), a: Number(val.a), bp: Number(val.bp), b: Number(val.b), cp: Number(val.cp) } } }); toast('Percentuais da curva salvos', 'success'); setV(null); emitLocal(); } catch (e) { toast(e.message, 'error'); } };
  return (
    <div className="imp-block">
      <b>Curva ABC</b> <small className="muted">— participação acumulada no faturamento (do maior para o menor)</small>
      <div className="row gap wrap" style={{ marginTop: 8 }}>
        {[['ap', 'A+'], ['a', 'A-'], ['bp', 'B+'], ['b', 'B-'], ['cp', 'C+']].map(([k, l]) => <label key={k} className="w-row">{l} até <input type="number" min="1" max="99" style={{ width: 56 }} disabled={!isAdmin} value={val[k]} onChange={(e) => setV({ ...val, [k]: e.target.value })} /> %</label>)}
        <span className="muted small">C- = o restante · sem venda no mês = sem curva. Nos agentes, <b>A+, A- e B+</b> vão para sua aprovação; <b>B- para baixo e sem curva</b> são aprovados automaticamente.</span>
        {isAdmin && v && <button className="btn primary sm" onClick={save}>Salvar curva</button>}
      </div>
    </div>
  );
}

// ficha do produto: uma por SKU do cliente, a mesma para todos os anúncios desse SKU. Pode ser longa e ter seções.
const vazio = (v) => v == null || v === '' || (Array.isArray(v) && !v.length) || (typeof v === 'object' && !Array.isArray(v) && !Object.keys(v).length);
export function FichaValor({ v, nivel = 0 }) {
  if (vazio(v)) return <span className="muted">—</span>;
  if (Array.isArray(v)) {
    if (v.every((x) => typeof x !== 'object' || x == null)) return <ul className="ficha-ul">{v.map((x, i) => <li key={i}>{String(x)}</li>)}</ul>;
    return <div>{v.map((x, i) => <div key={i} className="ficha-item">{typeof x === 'object' ? <FichaValor v={x} nivel={nivel + 1} /> : String(x)}</div>)}</div>;
  }
  if (typeof v === 'object') return (
    <table className="ficha-sub"><tbody>{Object.entries(v).filter(([, x]) => !vazio(x)).map(([k, x]) => <tr key={k}><th>{k.replace(/_/g, ' ')}</th><td><FichaValor v={x} nivel={nivel + 1} /></td></tr>)}</tbody></table>
  );
  return <span style={{ whiteSpace: 'pre-wrap' }}>{String(v)}</span>;
}
export function FichaModal({ r, onClose }) {
  const { data } = useData(`/product-sheets/${r.business_id}/${encodeURIComponent(String(r.sku || '').trim())}`, [], { live: ['gc', 'ads'] });
  const pedir = async () => { try { const x = await api('/product-sheets/request', { method: 'POST', body: { ad_ids: [r.id] } }); toast(x.criados ? 'Pedido ao agente Ficha técnica do produto' : 'Já está em produção', 'success'); emitLocal(); } catch (e) { toast(e.message, 'error'); } };
  const f = data?.ficha; const c = f?.conteudo || {};
  const campos = data?.campos || [];
  const extras = Object.keys(c).filter((k) => !campos.some(([x]) => x === k));
  return (
    <Modal title={`Ficha do produto · ${r.sku}`} wide onClose={onClose} footer={<><span className="grow" /><button className="btn" onClick={onClose}>Fechar</button>
      {!data?.aberto && <button className="btn primary" onClick={pedir}>{f ? 'Pedir nova versão ao agente' : 'Pedir ficha ao agente'}</button>}</>}>
      {!data ? <Loading /> : (<>
        <p className="small muted" style={{ marginTop: 0 }}>Uma ficha por SKU do cliente, usada por todos os anúncios dele ({data.anuncios.map((a) => `${a.canal} ${a.ad_code || 'sem ID'}`).join(' · ') || '—'}). Feita pelo agente Ficha técnica do produto com o Claude (e a JoomPulse) e aprovada antes de valer.
          {data.aberto && <b> Há uma versão {data.aberto.stage === 'aguardando_aprovacao' ? 'esperando sua aprovação em Agentes → Ficha técnica do produto' : 'em produção com o agente'}.</b>}</p>
        {!f ? <Empty>Este SKU ainda não tem ficha.</Empty> : (
          <>
            <p className="small">Versão {f.versao} · aprovada por {f.aprovada_por || '—'} em {fmtDateTime(f.aprovada_em)} · feita por {f.feita_por || '—'}</p>
            <table className="simple ficha-tab"><tbody>
              {[...campos.filter(([k]) => !vazio(c[k])), ...extras.map((k) => [k, k.replace(/_/g, ' ')])].map(([k, l]) => <tr key={k}><th style={{ width: 210 }}>{l}</th><td><FichaValor v={c[k]} /></td></tr>)}
            </tbody></table>
          </>
        )}
      </>)}
    </Modal>
  );
}
