// Anúncios → Falta subir: SKU vivo numa conta do cliente e sem anúncio vivo em outra conta dele (comparação por conta)
import React, { useState, useMemo } from 'react';
import { api, useData, toast, emitLocal } from '../lib.js';
import { Modal, Loading, Empty } from '../ui.jsx';

const brl = (v) => Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL', maximumFractionDigits: 0 });
const ST = { ativo: ['Ativo', 'green'], pausado: ['Pausado', 'orange'], em_revisao: ['Em revisão', 'purple'], 'sem leitura': ['Sem leitura de status', 'gray'] };

export default function FaltaSubir() {
  const [ocultos, setOcultos] = useState(false);
  const { data } = useData(`/ads/falta-subir${ocultos ? '?ocultos=1' : ''}`, [ocultos], { live: ['ads', 'gc'] });
  const [f, setF] = useState({ q: '', canal: '', conta: '' });
  const [dup, setDup] = useState(null);
  const lista = useMemo(() => (data || []).filter((r) => (!f.canal || r.marketplace === f.canal) && (!f.conta || String(r.conta_id) === f.conta)
    && (!f.q || `${r.sku} ${r.titulo} ${r.cliente}`.toLowerCase().includes(f.q.toLowerCase()))), [data, f]);
  if (!data) return <Loading />;
  const canais = [...new Set(data.map((r) => r.marketplace))].sort();
  const contas = [...new Map(data.filter((r) => !f.canal || r.marketplace === f.canal).map((r) => [r.conta_id, r])).values()];
  const porConta = Object.entries(lista.reduce((a, r) => { const k = `${r.marketplace} · ${r.conta}`; a[k] = (a[k] || 0) + 1; return a; }, {}));

  const naoSubir = async (r) => {
    const motivo = window.prompt(`Por que não subir ${r.sku} em ${r.marketplace} (${r.conta})?`, '');
    if (motivo === null) return;
    if (!motivo.trim()) return toast('Diga o motivo', 'error');
    try { await api('/ads/falta-subir/nao-subir', { method: 'POST', body: { conta_id: r.conta_id, sku: r.sku, motivo } }); emitLocal(); toast('Saiu da lista (dá para desfazer em "Ver os marcados")', 'success'); }
    catch (e) { toast(e.message, 'error'); }
  };
  const colarId = async (r) => {
    const v = window.prompt(`ID ou link do anúncio de ${r.sku} em ${r.marketplace} (${r.conta}):`, '');
    if (!v || !v.trim()) return;
    try { await api(`/ads/${r.planejada.ad_id}`, { method: 'PATCH', body: { ad: v.trim() } }); emitLocal(); toast('Anúncio ligado: sai daqui e volta para a lista de Anúncios', 'success'); }
    catch (e) { toast(e.message, 'error'); }
  };
  const desfazer = async (r) => {
    try { await api(`/ads/falta-subir/nao-subir/${r.nao_subir.id}/desfazer`, { method: 'POST' }); emitLocal(); toast('Voltou para a lista', 'success'); }
    catch (e) { toast(e.message, 'error'); }
  };

  return (
    <div>
      <div className="gc-rules small">Produtos que estão <b>no ar</b> (ativos, pausados ou em revisão) em alguma conta do cliente e <b>não têm anúncio</b> nesta conta, e as linhas da planilha <b>sem código de anúncio</b>. <b>Duplicar</b> usa um anúncio que já existe como base: o agente adapta só o que muda no canal (título, categoria, atributos) e você aprova parte a parte, incluindo o <b>preço</b>. <b>Não subir aqui</b> tira da lista, com o motivo.</div>
      <div className="ads-filters" style={{ marginTop: 8 }}>
        <input className="search" placeholder="Buscar SKU, produto ou cliente…" value={f.q} onChange={(e) => setF({ ...f, q: e.target.value })} />
        <select value={f.canal} onChange={(e) => setF({ ...f, canal: e.target.value, conta: '' })}><option value="">Todos os marketplaces</option>{canais.map((c) => <option key={c}>{c}</option>)}</select>
        <select value={f.conta} onChange={(e) => setF({ ...f, conta: e.target.value })}><option value="">Todas as contas</option>{contas.map((c) => <option key={c.conta_id} value={c.conta_id}>{c.marketplace} · {c.conta}</option>)}</select>
        <button className={'btn sm' + (ocultos ? ' primary' : '')} onClick={() => setOcultos(!ocultos)}>{ocultos ? 'Voltar para o que falta' : 'Ver os marcados "não subir"'}</button>
      </div>
      {!ocultos && porConta.length > 1 && <div className="small muted" style={{ margin: '6px 0' }}>{porConta.map(([k, n]) => `${k}: ${n}`).join(' · ')}</div>}
      {!lista.length ? <Empty>{ocultos ? 'Nenhum SKU marcado como "não subir".' : 'Nada faltando: todo produto vivo está em todas as contas.'}</Empty> : (
        <div className="card table-wrap">
          <table className="simple">
            <thead><tr><th>Cliente</th><th>Marketplace</th><th>Conta</th><th>SKU</th><th>Anúncio</th><th>Onde já está</th><th style={{ width: 220 }} /></tr></thead>
            <tbody>{lista.map((r) => (
              <tr key={`${r.conta_id}|${r.sku_norm}`}>
                <td className="small">{r.cliente}</td>
                <td><span className="chan" style={{ background: r.cor }}>{r.marketplace}</span></td>
                <td className="small">{r.conta}</td>
                <td className="mono small">{r.sku}<div className="muted ellip" style={{ maxWidth: 260, fontFamily: 'inherit' }}>{r.titulo}</div>{r.planejada?.anotacao && <div className="gc-st orange" style={{ fontFamily: 'inherit' }}>Anotação: {r.planejada.anotacao}</div>}</td>
                <td>{r.nao_subir ? <span className="gc-st gray" title={`${r.nao_subir.por || ''}`}>Não subir: {r.nao_subir.motivo}</span>
                  : r.andamento ? <span className="gc-st blue">Duplicando ({r.andamento.stage.replace(/_/g, ' ')})</span>
                  : <span className="gc-st red">PRECISA SUBIR</span>}</td>
                <td className="small">{r.bases.length ? r.bases.map((b) => `${b.marketplace} (${b.conta})`).filter((x, k, a) => a.indexOf(x) === k).join(', ') : <span className="muted">em nenhuma outra conta</span>}{r.fat30 > 0 && <div className="muted">{brl(r.fat30)} em 30 dias</div>}</td>
                <td className="small" style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                  {r.nao_subir ? <button className="btn sm" onClick={() => desfazer(r)}>Desfazer</button>
                    : !r.andamento && <>{r.planejada && <><button className="btn sm" title="Já está na plataforma: cole o ID ou o link do anúncio" onClick={() => colarId(r)}>Colar ID</button> </>}
                      <button className="btn sm" onClick={() => naoSubir(r)}>Não subir aqui</button>{' '}
                      <button className="btn sm primary" disabled={!r.bases.length} title={r.bases.length ? '' : 'Não há anúncio vivo deste SKU em outra conta para usar como base'} onClick={() => setDup(r)}>Duplicar</button></>}
                </td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      )}
      {dup && <Duplicar r={dup} onClose={() => setDup(null)} />}
    </div>
  );
}

// escolher o anúncio base na hora: os vivos desse SKU nas outras contas, com vendas e status
function Duplicar({ r, onClose }) {
  const [base, setBase] = useState(r.bases[0]?.ad_id || null);
  const [indo, setIndo] = useState(false);
  const ir = async () => {
    setIndo(true);
    try {
      const x = await api('/ads/falta-subir/duplicar', { method: 'POST', body: { conta_id: r.conta_id, base_ad_id: base } });
      emitLocal();
      toast(x.sem_ficha ? 'Duplicação criada. Este SKU ainda não tem ficha do produto aprovada: pedi a ficha, e o agente começa depois dela.'
        : `Duplicação criada: o agente monta o rascunho e você aprova em Agentes → Criar anúncio${x.aviso ? ` (${x.aviso})` : ''}`, 'success');
      onClose();
    } catch (e) { toast(e.message, 'error'); setIndo(false); }
  };
  return (
    <Modal title={`Duplicar ${r.sku} para ${r.marketplace} · ${r.conta}`} onClose={onClose}
      footer={<><button className="btn" onClick={onClose}>Cancelar</button><span className="grow" /><button className="btn primary" disabled={!base || indo} onClick={ir}>{indo ? 'Lendo o anúncio base…' : 'Duplicar'}</button></>}>
      <p className="small" style={{ marginTop: 0 }}>Escolha o anúncio base. Dele vêm a descrição, a ficha técnica, as fotos aprovadas, o estoque e o frete. O preço fica em branco para você definir na aprovação.</p>
      <table className="simple small"><tbody>{r.bases.map((b) => (
        <tr key={b.ad_id} onClick={() => setBase(b.ad_id)} style={{ cursor: 'pointer', background: base === b.ad_id ? '#eef4ff' : undefined }}>
          <td style={{ width: 24 }}><input type="radio" checked={base === b.ad_id} onChange={() => setBase(b.ad_id)} /></td>
          <td><b>{b.marketplace}</b> · {b.conta}<div className="ellip" style={{ maxWidth: 320 }}>{b.titulo}</div><div className="muted mono">{b.link ? <a href={b.link} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()}>{b.ad_code}</a> : b.ad_code}</div></td>
          <td><span className={`gc-st ${(ST[b.status] || ['', 'gray'])[1]}`}>{(ST[b.status] || [b.status])[0]}</span></td>
          <td style={{ textAlign: 'right' }}>{b.fat30 > 0 ? <><b>{brl(b.fat30)}</b><div className="muted">{b.qtd30} un. em 30 dias</div></> : <span className="muted">sem vendas em 30 dias</span>}</td>
        </tr>
      ))}</tbody></table>
    </Modal>
  );
}
