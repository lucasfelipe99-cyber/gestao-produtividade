// Gestão de Contas — Claude + App + Grok (as 5 alavancas de crescimento nos marketplaces)
import React, { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, useData, toast, emitLocal, fmtDateTime } from '../lib.js';
import { Icon, Modal, Field, Loading, Empty } from '../ui.jsx';
import { useApp } from '../App.jsx';

const TABS = [['anuncios', 'Anúncios'], ['promocoes', 'Promoções e cupons'], ['ads', 'Ads'], ['fotos', 'Fotos'], ['clips', 'Clips'], ['funil', 'Pesquisa + Funil']];
const pct = (v) => (v == null || !isFinite(v) ? '—' : `${(v * 100).toLocaleString('pt-BR', { maximumFractionDigits: 1 })}%`);
const brl = (v) => (v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL', maximumFractionDigits: 0 });
const STAGE = {
  a_escrever: ['A escrever', 'gray'], regra_falhou: ['Furou regra fixa', 'red'], double_check: ['No double check', 'orange'], reprovado_grok: ['Reprovado pelo Grok', 'red'],
  aprovado: ['Aprovado', 'green'], no_ar: ['No ar', 'blue'], descartado: ['Descartado', 'gray'],
  roteiro: ['Roteiro (Claude)', 'gray'], capa: ['Gerar capa (Grok)', 'orange'], aprovar_capa: ['Aprovar a capa', 'purple'], outras: ['Gerar outras fotos', 'orange'], salvar_drive: ['Salvar no Drive', 'gray'], subir: ['Subir no anúncio', 'gray'], concluido: ['Concluído', 'blue'],
  pesquisa: ['Pesquisa (Claude)', 'gray'], buscar_videos: ['Buscar vídeos (Grok)', 'orange'], autorizacao: ['Pedir autorização', 'purple'], editar: ['Baixar e editar', 'gray'],
  calculada: ['Cabe na margem', 'gray'], aguardando_aprovacao: ['Aguardando sua aprovação', 'purple'], nao_escolhida: ['Grok não escolheu', 'gray'], aprovada: ['Aprovada', 'green'], recusada: ['Recusada', 'gray'],
  aberto: ['Fugiu do objetivo', 'red'], aplicado: ['Contenção aplicada', 'green'],
  sugerida: ['Sugerida', 'gray'],
};
const Stage = ({ s }) => { const [l, c] = STAGE[s] || [s, 'gray']; return <span className={`gc-st ${c}`}>{l}</span>; };

// faixa do fluxo: laranja = gasta token (IA), cinza = grátis (app), roxo = pessoa aprova
function Flow({ steps }) {
  return (
    <div className="gc-flow">
      {steps.map(([who, title, sub], i) => (
        <React.Fragment key={i}>
          {i > 0 && <span className="gc-arrow">→</span>}
          <div className={'gc-step ' + who}><b>{i + 1}. {title}</b><small>{sub}</small></div>
        </React.Fragment>
      ))}
    </div>
  );
}
const Legend = () => <div className="gc-legend small muted"><span><i className="ia" /> gasta token (IA)</span><span><i className="app" /> grátis (código do app)</span><span><i className="pessoa" /> pessoa aprova</span></div>;

export default function Contas() {
  const { businesses } = useApp();
  const [tab, setTab] = useState(() => { try { return localStorage.getItem('gc.tab') || 'anuncios'; } catch { return 'anuncios'; } });
  const ai = useData('/ai/settings');
  const pick = (t) => { setTab(t); try { localStorage.setItem('gc.tab', t); } catch { /* */ } };
  const one = businesses.length === 1 ? businesses[0] : null;
  return (
    <div className="page gc">
      <div className="page-head">
        <div><h1>Gestão de Contas</h1><p className="muted">Claude produz, o app faz as contas e as regras, o Grok analisa e decide, e você aprova o que mexe em dinheiro.</p></div>
        <Link className="btn sm" to="/configuracoes?aba=ia">Chaves e custos da IA</Link>
      </div>
      {ai.data && (!ai.data.anthropic || !ai.data.xai) && (
        <div className="gc-warn">Falta cadastrar {[!ai.data.anthropic && 'a chave do Claude', !ai.data.xai && 'a chave do Grok'].filter(Boolean).join(' e ')} — <Link to="/configuracoes?aba=ia">Configurações → IA</Link>. As etapas do app (regras, contas, alertas) já funcionam sem chave.</div>
      )}
      {ai.data && !ai.data.upload_enabled && <div className="gc-pilot">Modo piloto: nada sobe nem muda nos marketplaces. Os aprovados ficam prontos e você marca como “no ar” com o ID.</div>}
      <div className="mini-seg gc-tabs">{TABS.map(([k, l]) => <button key={k} className={tab === k ? 'on' : ''} onClick={() => pick(k)}>{l}</button>)}</div>
      {tab === 'anuncios' && <TabAnuncios one={one} />}
      {tab === 'promocoes' && <TabPromo one={one} />}
      {tab === 'ads' && <TabAds />}
      {tab === 'fotos' && <TabFotos one={one} />}
      {tab === 'clips' && <TabClips one={one} />}
      {tab === 'funil' && <TabFunil one={one} />}
    </div>
  );
}

// ---------- fila genérica ----------
function useItems(tab) { return useData(`/gc/items?tab=${tab}`); }
async function run(action, ids, setBusy) {
  setBusy?.(true);
  try { const r = await api('/gc/run', { method: 'POST', body: { action, ids } }); emitLocal(); return r; }
  catch (e) { toast(e.message, 'error'); return null; } finally { setBusy?.(false); }
}
const patch = async (id, body, msg) => { try { await api(`/gc/items/${id}`, { method: 'PATCH', body }); emitLocal(); if (msg) toast(msg, 'success'); return true; } catch (e) { toast(e.message, 'error'); return false; } };

function Queue({ items, cols, selectable, sel, setSel, onOpen, hideDone, setHideDone, doneStages }) {
  const list = (items || []).filter((i) => i.stage !== 'descartado' && (!hideDone || !doneStages.includes(i.stage)));
  const all = list.length && list.every((i) => sel.includes(i.id));
  return (
    <div className="card table-wrap">
      <div className="row gap small" style={{ padding: '8px 12px' }}>
        <span className="muted">{list.length} item(ns)</span>
        <label className="check small"><input type="checkbox" checked={hideDone} onChange={(e) => setHideDone(e.target.checked)} /> esconder concluídos</label>
      </div>
      {!list.length ? <Empty>Fila vazia.</Empty> : (
        <table className="simple gc-q">
          <thead><tr>{selectable && <th style={{ width: 28 }}><input type="checkbox" checked={!!all} onChange={() => setSel(all ? [] : list.map((i) => i.id))} /></th>}<th>Cliente</th>{cols.map(([l]) => <th key={l}>{l}</th>)}<th>Etapa</th><th>Atualizado</th></tr></thead>
          <tbody>{list.map((i) => (
            <tr key={i.id} className="click" onClick={() => onOpen(i)}>
              {selectable && <td onClick={(e) => e.stopPropagation()}><input type="checkbox" checked={sel.includes(i.id)} onChange={() => setSel(sel.includes(i.id) ? sel.filter((x) => x !== i.id) : [...sel, i.id])} /></td>}
              <td className="small"><b>{i.business_name}</b>{i.channel_name && <div><span className="chan" style={{ background: i.channel_color }}>{i.channel_name}</span></div>}</td>
              {cols.map(([l, fn]) => <td key={l}>{fn(i)}</td>)}
              <td><Stage s={i.stage} />{i.locked_until && i.locked_until >= new Date().toISOString().slice(0, 10) && <div className="small muted">🔒 até {i.locked_until.split('-').reverse().slice(0, 2).join('/')}</div>}</td>
              <td className="small muted">{fmtDateTime(i.updated_at)}</td>
            </tr>
          ))}</tbody>
        </table>
      )}
    </div>
  );
}
function History({ h }) {
  return <details className="small gc-hist"><summary>Histórico ({(h || []).length})</summary>{[...(h || [])].reverse().map((x, k) => <div key={k}><span className="muted">{fmtDateTime(x.at)} · {x.by}</span> — {x.what}</div>)}</details>;
}

// escolher anúncios da planilha para entrar numa fila
function PickAds({ tab, title, onClose, extra }) {
  const { data } = useData('/ads');
  const [sel, setSel] = useState([]);
  const [q, setQ] = useState('');
  const [only, setOnly] = useState('semid');
  const [palavras, setPalavras] = useState('');
  const [contexto, setContexto] = useState('');
  if (!data) return <Modal title={title} onClose={onClose}><Loading /></Modal>;
  const qq = q.trim().toLowerCase();
  const list = data.ads.filter((a) => (only === 'todos' || !a.ad_code) && (!qq || `${a.sku} ${a.title} ${a.ad_code}`.toLowerCase().includes(qq))).slice(0, 400);
  const save = async () => {
    try { const r = await api('/gc/items', { method: 'POST', body: { tab, ad_ids: sel, palavras, contexto } }); emitLocal(); toast(`${r.created} item(ns) na fila`, 'success'); onClose(); } catch (e) { toast(e.message, 'error'); }
  };
  return (
    <Modal title={title} wide onClose={onClose} footer={<><span className="muted small grow">{sel.length} escolhido(s)</span><button className="btn" onClick={onClose}>Cancelar</button><button className="btn primary" disabled={!sel.length} onClick={save}>Colocar na fila</button></>}>
      <div className="row gap wrap" style={{ marginBottom: 8 }}>
        <input placeholder="Buscar SKU, título ou ID…" value={q} onChange={(e) => setQ(e.target.value)} style={{ flex: 1 }} />
        <div className="mini-seg">{[['semid', 'Sem ID (a criar)'], ['todos', 'Todos']].map(([k, l]) => <button key={k} className={only === k ? 'on' : ''} onClick={() => setOnly(k)}>{l}</button>)}</div>
      </div>
      <div className="gc-pick">
        {list.map((a) => (
          <label key={a.id} className="check small"><input type="checkbox" checked={sel.includes(a.id)} onChange={() => setSel(sel.includes(a.id) ? sel.filter((x) => x !== a.id) : [...sel, a.id])} />
            <b>{a.sku || '—'}</b> <span className="ellip">{a.title || 'sem título'}</span> <span className="muted">{a.ad_code || 'sem ID'}</span></label>
        ))}
        {!list.length && <p className="muted small">Nenhum anúncio com esse filtro (escolha o cliente no seletor do topo para ver só os dele).</p>}
      </div>
      {extra && (<>
        <Field label="Palavras-chave da JoomPulse (opcional, separadas por vírgula)"><textarea rows={2} value={palavras} onChange={(e) => setPalavras(e.target.value)} placeholder="Ex.: bateria moto 12v, bateria 5ah, bateria selada" /></Field>
        <Field label="Informações do produto para o Claude (opcional)"><textarea rows={3} value={contexto} onChange={(e) => setContexto(e.target.value)} placeholder="Marca, modelo, medidas, voltagem, garantia, diferenciais…" /></Field>
      </>)}
    </Modal>
  );
}

// ================= ANÚNCIOS =================
function TabAnuncios({ one }) {
  const items = useItems('anuncio');
  const palavras = useItems('palavra');
  const [sel, setSel] = useState([]);
  const [hide, setHide] = useState(true);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(null);
  const [adding, setAdding] = useState(false);
  const [kw, setKw] = useState(false);
  const go = async () => {
    const r = await run('anuncio_pipeline', sel, setBusy);
    if (r) { const c = (k) => r.report.filter((x) => x.stage === k).length; toast(`Aprovados: ${c('aprovado')} · reprovados pelo Grok: ${c('reprovado_grok')} · furaram regra: ${c('regra_falhou')}${r.report.some((x) => x.erro) ? ' · com erro: ' + r.report.filter((x) => x.erro).length : ''}`, 'success'); setSel([]); }
  };
  return (
    <div>
      <Flow steps={[['ia', 'Claude escreve', 'título, descrição em 5 blocos, ficha e variações com as palavras da JoomPulse'], ['app', 'App checa o básico', 'título ≤ 60, sem palavra proibida, ficha com Marca/Modelo — furou, volta pro Claude'], ['ia', 'Grok faz o double check', 'só a ficha + padrões, 10 por vez: aprovado ou reprovado + motivo'], ['app', 'App sobe na API', 'só os aprovados, em lote (desligado no piloto)'], ['app', 'Anúncio no ar', 'ID gravado na planilha de Anúncios']]} />
      <Legend />
      <div className="row gap wrap gc-bar">
        <button className="btn primary" onClick={() => setAdding(true)}><Icon name="plus" size={14} /> Colocar anúncios na fila</button>
        <button className="btn" disabled={!sel.length || busy} onClick={go}>{busy ? 'Rodando… (pode levar alguns minutos)' : `Rodar Claude → regras → Grok (${sel.length})`}</button>
        <span className="grow" />
        <button className="btn" onClick={() => setKw(true)}>Reanálise de palavras-chave</button>
      </div>
      <Queue items={items.data} sel={sel} setSel={setSel} selectable onOpen={setOpen} hideDone={hide} setHideDone={setHide} doneStages={['no_ar']}
        cols={[['SKU', (i) => <span className="mono">{i.sku || '—'}</span>], ['Título', (i) => <span className="small">{i.data?.draft?.titulo ? <><b>{i.data.draft.titulo}</b> <span className="muted">({i.data.draft.titulo.length})</span></> : <span className="muted">{i.title}</span>}</span>],
          ['Motivo', (i) => <span className="small muted">{i.stage === 'reprovado_grok' ? i.data?.grok_motivo : i.stage === 'regra_falhou' ? (i.data?.regras || []).join('; ') : ''}</span>], ['Tent.', (i) => i.attempts || '']]} />
      {palavras.data?.some((p) => !['descartado', 'aprovada', 'recusada'].includes(p.stage)) && <PalavrasQueue items={palavras.data} />}
      {adding && <PickAds tab="anuncio" title="Colocar anúncios na fila do Claude" extra onClose={() => setAdding(false)} />}
      {open && <AnuncioItem it={open} onClose={() => setOpen(null)} />}
      {kw && <Reanalise one={one} onClose={() => setKw(false)} />}
    </div>
  );
}
function AnuncioItem({ it, onClose }) {
  const d = it.data || {};
  const [dr, setDr] = useState(() => ({ titulo: d.draft?.titulo || '', descricao: d.draft?.descricao || '', ficha: JSON.stringify(d.draft?.ficha || {}, null, 1) }));
  const [code, setCode] = useState('');
  const saveDraft = async (extra = {}) => {
    let ficha; try { ficha = JSON.parse(dr.ficha || '{}'); } catch { return toast('Ficha técnica com formato inválido', 'error'); }
    if (await patch(it.id, { data: { draft: { ...(d.draft || {}), titulo: dr.titulo, descricao: dr.descricao, ficha } }, what: 'Rascunho editado à mão', ...extra }, 'Salvo')) onClose();
  };
  return (
    <Modal title={`${it.sku || ''} · ${it.business_name}${it.channel_name ? ' · ' + it.channel_name : ''}`} wide onClose={onClose} footer={<>
      <button className="btn danger" onClick={async () => { if (await patch(it.id, { stage: 'descartado' })) onClose(); }}>Descartar</button>
      <span className="grow" />
      <button className="btn" onClick={() => saveDraft()}>Salvar rascunho</button>
      {['regra_falhou', 'reprovado_grok', 'double_check'].includes(it.stage) && <button className="btn" onClick={() => saveDraft({ stage: 'aprovado', what: 'Aprovado manualmente' })}>Aprovar manualmente</button>}
    </>}>
      <p><Stage s={it.stage} /> {it.stage === 'reprovado_grok' && <span className="small">Grok: {d.grok_motivo}</span>}{it.stage === 'regra_falhou' && <span className="small">{(d.regras || []).join('; ')}</span>}</p>
      <Field label={`Título (${dr.titulo.length}/60)`}><input value={dr.titulo} onChange={(e) => setDr({ ...dr, titulo: e.target.value })} className={dr.titulo.length > 60 ? 'bad' : ''} /></Field>
      <Field label="Descrição"><textarea rows={8} value={dr.descricao} onChange={(e) => setDr({ ...dr, descricao: e.target.value })} /></Field>
      <Field label="Ficha técnica (JSON)"><textarea rows={4} value={dr.ficha} onChange={(e) => setDr({ ...dr, ficha: e.target.value })} style={{ fontFamily: 'ui-monospace, monospace', fontSize: 12 }} /></Field>
      {d.draft?.variacoes?.length > 0 && <p className="small"><b>Variações:</b> {JSON.stringify(d.draft.variacoes)}</p>}
      {d.palavras && <p className="small"><b>Palavras-chave:</b> {d.palavras}</p>}
      {it.stage === 'aprovado' && (
        <div className="gc-live">
          <b>Marcar como no ar</b> <span className="muted small">(piloto: suba no marketplace e cole o ID; o título e o ID vão para a planilha de Anúncios)</span>
          <div className="row gap"><input placeholder="ID do anúncio (ex.: MLB123…)" value={code} onChange={(e) => setCode(e.target.value)} /><button className="btn primary" onClick={async () => { if (await patch(it.id, { stage: 'no_ar', ad_code: code, what: `No ar${code ? ' · ' + code : ''}` }, 'Anúncio no ar')) onClose(); }}>No ar</button></div>
        </div>
      )}
      <History h={it.history} />
    </Modal>
  );
}
// reanálise: lista enxuta da JoomPulse → app cruza com os títulos → Grok decide → Claude reescreve
function Reanalise({ one, onClose }) {
  const { data } = useData('/ads');
  const [raw, setRaw] = useState('');
  const [busy, setBusy] = useState(false);
  const rows = raw.split('\n').map((l) => l.split(/[;\t,]/).map((x) => x.trim())).filter((r) => r[0]).map(([p, vol, tend]) => ({ p, vol: Number(String(vol || '').replace(/\D/g, '')) || 0, tend: (tend || '').toLowerCase() }));
  const up = rows.filter((r) => /alta|sub|\+|↑|up/.test(r.tend) || !r.tend);
  const down = rows.filter((r) => /baixa|ca[ií]|-|↓|down/.test(r.tend));
  const changes = useMemo(() => {
    if (!data || !one) return [];
    return data.ads.filter((a) => a.ad_code && a.title).map((a) => {
      const t = a.title.toLowerCase();
      const missing = up.filter((r) => !t.includes(r.p.toLowerCase())).slice(0, 5);
      const fell = down.filter((r) => t.includes(r.p.toLowerCase()));
      return { a, missing, fell };
    }).filter((x) => x.missing.length || x.fell.length);
  }, [data, raw, one]); // eslint-disable-line
  const send = async () => {
    setBusy(true);
    try {
      const r = await api('/gc/items', { method: 'POST', body: { tab: 'palavra', business_id: one.id, items: changes.slice(0, 300).map(({ a, missing, fell }) => ({ sku: a.sku, title: a.title, channel_id: a.channel_id, data: { ad_id: a.id, titulo_atual: a.title, subiram: missing.map((r) => `${r.p} (${r.vol})`), cairam: fell.map((r) => r.p) } })) } });
      emitLocal(); toast(`${r.created} anúncio(s) com mudança de palavra — agora o Grok decide`, 'success'); onClose();
    } catch (e) { toast(e.message, 'error'); } finally { setBusy(false); }
  };
  return (
    <Modal title="Reanálise das palavras-chave (JoomPulse)" wide onClose={onClose} footer={<><span className="grow muted small">{changes.length} anúncio(s) com mudança</span><button className="btn" onClick={onClose}>Fechar</button><button className="btn primary" disabled={!one || !changes.length || busy} onClick={send}>Mandar para o Grok decidir</button></>}>
      <Flow steps={[['ia', 'Claude puxa da JoomPulse', 'lista enxuta: palavra, volume e tendência'], ['app', 'App cruza com os títulos', 'o que subiu e não está no anúncio, e o que caiu'], ['ia', 'Grok decide', 'aprova ou reprova cada troca'], ['ia', 'Claude reescreve', 'o aprovado volta pro fluxo normal']]} />
      <p className="small muted">Toda semana: curva A. Todo mês: curvas B e C. Cole a lista que o Claude puxou da JoomPulse (no chat do Claude, com o conector JoomPulse), uma palavra por linha: <code>palavra; volume; tendência (alta/baixa)</code>.</p>
      {!one ? <p className="gc-warn">Escolha o cliente no seletor do topo.</p> : (<>
        <textarea rows={8} value={raw} onChange={(e) => setRaw(e.target.value)} placeholder={'bateria moto 12v; 5400; alta\nbateria selada 5ah; 2100; alta\nbateria titan; 900; baixa'} style={{ width: '100%' }} />
        <p className="small">{rows.length} palavra(s) · {up.length} subindo · {down.length} caindo</p>
        <div className="gc-pick">{changes.slice(0, 60).map(({ a, missing, fell }) => <div key={a.id} className="small"><b>{a.sku}</b> {a.title}<br /><span style={{ color: '#00854d' }}>+ {missing.map((r) => r.p).join(', ') || '—'}</span> <span style={{ color: '#d83a52' }}>− {fell.map((r) => r.p).join(', ') || '—'}</span></div>)}</div>
      </>)}
    </Modal>
  );
}
function PalavrasQueue({ items }) {
  const [busy, setBusy] = useState(false);
  const open = items.filter((p) => !['descartado', 'aprovada', 'recusada'].includes(p.stage));
  const approved = open.filter((p) => p.stage === 'aguardando_aprovacao');
  const toClaude = async () => {
    setBusy(true);
    try {
      for (const p of approved) {
        await api('/gc/items', { method: 'POST', body: { tab: 'anuncio', ad_ids: [p.data.ad_id], palavras: (p.data.subiram || []).map((x) => x.replace(/\s*\(\d+\)$/, '')).join(', ') } });
        await api(`/gc/items/${p.id}`, { method: 'PATCH', body: { stage: 'aprovada', what: 'Troca aprovada pelo Grok → foi pro Claude reescrever' } });
      }
      emitLocal(); toast(`${approved.length} anúncio(s) foram para o Claude reescrever`, 'success');
    } catch (e) { toast(e.message, 'error'); } finally { setBusy(false); }
  };
  return (
    <div className="card pad" style={{ marginTop: 12 }}>
      <div className="row gap wrap"><b>Reanálise de palavras-chave</b><span className="muted small">{open.length} em análise</span><span className="grow" />
        <button className="btn sm" disabled={busy} onClick={() => run('palavra_pick', open.filter((p) => ['sugerida'].includes(p.stage)).map((p) => p.id).slice(0, 30), setBusy)}>Grok decide ({open.filter((p) => p.stage === 'sugerida').length})</button>
        <button className="btn sm primary" disabled={busy || !approved.length} onClick={toClaude}>Mandar aprovadas para o Claude ({approved.length})</button></div>
      {open.slice(0, 50).map((p) => <div key={p.id} className="small gc-li"><Stage s={p.stage} /> <b>{p.sku}</b> {p.title} · <span style={{ color: '#00854d' }}>+ {(p.data.subiram || []).join(', ')}</span> {p.data.grok?.motivo && <span className="muted">· Grok: {p.data.grok.motivo}</span>}</div>)}
    </div>
  );
}

// ================= PROMOÇÕES E CUPONS =================
function TabPromo({ one }) {
  const { channels } = useApp();
  const coupons = useData('/gc/coupons');
  const items = useItems('promo');
  const ads = useData('/ads');
  const [c, setC] = useState({ channel_id: '', account_id: '', percent: 5, renew: 'diario', run_time: '00:05' });
  const [camp, setCamp] = useState({ campanha: '', desconto: 10 });
  const [sel, setSel] = useState([]);
  const [hide, setHide] = useState(true);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(null);
  const accs = (ads.data?.accounts || []).filter((a) => one && a.business_id === one.id && (!c.channel_id || a.channel_id === Number(c.channel_id)) && a.active);
  const addCoupon = async () => {
    try { await api('/gc/coupons', { method: 'POST', body: { ...c, business_id: one?.id } }); emitLocal(); toast('Cupom agendado', 'success'); } catch (e) { toast(e.message, 'error'); }
  };
  const calc = async () => {
    setBusy(true);
    try { const r = await api('/gc/promo/calc', { method: 'POST', body: camp }); emitLocal(); toast(`${r.cabem} SKU(s) cabem na margem · ${r.ficaram_fora} ficaram de fora (sem gastar token)`, 'success'); } catch (e) { toast(e.message, 'error'); } finally { setBusy(false); }
  };
  return (
    <div>
      <h3>Cupons — sem IA</h3>
      <Flow steps={[['app', 'Configuração do cliente', 'cupom pré-fixado (ex.: 5% renovando todo dia)'], ['app', 'App agenda e renova', 'no horário configurado'], ['app', 'App cria o cupom na API', 'Mercado Livre e Shopee · zero token']]} />
      <div className="card pad">
        {!one ? <p className="muted small">Escolha o cliente no seletor do topo para cadastrar cupons.</p> : (
          <div className="row gap wrap">
            <select value={c.channel_id} onChange={(e) => setC({ ...c, channel_id: e.target.value, account_id: '' })}><option value="">Canal…</option>{channels.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select>
            <select value={c.account_id} onChange={(e) => setC({ ...c, account_id: e.target.value })}><option value="">Conta…</option>{accs.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select>
            <label className="small">Desconto % <input type="number" style={{ width: 60 }} value={c.percent} onChange={(e) => setC({ ...c, percent: e.target.value })} /></label>
            <select value={c.renew} onChange={(e) => setC({ ...c, renew: e.target.value })}><option value="diario">Renova todo dia</option><option value="semanal">Toda semana</option><option value="mensal">Todo mês</option></select>
            <label className="small">às <input type="time" value={c.run_time} onChange={(e) => setC({ ...c, run_time: e.target.value })} /></label>
            <button className="btn primary" onClick={addCoupon}>Agendar cupom</button>
          </div>
        )}
        <table className="simple" style={{ marginTop: 10 }}>
          <tbody>{(coupons.data || []).map((x) => (
            <tr key={x.id}><td><b>{x.business_name}</b></td><td>{x.channel_name || '—'} · {x.account_name || 'conta principal'}</td><td><b>{Number(x.percent)}%</b> · {x.renew} às {x.run_time}</td>
              <td className="small muted">{x.last_run ? `${fmtDateTime(x.last_run)} — ${x.last_result}` : 'ainda não rodou'}</td>
              <td><label className="check small"><input type="checkbox" checked={x.active} onChange={async (e) => { await api(`/gc/coupons/${x.id}`, { method: 'PATCH', body: { active: e.target.checked } }); emitLocal(); }} /> ativo</label></td>
              <td><button className="icon-btn sm" onClick={async () => { if (confirm('Apagar este cupom?')) { await api(`/gc/coupons/${x.id}`, { method: 'PATCH', body: { remove: true } }); emitLocal(); } }}><Icon name="trash" size={13} /></button></td></tr>
          ))}</tbody>
        </table>
      </div>

      <h3>Central de promoção — IA só na decisão</h3>
      <Flow steps={[['app', 'App puxa as campanhas', 'abertas no Mercado Livre (API) — no piloto, informe a campanha'], ['app', 'App calcula a margem', 'de cada SKU contra a margem mínima do cliente; o que não cabe fica de fora'], ['ia', 'Grok escolhe', 'pela curva ABC e o momento do produto'], ['pessoa', 'Você aprova', 'mexe direto no caixa; recusou, volta pro Grok'], ['app', 'App ativa na API', 'só as aprovadas']]} />
      <div className="row gap wrap gc-bar">
        <input placeholder="Nome da campanha (ex.: Black Friday ML)" value={camp.campanha} onChange={(e) => setCamp({ ...camp, campanha: e.target.value })} style={{ width: 260 }} />
        <label className="small">Desconto % <input type="number" style={{ width: 60 }} value={camp.desconto} onChange={(e) => setCamp({ ...camp, desconto: e.target.value })} /></label>
        <button className="btn" disabled={busy} onClick={calc}>Calcular quem cabe na margem</button>
        <button className="btn" disabled={busy || !sel.length} onClick={() => run('promo_pick', sel, setBusy).then(() => setSel([]))}>Grok escolhe ({sel.length})</button>
        <span className="grow" /><span className="muted small">Margem mínima de cada cliente: aba Ads → objetivos</span>
      </div>
      <Queue items={items.data} sel={sel} setSel={setSel} selectable onOpen={setOpen} hideDone={hide} setHideDone={setHide} doneStages={['aprovada', 'recusada', 'nao_escolhida']}
        cols={[['SKU', (i) => <span className="mono">{i.sku || '—'}</span>], ['Produto', (i) => <span className="small ellip">{i.title}</span>], ['Campanha', (i) => <span className="small">{i.data.campanha} · {i.data.desconto}%</span>],
          ['Margem hoje → com desconto', (i) => <span className="small">{pct(i.data.margem_atual)} → <b>{pct(i.data.margem_com_desconto)}</b> <span className="muted">(mín. {pct(i.data.margem_min)})</span></span>], ['Fat. 30d', (i) => brl(i.data.fat30)], ['Grok', (i) => <span className="small muted">{i.data.grok?.motivo}</span>]]} />
      {open && <Decide it={open} onClose={() => setOpen(null)} okLabel="Aprovar promoção" okStage="aprovada" noStage="calculada" noLabel="Recusar (volta pro Grok)" />}
    </div>
  );
}
function Decide({ it, onClose, okLabel, okStage, noStage, noLabel, children }) {
  return (
    <Modal title={`${it.sku || ''} · ${it.title}`} wide onClose={onClose} footer={<>
      <button className="btn" onClick={async () => { if (await patch(it.id, { stage: 'descartado' })) onClose(); }}>Descartar</button><span className="grow" />
      <button className="btn" onClick={async () => { if (await patch(it.id, { stage: noStage, what: noLabel })) onClose(); }}>{noLabel}</button>
      <button className="btn primary" onClick={async () => { if (await patch(it.id, { stage: okStage, what: okLabel })) onClose(); }}>{okLabel}</button>
    </>}>
      <p><Stage s={it.stage} /></p>
      {children}
      <pre className="gc-json">{JSON.stringify(it.data, null, 1)}</pre>
      <History h={it.history} />
    </Modal>
  );
}

// ================= ADS =================
function TabAds() {
  const { businesses } = useApp();
  const items = useItems('ads');
  const targets = useData('/gc/targets');
  const [sel, setSel] = useState([]);
  const [hide, setHide] = useState(true);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(null);
  const tg = (id) => (targets.data || []).find((t) => t.business_id === id) || {};
  const saveT = async (bid, k, v) => { try { await api(`/gc/targets/${bid}`, { method: 'PUT', body: { ...tg(bid), [k]: v } }); emitLocal(); } catch (e) { toast(e.message, 'error'); } };
  const scan = async () => { setBusy(true); try { const r = await api('/gc/ads/scan', { method: 'POST' }); emitLocal(); toast(`${r.analisados} SKU(s) analisados · ${r.created} fugiram do objetivo`, 'success'); } catch (e) { toast(e.message, 'error'); } finally { setBusy(false); } };
  return (
    <div>
      <Flow steps={[['app', 'App puxa as métricas', 'ACOS, TACoS e ROAS contra o objetivo do cliente'], ['app', 'App monta a ficha', 'preço, estoque, conversão, qualidade, promoção, frete'], ['app', 'App marca o que fugiu', 'ACOS subindo, gasto sem venda, curva A sem verba'], ['pessoa', 'Você aprova a contenção', 'subir ROAS, cortar verba ou tirar o SKU'], ['ia', 'Grok acha a causa raiz', 'campanha ou produto → fluxo certo']]} />
      <div className="gc-rules small">O app <b>nunca</b> mexe no gasto sozinho. Depois de qualquer mudança o SKU fica <b>travado 7 dias</b>. ACOS máximo de equilíbrio = margem antes do Ads (usado quando o cliente não tem ACOS máximo definido).</div>
      <div className="card table-wrap" style={{ marginBottom: 12 }}>
        <table className="simple"><thead><tr><th>Objetivos do cliente</th><th>ACOS máx. %</th><th>TACoS máx. %</th><th>ROAS mín.</th><th>Margem mín. % (promoções)</th></tr></thead>
          <tbody>{businesses.map((b) => (
            <tr key={b.id}><td><b>{b.name}</b></td>{['acos_max', 'tacos_max', 'roas_min', 'margem_min'].map((k) => (
              <td key={k}><input type="number" step="0.1" style={{ width: 80 }} defaultValue={tg(b.id)[k] ?? ''} key={`${b.id}-${k}-${tg(b.id)[k]}`} onBlur={(e) => String(e.target.value) !== String(tg(b.id)[k] ?? '') && saveT(b.id, k, e.target.value)} /></td>
            ))}</tr>
          ))}</tbody></table>
      </div>
      <div className="row gap wrap gc-bar">
        <button className="btn primary" disabled={busy} onClick={scan}>Analisar agora (últimos 30 dias)</button>
        <button className="btn" disabled={busy || !sel.length} onClick={() => run('ads_causa', sel, setBusy).then(() => setSel([]))}>Grok: causa raiz ({sel.length})</button>
      </div>
      <Queue items={items.data} sel={sel} setSel={setSel} selectable onOpen={setOpen} hideDone={hide} setHideDone={setHide} doneStages={['aplicado', 'recusada']}
        cols={[['SKU', (i) => <span className="mono">{i.sku || '—'}</span>], ['O que fugiu', (i) => <span className="small">{(i.data.flags || []).join(' · ')}</span>],
          ['ACOS / TACoS / ROAS', (i) => <span className="small">{pct(i.data.acos)} / {pct(i.data.tacos)} / {i.data.roas ? i.data.roas.toFixed(1) : '—'}</span>], ['Curva', (i) => i.data.curva || '—'],
          ['Grok', (i) => <span className="small">{i.data.grok ? `${i.data.grok.causa} → ${i.data.grok.fluxo}` : <span className="muted">—</span>}</span>]]} />
      {open && (
        <Decide it={open} onClose={() => setOpen(null)} okLabel="Aprovar contenção (trava 7 dias)" okStage="aplicado" noStage="recusada" noLabel="Recusar">
          <div className="gc-live"><b>Sugestão do app:</b> {open.data.sugestao}{open.data.grok?.sugestao && <><br /><b>Grok:</b> {open.data.grok.motivo} — {open.data.grok.sugestao}</>}
            {open.data.grok?.fluxo === 'anuncio' && <div><button className="btn sm" onClick={async () => { await api('/gc/items', { method: 'POST', body: { tab: 'anuncio', ad_ids: [open.ad_id], contexto: `Ads: ${open.data.grok.motivo}` } }); emitLocal(); toast('Mandado para o Claude reescrever (aba Anúncios)', 'success'); }}>Mandar o anúncio para o Claude reescrever</button></div>}
            {open.data.grok?.fluxo === 'preco' && <p className="small">→ Leve este SKU para a central de promoção (aba Promoções e cupons).</p>}
            {open.data.grok?.fluxo === 'estoque' && <p className="small">→ Alerta de reposição: avise o cliente do estoque.</p>}
          </div>
        </Decide>
      )}
    </div>
  );
}

// ================= FOTOS =================
function TabFotos({ one }) {
  const items = useItems('foto');
  const [hide, setHide] = useState(true);
  const [open, setOpen] = useState(null);
  const [adding, setAdding] = useState(false);
  return (
    <div>
      <Flow steps={[['ia', 'Claude acha os argumentos', 'avaliações 1–3★ e perguntas dos líderes → roteiro'], ['app', 'App puxa o padrão da categoria', 'modelo de fotos já aprovado'], ['ia', 'Grok gera a capa', 'fundo branco, padrão da categoria'], ['pessoa', 'Você aprova a capa', 'se errar, trava aqui e só a capa é refeita'], ['ia', 'Grok gera as outras fotos', '9 a 10 por anúncio, na trilha'], ['app', 'Drive do cliente → anúncio', 'pasta por SKU; sobe pela API']]} />
      <p className="small muted">Trilha: 1 Capa (1200×1200, fundo branco, produto ~95%) · 2 Ambientada · 3 Benefícios · 4 Quebra de objeção · 5 Detalhes/medidas · 6 Benefícios do produto · 7 Como usar · 8 Embalagem. Sem logo, marca d'água, QR code, contato ou selos. Compare o <b>custo por foto aprovada</b>.</p>
      <div className="row gap gc-bar"><button className="btn primary" onClick={() => setAdding(true)}><Icon name="plus" size={14} /> Nova trilha de fotos</button></div>
      <Queue items={items.data} sel={[]} setSel={() => {}} onOpen={setOpen} hideDone={hide} setHideDone={setHide} doneStages={['concluido']}
        cols={[['SKU', (i) => <span className="mono">{i.sku || '—'}</span>], ['Produto', (i) => <span className="small">{i.title}</span>], ['Fotos', (i) => <span className="small">{(i.files || []).length} geradas · {(i.files || []).filter((f) => f.status === 'aprovada').length} aprovadas</span>]]} />
      {adding && <NewSimple tab="foto" one={one} title="Nova trilha de fotos" fields={[['categoria', 'Categoria (ex.: Baterias)'], ['avaliacoes', 'Avaliações 1–3★ e perguntas dos concorrentes (cole aqui)', 5], ['padrao', 'Padrão de fotos da categoria (se já existir)', 3]]} onClose={() => setAdding(false)} />}
      {open && <FotoItem it={(items.data || []).find((x) => x.id === open.id) || open} onClose={() => setOpen(null)} />}
    </div>
  );
}
function NewSimple({ tab, one, title, fields, onClose }) {
  const [f, setF] = useState({ sku: '', title: '' });
  if (!one) return <Modal title={title} onClose={onClose}><p className="gc-warn">Escolha o cliente no seletor do topo.</p></Modal>;
  const save = async () => {
    const data = Object.fromEntries(fields.map(([k]) => [k, f[k] || '']));
    try { await api('/gc/items', { method: 'POST', body: { tab, business_id: one.id, items: [{ sku: f.sku, title: f.title, data }] } }); emitLocal(); toast('Criado', 'success'); onClose(); } catch (e) { toast(e.message, 'error'); }
  };
  return (
    <Modal title={`${title} — ${one.name}`} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancelar</button><button className="btn primary" disabled={!f.title.trim()} onClick={save}>Criar</button></>}>
      <div className="row gap"><Field label="SKU"><input value={f.sku} onChange={(e) => setF({ ...f, sku: e.target.value })} /></Field><Field label="Produto *"><input value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></Field></div>
      {fields.map(([k, l, rows]) => <Field key={k} label={l}>{rows ? <textarea rows={rows} value={f[k] || ''} onChange={(e) => setF({ ...f, [k]: e.target.value })} /> : <input value={f[k] || ''} onChange={(e) => setF({ ...f, [k]: e.target.value })} />}</Field>)}
    </Modal>
  );
}
function FotoItem({ it, onClose }) {
  const [busy, setBusy] = useState(false);
  const d = it.data || {};
  const files = it.files || [];
  const cover = files.filter((f) => f.slot === '1');
  const setFile = async (id, status) => { await api(`/gc/files/${id}`, { method: 'PATCH', body: { status } }); emitLocal(); };
  return (
    <Modal title={`Fotos · ${it.sku || ''} ${it.title}`} wide onClose={onClose} footer={<><button className="btn" onClick={async () => { if (await patch(it.id, { stage: 'descartado' })) onClose(); }}>Descartar</button><span className="grow" /><button className="btn" onClick={onClose}>Fechar</button></>}>
      <p><Stage s={it.stage} /></p>
      <div className="row gap wrap gc-bar">
        <button className="btn" disabled={busy} onClick={() => run('foto_roteiro', [it.id], setBusy)}>1. Claude: argumentos e roteiro</button>
        <button className="btn" disabled={busy || !d.roteiro} onClick={() => run('foto_capa', [it.id], setBusy)}>2. Grok: gerar capa</button>
        {it.stage === 'aprovar_capa' && <button className="btn primary" onClick={async () => { for (const f of cover) await setFile(f.id, 'aprovada'); await patch(it.id, { stage: 'outras', what: 'Capa aprovada' }, 'Capa aprovada'); }}>3. Aprovar a capa</button>}
        {it.stage === 'aprovar_capa' && <button className="btn" onClick={async () => { for (const f of cover) await setFile(f.id, 'reprovada'); await patch(it.id, { stage: 'capa', what: 'Capa reprovada — gerar de novo' }); }}>Reprovar capa</button>}
        <button className="btn" disabled={busy || it.stage !== 'outras'} onClick={() => run('foto_outras', [it.id], setBusy)}>4. Grok: gerar as outras fotos</button>
        {it.stage === 'salvar_drive' && <button className="btn" onClick={() => patch(it.id, { stage: 'subir', what: 'Salvo no Drive do cliente' })}>5. Marcar como salvo no Drive</button>}
        {it.stage === 'subir' && <button className="btn primary" onClick={() => patch(it.id, { stage: 'concluido', what: 'Fotos no anúncio' })}>6. Marcar como no anúncio</button>}
        {busy && <span className="muted small">Gerando… pode levar alguns minutos</span>}
      </div>
      {d.roteiro && (
        <div className="small gc-live"><b>Argumentos:</b> {(d.roteiro.argumentos || []).join(' · ')}
          <ol>{(d.roteiro.fotos || []).map((f) => <li key={f.slot}><b>{f.titulo}</b> — {f.prompt}</li>)}</ol></div>
      )}
      <div className="gc-photos">
        {files.map((f) => (
          <div key={f.id} className={'gc-photo ' + f.status}>
            <a href={`/api/gc/files/${f.id}`} target="_blank" rel="noreferrer"><img src={`/api/gc/files/${f.id}`} alt={`Foto ${f.slot}`} /></a>
            <div className="small">Foto {f.slot} · {f.status} <a href={`/api/gc/files/${f.id}`} download={`${it.sku || 'foto'}-${f.slot}.jpg`}>baixar</a></div>
          </div>
        ))}
      </div>
      <History h={it.history} />
    </Modal>
  );
}

// ================= CLIPS =================
function TabClips({ one }) {
  const items = useItems('clip');
  const [hide, setHide] = useState(true);
  const [open, setOpen] = useState(null);
  const [adding, setAdding] = useState(false);
  return (
    <div>
      <Flow steps={[['ia', 'Claude faz a pesquisa', 'concorrentes e o que diferencia o nosso'], ['ia', 'Grok busca os vídeos', 'YouTube, TikTok, Instagram, Facebook — dá nota'], ['app', 'App guarda os links', 'dono, nota e status "pedir autorização"'], ['pessoa', 'Vocês pedem autorização', 'o app registra a resposta e o termo'], ['ia', 'Baixa e edita', 'só com autorização; padrão de clip do ML'], ['app', 'App salva e sobe', 'Drive do SKU e clip no anúncio']]} />
      <p className="small muted">Clip do ML: vertical 9:16, de 10 s a 1 min, sem preço, cupom, telefone, @ ou imagens do ML. Só vídeo próprio ou autorizado — o app só libera o download com a autorização registrada.</p>
      <div className="row gap gc-bar"><button className="btn primary" onClick={() => setAdding(true)}><Icon name="plus" size={14} /> Novo clip</button></div>
      <Queue items={items.data} sel={[]} setSel={() => {}} onOpen={setOpen} hideDone={hide} setHideDone={setHide} doneStages={['concluido']}
        cols={[['SKU', (i) => <span className="mono">{i.sku || '—'}</span>], ['Produto', (i) => <span className="small">{i.title}</span>], ['Vídeos', (i) => <span className="small">{(i.data.videos || []).length} achados · {(i.data.videos || []).filter((v) => v.status === 'autorizado').length} autorizados</span>]]} />
      {adding && <NewSimple tab="clip" one={one} title="Novo clip" fields={[['contexto', 'Informações do produto', 3]]} onClose={() => setAdding(false)} />}
      {open && <ClipItem it={(items.data || []).find((x) => x.id === open.id) || open} onClose={() => setOpen(null)} />}
    </div>
  );
}
function ClipItem({ it, onClose }) {
  const [busy, setBusy] = useState(false);
  const [nv, setNv] = useState({ url: '', dono: '' });
  const d = it.data || {};
  const vids = d.videos || [];
  const setV = async (k, change, what) => { const v = vids.map((x, i) => (i === k ? { ...x, ...change } : x)); await patch(it.id, { data: { videos: v }, what }); };
  return (
    <Modal title={`Clip · ${it.sku || ''} ${it.title}`} wide onClose={onClose} footer={<><button className="btn" onClick={async () => { if (await patch(it.id, { stage: 'descartado' })) onClose(); }}>Descartar</button><span className="grow" />
      {vids.some((v) => v.status === 'autorizado') && it.stage !== 'concluido' && <button className="btn primary" onClick={() => patch(it.id, { stage: 'concluido', what: 'Clip editado e no anúncio' })}>Marcar clip como no anúncio</button>}<button className="btn" onClick={onClose}>Fechar</button></>}>
      <p><Stage s={it.stage} /></p>
      <div className="row gap wrap gc-bar">
        <button className="btn" disabled={busy} onClick={() => run('clip_pesquisa', [it.id], setBusy)}>1. Claude: pesquisa e roteiro</button>
        <button className="btn" disabled={busy || !d.pesquisa} onClick={() => run('clip_videos', [it.id], setBusy)}>2. Grok: buscar e dar nota</button>
      </div>
      {d.pesquisa && <div className="small gc-live"><b>Diferenciais:</b> {(d.pesquisa.diferenciais || []).join(' · ')}<ol>{(d.pesquisa.roteiro || []).map((r, k) => <li key={k}><b>{r.tempo}</b> {r.cena}</li>)}</ol></div>}
      <table className="simple">
        <thead><tr><th>Vídeo</th><th>Dono</th><th>Nota</th><th>Autorização</th></tr></thead>
        <tbody>{vids.map((v, k) => (
          <tr key={k}>
            <td className="small">{v.status === 'autorizado' ? <a href={v.url} target="_blank" rel="noreferrer">{v.url}</a> : <span title="Download liberado só com autorização">{v.url}</span>}<div className="muted">{v.plataforma} · {v.motivo}</div></td>
            <td className="small">{v.dono}</td><td><b>{v.nota}</b></td>
            <td className="small">{v.status === 'autorizado' ? <span className="gc-st green">Autorizado</span> : v.status === 'recusado' ? <span className="gc-st gray">Recusado</span> : (<>
              <button className="link small" onClick={() => { const termo = prompt('Como foi a autorização? (ex.: e-mail de fulano em 05/12, aceita uso no ML)'); if (termo) setV(k, { status: 'autorizado', termo, autorizado_em: new Date().toISOString() }, `Autorização registrada: ${v.url}`); }}>registrar autorização</button> · <button className="link small" onClick={() => setV(k, { status: 'recusado' }, `Recusado: ${v.url}`)}>recusou</button></>)}
              {v.termo && <div className="muted">{v.termo}</div>}</td>
          </tr>
        ))}</tbody>
      </table>
      <div className="row gap" style={{ marginTop: 8 }}><input placeholder="Adicionar link de vídeo" value={nv.url} onChange={(e) => setNv({ ...nv, url: e.target.value })} style={{ flex: 1 }} /><input placeholder="Dono" value={nv.dono} onChange={(e) => setNv({ ...nv, dono: e.target.value })} />
        <button className="btn" disabled={!nv.url} onClick={async () => { await patch(it.id, { data: { videos: [...vids, { ...nv, nota: 0, status: 'pedir_autorizacao' }] }, stage: it.stage === 'pesquisa' || it.stage === 'buscar_videos' ? 'autorizacao' : it.stage, what: 'Vídeo adicionado à mão' }); setNv({ url: '', dono: '' }); }}>Adicionar</button></div>
      <History h={it.history} />
    </Modal>
  );
}

// ================= PESQUISA + FUNIL =================
const ETAPAS = [['a_subir', 'A subir', 'Oportunidade aprovada ou anúncio sem ID', 'Passa por Anúncios, Fotos e Clips', '—'], ['frio', 'Frio', '0 a 15 vendas em 30 dias', 'Fotos, título, ficha, clip', 'Visibilidade'],
  ['morno', 'Morno', 'Mais de 15 vendas', 'Avaliações, objeções, preço', 'Crescimento'], ['quente', 'Quente', 'Mais de 15 vendas e curva A', 'Estoque, Full, catálogo, margem', 'Rentabilidade']];
function TabFunil({ one }) {
  const funil = useData('/gc/funil');
  const items = useItems('oportunidade');
  const [raw, setRaw] = useState('');
  const [sel, setSel] = useState([]);
  const [hide, setHide] = useState(true);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(null);
  const [et, setEt] = useState('frio');
  const add = async () => {
    const lines = raw.split('\n').map((l) => l.split(/[;\t]/).map((x) => x.trim())).filter((r) => r[0]);
    try {
      await api('/gc/items', { method: 'POST', body: { tab: 'oportunidade', business_id: one?.id, items: lines.map(([titulo, categoria, faturamento, vendedores, preco, margem]) => ({ title: titulo, data: { categoria, faturamento_categoria: faturamento, vendedores, faixa_preco: preco, margem_estimada: margem } })) } });
      setRaw(''); emitLocal(); toast(`${lines.length} oportunidade(s) adicionada(s)`, 'success');
    } catch (e) { toast(e.message, 'error'); }
  };
  const approve = async (it) => {
    await api('/gc/items', { method: 'POST', body: { tab: 'anuncio', business_id: it.business_id, items: [{ title: it.title, data: { contexto: `Oportunidade aprovada: ${JSON.stringify(it.data).slice(0, 1500)}` } }] } });
    await patch(it.id, { stage: 'aprovada', what: 'Aprovada → entrou como anúncio a subir (aba Anúncios)' }, 'Aprovada — entrou na fila de Anúncios');
  };
  const rows = funil.data || [];
  const count = (k) => rows.filter((r) => r.etapa === k).length;
  return (
    <div>
      <h3>Funil de crescimento</h3>
      <div className="gc-funil">
        {ETAPAS.map(([k, l, crit, foco, ads]) => (
          <button key={k} className={'gc-et ' + k + (et === k ? ' on' : '')} onClick={() => setEt(k)}>
            <b>{l}</b><span className="gc-n">{funil.data ? count(k) : '…'}</span><small>{crit}</small><small>Foco: {foco}</small><small>Ads: {ads}</small>
          </button>
        ))}
      </div>
      <p className="small muted">Sem a posição de página do marketplace, a etapa é estimada pelas vendas dos últimos 30 dias e pela curva ABC. Anúncio que cai de etapa → investigar na aba Ads.
        Rotina: <b>seg</b> classifica · <b>ter</b> ajusta os frios · <b>qua</b> Ads por etapa (você aprova, trava 7 dias) · <b>qui</b> estoque e Full dos quentes · <b>sex</b> mede vendas, conversão, ACOS, TACoS e margem.</p>
      <div className="card table-wrap" style={{ maxHeight: 360, overflow: 'auto' }}>
        <table className="simple"><thead><tr><th>SKU</th><th>Anúncio</th><th>Vendas 30d</th><th>Faturamento</th><th>Conversão</th><th>Curva</th><th>TACoS</th></tr></thead>
          <tbody>{rows.filter((r) => r.etapa === et).sort((a, b) => b.fat - a.fat).slice(0, 300).map((r) => (
            <tr key={r.ad_id}><td className="mono">{r.sku || '—'}</td><td className="small ellip">{r.title} <span className="muted">{r.ad_code || 'sem ID'}</span></td><td>{Math.round(r.qty)}</td><td>{brl(r.fat)}</td><td>{pct(r.conversao)}</td><td>{r.curva || '—'}</td><td>{pct(r.tacos)}</td></tr>
          ))}</tbody></table>
      </div>

      <h3>Pesquisa de mercado (toda semana, por categoria)</h3>
      <Flow steps={[['ia', 'Claude puxa da JoomPulse', 'tendências, mais vendidos, segmentos com pouca concorrência'], ['app', 'App filtra pela conta', 'margem com custo real, reposição e concorrência'], ['ia', 'Grok escolhe as oportunidades', ''], ['pessoa', 'Você aprova', 'vira anúncio a subir — nunca sem aprovação']]} />
      {one ? (
        <div className="card pad">
          <p className="small muted" style={{ marginTop: 0 }}>Cole o que o Claude trouxe da JoomPulse, uma oportunidade por linha: <code>produto; categoria; faturamento da categoria; vendedores ativos x com venda; faixa de preço; margem estimada</code></p>
          <textarea rows={4} value={raw} onChange={(e) => setRaw(e.target.value)} style={{ width: '100%' }} placeholder="Balão metalizado número; Festas; R$ 1,2 mi; 340 x 120; R$ 15–25; 32%" />
          <div className="row gap" style={{ marginTop: 6 }}><button className="btn" disabled={!raw.trim()} onClick={add}>Adicionar oportunidades</button>
            <button className="btn" disabled={busy || !sel.length} onClick={() => run('oport_pick', sel, setBusy).then(() => setSel([]))}>Grok escolhe ({sel.length})</button></div>
        </div>
      ) : <p className="gc-warn">Escolha o cliente no seletor do topo para adicionar oportunidades.</p>}
      <Queue items={items.data} sel={sel} setSel={setSel} selectable onOpen={setOpen} hideDone={hide} setHideDone={setHide} doneStages={['aprovada', 'recusada', 'nao_escolhida']}
        cols={[['Oportunidade', (i) => <b className="small">{i.title}</b>], ['Categoria', (i) => <span className="small">{i.data.categoria}</span>], ['Dados', (i) => <span className="small muted">{[i.data.faturamento_categoria, i.data.vendedores, i.data.faixa_preco, i.data.margem_estimada].filter(Boolean).join(' · ')}</span>], ['Grok', (i) => <span className="small muted">{i.data.grok?.motivo}</span>]]} />
      {open && (
        <Modal title={open.title} wide onClose={() => setOpen(null)} footer={<><button className="btn" onClick={async () => { if (await patch(open.id, { stage: 'recusada', what: 'Recusada' })) setOpen(null); }}>Recusar</button><span className="grow" />
          <button className="btn primary" onClick={async () => { await approve(open); setOpen(null); }}>Aprovar → anúncio a subir</button></>}>
          <p><Stage s={open.stage} /></p><pre className="gc-json">{JSON.stringify(open.data, null, 1)}</pre><History h={open.history} />
        </Modal>
      )}
    </div>
  );
}
