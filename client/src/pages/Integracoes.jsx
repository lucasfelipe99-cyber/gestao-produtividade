// Configurações → Integrações: ligação com o Relatório de Vendas, que tem as APIs dos marketplaces.
// Nesta etapa o Gestão só LÊ os anúncios e SIMULA o envio (modo teste); nada muda nas plataformas.
import React, { useState } from 'react';
import { api, useData, toast, emitLocal, fmtDateTime } from '../lib.js';
import { Loading, Modal } from '../ui.jsx';

export default function Integracoes() {
  const { data } = useData('/rv/status');
  const [busy, setBusy] = useState(null);
  const [ver, setVer] = useState(null);
  if (!data) return <Loading />;
  const cat = data.catalogo;
  const run = async (k, fn) => { setBusy(k); try { await fn(); } catch (e) { toast(e.message, 'error'); } finally { setBusy(null); emitLocal(); } };
  const link = (a, rv_cliente, rv_conta) => run(`l${a.id}`, () => api(`/rv/link/${a.id}`, { method: 'PUT', body: { rv_cliente, rv_conta } }));
  const sync = (a) => run(a ? `s${a.id}` : 'all', async () => {
    const r = await api('/rv/sync', { method: 'POST', body: a ? { account_id: a.id } : {} });
    const ok = r.resultado.filter((x) => x.ok), err = r.resultado.filter((x) => !x.ok);
    toast(`${ok.reduce((s, x) => s + x.total, 0)} anúncio(s) lidos em ${ok.length} conta(s)${err.length ? ` · ${err.length} com erro` : ''}`, err.length ? 'error' : 'success');
  });
  return (
    <div>
      <div className="card pad">
        <h3 style={{ marginTop: 0 }}>Relatório de Vendas (APIs dos marketplaces)</h3>
        <p className="small" style={{ marginTop: 0 }}>O Gestão usa as APIs já conectadas no Relatório de Vendas (Mercado Livre, Shopee e Magalu) para <b>ler os anúncios</b> de cada conta, avaliar o que está na plataforma e alimentar os agentes.
          O envio está em <b>modo teste</b>: quando você aprova um anúncio ou fotos, o Gestão mostra exatamente o que mudaria na plataforma, <b>sem mexer em nada</b>. Canais sem API (TikTok, Amazon…) seguem com tudo, menos a subida e a leitura automática.</p>
        {!data.enabled ? (
          <div className="gc-warn small">Ainda não configurado. No Render do <b>Relatório de Vendas</b>, em <code>AGENTES_TOKENS</code>, acrescente <code>gestao:ler:UM_TOKEN_LONGO</code> (32+ caracteres). No Render do <b>Gestão</b>, crie <code>RELATORIOS_TOKEN</code> com o mesmo token{data.url ? <> (endereço usado: <code>{data.url}</code>; para trocar, <code>RELATORIOS_URL</code>)</> : ''}.</div>
        ) : data.erro ? <div className="gc-warn small">Não consegui falar com o Relatório de Vendas: {data.erro}</div>
          : <p className="small"><span className="gc-st green">Conectado</span> {cat?.clientes?.length || 0} cliente(s) no Relatório de Vendas.</p>}
        {data.enabled && !data.erro && <div className="row gap">
          <button className="btn" disabled={!!busy} onClick={() => run('auto', async () => { const r = await api('/rv/auto-link', { method: 'POST' }); toast(`${r.ligadas} conta(s) ligadas pelo nome`, 'success'); })}>Ligar contas pelo nome</button>
          <button className="btn primary" disabled={!!busy} onClick={() => sync(null)}>{busy === 'all' ? 'Lendo…' : 'Ler anúncios de todas as contas'}</button>
          <span className="muted small">A leitura também roda sozinha toda madrugada (3h).</span>
        </div>}
      </div>
      <div className="card table-wrap">
        <table className="simple">
          <thead><tr><th>Cliente</th><th>Canal · conta no Gestão</th><th>Conta no Relatório de Vendas</th><th>Anúncios lidos</th><th /></tr></thead>
          <tbody>{data.contas.map((a) => {
            const temApi = data.com_api.includes(a.canal_rv);
            const cli = cat?.clientes?.find((c) => c.id === a.rv_cliente);
            const contas = (cli?.contas || []).filter((x) => !a.canal_rv || (x.canais || []).includes(a.canal_rv));
            return (
              <tr key={a.id}>
                <td className="small"><b>{a.business_name}</b></td>
                <td className="small">{a.channel_name} · {a.name}{!temApi && <div className="muted">sem API de anúncios (manual)</div>}</td>
                <td className="small">{!cat ? <span className="muted">{a.rv_conta ? `${a.rv_cliente} / ${a.rv_conta}` : '—'}</span> : (
                  <div className="row gap-s">
                    <select value={a.rv_cliente || ''} disabled={busy === `l${a.id}`} onChange={(e) => link(a, e.target.value || null, null)}><option value="">— cliente —</option>{cat.clientes.map((c) => <option key={c.id} value={c.id}>{c.nome}</option>)}</select>
                    {a.rv_cliente && <select value={a.rv_conta || ''} disabled={busy === `l${a.id}`} onChange={(e) => link(a, a.rv_cliente, e.target.value || null)}><option value="">— conta —</option>{contas.map((x) => <option key={x.id} value={x.id}>{x.nome}</option>)}</select>}
                  </div>)}</td>
                <td className="small">{a.rv_sync_at ? <>{a.rv_sync_error ? <span style={{ color: 'var(--tx-c4273f)' }}>{a.rv_sync_error}</span> : <b>{a.rv_count ?? 0}</b>}<div className="muted">{fmtDateTime(a.rv_sync_at)}</div></> : <span className="muted">ainda não leu</span>}</td>
                <td className="nowrap">{a.rv_conta && temApi && <><button className="btn sm" disabled={!!busy} onClick={() => sync(a)}>{busy === `s${a.id}` ? 'Lendo…' : 'Ler agora'}</button> {a.rv_count > 0 && <button className="btn sm" onClick={() => setVer(a)}>Ver</button>}</>}</td>
              </tr>
            );
          })}</tbody>
        </table>
      </div>
      {ver && <Listings acc={ver} onClose={() => setVer(null)} />}
    </div>
  );
}

function Listings({ acc, onClose }) {
  const { data } = useData(`/rv/listings?business=${acc.business_id}`);
  const rows = (data || []).filter((l) => l.account_id === acc.id);
  return (
    <Modal title={`Anúncios na plataforma · ${acc.business_name} · ${acc.channel_name} · ${acc.name}`} wide onClose={onClose} footer={<button className="btn" onClick={onClose}>Fechar</button>}>
      {!data ? <Loading /> : (
        <div className="table-wrap" style={{ maxHeight: 520, overflow: 'auto' }}>
          <table className="simple">
            <thead><tr><th>Anúncio</th><th>SKU</th><th>Título</th><th>Fotos</th><th>Vídeo</th><th>Avaliação automática</th></tr></thead>
            <tbody>{rows.map((l) => (
              <tr key={l.id} style={l.removed_at ? { opacity: 0.5 } : null}>
                <td className="mono small">{l.link ? <a href={l.link} target="_blank" rel="noreferrer">{l.item_id}</a> : l.item_id}{l.removed_at && <div className="muted">saiu da plataforma</div>}</td>
                <td className="mono small">{l.sku || '—'}</td>
                <td className="small">{l.title}</td>
                <td>{l.photos}</td><td>{l.has_video ? 'sim' : '—'}</td>
                <td className="small">{(l.avaliacao?.problemas || []).length ? (l.avaliacao.problemas).join(' · ') : <span className="gc-st green">ok</span>}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      )}
    </Modal>
  );
}
