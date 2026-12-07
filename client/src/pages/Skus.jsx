import React, { useState } from 'react';
import { api, toast, emitLocal, fmtDateFull , setActiveClient} from '../lib.js';
import { Icon, Empty, Loading } from '../ui.jsx';
import { useData } from '../lib.js';
import { useApp } from '../App.jsx';

export const isNew = (iso) => iso && Date.now() - new Date(iso).getTime() < 7 * 864e5;
const fileToData = (file) => new Promise((ok, fail) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = fail; r.readAsDataURL(file); });

// Catálogo de SKUs por cliente: planilha com SKU e descrição + quais canais ainda não têm anúncio
export default function SkuCatalog({ data, fixedBiz }) {
  const { businesses, channels, isAdmin } = useApp();
  const skuCount = (id) => new Set([...data.skus.filter((x) => x.business_id === id).map((x) => x.sku.toLowerCase()), ...data.ads.filter((a) => a.business_id === id && a.sku).map((a) => a.sku.trim().toLowerCase())]).size;
  const [bSel, setB] = useState('');
  const b = fixedBiz ? String(fixedBiz) : bSel || String((businesses.find((x) => skuCount(x.id)) || businesses[0])?.id || '');
  const [show, setShow] = useState('all');
  const [q, setQ] = useState('');
  const [add, setAdd] = useState({ sku: '', description: '' });
  const [busy, setBusy] = useState(false);
  const bid = Number(b);
  const chans = channels.filter((c) => data.accounts.some((a) => a.business_id === bid && a.channel_id === c.id && a.active));
  const ads = data.ads.filter((a) => a.business_id === bid);
  const cover = new Map();
  for (const a of ads) { const k = `${(a.sku || '').toLowerCase()}|${a.channel_id}`; cover.set(k, (cover.get(k) || 0) + 1); }
  // catálogo + todo SKU que já tem anúncio em algum canal (mesmo sem ter subido a planilha)
  const cat = data.skus.filter((s) => s.business_id === bid);
  const inCat = new Set(cat.map((s) => s.sku.toLowerCase()));
  const fromAds = new Map();
  for (const a of ads) { const k = (a.sku || '').trim().toLowerCase(); if (k && !inCat.has(k) && !fromAds.has(k)) fromAds.set(k, { id: null, business_id: bid, sku: a.sku.trim(), description: a.title, created_at: null, onlyAds: true }); }
  const skus = [...cat, ...fromAds.values()].sort((x, y) => x.sku.localeCompare(y.sku)).map((s) => {
    const miss = chans.filter((c) => !cover.get(`${s.sku.toLowerCase()}|${c.id}`));
    return { ...s, miss, novo: isNew(s.created_at) };
  });
  const qn = q.trim().toLowerCase();
  const list = skus.filter((s) => (show === 'all' || (show === 'miss' ? s.miss.length : s.novo)) && (!qn || `${s.sku} ${s.description || ''}`.toLowerCase().includes(qn)));
  const totalMiss = skus.reduce((a, s) => a + s.miss.length, 0);
  const call = async (path, body, okMsg) => {
    setBusy(true);
    try { const r = await api(path, { method: 'POST', body }); if (okMsg) toast(okMsg(r), 'success'); emitLocal(); return r; }
    catch (e) { toast(e.message, 'error'); return null; } finally { setBusy(false); }
  };
  const upload = async (e) => {
    const f = e.target.files[0]; e.target.value = '';
    if (!f) return;
    await call('/skus/import', { business_id: bid, filename: f.name, data: await fileToData(f) }, (r) => `Planilha lida: ${r.novos} SKU(s) novo(s), ${r.atualizados} atualizado(s), ${r.iguais} sem mudança · ${r.anuncios_criados} anúncio(s) vazio(s) criado(s) nos canais que faltavam`);
  };
  const createAds = (items) => {
    if (!items.length) return;
    if (items.length > 1 && !confirm(`Criar ${items.length} anúncio(s) pendente(s) (sem link do anúncio e sem Drive) na planilha de Anúncios?`)) return;
    call('/skus/create-ads', { business_id: bid, items }, (r) => `${r.created} anúncio(s) criado(s) como pendentes`);
  };
  const patch = async (s, body) => { try { await api(`/skus/${s.id}`, { method: 'PATCH', body }); emitLocal(); } catch (e) { toast(e.message, 'error'); } };

  return (
    <div>
      {!fixedBiz && <div className="biz-chips" style={{ marginBottom: 10 }}>
        {businesses.map((x) => <button key={x.id} className={String(b) === String(x.id) ? 'on' : ''} style={{ '--c': x.color }} onClick={() => setB(String(x.id))}><i />{x.name} <small>{skuCount(x.id)} SKU(s)</small></button>)}
      </div>}
      <div className="row gap wrap" style={{ marginBottom: 10 }}>
        <label className="btn primary"><Icon name="download" size={15} /> Subir planilha (SKU e Descrição)<input type="file" accept=".xlsx,.csv,.txt" hidden onChange={upload} disabled={busy || !bid} /></label>
        <span className="muted small grow">A planilha precisa das colunas <b>SKU</b> e <b>Descrição</b>. Ao subir, cada SKU ganha um anúncio vazio (sem link e sem Drive) em todo canal ativo do cliente onde ainda não tem. Pode subir de novo: SKUs novos entram, os que já existem só atualizam a descrição.</span>
      </div>
      <div className="ads-kpis" style={{ marginBottom: 10 }}>
        <div className="kp"><small>SKUs</small><b>{skus.length}</b>{fromAds.size > 0 && <span>{fromAds.size} só nos anúncios</span>}</div>
        <div className="kp click" style={{ '--kc': '#a25ddc' }} onClick={() => setShow(show === 'new' ? 'all' : 'new')}><small>Novos (7 dias)</small><b>{skus.filter((s) => s.novo).length}</b></div>
        <div className="kp click" style={{ '--kc': '#e2445c' }} onClick={() => setShow(show === 'miss' ? 'all' : 'miss')}><small>SKUs com anúncio faltando</small><b>{skus.filter((s) => s.miss.length).length}</b></div>
        <div className="kp" style={{ '--kc': '#fdab3d' }}><small>Anúncios faltando</small><b>{totalMiss}</b><span>em {chans.length} canal(is)</span></div>
      </div>
      {!chans.length && <p className="warn-txt small">Este cliente ainda não tem canais ativos — ligue os canais em "Canais dos clientes" para ver o que falta em cada um.</p>}
      <div className="row gap wrap" style={{ marginBottom: 8 }}>
        <div className="mini-seg">{[['all', 'Todos'], ['miss', 'Com anúncio faltando'], ['new', 'Novos']].map(([k, l]) => <button key={k} className={show === k ? 'on' : ''} onClick={() => setShow(k)}>{l}</button>)}</div>
        <input placeholder="Buscar SKU ou descrição…" value={q} onChange={(e) => setQ(e.target.value)} style={{ width: 240 }} />
        <span className="grow" />
        {totalMiss > 0 && <button className="btn" disabled={busy} onClick={() => createAds(list.flatMap((s) => s.miss.map((c) => ({ sku: s.sku, channel_id: c.id }))))}>Criar anúncios pendentes para as faltas da lista ({list.reduce((a, s) => a + s.miss.length, 0)})</button>}
      </div>
      <div className="sheet-wrap" style={{ maxHeight: 'calc(100vh - 380px)' }}>
        <table className="sheet sku-sheet">
          <thead><tr>
            <th style={{ width: 150 }}>SKU</th><th style={{ width: 320 }}>Descrição</th><th style={{ width: 110 }}>Adicionado</th>
            {chans.map((c) => <th key={c.id} style={{ width: 104, textAlign: 'center' }}><span className="chan" style={{ background: c.color }}>{c.name}</span></th>)}
            {isAdmin && <th style={{ width: 40 }} />}
          </tr></thead>
          <tbody>
            <tr className="add-row">
              <td><input className="cell-in mono" placeholder="+ novo SKU" value={add.sku} onChange={(e) => setAdd({ ...add, sku: e.target.value })} onKeyDown={(e) => e.key === 'Enter' && document.getElementById('sku-add-desc')?.focus()} /></td>
              <td><input id="sku-add-desc" className="cell-in" placeholder="Descrição (Enter para salvar)" value={add.description} onChange={(e) => setAdd({ ...add, description: e.target.value })}
                onKeyDown={async (e) => { if (e.key === 'Enter' && add.sku.trim()) { await call('/skus', { business_id: bid, ...add }, (r) => `SKU adicionado · ${r.anuncios_criados} anúncio(s) vazio(s) criado(s)`); setAdd({ sku: '', description: '' }); } }} /></td>
              <td colSpan={chans.length + 1 + (isAdmin ? 1 : 0)} className="muted small">{add.sku.trim() && 'Enter para adicionar'}</td>
            </tr>
            {list.map((s) => (
              <tr key={s.id} className={s.miss.length ? 'has-pend' : ''}>
                <td><span className="sku-cell"><span className="mono">{s.sku}</span>{s.novo && <span className="novo-tag">NOVO</span>}{s.onlyAds && <span className="ads-only-tag" title="Este SKU tem anúncio, mas não está na planilha de SKUs do cliente">só anúncios</span>}</span></td>
                <td>{s.id ? <DescCell value={s.description} onSave={(v) => patch(s, { description: v })} /> : <span className="small ellip muted" title={s.description || ''}>{s.description || '—'}</span>}</td>
                <td className="small muted">{fmtDateFull((s.created_at || '').slice(0, 10))}</td>
                {chans.map((c) => {
                  const n = cover.get(`${s.sku.toLowerCase()}|${c.id}`) || 0;
                  return <td key={c.id} style={{ textAlign: 'center' }} className={n ? '' : 'miss'}>
                    {n ? <span className="cov-ok" title={`${n} anúncio(s) neste canal`}>✓{n > 1 ? ` ${n}` : ''}</span>
                      : <button className="cov-miss" title="Criar anúncio pendente (sem link do anúncio e sem Drive)" disabled={busy} onClick={() => createAds([{ sku: s.sku, channel_id: c.id }])}>Falta +</button>}
                  </td>;
                })}
                {isAdmin && <td>{s.id && <button className="icon-mini" title="Tirar este SKU do catálogo (os anúncios continuam)" onClick={() => confirm(`Tirar o SKU ${s.sku} do catálogo? Os anúncios dele continuam na planilha.`) && patch(s, { archived: true })}>✕</button>}</td>}
              </tr>
            ))}
          </tbody>
        </table>
        {!list.length && <Empty>{skus.length ? 'Nenhum SKU com esse filtro.' : 'Nenhum SKU ainda — suba a planilha com SKU e Descrição.'}</Empty>}
      </div>
    </div>
  );
}

function DescCell({ value, onSave }) {
  const [v, setV] = useState(value || '');
  return <input className="cell-in" value={v} onChange={(e) => setV(e.target.value)} onBlur={() => v.trim() !== (value || '') && onSave(v.trim() || null)} onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()} />;
}

// Produtos por canal: vem da planilha de Anúncios — o mesmo SKU está no ar num canal e falta em outro
const ACC_KEY = (c, a) => (a ? `a${a}` : `c${c}`);
const accOf = (k) => (k[0] === 'a' ? Number(k.slice(1)) : undefined);
export function ProductsPage() {
  const { data } = useData('/ads', [], { live: ['ads', 'changed'] });
  const { businesses, channels } = useApp();
  const [bSel, setB] = useState(() => { try { return localStorage.getItem('prod.biz') || ''; } catch { return ''; } });
  const [byAcc, setByAcc] = useState(false);
  const [show, setShow] = useState('miss');
  const [only, setOnly] = useState('');
  const [q, setQ] = useState('');
  const [cat, setCat] = useState(false);
  const [busy, setBusy] = useState(false);
  if (!data) return <Loading />;

  const skuSet = (id) => new Set(data.ads.filter((a) => a.business_id === id && a.sku?.trim()).map((a) => a.sku.trim().toLowerCase()));
  const counts = new Map(businesses.map((x) => [x.id, skuSet(x.id).size]));
  const b = businesses.length === 1 ? String(businesses[0].id) : ''; // cliente vem do seletor do topo
  const pick = (v) => { setB(v); setOnly(''); try { localStorage.setItem('prod.biz', v); } catch { /* */ } };
  const bid = Number(b);
  const ads = data.ads.filter((a) => a.business_id === bid && a.sku?.trim());
  const accName = new Map(data.accounts.map((a) => [a.id, a.name]));
  // colunas: canais (ou contas) onde o cliente tem anúncio ou conta ativa
  const colsMap = new Map();
  const addCol = (chId, accId) => {
    const ch = channels.find((c) => c.id === chId); if (!ch) return;
    const k = byAcc ? ACC_KEY(chId, accId) : ACC_KEY(chId);
    if (!colsMap.has(k)) colsMap.set(k, { k, ch, label: byAcc && accId ? accName.get(accId) || 'Conta' : null });
  };
  for (const a of data.accounts) if (a.business_id === bid && a.active) addCol(a.channel_id, a.id);
  for (const a of ads) addCol(a.channel_id, a.account_id);
  const cols = [...colsMap.values()].sort((x, y) => x.ch.name.localeCompare(y.ch.name) || String(x.label).localeCompare(String(y.label)));
  // por SKU: em cada coluna, os anúncios (com ID = está na plataforma; sem ID = só cadastrado)
  const desc = new Map(data.skus.filter((x) => x.business_id === bid).map((x) => [x.sku.toLowerCase(), x.description]));
  const rows = new Map();
  for (const a of ads) {
    const key = a.sku.trim().toLowerCase();
    const r = rows.get(key) || { sku: a.sku.trim(), title: desc.get(key) || null, cells: {} };
    if (!r.title && a.title) r.title = a.title;
    const ck = byAcc ? ACC_KEY(a.channel_id, a.account_id) : ACC_KEY(a.channel_id);
    (r.cells[ck] = r.cells[ck] || []).push(a);
    rows.set(key, r);
  }
  const live = (l) => (l || []).filter((a) => a.ad_code);
  const list0 = [...rows.values()].map((r) => {
    const st = Object.fromEntries(cols.map((c) => [c.k, live(r.cells[c.k]).length ? 'ok' : r.cells[c.k]?.length ? 'noid' : 'miss']));
    const inN = cols.filter((c) => st[c.k] === 'ok').length;
    return { ...r, st, inN, missCols: cols.filter((c) => st[c.k] !== 'ok') };
  }).sort((x, y) => y.inN - x.inN || x.sku.localeCompare(y.sku));
  const qn = q.trim().toLowerCase();
  const list = list0.filter((r) => (show === 'all' || (r.missCols.length && r.inN > 0))
    && (!only || r.st[only] !== 'ok')
    && (!qn || `${r.sku} ${r.title || ''}`.toLowerCase().includes(qn)));
  const missIn = (k) => list0.filter((r) => r.inN > 0 && r.st[k] !== 'ok').length;
  const full = list0.filter((r) => cols.length && r.inN === cols.length).length;

  const call = async (path, body, okMsg) => {
    setBusy(true);
    try { const r = await api(path, { method: 'POST', body }); if (okMsg) toast(okMsg(r), 'success'); emitLocal(); return r; }
    catch (e) { toast(e.message, 'error'); return null; } finally { setBusy(false); }
  };
  const createAds = (items) => {
    if (!items.length) return;
    if (items.length > 1 && !confirm(`Criar ${items.length} anúncio(s) pendente(s) (sem ID e sem Drive) na planilha de Anúncios, para a equipe cadastrar?`)) return;
    call('/skus/create-ads', { business_id: bid, items }, (r) => `${r.created} anúncio(s) pendente(s) criado(s) em Anúncios`);
  };
  const missItems = (rs) => rs.flatMap((r) => r.missCols.filter((c) => r.st[c.k] === 'miss' && (!only || c.k === only)).map((c) => ({ sku: r.sku, channel_id: c.ch.id, account_id: accOf(c.k) })))
    .filter((x, i, arr) => arr.findIndex((y) => y.sku === x.sku && y.channel_id === x.channel_id && y.account_id === x.account_id) === i);
  const toCreate = missItems(list);

  return (
    <div>
      <div className="page-head">
        <div><h1>Produtos por canal</h1><p className="muted">Vem da planilha de Anúncios: o que está no ar num canal e falta em outro, por cliente</p></div>
      </div>
      <div className="card pad">
        {businesses.length > 1 ? (
          <div className="pick-client">
            <b>Escolha o cliente no seletor do topo</b> — esta tela compara os canais de um cliente por vez.
            <div className="biz-chips" style={{ marginTop: 8 }}>
              {businesses.map((x) => <button key={x.id} style={{ '--c': x.color }} onClick={() => setActiveClient(x.id)}><i />{x.name} <small>{counts.get(x.id)} SKU(s)</small></button>)}
            </div>
          </div>
        ) : businesses[0] && <h3 style={{ margin: '0 0 10px' }}><span className="dot-c" style={{ background: businesses[0].color }} /> {businesses[0].name}</h3>}

        {bid > 0 && (<>
        <div className="ads-kpis" style={{ marginBottom: 10 }}>
          <div className="kp click" onClick={() => { setShow('all'); setOnly(''); }}><small>SKUs nos anúncios</small><b>{list0.length}</b><span>{full} em todos os canais</span></div>
          {cols.map((c) => (
            <div key={c.k} className={'kp click' + (only === c.k ? ' on' : '')} style={{ '--kc': c.ch.color }} onClick={() => { setOnly(only === c.k ? '' : c.k); setShow('miss'); }}>
              <small>Falta em {c.ch.name}{c.label ? ` · ${c.label}` : ''}</small><b>{missIn(c.k)}</b><span>{list0.filter((r) => r.st[c.k] === 'ok').length} no ar</span>
            </div>
          ))}
        </div>
        {!cols.length && <p className="muted small">Este cliente ainda não tem anúncios com SKU.</p>}

        <div className="row gap wrap" style={{ marginBottom: 8 }}>
          <div className="mini-seg">{[['miss', 'Só o que falta'], ['all', 'Todos os SKUs']].map(([k, l]) => <button key={k} className={show === k ? 'on' : ''} onClick={() => setShow(k)}>{l}</button>)}</div>
          <label className="check small"><input type="checkbox" checked={byAcc} onChange={(e) => { setByAcc(e.target.checked); setOnly(''); }} /> separar por conta</label>
          <input placeholder="Buscar SKU ou produto…" value={q} onChange={(e) => setQ(e.target.value)} style={{ width: 240 }} />
          {only && <button className="link small" onClick={() => setOnly('')}>ver todos os canais</button>}
          <span className="grow" />
          {toCreate.length > 0 && <button className="btn ro-hide" disabled={busy} onClick={() => createAds(toCreate)}>Mandar as faltas da lista para Anúncios ({toCreate.length})</button>}
        </div>

        <div className="sheet-wrap" style={{ maxHeight: 'calc(100vh - 360px)' }}>
          <table className="sheet sku-sheet">
            <thead><tr>
              <th style={{ width: 150 }}>SKU</th><th style={{ width: 340 }}>Produto</th>
              {cols.map((c) => <th key={c.k} style={{ width: 110, textAlign: 'center' }}><span className="chan" style={{ background: c.ch.color }}>{c.ch.name}</span>{c.label && <div className="small muted">{c.label}</div>}</th>)}
            </tr></thead>
            <tbody>
              {list.slice(0, 1500).map((r) => (
                <tr key={r.sku} className={r.missCols.length ? 'has-pend' : ''}>
                  <td className="mono">{r.sku}</td>
                  <td><span className="small ellip" title={r.title || ''}>{r.title || '—'}</span></td>
                  {cols.map((c) => {
                    const st = r.st[c.k]; const l = r.cells[c.k] || []; const lv = live(l);
                    return (
                      <td key={c.k} style={{ textAlign: 'center' }} className={st === 'ok' ? '' : 'miss'}>
                        {st === 'ok' ? (lv[0].link
                          ? <a className="cov-ok" href={lv[0].link} target="_blank" rel="noreferrer" title={lv.map((a) => `${a.ad_code}${byAcc ? '' : ` · ${accName.get(a.account_id) || ''}`}`).join('\n')}>✓{lv.length > 1 ? ` ${lv.length}` : ''}</a>
                          : <span className="cov-ok" title={lv.map((a) => a.ad_code).join('\n')}>✓{lv.length > 1 ? ` ${lv.length}` : ''}</span>)
                          : st === 'noid' ? <span className="cov-noid" title="Já está na planilha de Anúncios, mas ainda sem ID/link — falta subir na plataforma">sem ID</span>
                          : <button className="cov-miss" title="Não tem anúncio neste canal — clique para mandar para a planilha de Anúncios como pendente" disabled={busy} onClick={() => createAds([{ sku: r.sku, channel_id: c.ch.id, account_id: accOf(c.k) }])}>Falta +</button>}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
          {!list.length && <Empty>{list0.length ? (show === 'miss' ? 'Nada faltando com esse filtro: todo SKU que está no ar num canal também está nos outros.' : 'Nenhum SKU com esse filtro.') : 'Nenhum anúncio com SKU para este cliente.'}</Empty>}
          {list.length > 1500 && <p className="muted small">Mostrando 1.500 de {list.length} — use a busca para achar os demais.</p>}
        </div>
        <p className="muted small legend"><span className="cov-ok">✓</span> no ar (tem ID do anúncio — clique para abrir) · <span className="cov-noid">sem ID</span> cadastrado em Anúncios, mas ainda sem ID · <span className="cov-miss">Falta +</span> não existe anúncio nesse canal. "Só o que falta" mostra os SKUs que estão no ar em pelo menos um canal e faltam em outro.</p>
        </>)}
      </div>
    </div>
  );
}
