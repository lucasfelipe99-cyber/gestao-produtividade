// Agentes: o sistema acha o trabalho, o Claude produz, o Grok confere e decide; o gestor só aprova ou reprova.
import StatusAnuncio, { anuncioBloqueado } from '../components/StatusAnuncio.jsx';
// Tudo separado por canal: cada colaborador vê só os canais em que é responsável; o administrador vê todos.
import React, { useState, useEffect } from 'react';
import { Link, useParams, Navigate } from 'react-router-dom';
import { api, useData, toast, emitLocal, fmtDateTime } from '../lib.js';
import { Modal, Field, Loading, Empty } from '../ui.jsx';
import { useApp } from '../App.jsx';
import { FichaValor } from './Ads.jsx';

// ordem de trabalho dos agentes
export const AGENTS = [['avaliar', '1 · Avaliar anúncios'], ['ficha', '2 · Ficha técnica do produto'], ['texto', '3 · Título e descrição'], ['fotos', '4 · Fotos'], ['clips', '5 · Clips'], ['anuncios', '6 · Criar anúncio e envios'], ['novos', '6.1 · Anúncios novos'], ['promocoes', '7 · Promoções e cupons'], ['ads', '8 · Ads'], ['funil', '9 · Pesquisa + Funil']];
const pct = (v) => (v == null || !isFinite(v) ? '—' : `${(v * 100).toLocaleString('pt-BR', { maximumFractionDigits: 1 })}%`);
const brl = (v) => (v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL', maximumFractionDigits: 0 });
const WAIT = ['aguardando_aprovacao', 'aprovar_capa', 'aprovar_fotos', 'liberar_pausado'];
const DONE = ['enviado', 'aprovado', 'no_ar', 'aplicado', 'recusada', 'aprovada', 'nao_escolhida', 'fora_margem', 'concluido', 'descartado'];
const STAGE = {
  verificar: ['Grok conferindo se falta mesmo', 'orange'], a_escrever: ['Com o Claude (JoomPulse)', 'orange'], double_check: ['Grok no double check', 'orange'],
  aguardando_aprovacao: ['Aguardando sua aprovação', 'purple'], aprovar_capa: ['Aprove a capa', 'purple'], aprovar_fotos: ['Aprove as fotos', 'purple'],
  liberar_pausado: ['Pausado: liberar?', 'purple'], aprovado: ['Aprovado', 'green'], no_ar: ['No ar', 'blue'], roteiro: ['Claude fazendo o roteiro', 'orange'], capa: ['Grok gerando a capa', 'orange'], outras: ['Grok gerando as fotos', 'orange'],
  pesquisa: ['Grok pesquisando vídeos', 'orange'], buscar_videos: ['Grok buscando vídeos', 'orange'], calcular: ['App calculando a margem', 'gray'], escolher: ['Grok escolhendo', 'orange'],
  fora_margem: ['Não cabe na margem', 'gray'], nao_escolhida: ['Grok não escolheu', 'gray'], aprovada: ['Aprovada', 'green'], recusada: ['Recusada', 'gray'],
  analisar: ['Grok achando a causa', 'orange'], revisao_grok: ['Grok revisando', 'orange'], na_fila: ['Na fila de envio', 'purple'], enviado: ['Enviado (teste)', 'blue'], aplicado: ['Contenção aprovada', 'green'], sugerida: ['Grok vai avaliar', 'orange'], descartado: ['Descartado', 'gray'],
};
const Stage = ({ s }) => { const [l, c] = STAGE[s] || [s, 'gray']; return <span className={`gc-st ${c}`}>{l}</span>; };
const KIND = { ficha: 'Ficha do produto', atualizar: 'Nova versão da ficha', texto: 'Título e descrição', subir: 'Subir (título/descrição aprovados)', criar: 'Criar anúncio', melhorar: 'Melhorar anúncio', lacuna: 'Falta neste canal', duplicar: 'Duplicar para outro canal', oportunidade: 'Oportunidade aprovada', fotos: 'Fotos da trilha', clip: 'Clip', promocao: 'Promoção/cupom', ads: 'Ads' };

export default function Contas() {
  const [guia, setGuia] = useState(false);
  const { businesses } = useApp();
  const { aba } = useParams();
  const st = useData('/agents/status', [], { live: ['gc'] });
  const one = businesses.length === 1 ? businesses[0] : null;
  if (aba === 'ia') return <Navigate to="/configuracoes?aba=ia" replace />;
  const cur = AGENTS.find(([k]) => k === aba);
  if (!cur) return <Navigate to="/agentes/anuncios" replace />;
  const s = st.data;
  return (
    <div className="page gc">
      <div className="page-head"><div><h1>Agentes · {cur[1].replace(/^\d+ · /, '')}</h1>
        <p className="muted">{aba === 'clips' ? 'Vídeos que já existem de cada produto: o agente acha, você aprova e o sistema salva no Drive do cliente.' : <>Cada agente faz a sua parte usando o Claude; quem sobe nas plataformas é o sistema. {s?.auto_aprovar_curva ? <>Você aprova o que é curva <b>A+, A- e B+</b> (de cada marketplace e conta); B- para baixo e sem curva seguem automático.</> : <><b>Tudo passa pela sua aprovação</b>, em qualquer curva.</>}</>}</p></div><div className="row" style={{ gap: 6 }}><button className="btn" onClick={() => setGuia('padrao')}>Padrão de alta performance</button><button className="btn" onClick={() => setGuia(true)}>Guia do agente (.md)</button></div></div>
      {s && (
        <div className="gc-status small">
          {!s.has_claude || !s.has_grok ? <span className="gc-warn-i">Falta a chave {[!s.has_claude && 'do Claude', !s.has_grok && 'do Grok'].filter(Boolean).join(' e ')} — <Link to="/configuracoes?aba=ia">Configurações → IA e chaves</Link></span>
            : !s.enabled ? <span className="av-alerta"><b>Agentes desligados</b><span className="grow">O sistema não cria trabalho novo sozinho. O que você pedir à mão continua indo para o agente.</span><Link className="btn sm" to="/configuracoes?aba=ia">Ligar em Configurações</Link></span>
              : <span>🟢 Agentes ligados{s.last_run_at ? ` · última rodada ${fmtDateTime(s.last_run_at)}: ${s.last_run_result || ''}` : ' · primeira rodada em até 15 min'}</span>}
          {!s.upload_enabled && <span className="muted"> · Modo piloto: nada sobe nos marketplaces</span>}
          {s.my_channels === 0 && <span className="gc-warn-i"> · Você ainda não é responsável por nenhum canal (Configurações → Canais dos clientes)</span>}
        </div>
      )}
      {guia && <GuiaModal func={guia === 'padrao' ? 'padrao' : ABA_FUNC[aba]} onClose={() => setGuia(false)} />}
      {!one ? (
        <div className="card pad gc-pick-cli">
          <b>Escolha um cliente no seletor lá em cima.</b>
          <p className="muted small" style={{ margin: '4px 0 0' }}>Os agentes trabalham um cliente de cada vez, e a tela mostra só o cliente escolhido, para nunca misturar anúncios, fotos, vídeos e pedidos de clientes diferentes.</p>
        </div>
      ) : (<div key={one.id}>
        {aba === 'avaliar' && <Avaliacoes one={one} />}
        {aba === 'texto' && <><div className="gc-rules small">O agente (<b>Grok</b>) aciona o <b>Claude</b> para fazer o título, a descrição e a <b>ficha técnica da plataforma</b> de cada anúncio (a partir da ficha do produto), avalia o que o Claude entregou e, se achar erro, pede a correção. Só chega para você o que ele já conferiu, com a nota. Só é gerado para SKU que já tem a ficha do produto aprovada.</div><AgentList tab="texto" cols={COLS.anuncio} Detail={AnuncioDetail} /></>}
        {aba === 'ficha' && <><div className="gc-rules small">O agente (<b>Grok</b>) aciona o <b>Claude</b> para fazer a ficha, avalia como analista o que o Claude entregou e, se achar erro, pede a correção ao Claude. Só quando estiver certa ela chega para você, com a nota e o parecer do Grok.</div><AgentList tab="ficha" cols={COLS.ficha} Detail={FichaDetail} /></>}
        {aba === 'novos' && <AnunciosNovos one={one} />}
        {aba === 'anuncios' && <><Envios one={one} /><AgentList tab="anuncio" cols={COLS.anuncio} Detail={AnuncioDetail} title="Anúncios novos (o agente monta, o sistema sobe)" /></>}
        {aba === 'promocoes' && <TabPromo one={one} />}
        {aba === 'ads' && <TabAds one={one} />}
        {aba === 'fotos' && <AgentList tab="foto" cols={COLS.foto} Detail={FotoDetail} />}
        {aba === 'clips' && <ClipsBoard />}
        {aba === 'funil' && <TabFunil one={one} />}
      </div>)}
    </div>
  );
}

// ---------- lista por canal, com Aprovar / Reprovar ----------
const decide = async (id, ok, extra = {}, motivoPadrao = '') => {
  let motivo = null;
  if (!ok) { motivo = window.prompt('Por que reprovar? (o agente usa isso para refazer)', motivoPadrao); if (motivo === null) return false; }
  try { await api(`/agents/items/${id}/decide`, { method: 'POST', body: { ok, motivo, ...extra } }); emitLocal(); toast(ok ? 'Aprovado' : 'Reprovado — volta para o agente', 'success'); return true; }
  catch (e) { toast(e.message, 'error'); return false; }
};
// link do anúncio na plataforma: o cadastrado no anúncio, o que a plataforma devolveu na prévia/envio, ou montado pelo código do ML
export function linkDoAnuncio(i) {
  const d = i?.data || {};
  const ok = (l) => l && /^https?:\/\//i.test(l) && !/\/product\/\/|\/product\/None\//i.test(l); // link da Shopee sem o id da loja não abre
  const l = [i?.ad_link, i?.link, d.envio?.link, d.previa?.link].find(ok);
  if (l) return l;
  const c = String(i?.ad_code || '').trim();
  const m = /^MLB-?(\d{6,})$/i.exec(c);
  if (m) return `https://produto.mercadolivre.com.br/MLB-${m[1]}`;
  if (/^B0[A-Z0-9]{8}$/.test(c)) return `https://www.amazon.com.br/dp/${c}`; // ASIN da Amazon
  if (/^\d{17,20}$/.test(c) && /tiktok/i.test(i?.channel_name || i?.canal || '')) return `https://shop.tiktok.com/view/product/${c}?region=BR`; // produto do TikTok Shop
  return null;
}
export function AdLink({ i, novo = 'anúncio novo' }) {
  const href = linkDoAnuncio(i);
  if (!i?.ad_code && !href) return <span className="mono small muted">{novo}</span>;
  const st = <StatusAnuncio s={i.plat_status} raw={i.plat_status_raw} em={i.plat_status_at} />;
  return href ? <><a className="mono small" href={href} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()} title="Abrir o anúncio na plataforma">{i.ad_code || 'abrir anúncio'} ↗</a>{st}</> : <><span className="mono small muted">{i.ad_code}</span>{st}</>;
}
// a lista vem enxuta (sem histórico nem as partes pesadas); ao abrir, busca o item completo
function ItemCompleto({ it, Detail, onClose }) {
  const { data } = useData(`/agents/items/${it.id}`, [it.id, it.updated_at], { live: ['gc'] });
  if (!data) return <Modal title={it.sku || it.title || 'Carregando'} onClose={onClose}><Loading /></Modal>;
  return <Detail it={data} onClose={onClose} />;
}
function HistoricoCompleto({ it }) {
  const { data } = useData(`/agents/items/${it.id}`, [it.id], { live: ['gc'] });
  return data ? <History h={data.history} /> : <Loading />;
}
// que partes do anúncio o item está melhorando (igual ao servidor: as pedidas na vistoria ou as que vieram no rascunho)
const PARTE_CURTA = { titulo: 'Título', descricao: 'Descrição', ficha: 'Ficha da plataforma', categoria: 'Categoria', variacoes: 'Variações' };
function partesDoItem(i) {
  if (i.tab !== 'texto' && i.tab !== 'anuncio') return [];
  if (i.partes_sit?.propostas) return i.partes_sit.propostas;
  const d = i.data || {}, draft = d.draft || {};
  const KEYS = i.tab === 'texto' ? ['titulo', 'descricao', 'ficha'] : ['titulo', 'descricao', 'ficha', 'categoria', 'variacoes'];
  const tem = (v) => v != null && !(typeof v === 'string' && !v.trim()) && !(Array.isArray(v) && !v.length) && !(typeof v === 'object' && !Array.isArray(v) && !Object.keys(v).length);
  const pedidas = [...new Set([...(d.faltam || []).map((x) => x.k), ...(d.melhorias || []).map((m) => m.item)].filter((k) => KEYS.includes(k)))];
  const base = i.kind !== 'criar' && pedidas.length ? pedidas : KEYS;
  const feitas = base.filter((k) => tem(draft[k]) || d.partes?.[k]);
  return feitas.length ? feitas : base;
}
// todos os anúncios do SKU, de todas as plataformas (fotos e clips valem para todos eles)
const ST_CURTO = { ativo: 'ativo', pausado: 'pausado', em_revisao: 'em revisão', inativo: 'inativo' };
function AnunciosDoSku({ i }) {
  const l = i.anuncios_sku || [];
  if (!l.length) return <span className="small muted">—</span>;
  const porCanal = l.reduce((a, x) => { (a[x.canal] = a[x.canal] || []).push(x); return a; }, {});
  return (
    <div className="gc-adsku" title={l.map((x) => `${x.canal}${x.conta ? ` (${x.conta})` : ''}: ${x.ad_code}${x.status ? ` · ${ST_CURTO[x.status] || x.status}` : ''}`).join('\n')}>
      {Object.entries(porCanal).map(([c, xs]) => <span key={c}>{c}{xs.length > 1 ? ` ×${xs.length}` : ''}</span>)}
    </div>
  );
}
const COLS = {
  anuncio: [['Item', (i) => <span className="small"><b>{KIND[i.kind] || i.kind}</b>{i.data?.alerta && <span className="tag danger" style={{ marginLeft: 6 }}>{i.data.alerta}</span>}
    {partesDoItem(i).length > 0 && <div style={{ marginTop: 4, display: 'flex', flexWrap: 'wrap', gap: 4 }}>{partesDoItem(i).map((k) => { const s = i.data?.partes?.[k]?.s; return <span key={k} className={`tag ${s === 'aprovado' ? 'ok' : s === 'reprovado' ? 'danger' : ''}`} title={s ? `${PARTE_NOME[k] || k}: ${s}` : 'aguardando'}>{PARTE_CURTA[k] || k}</span>; })}</div>}</span>],
    ['SKU', (i) => <span className="mono">{i.sku || '—'}</span>], ['Título', (i) => <span className="small">{i.data?.draft?.titulo ? <b>{i.data.draft.titulo}</b> : <span className="muted">{i.title}</span>}</span>]],
  ficha: [['SKU', (i) => <b className="mono nowrap">{i.sku}</b>], ['Item', (i) => <span className="small nowrap">{KIND[i.kind] || i.kind}</span>], ['Produto', (i) => <span className="small ellip" title={i.ad_title || i.title}>{i.ad_title || i.title}</span>],
    ['Campos', (i) => <span className="small nowrap">{i.data?.n_campos_ficha != null ? `${i.data.n_campos_ficha} campos` : i.data?.ficha ? `${Object.keys(i.data.ficha).length} campos` : '—'}</span>],
    ['Grok', (i) => { const p = i.data?.parecer_grok; return <span className="small">{!p ? '—' : p.aprovado ? <span style={{ color: 'var(--tx-00854d)' }}>aprovou{p.nota != null ? ` · ${p.nota}` : ''}</span> : <span style={{ color: 'var(--tx-c4273f)' }}>reprovou ({p.n_problemas ?? (p.problemas || []).length})</span>}{(i.data?.n_revisoes ?? (i.data?.revisoes || []).length) > 1 && <span className="muted"> · {i.data?.n_revisoes ?? i.data.revisoes.length} rodadas</span>}</span>; }]],
  foto: [['SKU', (i) => <b className="mono nowrap">{i.sku || '—'}</b>], ['Produto', (i) => <span className="small ellip" title={i.ad_title || i.title}>{i.ad_title || i.title}</span>], ['Anúncios do SKU', (i) => <AnunciosDoSku i={i} />],
    ['Faltam', (i) => <span className="small">{(i.data?.faltam || []).map((x) => x.l).join(', ')}</span>], ['Geradas', (i) => <span className="small">{(i.files || []).length}</span>]],
  clip: [['SKU', (i) => <b className="mono nowrap">{i.sku || '—'}</b>], ['Produto', (i) => <span className="small ellip" title={i.ad_title || i.title}>{i.ad_title || i.title}</span>], ['Anúncios do SKU', (i) => <AnunciosDoSku i={i} />],
    ['Vídeos', (i) => <span className="small">{(i.data?.videos || []).length} achados · {(i.data?.videos || []).filter((v) => v.status === 'autorizado').length} autorizados</span>]],
  promo: [['SKU', (i) => <span className="mono">{i.sku || '—'}</span>], ['Anúncio', (i) => <span className="small ellip">{i.ad_title || i.title}</span>],
    ['Margem hoje → com desconto', (i) => <span className="small">{pct(i.data?.margem_atual)} → <b>{pct(i.data?.margem_com_desconto)}</b> <span className="muted">(mín. {pct(i.data?.margem_min)})</span></span>],
    ['Curva', (i) => i.data?.curva || '—'], ['Grok', (i) => <span className="small muted">{i.data?.grok?.motivo}</span>]],
  ads: [['SKU', (i) => <span className="mono">{i.sku || '—'}</span>], ['O que fugiu', (i) => <span className="small">{(i.data?.flags || []).join(' · ')}</span>],
    ['ACOS / TACoS / ROAS', (i) => <span className="small">{pct(i.data?.acos)} / {pct(i.data?.tacos)} / {i.data?.roas ? i.data.roas.toFixed(1) : '—'}</span>],
    ['Grok', (i) => <span className="small">{i.data?.grok ? `${i.data.grok.causa} → ${i.data.grok.fluxo}: ${i.data.grok.sugestao || i.data.grok.motivo || ''}` : <span className="muted">—</span>}</span>]],
  oportunidade: [['Oportunidade', (i) => <b className="small">{i.title}</b>], ['Dados', (i) => <span className="small muted">{[i.data?.categoria, i.data?.faturamento_categoria, i.data?.faixa_preco, i.data?.margem_estimada].filter(Boolean).join(' · ')}</span>], ['Grok', (i) => <span className="small muted">{i.data?.grok?.motivo}</span>]],
};

function AgentList({ tab, cols, Detail, title }) {
  const { data } = useData(`/agents/items?tab=${tab}`, [], { live: ['gc'] });
  const [view, setView] = useState('aprovar');
  const [open, setOpen] = useState(null);
  if (!data) return <Loading />;
  const groups = { aprovar: data.filter((i) => WAIT.includes(i.stage)), producao: data.filter((i) => !WAIT.includes(i.stage) && !DONE.includes(i.stage)), feitos: data.filter((i) => DONE.includes(i.stage)) };
  const list = groups[view];
  // separação nítida por canal
  const byCh = {};
  const porProduto = ['ficha', 'foto', 'clip'].includes(tab); // ficha, fotos e clips são um por SKU: vale para todos os canais
  for (const i of list) { const k = porProduto ? 'Por produto (SKU) · vale para todos os canais' : (i.channel_name || 'Sem canal'); (byCh[k] = byCh[k] || { color: porProduto ? '#5559df' : i.channel_color, items: [] }).items.push(i); }
  const item = open && data.find((x) => x.id === open);
  return (
    <div>
      {title && <h3>{title}</h3>}
      <div className="mini-seg gc-views">
        {[['aprovar', 'Aguardando sua aprovação'], ['producao', 'Os agentes estão fazendo'], ['feitos', 'Feitos']].map(([k, l]) => <button key={k} className={view === k ? 'on' : ''} onClick={() => setView(k)}>{l} <b>{groups[k].length}</b></button>)}
      </div>
      {!list.length ? <Empty>{view === 'aprovar' ? 'Nada aguardando aprovação.' : view === 'producao' ? 'Nada em produção agora. Os agentes rodam a cada 15 minutos.' : 'Nada feito ainda.'}</Empty> : Object.entries(byCh).sort().map(([ch, g]) => (
        <div key={ch} className="card table-wrap gc-ch">
          <div className="gc-ch-h"><span className="chan" style={{ background: g.color || '#8a90a6' }}>{ch}</span> <span className="muted small">{g.items.length} item(ns)</span></div>
          <table className="simple gc-q">
            <thead><tr><th>Cliente</th>{cols.map(([l]) => <th key={l}>{l}</th>)}<th>Situação</th>{view !== 'producao' && <th>{view === 'aprovar' ? '' : 'Quem decidiu'}</th>}</tr></thead>
            <tbody>{g.items.map((i) => (
              <tr key={i.id} className="click" onClick={() => setOpen(i.id)}>
                <td className="small"><b>{i.business_name}</b>{(i.ad_code || i.ad_link) && <div><AdLink i={i} /></div>}</td>
                {cols.map(([l, fn]) => <td key={l}>{fn(i)}</td>)}
                <td>{(view !== 'aprovar' || i.stage !== 'aguardando_aprovacao') && <Stage s={i.stage} />}{i.stage === 'liberar_pausado' && i.data?.pausa?.motivo && <div className="small" style={{ color: 'var(--warn-tx)', maxWidth: 280 }}>{i.data.pausa.motivo}</div>}{['texto', 'anuncio', 'foto', 'clip'].includes(i.tab) && i.tem_ficha === false && !['aprovado', 'no_ar', 'descartado', 'enviado', 'na_fila', 'aplicado'].includes(i.stage) && <div className="small" style={{ color: '#d97706' }} title="Sem a ficha do produto aprovada, nada é gerado para este SKU. A ficha já foi pedida ao agente.">⏳ aguardando a ficha do produto</div>}{i.anuncio_novo ? <div className="small muted" title="Anúncio novo: sempre passa pela sua aprovação">anúncio novo · sempre aprovado por você</div>
                  : i.curva && <div className="small muted" title={i.precisa_aprovar ? 'Curva que passa pela sua aprovação' : 'Curva B- para baixo ou sem curva: aprovação automática'}>curva {i.curva === 'S' ? 'sem curva' : i.curva}{!i.precisa_aprovar && ' · automático'}</div>}{i.data?.auto_aprovado && <div className="small" style={{ color: 'var(--tx-00a35c)' }}>aprovado automaticamente</div>}{i.locked_until && i.locked_until >= new Date().toISOString().slice(0, 10) && <div className="small muted">🔒 até {i.locked_until.split('-').reverse().slice(0, 2).join('/')}</div>}</td>
                {view === 'aprovar' && <td className="nowrap gc-acoes" onClick={(e) => e.stopPropagation()}>{i.stage === 'liberar_pausado' ? <><button className="btn sm" onClick={() => decide(i.id, false)}>Recusar</button> <button className="btn sm primary" title="Seguir mesmo com o anúncio pausado: volta para o agente" onClick={() => decide(i.id, true)}>Liberar</button></> : <><RetryButton it={i} icone />{' '}{tab === 'anuncio' || tab === 'texto' ? <button className="btn sm primary" onClick={() => setOpen(i.id)}>Revisar {i.partes_sit ? `${i.partes_sit.propostas.length - i.partes_sit.aguardando.length}/${i.partes_sit.propostas.length}` : ''}</button> : tab !== 'clip' ? <><button className="btn sm" onClick={() => decide(i.id, false)}>Reprovar</button> <button className="btn sm primary" onClick={() => decide(i.id, true)}>Aprovar</button></> : <button className="btn sm" onClick={() => setOpen(i.id)}>Ver vídeos</button>}</>}</td>}
                {view === 'feitos' && <td className="small muted">{i.decided_name ? `${i.decided_name} · ${fmtDateTime(i.decided_at)}` : 'Agentes'}</td>}
              </tr>
            ))}</tbody>
          </table>
        </div>
      ))}
      {item && <ItemCompleto it={item} Detail={Detail} onClose={() => setOpen(null)} />}
    </div>
  );
}
function EnvioTeste({ it }) {
  const { isAdmin } = useApp();
  const e = it.data?.envio;
  if (!e && !['aprovado', 'no_ar'].includes(it.stage)) return null;
  const refazer = async () => { try { await api(`/rv/simular/${it.id}`, { method: 'POST' }); emitLocal(); toast('Teste refeito', 'success'); } catch (er) { toast(er.message, 'error'); } };
  return (
    <div className="gc-live small" style={{ marginTop: 10 }}>
      <b>Envio à plataforma — modo teste</b> <span className="muted">(nada foi enviado)</span>
      {!e ? <div className="muted">Ainda não testado.</div> : !e.ok ? <div style={{ color: 'var(--tx-c4273f)' }}>{e.erro}</div> : (
        <>{e.mudaria.length ? <ul style={{ margin: '4px 0' }}>{e.mudaria.map((m, k) => <li key={k}><b>{m.campo}:</b> {m.de == null ? '—' : String(m.de).slice(0, 120)} → {String(m.para ?? '').slice(0, 160)}</li>)}</ul> : <div>Nada mudaria.</div>}
          {e.avisos.map((a, k) => <div key={k} className="muted">• {a}</div>)}
          {e.link && <div><a href={e.link} target="_blank" rel="noreferrer">ver anúncio na plataforma</a></div>}
          <div className="muted">{fmtDateTime(e.em)}</div></>
      )}
      {isAdmin && <button className="link small" onClick={refazer}>refazer teste</button>}
    </div>
  );
}
function History({ h }) {
  return <details className="small gc-hist" open><summary>O que aconteceu ({(h || []).length})</summary>{[...(h || [])].reverse().map((x, k) => <div key={k}><span className="muted">{fmtDateTime(x.at)} · {x.by}</span> — {x.what}</div>)}</details>;
}
const PODE_REFAZER = ['texto', 'ficha', 'anuncio', 'foto', 'clip'];
const NAO_REFAZ = ['aprovado', 'no_ar', 'enviado', 'na_fila', 'aplicado', 'descartado'];
function RetryButton({ it, onDone, sm, icone }) {
  if (!PODE_REFAZER.includes(it.tab) || NAO_REFAZ.includes(it.stage)) return null;
  const go = async (e) => {
    e?.stopPropagation();
    const motivo = window.prompt('Tentar novamente: o agente refaz este item do zero (o que você já aprovou continua valendo e a versão anterior fica guardada).\n\nQuer dizer algo para o agente? (opcional)', '');
    if (motivo === null) return;
    try { await api(`/agents/items/${it.id}/refazer`, { method: 'POST', body: { motivo } }); emitLocal(); toast('Devolvido ao agente para tentar novamente', 'success'); onDone?.(); }
    catch (er) { toast(er.message, 'error'); }
  };
  if (icone) return <button className="btn sm gc-refazer" title="Tentar novamente: devolve ao agente para refazer do zero" aria-label="Tentar novamente" onClick={go}>↻</button>;
  return <button className={'btn' + (sm ? ' sm' : '')} title="Devolve ao agente para refazer do zero" onClick={go}>↻ Tentar novamente</button>;
}
function DecideBar({ it, onClose, motivoPadrao = '', antes = null }) {
  if (!WAIT.includes(it.stage)) return <>{antes}<RetryButton it={it} onDone={onClose} /><span className="grow" /><button className="btn" onClick={onClose}>Fechar</button></>;
  const label = it.stage === 'aprovar_capa' ? 'a capa' : it.stage === 'aprovar_fotos' ? 'as fotos' : '';
  return (<>{antes}<RetryButton it={it} onDone={onClose} /><span className="grow" /><button className="btn" onClick={async () => { if (await decide(it.id, false, {}, motivoPadrao)) onClose(); }}>Reprovar {label}</button>
    <button className="btn primary" onClick={async () => { if (await decide(it.id, true)) onClose(); }}>Aprovar {label}</button></>);
}
const PARTE_NOME = { titulo: 'Título', descricao: 'Descrição', ficha: 'Ficha técnica da plataforma', categoria: 'Categoria', variacoes: 'Variações', preco: 'Preço' };
const brlPreco = (v) => Number(v).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
function ParteValor({ k, v }) {
  if (v == null || v === '') return <span className="muted">—</span>;
  if (k === 'titulo') return <b>{v} <span className="muted small">({String(v).length} caracteres)</span></b>;
  if (k === 'preco') return <b>{brlPreco(v)}</b>;
  if (k === 'ficha' && typeof v === 'object') return <div className="small">{(Array.isArray(v) ? v.map((x) => [x.nome || x.id, x.valor]) : Object.entries(v)).map(([a, b]) => <div key={a}><b>{a}:</b> {String(b)}</div>)}</div>;
  if (typeof v === 'object') return <pre className="gc-json">{JSON.stringify(v, null, 1)}</pre>;
  return <div style={{ whiteSpace: 'pre-wrap' }}>{String(v)}</div>;
}
function ClaudeGrok({ it }) {
  return (<>
      {(it.data?.execucoes_claude || []).length > 0 && <p className="small">Feita pelo <b>Claude</b>: {it.data.execucoes_claude.length === 1 ? '1 execução' : `${it.data.execucoes_claude.length} execuções (com correções pedidas pelo Grok)`} · US$ {it.data.execucoes_claude.reduce((a, x) => a + (x.custo_usd || 0), 0).toFixed(4)}</p>}
      {(it.data?.revisoes || []).length > 0 && (
        <div className="gc-live small">
          <b>Avaliação do Grok (analista)</b>
          {[...it.data.revisoes].reverse().map((p) => (
            <div key={p.rodada} style={{ marginTop: 6 }}>
              <b>{it.data.revisoes.length > 1 ? `Rodada ${p.rodada}: ` : ''}</b> {p.aprovado ? <span style={{ color: 'var(--tx-00854d)' }}>aprovou</span> : <span style={{ color: 'var(--tx-c4273f)' }}>reprovou</span>}{p.nota != null && ` · nota ${p.nota}`} <span className="muted">· {fmtDateTime(p.em)}</span>
              {p.resumo && <div>{p.resumo}</div>}
              {p.problemas.length > 0 && <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>{p.problemas.map((x, k) => <li key={k}><b>{x.campo}</b>{x.gravidade === 'grave' && <span className="tag danger" style={{ marginLeft: 4 }}>grave</span>}: {x.problema}{x.correcao && <span className="muted"> → {x.correcao}</span>}</li>)}</ul>}
            </div>
          ))}
        </div>
      )}
  </>);
}

function FichaBase({ it }) {
  const { data } = useData(`/product-sheets/${it.business_id}/${encodeURIComponent(it.sku)}`, [it.id], { live: ['gc', 'ads'] });
  const [aberta, setAberta] = useState(false);
  const f = data?.ficha;
  return (
    <div className="gc-live small" style={{ marginBottom: 10 }}>
      <b>Ficha do produto (base, no sistema)</b>{' '}
      {!data ? <span className="muted">carregando…</span> : !f ? <span className="muted">este SKU ainda não tem ficha aprovada</span>
        : <><span className="muted">versão {f.versao} · a ficha técnica da plataforma é montada a partir dela</span> <button className="btn sm" onClick={() => setAberta(!aberta)}>{aberta ? 'Esconder' : 'Ver ficha'}</button></>}
      {aberta && f && <table className="simple ficha-tab" style={{ marginTop: 6 }}><tbody>{Object.entries(f.conteudo || {}).map(([k, v]) => <tr key={k}><th style={{ width: 200 }}>{k.replace(/_/g, ' ')}</th><td><FichaValor v={v} /></td></tr>)}</tbody></table>}
    </div>
  );
}

function AnuncioDetail({ it, onClose }) {
  const d = it.data || {};
  const sit = it.partes_sit || { propostas: [], aguardando: [] };
  const aguardando = it.stage === 'aguardando_aprovacao';
  const [preco, setPreco] = useState('');
  const decidirParte = async (k, ok) => {
    let motivo = null;
    if (!ok) { motivo = window.prompt(`Por que reprovar ${PARTE_NOME[k]}? (o agente refaz só essa parte)`); if (motivo === null) return; }
    try { await api(`/agents/items/${it.id}/decide`, { method: 'POST', body: { ok, motivo, parte: k, ...(k === 'preco' ? { valor: preco } : {}) } }); emitLocal(); toast(`${PARTE_NOME[k]} ${ok ? 'aprovado' : 'reprovado'}`, 'success'); }
    catch (e) { toast(e.message, 'error'); }
  };
  const dup = d.duplicar;
  return (
    <Modal title={`${KIND[it.kind] || ''} · ${it.sku || ''} · ${it.business_name} · ${it.channel_name || ''}`} wide onClose={onClose} footer={<><RetryButton it={it} onDone={onClose} /><span className="grow" /><button className="btn" onClick={onClose}>Fechar</button></>}>
      {(it.ad_code || linkDoAnuncio(it)) && <p className="small" style={{ marginTop: 0 }}>Anúncio na plataforma: <AdLink i={it} /></p>}
      <p><Stage s={it.stage} /> {d.alerta && <span className="tag danger">{d.alerta}</span>} {sit.propostas.length > 0 && <span className="small muted">{sit.propostas.length - sit.aguardando.length} de {sit.propostas.length} parte(s) decidida(s)</span>}</p>
      {it.tab === 'texto' && <ClaudeGrok it={it} />}
      {it.tab === 'texto' && it.sku && <FichaBase it={it} />}
      {dup && (
        <div className="gc-live small" style={{ marginBottom: 10 }}>
          <b>Duplicar para {dup.marketplace} · {dup.conta}</b> — anúncio base: {dup.base.marketplace} · {dup.base.conta} · {dup.base.link ? <a href={dup.base.link} target="_blank" rel="noreferrer">{dup.base.ad_code}</a> : dup.base.ad_code}
          <div className="muted">O agente adapta só título, descrição, ficha e categoria ao canal. Estoque, frete e fotos vêm do anúncio base{d.envio_extra?.estoque != null ? ` (estoque ${d.envio_extra.estoque}` : ' ('}{d.envio_extra?.frete_gratis != null ? `, frete ${d.envio_extra.frete_gratis ? 'grátis' : 'pago'}` : ''}, {(d.envio_extra?.fotos || []).length} foto(s)). O preço é você quem define.</div>
          {d.base?.preco_base != null && <div className="muted">Preço do anúncio base: {brlPreco(d.base.preco_base)}</div>}
        </div>
      )}
      {it.kind === 'lacuna' && <p className="small">Está no ar em outro canal ({d.titulo_origem}) e não existe no {it.channel_name}. {d.grok?.motivo && <>Grok: {d.grok.motivo}</>}</p>}
      {(d.melhorias || []).length > 0 && <div className="gc-live small"><b>Pontos de melhoria:</b> {d.melhorias.map((m) => `${PARTE_NOME[m.item] || m.item}: ${m.o_que_melhorar}`).join(' · ')}</div>}
      {d.draft ? (<>
        <p className="small muted">Cada parte é aprovada separadamente. Parte aprovada fica travada; parte reprovada volta para o agente refazer só ela.</p>
        {sit.propostas.map((k) => {
          const p = d.partes?.[k];
          return (
            <div key={k} className={'gc-parte ' + (p?.s || 'pend')}>
              <div className="gc-parte-h"><b>{PARTE_NOME[k] || k}</b>
                {p?.s === 'aprovado' ? <span className="gc-st green">Aprovado · {p.by}</span> : p?.s === 'reprovado' ? <span className="gc-st gray">Reprovado · {p.motivo || 'sem motivo'}</span> : <span className="gc-st purple">Aguardando você</span>}
                <span className="grow" />
                {aguardando && !p && k === 'preco' && <><span className="small">R$</span> <input className="sm" style={{ width: 110 }} inputMode="decimal" placeholder="0,00" value={preco} onChange={(e) => setPreco(e.target.value)} /> <button className="btn sm primary" disabled={!preco.trim()} onClick={() => decidirParte(k, true)}>Aprovar preço</button></>}
                {aguardando && !p && k !== 'preco' && <><button className="btn sm" onClick={() => decidirParte(k, false)}>Reprovar</button> <button className="btn sm primary" onClick={() => decidirParte(k, true)}>Aprovar {PARTE_NOME[k]?.toLowerCase()}</button></>}
              </div>
              <div className="gc-ro">{k === 'preco' && p?.s !== 'aprovado' ? <span className="muted">Defina o preço para este canal.</span> : <ParteValor k={k} v={p?.s === 'aprovado' ? p.valor : d.draft[k]} />}</div>
            </div>
          );
        })}
        {d.regras?.length > 0 && <p className="small" style={{ color: 'var(--tx-c4273f)' }}>Regras: {d.regras.join('; ')}</p>}
      </>) : <p className="muted small">O agente ainda não escreveu este anúncio.</p>}
      <EnvioTeste it={it} />
      <History h={it.history} />
    </Modal>
  );
}
// revisão das fotos uma a uma: aprove as boas; a ruim volta para o agente com o motivo e o ajuste que você quer
function RevisaoFotos({ it, onClose }) {
  const files = it.files || [];
  const ord = (a, b) => (a.posicao ?? 99) - (b.posicao ?? 99) || a.id - b.id;
  const pend = files.filter((f) => f.status === 'gerada' && f.slot !== '1').sort(ord);
  const aprovadas = files.filter((f) => f.status === 'aprovada').sort(ord);
  const [dec, setDec] = useState({});
  const [enviando, setEnviando] = useState(false);
  const set = (id, v) => setDec({ ...dec, [id]: { ...(dec[id] || {}), ...v } });
  const decididas = pend.filter((f) => dec[f.id]?.ok === true || (dec[f.id]?.ok === false && dec[f.id]?.motivo?.trim() && dec[f.id]?.ajuste?.trim()));
  const nRep = pend.filter((f) => dec[f.id]?.ok === false).length;
  const pronto = pend.length > 0 && decididas.length === pend.length;
  const concluir = async () => {
    setEnviando(true);
    try {
      await api(`/agents/items/${it.id}/decide`, { method: 'POST', body: { ok: true, fotos: pend.map((f) => ({ id: f.id, ok: dec[f.id].ok, motivo: dec[f.id].motivo, ajuste: dec[f.id].ajuste })) } });
      emitLocal(); toast(nRep ? `${pend.length - nRep} aprovada(s) · ${nRep} voltou(aram) para o agente refazer` : 'Todas as fotos aprovadas', 'success'); onClose();
    } catch (e) { toast(e.message, 'error'); } finally { setEnviando(false); }
  };
  const nome = (f) => (f.funcao ? `${f.posicao ? `${f.posicao}ª · ` : ''}${f.funcao.charAt(0).toUpperCase()}${f.funcao.slice(1)}` : f.slot === '1' ? 'Capa' : `Foto ${f.slot.replace(/_/g, ' ')}`);
  const Origem = ({ f }) => (f.origem === 'plataforma' ? <span className="gc-st blue" title="Já estava no anúncio; o agente decidiu manter">Já estava na plataforma</span>
    : <span className="gc-st purple" title={f.acao === 'trocar' ? 'Feita pelo agente para trocar uma foto que estava no anúncio' : 'Feita pelo agente'}>Feito pelo agente{f.acao === 'trocar' ? ' · troca' : ''}</span>);
  const saem = it.data?.galeria?.remover || [];
  const trocadas = (it.data?.galeria?.plano || []).filter((p) => p.substitui);
  return (
    <div style={{ margin: '10px 0' }}>
      <div className="small" style={{ marginBottom: 8 }}><b>Esta é a galeria final, na ordem.</b> Revise foto por foto — as novas (feitas pelo agente) e as que já estavam no anúncio. Aprove as boas; na ruim, diga o motivo e o ajuste que quer — só ela volta para o agente (uma foto da plataforma reprovada vira uma troca). Toda foto aprovada vai para o Drive do cliente; a galeria inteira sobe quando estiver toda aprovada.</div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(190px, 1fr))', gap: 12 }}>
        {aprovadas.map((f) => (
          <div key={f.id} className="card" style={{ padding: 8, opacity: 0.85 }}>
            <a href={`/api/gc/files/${f.id}`} target="_blank" rel="noreferrer"><img src={`/api/gc/files/${f.id}`} alt={nome(f)} style={{ width: '100%', borderRadius: 6 }} /></a>
            <div className="small"><span className="gc-st green">Aprovada</span> {nome(f)}</div>
            <div className="small" style={{ marginTop: 2 }}><Origem f={f} /></div>
          </div>
        ))}
        {pend.map((f) => { const x = dec[f.id] || {}; return (
          <div key={f.id} className="card" style={{ padding: 8, outline: x.ok === true ? '2px solid #00c875' : x.ok === false ? '2px solid #e2445c' : 'none' }}>
            <a href={`/api/gc/files/${f.id}`} target="_blank" rel="noreferrer"><img src={`/api/gc/files/${f.id}`} alt={nome(f)} style={{ width: '100%', borderRadius: 6 }} /></a>
            <div className="small" style={{ margin: '4px 0' }}><b>{nome(f)}</b> · <a href={`/api/gc/files/${f.id}`} download={`${it.sku || 'foto'}-${f.slot}.jpg`}>baixar</a></div>
            <div className="small" style={{ marginBottom: 4 }}><Origem f={f} /></div>
            <div className="row gap"><button className={`btn sm ${x.ok === true ? 'primary' : ''}`} onClick={() => set(f.id, { ok: true })}>✓ Aprovar</button><button className={`btn sm ${x.ok === false ? 'danger' : ''}`} onClick={() => set(f.id, { ok: false })}>✗ Reprovar</button></div>
            {x.ok === false && <div style={{ marginTop: 6 }}>
              <textarea rows={2} placeholder="Motivo (o que está ruim)" value={x.motivo || ''} onChange={(e) => set(f.id, { motivo: e.target.value })} style={{ width: '100%' }} />
              <textarea rows={2} placeholder="Ajuste que você quer" value={x.ajuste || ''} onChange={(e) => set(f.id, { ajuste: e.target.value })} style={{ width: '100%', marginTop: 4 }} />
            </div>}
          </div>
        ); })}
      </div>
      {(saem.length > 0 || trocadas.length > 0) && <div style={{ marginTop: 12 }}>
        <div className="small"><b>Sai do anúncio</b> — o agente tirou {saem.length + trocadas.length} foto(s) que estão no ar hoje. Antes de subir, o sistema guarda uma cópia delas no Drive (Fotos/antes do envio).</div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(130px, 1fr))', gap: 10, marginTop: 6 }}>
          {[...saem.map((r) => ({ url: r.url, motivo: r.motivo || 'tirada da galeria' })), ...trocadas.map((p) => ({ url: p.substitui, motivo: `trocada pela ${p.posicao}ª (${p.funcao})${p.motivo ? ` — ${p.motivo}` : ''}` }))].map((r, n) => (
            <div key={n} className="card" style={{ padding: 6, opacity: 0.8 }}>
              <img src={r.url} alt="" style={{ width: '100%', borderRadius: 4, filter: 'grayscale(0.6)' }} />
              <div className="small" style={{ color: 'var(--tx-c4273f)' }}>{r.motivo}</div>
            </div>
          ))}
        </div>
      </div>}
      <div className="row gap" style={{ marginTop: 10, alignItems: 'center' }}>
        <button className="btn primary" disabled={!pronto || enviando} onClick={concluir}>Concluir revisão ({pend.length - nRep} aprovada(s) · {nRep} reprovada(s))</button>
        {!pronto && <span className="small muted">Decida todas as {pend.length} foto(s){nRep ? '; nas reprovadas, preencha o motivo e o ajuste' : ''}. Ou use “Aprovar”/“Reprovar” lá embaixo para todas de uma vez.</span>}
      </div>
    </div>
  );
}
function FotoDetail({ it, onClose }) {
  const d = it.data || {};
  return (
    <Modal title={`Fotos · ${it.sku || ''} · ${it.ad_title || it.title}`} wide onClose={onClose} footer={<DecideBar it={it} onClose={onClose} />}>
      {(it.ad_code || linkDoAnuncio(it)) && <p className="small" style={{ marginTop: 0 }}>Anúncio na plataforma: <AdLink i={it} /></p>}
      <p><Stage s={it.stage} /> <span className="small muted">Faltam: {(d.faltam || []).map((x) => x.l).join(', ')}</span></p>
      <ClaudeGrok it={it} />
      {it.sku && <FichaBase it={it} />}
      {d.roteiro && <div className="small gc-live"><b>Roteiro:</b> {(d.roteiro.argumentos || []).join(' · ')}<ol>{(d.roteiro.fotos || []).map((f) => <li key={f.slot}><b>{f.titulo}</b> — {f.prompt}</li>)}</ol></div>}
      {it.stage === 'aprovar_fotos' && <RevisaoFotos it={it} onClose={onClose} />}
      {it.stage !== 'aprovar_fotos' && d.refazer_fotos?.length > 0 && <div className="small" style={{ color: 'var(--tx-b26a00)', margin: '6px 0' }}>Voltou para o agente refazer só: {d.refazer_fotos.map((r) => `${r.slot === '1' ? 'capa' : `foto ${String(r.slot).replace(/_/g, ' ')}`} (${r.motivo} → ${r.ajuste})`).join('; ')}</div>}
      <div className="gc-photos" style={it.stage === 'aprovar_fotos' ? { display: 'none' } : undefined}>
        {(it.files || []).map((f) => (
          <div key={f.id} className={'gc-photo ' + f.status}>
            <a href={`/api/gc/files/${f.id}`} target="_blank" rel="noreferrer"><img src={`/api/gc/files/${f.id}`} alt={`Foto ${f.slot}`} /></a>
            {f.status === 'reprovada' && f.motivo && <div className="small" style={{ color: 'var(--tx-c4273f)' }}>✗ {f.motivo} → {f.ajuste}</div>}
            <div className="small">{f.drive_status === 'salvo' ? <a href={f.drive_link} target="_blank" rel="noreferrer" title="Salva no Drive do cliente">📁</a> : f.drive_status === 'salvando' ? '⏳ ' : f.drive_status === 'erro' ? <span title={f.drive_erro} style={{ color: 'var(--tx-c4273f)' }}>⚠ </span> : null}{f.slot === '1' ? 'Capa' : `Foto ${f.slot.replace(/_/g, ' ')}`} · {f.status} · <a href={`/api/gc/files/${f.id}`} download={`${it.sku || 'foto'}-${f.slot}.jpg`}>baixar</a></div>
          </div>
        ))}
      </div>
      {(it.files || []).some((f) => f.drive_status === 'erro') && <p className="small" style={{ color: 'var(--tx-c4273f)' }}>Não salvou no Drive: {(it.files.find((f) => f.drive_status === 'erro') || {}).drive_erro} <button className="btn sm" onClick={async () => { try { await api(`/agents/items/${it.id}/fotos/drive`, { method: 'POST' }); emitLocal(); toast('Tentando salvar no Drive de novo', 'success'); } catch (e) { toast(e.message, 'error'); } }}>Tentar de novo</button></p>}
      {(it.files || []).some((f) => f.drive_status === 'salvo') && <p className="small muted">As fotos aprovadas ficam na pasta do SKU no Drive do cliente, em <b>Fotos</b>.</p>}
      <EnvioTeste it={it} />
      <History h={it.history} />
    </Modal>
  );
}
const TIPO_VIDEO = { organico: 'Orgânico', uso: 'Uso', institucional: 'Institucional', demonstracao: 'Demonstração', unboxing: 'Unboxing', review: 'Review', tutorial: 'Tutorial', resultado: 'Resultado', outro: 'Outro' };
const stVideo = (v) => (v.status === 'autorizado' ? 'aprovado' : v.status === 'pedir_autorizacao' ? 'pendente' : v.status || 'pendente');
// Clips: uma lista por SKU, com 5 linhas (os vídeos que o agente achou), os links e os botões
function ClipsBoard() {
  const { data } = useData('/agents/items?tab=clip', [], { live: ['gc'] });
  const { data: drive } = useData('/drive/status', [], { live: ['gc'] });
  const [view, setView] = useState('precisa');
  const [busca, setBusca] = useState('');
  const [hist, setHist] = useState(null);
  if (!data) return <Loading />;
  const porSku = {};
  for (const i of data) { const k = `${i.business_id}|${String(i.sku || '').trim().toLowerCase()}`; if (!porSku[k] || i.id > porSku[k].id) porSku[k] = i; }
  const itens = Object.values(porSku).filter((i) => i.stage !== 'descartado');
  const feito = (i) => ['aprovado', 'no_ar', 'concluido'].includes(i.stage);
  const foraModelo = itens.reduce((n, i) => n + (i.data?.videos || []).filter((v) => v.drive?.status === 'salvo' && !v.drive.ajuste).length, 0);
  const todosNoModelo = async () => { try { const r = await api('/agents/clips/ml-todos', { method: 'POST', body: { cliente: itens[0]?.business_id } }); emitLocal(); toast(`${r.na_fila} vídeo(s) pedidos ao Grok para refazer no modelo do clip do ML`, 'success'); } catch (e) { toast(e.message, 'error'); } };
  const grupos = { precisa: itens.filter((i) => !feito(i)), feitos: itens.filter(feito) };
  const b = busca.trim().toLowerCase();
  const lista = grupos[view].filter((i) => !b || `${i.sku} ${i.ad_title || i.title}`.toLowerCase().includes(b))
    .sort((x, y) => (y.stage === 'aguardando_aprovacao') - (x.stage === 'aguardando_aprovacao') || String(x.sku).localeCompare(String(y.sku)));
  return (
    <div>
      <div className="gc-rules small">O agente (Grok) acha <b>vídeos que já existem</b> de cada produto: orgânicos, de uso, institucionais da marca, demonstrações. São <b>5 por SKU</b>. Assista pelo link e decida: <b>Aprovar</b> (o <b>Grok baixa e ajusta para o clip do Mercado Livre</b> — vertical 9:16, até 1 min, MP4 —, o sistema confere o formato e salva no Drive do cliente → pasta do SKU → <b>Clips</b>) ou <b>Recusar</b> (o agente procura outro no lugar). Não usa o Claude.
        {drive && !drive.configurado && <div style={{ color: 'var(--tx-c4273f)', marginTop: 4 }}>O Google Drive ainda não está conectado: conecte em Configurações → IA e chaves.</div>}</div>
      <div className="row" style={{ gap: 8, margin: '10px 0' }}>
        <div className="mini-seg gc-views" style={{ margin: 0 }}>
          {[['precisa', 'Precisam de vídeos'], ['feitos', 'Concluídos']].map(([k, l]) => <button key={k} className={view === k ? 'on' : ''} onClick={() => setView(k)}>{l} <b>{grupos[k].length}</b></button>)}
        </div>
        <input placeholder="Buscar SKU ou produto" value={busca} onChange={(e) => setBusca(e.target.value)} style={{ minWidth: 240 }} />
        {foraModelo > 0 && <button className="btn sm primary" onClick={todosNoModelo}>Pedir ao Grok o modelo ML dos já baixados ({foraModelo})</button>}
      </div>
      {!lista.length ? <Empty>{view === 'precisa' ? 'Nenhum SKU precisando de vídeos.' : 'Nenhum SKU concluído ainda.'}</Empty>
        : lista.map((i) => <ClipSku key={i.id} it={i} onHist={() => setHist(i)} />)}
      {hist && <Modal title={`Histórico · ${hist.sku}`} wide onClose={() => setHist(null)} footer={<><RetryButton it={hist} onDone={() => setHist(null)} /><span className="grow" /><button className="btn" onClick={() => setHist(null)}>Fechar</button></>}><HistoricoCompleto it={hist} /></Modal>}
    </div>
  );
}
const msgErroVideo = (e) => (/not a bot|sign in to confirm/i.test(e || '') ? 'O YouTube bloqueou o download pelo servidor. Baixe o vídeo no seu computador e envie o arquivo aqui.' : String(e || '').replace(/\s*See https?:\/\/\S+.*/s, '').slice(0, 240));
function EnviarArquivo({ it, k }) {
  const [enviando, setEnviando] = useState(false);
  const enviar = async (f) => {
    if (!f) return;
    if (!f.type.startsWith('video/')) return toast('Escolha um arquivo de vídeo (mp4, mov ou webm)', 'error');
    setEnviando(true);
    try {
      const r = await fetch(`/api/agents/items/${it.id}/videos/${k}/arquivo`, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': f.type }, body: f });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || 'Não consegui enviar');
      emitLocal(); toast(j.no_modelo_ml ? 'Vídeo salvo no Drive do cliente (no modelo do clip do ML)' : 'Vídeo salvo no Drive; está fora do modelo do ML — pedi ao Grok a versão no modelo', 'success');
    } catch (e) { toast(e.message, 'error'); } finally { setEnviando(false); }
  };
  return <label className="btn sm primary" style={{ cursor: 'pointer' }}>{enviando ? 'Enviando…' : '⬆ Enviar arquivo'}<input type="file" accept="video/*" style={{ display: 'none' }} disabled={enviando} onChange={(e) => enviar(e.target.files?.[0])} /></label>;
}
function ClipSku({ it, onHist }) {
  const d = it.data || {};
  const meta = d.meta_videos || 5;
  const vids = (d.videos || []).map((v, k) => ({ ...v, k, st: stVideo(v) }));
  const ativos = vids.filter((v) => v.st !== 'recusado');
  const recusados = vids.filter((v) => v.st === 'recusado');
  const [verRec, setVerRec] = useState(false);
  const aprovados = ativos.filter((v) => v.st === 'aprovado').length;
  const linhas = [...ativos, ...Array.from({ length: Math.max(0, meta - ativos.length) }, () => null)];
  const decidir = async (k, ok) => {
    const motivo = ok
      ? window.prompt('Direito de uso deste vídeo (obrigatório). Ex.: vídeo do fabricante/marca, vídeo do próprio cliente, autorização do dono por e-mail em 06/12.')
      : window.prompt('Por que recusar? (o agente procura outro vídeo no lugar)', '');
    if (motivo === null || (ok && !motivo.trim())) return;
    try { await api(`/agents/items/${it.id}/decide`, { method: 'POST', body: { ok, motivo, video: k } }); emitLocal(); toast(ok ? 'Aprovado — o Grok baixa, ajusta para o clip do ML e o sistema salva no Drive' : 'Recusado — o agente procura outro', 'success'); }
    catch (e) { toast(e.message, 'error'); }
  };
  const reenviar = async (k) => { try { await api(`/agents/items/${it.id}/videos/${k}/drive`, { method: 'POST' }); emitLocal(); toast('Pedido ao Grok de novo', 'success'); } catch (e) { toast(e.message, 'error'); } };
  const noModelo = async (k) => { try { await api(`/agents/items/${it.id}/videos/${k}/ml`, { method: 'POST' }); emitLocal(); toast('Pedido ao Grok: refazer no modelo do clip do ML', 'success'); } catch (e) { toast(e.message, 'error'); } };
  const drive = (v) => {
    if (v.st !== 'aprovado') return null;
    if (!v.drive) return <span className="muted">⏳ pedindo ao Grok para baixar e ajustar</span>;
    if (v.drive.status === 'baixando') return <span>⏳ salvando no Drive…</span>;
    if (v.drive.status === 'aguardando_drive') return <span className="muted">esperando conectar o Drive</span>;
    if (v.drive.status === 'aguardando_agente') return <><span>⏳ <b>Grok</b> baixando e ajustando para o clip do ML{v.drive.pedido_ao_agente ? ` (pedido ${fmtDateTime(v.drive.pedido_ao_agente.em)})` : ''}</span>{v.drive.erro && <div className="muted">{msgErroVideo(v.drive.erro)}</div>}<div style={{ marginTop: 4 }}><EnviarArquivo it={it} k={v.k} /> <button className="btn sm" onClick={() => reenviar(v.k)}>Pedir de novo</button></div></>;
    if (v.drive.status === 'ajustando') return <span>⏳ Grok ajustando para o modelo do ML…</span>;
    if (v.drive.status === 'salvo') return <>{v.drive.ajuste ? <div><span className="gc-st green">✓ OK · modelo ML</span></div> : <div style={{ marginBottom: 4 }}>{v.drive.fora_do_modelo && <div style={{ color: 'var(--tx-b26a00)' }}>Fora do modelo do ML: {v.drive.fora_do_modelo.join('; ')}</div>}{v.drive.pedido_ao_agente?.motivo === 'ajustar' ? <span className="muted">⏳ pedido ao Grok para refazer no modelo do ML ({fmtDateTime(v.drive.pedido_ao_agente.em)})</span> : <button className="btn sm primary" onClick={() => noModelo(v.k)}>Pedir ao Grok o modelo ML</button>}{v.drive.erro_ajuste && <div style={{ color: 'var(--tx-c4273f)' }}>{v.drive.erro_ajuste}</div>}</div>}<a className="btn sm" href={`https://drive.google.com/uc?export=download&id=${v.drive.id}`} target="_blank" rel="noreferrer">⬇ Baixar</a> <a className="btn sm" href={v.drive.link} target="_blank" rel="noreferrer">📁 Drive</a>{v.drive.enviado_por && <div className="muted">enviado por {v.drive.enviado_por}</div>}{v.drive.ajuste && <div className="muted" title={v.drive.ajuste.original ? `Original: ${v.drive.ajuste.original}` : ''}>Pronto p/ ML: {v.drive.ajuste.final}{v.drive.ajuste.cortado ? ` · ${v.drive.ajuste.cortado}` : ''}{v.drive.ajuste.fundo_desfocado ? ' · fundo desfocado' : ''}</div>}{v.drive.ajuste?.aviso && <div style={{ color: 'var(--tx-c4273f)' }}>{v.drive.ajuste.aviso}</div>}</>;
    return <><span style={{ color: 'var(--tx-c4273f)' }}>Não baixou</span><div className="muted" style={{ maxWidth: 260 }}>{msgErroVideo(v.drive.erro)}</div>
      <div style={{ marginTop: 4 }}><EnviarArquivo it={it} k={v.k} /> <button className="btn sm" onClick={() => reenviar(v.k)}>Pedir ao Grok de novo</button></div></>;
  };
  return (
    <div className="card table-wrap gc-ch" style={{ marginBottom: 12 }}>
      <div className="gc-ch-h">
        <b>{it.sku}</b> <span className="muted">· {it.ad_title || it.title}</span>
        <span className="grow" />
        <span className={aprovados >= meta ? 'gc-st green' : 'small'}><b>{aprovados}/{meta}</b> aprovados</span>
        {' '}<Stage s={it.stage} />
        {' '}<button className="btn sm" onClick={onHist}>Histórico</button>
      </div>
      <table className="simple">
        <thead><tr><th style={{ width: 28 }}>#</th><th>Vídeo</th><th>Link</th><th style={{ width: 60 }}>Nota</th><th style={{ width: 190 }}>Decisão</th><th style={{ width: 210 }}>Download</th></tr></thead>
        <tbody>
          {linhas.map((v, n) => v ? (
            <tr key={v.k}>
              <td className="muted">{n + 1}</td>
              <td className="small"><span className="tag">{TIPO_VIDEO[v.tipo] || v.tipo || 'Vídeo'}</span> <b>{v.titulo || '—'}</b>
                <div className="muted">{[v.plataforma, v.dono, v.duracao_s ? `${v.duracao_s}s` : null, v.formato].filter(Boolean).join(' · ')}</div>
                {v.motivo && <div className="muted">{v.motivo}</div>}</td>
              <td className="small" style={{ maxWidth: 260, wordBreak: 'break-all' }}><a href={v.url} target="_blank" rel="noreferrer">{v.url}</a></td>
              <td><b>{v.nota ?? '—'}</b></td>
              <td className="small">
                {v.st === 'pendente' && <><button className="btn sm primary" onClick={() => decidir(v.k, true)}>Aprovar</button> <button className="btn sm" onClick={() => decidir(v.k, false)}>Recusar</button></>}
                {v.st === 'aprovado' && <><span className="gc-st green">Aprovado</span><div className="muted">{v.direito_uso || v.termo}</div></>}
                {v.st === 'recusado' && <><span className="gc-st gray">Recusado</span><div className="muted">{v.motivo_recusa}</div></>}
              </td>
              <td className="small">{drive(v)}</td>
            </tr>
          ) : (
            <tr key={`vazio${n}`}><td className="muted">{n + 1}</td><td colSpan={5} className="muted small">{it.stage === 'pesquisa' ? 'O agente está procurando um vídeo…' : 'Aguardando o agente'}</td></tr>
          ))}
          {verRec && recusados.map((v) => (
            <tr key={v.k} style={{ opacity: 0.6 }}><td className="muted">✕</td><td className="small"><span className="tag">{TIPO_VIDEO[v.tipo] || v.tipo}</span> {v.titulo}</td>
              <td className="small" style={{ maxWidth: 260, wordBreak: 'break-all' }}><a href={v.url} target="_blank" rel="noreferrer">{v.url}</a></td><td>{v.nota ?? '—'}</td>
              <td className="small"><span className="gc-st gray">Recusado</span><div className="muted">{v.motivo_recusa}</div></td><td /></tr>
          ))}
        </tbody>
      </table>
      {recusados.length > 0 && <div style={{ padding: '6px 10px' }}><button className="btn sm" onClick={() => setVerRec(!verRec)}>{verRec ? 'Esconder' : 'Ver'} recusados ({recusados.length})</button></div>}
    </div>
  );
}
function ClipDetail({ it, onClose }) {
  const d = it.data || {};
  const vids = (d.videos || []).map((v, k) => ({ ...v, k, st: stVideo(v) }));
  const { data: drive } = useData('/drive/status', [], { live: ['gc'] });
  const [verRecusados, setVerRecusados] = useState(false);
  const meta = d.meta_videos || 5;
  const aprovados = vids.filter((v) => v.st === 'aprovado').length;
  const decidir = async (k, ok) => {
    const motivo = ok
      ? window.prompt('Direito de uso deste vídeo (obrigatório). Ex.: vídeo do fabricante/marca, vídeo do próprio cliente, autorização do dono por e-mail em 06/12.')
      : window.prompt('Por que recusar? (o agente procura outro vídeo no lugar)', '');
    if (motivo === null || (ok && !motivo.trim())) return;
    try { await api(`/agents/items/${it.id}/decide`, { method: 'POST', body: { ok, motivo, video: k } }); emitLocal(); toast(ok ? 'Aprovado — o sistema vai salvar no Drive do cliente' : 'Recusado — o agente procura outro', 'success'); }
    catch (e) { toast(e.message, 'error'); }
  };
  const reenviar = async (k) => { try { await api(`/agents/items/${it.id}/videos/${k}/drive`, { method: 'POST' }); emitLocal(); toast('Tentando salvar no Drive de novo', 'success'); } catch (e) { toast(e.message, 'error'); } };
  const linha = (v) => (
    <tr key={v.k}>
      <td className="small" style={{ maxWidth: 380 }}>
        <span className="tag">{TIPO_VIDEO[v.tipo] || v.tipo || 'Vídeo'}</span> <b>{v.titulo || '—'}</b>
        <div><a href={v.url} target="_blank" rel="noreferrer">{v.url}</a></div>
        <div className="muted">{[v.plataforma, v.dono, v.duracao_s ? `${v.duracao_s}s` : null, v.formato, v.idioma].filter(Boolean).join(' · ')}</div>
        {v.motivo && <div className="muted">{v.motivo}</div>}
        {v.direitos && <div className="muted">Direitos (agente): {v.direitos}</div>}
      </td>
      <td><b>{v.nota ?? '—'}</b></td>
      <td className="small">
        {v.st === 'pendente' && <><button className="btn sm primary" onClick={() => decidir(v.k, true)}>Aprovar</button> <button className="btn sm" onClick={() => decidir(v.k, false)}>Recusar</button></>}
        {v.st === 'aprovado' && <><span className="gc-st green">Aprovado</span><div className="muted">{v.direito_uso || v.termo} · {v.decidido_por || v.por}</div></>}
        {v.st === 'recusado' && <><span className="gc-st gray">Recusado</span><div className="muted">{v.motivo_recusa || v.termo || ''}</div></>}
      </td>
      <td className="small">
        {v.st !== 'aprovado' ? <span className="muted">—</span>
          : !v.drive ? <span className="muted">⏳ pedindo ao Grok</span>
          : v.drive.status === 'aguardando_agente' ? <span>⏳ Grok baixando e ajustando para o clip do ML</span>
          : v.drive.status === 'baixando' ? <span>⏳ salvando no Drive…</span>
          : v.drive.status === 'aguardando_drive' ? <span className="muted">esperando conectar o Google Drive</span>
          : v.drive.status === 'salvo' ? <><a href={v.drive.link} target="_blank" rel="noreferrer">📁 Salvo no Drive</a><div className="muted">{v.drive.arquivo}</div></>
          : <><span style={{ color: 'var(--tx-c4273f)' }}>Erro: {v.drive.erro}</span> <button className="btn sm" onClick={() => reenviar(v.k)}>Pedir ao Grok de novo</button></>}
      </td>
    </tr>
  );
  const ativos = vids.filter((v) => v.st !== 'recusado'), recusados = vids.filter((v) => v.st === 'recusado');
  return (
    <Modal title={`Clips · ${it.sku || ''} · ${it.ad_title || it.title}`} wide onClose={onClose} footer={<><RetryButton it={it} onDone={onClose} /><span className="grow" /><button className="btn" onClick={onClose}>Fechar</button></>}>
      <p><Stage s={it.stage} /> <b>{aprovados} de {meta}</b> <span className="small muted">vídeos aprovados · {recusados.length} recusado(s)</span></p>
      <div className="gc-rules small">O agente acha vídeos que já existem do produto (orgânicos, de uso, institucionais, demonstração). Assista, aprove ou recuse. <b>Aprovado</b>: o sistema baixa e salva na pasta do SKU no Drive do cliente (subpasta <b>Clips</b>). <b>Recusado</b>: o agente procura outro.
        {drive && !drive.configurado && <div style={{ color: 'var(--tx-c4273f)', marginTop: 4 }}>O Google Drive ainda não está conectado: conecte em Configurações → IA e chaves.</div>}
        {drive?.modo === 'conta_google' && <div className="muted" style={{ marginTop: 4 }}>Salvando com a conta <b>{drive.email}</b>.{drive.erro && <span style={{ color: 'var(--tx-c4273f)' }}> {drive.erro}</span>}</div>}
        {drive?.modo === 'conta_servico' && <div className="muted" style={{ marginTop: 4 }}>Compartilhe a pasta de cada cliente com <b>{drive.email}</b> (Editor) para o sistema conseguir salvar.</div>}
      </div>
      {!vids.length ? <p className="muted">O agente ainda não sugeriu vídeos.</p> : (
        <table className="simple">
          <thead><tr><th>Vídeo</th><th>Nota</th><th>Decisão</th><th>Drive</th></tr></thead>
          <tbody>{ativos.map(linha)}{verRecusados && recusados.map(linha)}</tbody>
        </table>
      )}
      {recusados.length > 0 && <button className="btn sm" onClick={() => setVerRecusados(!verRecusados)}>{verRecusados ? 'Esconder' : 'Ver'} recusados ({recusados.length})</button>}
      <History h={it.history} />
    </Modal>
  );
}
// ficha do produto: primeiro o que decidir (nota do Grok e pontos para conferir), depois os campos por assunto, as fontes no fim
const GRUPOS_FICHA = [
  ['Resumo', ['resumo', 'tipo', 'publico', 'diferenciais']],
  ['Identificação', ['marca', 'modelo', 'modelo_alfanumerico', 'ean', 'categoria']],
  ['Medidas e características', ['dimensoes_produto', 'peso_produto', 'dimensoes_embalagem', 'peso_embalagem', 'material', 'cor', 'voltagem', 'conteudo_embalagem', 'especificacoes', 'variacoes', 'compatibilidade']],
  ['Uso', ['usos', 'cuidados']],
  ['Garantia e origem', ['garantia', 'origem', 'certificacoes']],
  ['Para vender', ['argumentos_venda', 'objecoes', 'perguntas_frequentes', 'palavras_chave', 'concorrentes', 'regras_marketplace']],
];
const semAcento = (x) => String(x || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
// "Confetes brancos (fabricante)" → valor + etiqueta da fonte
const EH_FONTE = /^(fabricante|segundo o an[uú]ncio|dados da plataforma|an[uú]ncio\b.*|cat[aá]logo\b.*|site\b.*|joompulse\b.*|shopee\b.*|mercado livre\b.*|ml\b.*)$/i;
const separaFonte = (v) => { const m = typeof v === 'string' && v.match(/^([\s\S]*\S)\s*\(([^()]{2,60})\)\s*\.?$/); return m && EH_FONTE.test(m[2].trim()) ? [m[1], m[2]] : [v, null]; };
// lista de objetos de 2 campos (pergunta/resposta, nome/comentário, termo/fonte): mostra como lista simples
function ListaPares({ v }) {
  const ks = Object.keys(v[0] || {});
  if (ks.includes('termo')) return <div className="fc-kw">{v.map((x, i) => <span key={i} title={x.fonte || ''}>{x.termo}</span>)}</div>;
  const [a, b] = ks;
  return <div className="fc-pares">{v.map((x, i) => <div key={i}><b>{String(x[a] ?? '')}</b><div className="muted">{String(x[b] ?? '')}</div></div>)}</div>;
}
const ehPares = (v) => Array.isArray(v) && v.length > 0 && v.every((x) => x && typeof x === 'object' && !Array.isArray(x) && Object.keys(x).length === 2 && Object.values(x).every((y) => typeof y === 'string'));
const PALAVRA = { anuncio: 'anúncio', shopee: 'Shopee', tiktok: 'TikTok', amazon: 'Amazon', magalu: 'Magalu', ml: 'ML', mercado: 'Mercado', livre: 'Livre' };
function FichaDetail({ it, onClose }) {
  const f = it.data?.ficha || {};
  const lab = Object.fromEntries((it.data?.campos || []).map((x) => [x.k, x.l]));
  const nome = (k) => { if (lab[k]) return lab[k]; const t = k.split('_').map((w) => PALAVRA[w] || w).join(' '); return t.charAt(0).toUpperCase() + t.slice(1); };
  const revs = it.data?.revisoes || [];
  const ult = revs.length ? revs[revs.length - 1] : null;
  const [verParecer, setVerParecer] = useState(false);
  const [verFontes, setVerFontes] = useState(false);
  const [verPend, setVerPend] = useState(false);
  const [ed, setEd] = useState(null); // { k, texto, modo: 'texto' | 'linhas' | 'json', erro }
  const podeEditar = it.stage === 'aguardando_aprovacao';
  const editados = it.data?.ficha_editados || {};
  const abrirEdicao = (k) => {
    const v = f[k];
    if (v == null || typeof v === 'string') return setEd({ k, texto: v || '', modo: 'texto' });
    if (Array.isArray(v) && v.every((x) => typeof x === 'string')) return setEd({ k, texto: v.join('\n'), modo: 'linhas' });
    return setEd({ k, texto: JSON.stringify(v, null, 2), modo: 'json' });
  };
  const salvarEdicao = async () => {
    let valor = ed.texto;
    if (ed.modo === 'linhas') valor = ed.texto.split('\n').map((x) => x.trim()).filter(Boolean);
    if (ed.modo === 'json') { try { valor = JSON.parse(ed.texto); } catch { return setEd({ ...ed, erro: 'O formato ficou inválido. Confira aspas, vírgulas e chaves.' }); } }
    try { await api(`/agents/items/${it.id}/ficha-campo`, { method: 'POST', body: { k: ed.k, valor } }); emitLocal(); toast(`${nome(ed.k)} corrigido`, 'success'); setEd(null); }
    catch (e) { setEd({ ...ed, erro: e.message }); }
  };
  const chaves = Object.keys(f);
  // cada ponto do Grok vai para o campo da ficha que ele cita (dimensoes → dimensoes_produto e dimensoes_embalagem)
  const pontos = (ult?.problemas || []).map((x, i) => {
    const c = semAcento(x.campo);
    const alvo = chaves.filter((k) => k !== 'fontes' && k !== 'pendencias' && (k === c || k.startsWith(c + '_') || c.startsWith(k + '_') || semAcento(nome(k)) === c));
    return { ...x, i, alvo };
  });
  const conferir = new Map();
  pontos.forEach((p) => p.alvo.forEach((k) => conferir.set(k, [...(conferir.get(k) || []), p])));
  const usados = new Set(GRUPOS_FICHA.flatMap(([, ks]) => ks).concat(['fontes', 'pendencias']));
  const grupos = [...GRUPOS_FICHA, ['Outros', chaves.filter((k) => !usados.has(k))]].map(([t, ks]) => [t, ks.filter((k) => k in f && !vazioFicha(f[k]))]).filter(([, ks]) => ks.length);
  const pend = f.pendencias;
  const fontes = f.fontes;
  const nFontes = Array.isArray(fontes) ? fontes.length : fontes ? 1 : 0;
  const corrigido = (p) => p.alvo.length > 0 && p.alvo.every((k) => (it.data?.ficha_editados || {})[k]);
  const motivo = pontos.filter((p) => !corrigido(p)).map((p) => `${nome(p.alvo[0] || p.campo)}: ${p.problema}`).join('\n');
  const ir = (k) => document.getElementById(`fc-${it.id}-${k}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  const custo = (it.data?.execucoes_claude || []);
  return (
    <Modal title={`${KIND[it.kind] || 'Ficha'} · ${it.sku} · ${it.business_name}`} wide onClose={onClose}
      footer={<DecideBar it={it} onClose={onClose} motivoPadrao={motivo} antes={custo.length > 0 && <span className="small muted fc-custo">Feita pelo Claude · {custo.length === 1 ? '1 execução' : `${custo.length} execuções`} · US$ {custo.reduce((a, x) => a + (x.custo_usd || 0), 0).toFixed(2).replace('.', ',')}</span>} />}>
      <div className="fc-topo"><Stage s={it.stage} />{it.data?.alerta && <span className="tag danger">{it.data.alerta}</span>}<span className="small muted">Uma ficha por SKU: vale para todos os anúncios deste SKU do cliente.</span></div>
      {ult && (
        <div className="fc-grok">
          <span className={'fc-nota ' + (ult.aprovado ? 'ok' : 'no')}>Grok {ult.aprovado ? 'aprovou' : 'reprovou'}{ult.nota != null ? ` · nota ${ult.nota}` : ''}</span>
          <span className="small muted">{fmtDateTime(ult.em)}{revs.length > 1 ? ` · ${revs.length}ª rodada` : ''}</span>
          {ult.resumo && <button className="link small" onClick={() => setVerParecer(!verParecer)}>{verParecer ? 'esconder parecer' : 'ver parecer completo'}</button>}
        </div>
      )}
      {verParecer && <div className="fc-parecer small">{[...revs].reverse().map((p) => <div key={p.rodada}>{revs.length > 1 && <b>Rodada {p.rodada}: </b>}{p.resumo}</div>)}</div>}
      {(pontos.length > 0 || !vazioFicha(pend)) && (
        <div className="fc-conferir">
          {pontos.length > 0 && <><div className="fc-ct">⚠ {pontos.length === 1 ? '1 ponto para conferir' : `${pontos.length} pontos para conferir`}</div>
            {pontos.map((p) => (
              <div key={p.i} className="fc-pt">
                {p.alvo.length ? <button className="link" onClick={() => ir(p.alvo[0])}>{nome(p.alvo[0])}</button> : <b>{nome(semAcento(p.campo))}</b>}
                <span className={corrigido(p) ? 'fc-feito' : ''}>{corrigido(p) && <span className="fc-editado" style={{ marginLeft: 0, marginRight: 6 }}>✓ corrigido</span>}{p.problema}{p.gravidade === 'grave' && <span className="tag danger" style={{ marginLeft: 6 }}>grave</span>}{p.correcao && <span className="muted"> → {p.correcao}</span>}</span>
              </div>
            ))}</>}
          {!vazioFicha(pend) && <div className="fc-pend"><button className="link small" onClick={() => setVerPend(!verPend)}>{verPend ? '▾' : '▸'} O agente não conseguiu confirmar ({Array.isArray(pend) ? pend.length : 1})</button>{verPend && <div style={{ marginTop: 4 }}><FichaValor v={pend} /></div>}</div>}
        </div>
      )}
      {!chaves.length ? <p className="muted small">O agente ainda não entregou a ficha.</p> : grupos.map(([t, ks]) => (
        <div key={t}>
          <div className="fc-grupo">{t}</div>
          {ks.map((k) => {
            const [v, fonte] = separaFonte(f[k]);
            const cf = conferir.get(k);
            return (
              <div key={k} id={`fc-${it.id}-${k}`} className={'fc-campo' + (cf ? ' conf' : '')}>
                <div className="fc-k">{nome(k)}{cf && !editados[k] && <span className="fc-selo" title={cf.map((p) => p.problema).join('\n')}>conferir</span>}
                  {editados[k] && <span className="fc-editado" title={`Valor do agente: ${typeof it.data?.ficha_original?.[k] === 'string' ? it.data.ficha_original[k] : JSON.stringify(it.data?.ficha_original?.[k])}`}>corrigido por {editados[k].por}</span>}</div>
                {ed?.k === k ? (
                  <div className="fc-ed">
                    <textarea autoFocus rows={Math.min(14, Math.max(3, ed.texto.split('\n').length + 1))} value={ed.texto} onChange={(e) => setEd({ ...ed, texto: e.target.value, erro: null })} />
                    <div className="small muted">{ed.modo === 'linhas' ? 'Um item por linha.' : ed.modo === 'json' ? 'Campo com estrutura: mantenha o formato.' : ''} O valor do agente fica guardado.</div>
                    {ed.erro && <div className="small" style={{ color: 'var(--tx-c4273f, #c4273f)' }}>{ed.erro}</div>}
                    <div className="row gap-s" style={{ marginTop: 6 }}><button className="btn sm" onClick={() => setEd(null)}>Cancelar</button><button className="btn sm primary" onClick={salvarEdicao}>Salvar</button></div>
                  </div>
                ) : <div className="fc-v">{Array.isArray(v) && v.every((x) => typeof x === 'string')
                  ? <ul className="ficha-ul">{v.map((x, i) => { const [t, fo] = separaFonte(x); return <li key={i}>{t}{fo && <span className="fc-fonte">{fo}</span>}</li>; })}</ul>
                  : ehPares(v) ? <ListaPares v={v} />
                    : <><FichaValor v={v} />{fonte && <span className="fc-fonte">{fonte}</span>}</>}</div>}
                {podeEditar && ed?.k !== k && <button className="fc-lapis" title={`Corrigir ${nome(k)}`} onClick={() => abrirEdicao(k)}>✎</button>}
              </div>
            );
          })}
        </div>
      ))}
      {nFontes > 0 && (
        <div className="fc-fontes">
          <button className="link" onClick={() => setVerFontes(!verFontes)}>{verFontes ? '▾' : '▸'} Fontes dos dados ({nFontes})</button>
          {verFontes && <div className="small" style={{ marginTop: 6 }}><FichaValor v={fontes} /></div>}
        </div>
      )}
      <History h={it.history} />
    </Modal>
  );
}
const vazioFicha = (v) => v == null || v === '' || (Array.isArray(v) && !v.length) || (typeof v === 'object' && !Array.isArray(v) && !Object.keys(v).length);
function GenericDetail({ it, onClose }) {
  return (
    <Modal title={`${it.sku || ''} · ${it.title}`} wide onClose={onClose} footer={<DecideBar it={it} onClose={onClose} />}>
      {(it.ad_code || linkDoAnuncio(it)) && <p className="small" style={{ marginTop: 0 }}>Anúncio na plataforma: <AdLink i={it} /></p>}
      <p><Stage s={it.stage} /></p>
      {it.data?.grok && <div className="gc-live small"><b>Grok:</b> {it.data.grok.causa ? `problema de ${it.data.grok.causa} → ${it.data.grok.fluxo}. ` : ''}{it.data.grok.motivo} {it.data.grok.sugestao}</div>}
      {it.data?.sugestao && <div className="gc-live small"><b>Sugestão do app:</b> {it.data.sugestao}</div>}
      <pre className="gc-json">{JSON.stringify(it.data, null, 1)}</pre>
      <History h={it.history} />
    </Modal>
  );
}

// ---------- Promoções e cupons (por canal) ----------
function TabPromo({ one }) {
  const { isAdmin, businesses, channels } = useApp();
  const coupons = useData('/agents/coupons', [], { live: ['gc', 'ads'] });
  const tg = useData('/agents/targets', [], { live: ['gc', 'ads'] });
  const ads = useData('/ads', [], { live: ['ads'] });
  const [c, setC] = useState({ business_id: '', channel_id: '', account_id: '', percent: 5, renew: 'diario', run_time: '00:05' });
  const combos = (tg.data?.combos || []);
  const bid = one.id;
  const myCh = combos.filter((x) => x.business_id === bid).map((x) => channels.find((ch) => ch.id === x.channel_id)).filter(Boolean);
  const accs = (ads.data?.accounts || []).filter((a) => a.business_id === bid && a.channel_id === Number(c.channel_id) && a.active);
  const add = async () => {
    try { await api('/agents/coupons', { method: 'POST', body: { ...c, business_id: bid } }); emitLocal(); toast(isAdmin ? 'Cupom agendado' : 'Cupom criado — aguardando aprovação do administrador', 'success'); } catch (e) { toast(e.message, 'error'); }
  };
  const byCh = {};
  for (const x of coupons.data || []) (byCh[x.channel_name || 'Sem canal'] = byCh[x.channel_name || 'Sem canal'] || { color: x.channel_color, list: [] }).list.push(x);
  const ST = { aguardando_aprovacao: ['Aguardando aprovação', 'purple'], aprovado: ['Aprovado', 'green'], recusado: ['Recusado', 'gray'] };
  return (
    <div>
      <h3>Cupons</h3>
      <div className="card pad">
        <div className="row gap wrap">
          <select value={c.channel_id} onChange={(e) => setC({ ...c, channel_id: e.target.value, account_id: '' })}><option value="">Canal…</option>{myCh.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select>
          <select value={c.account_id} onChange={(e) => setC({ ...c, account_id: e.target.value })}><option value="">Conta principal</option>{accs.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select>
          <label className="small">Desconto % <input type="number" style={{ width: 60 }} value={c.percent} onChange={(e) => setC({ ...c, percent: e.target.value })} /></label>
          <select value={c.renew} onChange={(e) => setC({ ...c, renew: e.target.value })}><option value="diario">Renova todo dia</option><option value="semanal">Toda semana</option><option value="mensal">Todo mês</option></select>
          <label className="small">às <input type="time" value={c.run_time} onChange={(e) => setC({ ...c, run_time: e.target.value })} /></label>
          <button className="btn primary" disabled={!bid || !c.channel_id} onClick={add}>Criar cupom</button>
        </div>
        <p className="muted small" style={{ marginBottom: 0 }}>{isAdmin ? 'Você vê e aprova os cupons de todos os canais.' : 'Você cria cupons só nos canais em que é responsável; o administrador aprova.'} O app renova sozinho no horário (zero token).</p>
      </div>
      {Object.entries(byCh).sort().map(([ch, g]) => (
        <div key={ch} className="card table-wrap gc-ch">
          <div className="gc-ch-h"><span className="chan" style={{ background: g.color || '#8a90a6' }}>{ch}</span></div>
          <table className="simple">
            <thead><tr><th>Cliente · conta</th><th>Cupom</th><th>Criado por</th><th>Aprovação</th><th>Última execução</th><th /></tr></thead>
            <tbody>{g.list.map((x) => (
              <tr key={x.id}>
                <td className="small"><b>{x.business_name}</b> · {x.account_name || 'conta principal'}</td>
                <td><b>{Number(x.percent)}%</b> <span className="small muted">{x.renew} às {x.run_time}</span></td>
                <td className="small">{x.created_name || '—'}<div className="muted">{fmtDateTime(x.created_at)}</div></td>
                <td className="small"><span className={`gc-st ${(ST[x.status] || ['', 'gray'])[1]}`}>{(ST[x.status] || [x.status])[0]}</span>{x.approved_name && <div className="muted">{x.approved_name} · {fmtDateTime(x.approved_at)}</div>}
                  {isAdmin && x.status === 'aguardando_aprovacao' && <div><button className="btn sm primary" onClick={async () => { await api(`/agents/coupons/${x.id}`, { method: 'PATCH', body: { decide: true } }); emitLocal(); }}>Aprovar</button> <button className="btn sm" onClick={async () => { await api(`/agents/coupons/${x.id}`, { method: 'PATCH', body: { decide: false } }); emitLocal(); }}>Recusar</button></div>}</td>
                <td className="small">{x.last_run ? <>{fmtDateTime(x.last_run)}<div className="muted">{x.last_result}</div></> : <span className="muted">ainda não rodou</span>}</td>
                <td className="nowrap"><label className="check small"><input type="checkbox" checked={x.active} onChange={async (e) => { await api(`/agents/coupons/${x.id}`, { method: 'PATCH', body: { active: e.target.checked } }); emitLocal(); }} /> ativo</label></td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      ))}
      <AgentList tab="promo" cols={COLS.promo} Detail={GenericDetail} title="Promoções (o app calcula a margem, o Grok escolhe, você aprova)" />
    </div>
  );
}

// ---------- Ads: regras por cliente e por canal ----------
function TabAds({ one }) {
  const { businesses, channels } = useApp();
  const tg = useData('/agents/targets', [], { live: ['gc', 'ads'] });
  if (!tg.data) return <Loading />;
  const { cliente, canal, combos, admin } = tg.data;
  const cl = (b) => cliente.find((t) => t.business_id === b) || {};
  const chT = (b, c) => canal.find((t) => t.business_id === b && t.channel_id === c) || {};
  const save = async (business_id, channel_id, row, k, v) => { try { await api('/agents/targets', { method: 'PUT', body: { ...row, business_id, channel_id, [k]: v } }); emitLocal(); } catch (e) { toast(e.message, 'error'); } };
  const K = [['acos_max', 'ACOS máx. %'], ['tacos_max', 'TACoS máx. %'], ['roas_min', 'ROAS mín.'], ['margem_min', 'Margem mín. %']];
  const cell = (b, c, row, k, can) => <td key={k}><input type="number" step="0.1" style={{ width: 78 }} disabled={!can} defaultValue={row[k] ?? ''} key={`${b}-${c}-${k}-${row[k]}`} placeholder={c ? String(cl(b)[k] ?? '') : ''} onBlur={(e) => String(e.target.value) !== String(row[k] ?? '') && save(b, c, row, k, e.target.value)} /></td>;
  return (
    <div>
      <div className="gc-rules small">O app <b>nunca</b> mexe no gasto sozinho. Depois de qualquer mudança o SKU fica <b>travado 7 dias</b>. A regra do canal vale primeiro; o campo vazio usa a regra geral do cliente. Sem ACOS máximo, vale o de equilíbrio (margem antes do Ads).</div>
      <div className="card table-wrap" style={{ marginBottom: 12 }}>
        <table className="simple"><thead><tr><th>Regras</th>{K.map(([, l]) => <th key={l}>{l}</th>)}</tr></thead>
          <tbody>{businesses.filter((b) => b.id === one.id).map((b) => (
            <React.Fragment key={b.id}>
              <tr className="gc-trow"><td><b>{b.name}</b> <span className="muted small">(geral)</span></td>{K.map(([k]) => cell(b.id, null, cl(b.id), k, admin))}</tr>
              {combos.filter((x) => x.business_id === b.id).map((x) => { const ch = channels.find((cc) => cc.id === x.channel_id); return (
                <tr key={x.channel_id}><td style={{ paddingLeft: 24 }}><span className="chan" style={{ background: ch?.color }}>{ch?.name}</span></td>{K.map(([k]) => cell(b.id, x.channel_id, chT(b.id, x.channel_id), k, true))}</tr>
              ); })}
            </React.Fragment>
          ))}</tbody></table>
      </div>
      <AgentList tab="ads" cols={COLS.ads} Detail={GenericDetail} />
    </div>
  );
}

// ---------- Pesquisa + Funil ----------
const ETAPAS = [['a_subir', 'A subir', 'Sem ID ou na fila de anúncios', 'Passa por Anúncios, Fotos e Clips', '—'], ['frio', 'Frio', '0 a 15 vendas em 30 dias', 'Fotos, título, ficha, clip', 'Visibilidade'],
  ['morno', 'Morno', 'Mais de 15 vendas', 'Avaliações, objeções, preço', 'Crescimento'], ['quente', 'Quente', 'Mais de 15 vendas e curva A', 'Estoque, Full, catálogo, margem', 'Rentabilidade']];
function TabFunil({ one }) {
  const funil = useData('/gc/funil', [], { live: ['gc', 'ads'] });
  const [raw, setRaw] = useState('');
  const [et, setEt] = useState('frio');
  const add = async () => {
    const lines = raw.split('\n').map((l) => l.split(/[;\t]/).map((x) => x.trim())).filter((r) => r[0]);
    try {
      await api('/agents/opportunities', { method: 'POST', body: { business_id: one?.id, items: lines.map(([titulo, categoria, faturamento, vendedores, preco, margem]) => ({ title: titulo, data: { categoria, faturamento_categoria: faturamento, vendedores, faixa_preco: preco, margem_estimada: margem } })) } });
      setRaw(''); emitLocal(); toast(`${lines.length} oportunidade(s) — o Grok avalia na próxima rodada`, 'success');
    } catch (e) { toast(e.message, 'error'); }
  };
  const rows = funil.data || [];
  const count = (k) => rows.filter((r) => r.etapa === k).length;
  return (
    <div>
      <h3>Funil de crescimento — quais produtos trabalhar</h3>
      <div className="gc-funil">
        {ETAPAS.map(([k, l, crit, foco, ads]) => (
          <button key={k} className={'gc-et ' + k + (et === k ? ' on' : '')} onClick={() => setEt(k)}>
            <b>{l}</b><span className="gc-n">{funil.data ? count(k) : '…'}</span><small>{crit}</small><small>Foco: {foco}</small><small>Ads: {ads}</small>
          </button>
        ))}
      </div>
      <p className="small muted">Etapa estimada pelas vendas dos últimos 30 dias e pela curva ABC (o sistema ainda não tem a posição de página). Rotina: <b>seg</b> classifica · <b>ter</b> ajusta os frios · <b>qua</b> Ads por etapa · <b>qui</b> estoque e Full dos quentes · <b>sex</b> mede.</p>
      <div className="card table-wrap" style={{ maxHeight: 360, overflow: 'auto' }}>
        <table className="simple"><thead><tr><th>SKU</th><th>Anúncio</th><th>Vendas 30d</th><th>Faturamento</th><th>Conversão</th><th>Curva</th><th>TACoS</th></tr></thead>
          <tbody>{rows.filter((r) => r.etapa === et).sort((a, b) => b.fat - a.fat).slice(0, 300).map((r) => (
            <tr key={r.ad_id}><td className="mono">{r.sku || '—'}</td><td className="small ellip">{r.title} <AdLink i={r} novo="sem ID" /></td><td>{Math.round(r.qty)}</td><td>{brl(r.fat)}</td><td>{pct(r.conversao)}</td><td>{r.curva || '—'}</td><td>{pct(r.tacos)}</td></tr>
          ))}</tbody></table>
      </div>
      <h3>Pesquisa de mercado</h3>
      {one ? (
        <div className="card pad">
          <p className="small muted" style={{ marginTop: 0 }}>Cole o que o Claude trouxe da JoomPulse (uma oportunidade por linha): <code>produto; categoria; faturamento da categoria; vendedores ativos x com venda; faixa de preço; margem estimada</code>. O Grok avalia e você aprova; aprovada, vira anúncio a subir.</p>
          <textarea rows={3} value={raw} onChange={(e) => setRaw(e.target.value)} style={{ width: '100%' }} />
          <button className="btn" disabled={!raw.trim()} onClick={add} style={{ marginTop: 6 }}>Enviar para o Grok avaliar</button>
        </div>
      ) : <p className="gc-warn">Escolha o cliente no seletor do topo para mandar oportunidades.</p>}
      <AgentList tab="oportunidade" cols={COLS.oportunidade} Detail={GenericDetail} />
    </div>
  );
}

// ---------- Avaliar anúncios: o que o agente marcou no checklist da página Anúncios ----------
const CK_LABEL = { anuncio: 'No ar', titulo: 'Título', descricao: 'Descrição', ficha: 'Ficha técnica', categoria: 'Categoria', capa: 'Capa', ambientada: 'Ambientada', beneficios: 'Benefícios', objecao: 'Objeções', como_usar: 'Como usar', extra: 'Img. extra', video: 'Vídeo', ads: 'ADS', afiliados: 'Afiliados', promocao: 'Promoção', cupom: 'Cupom', relampago: 'Relâmpago' };
const ST_LABEL = { ok: '✓', m: 'M', na: 'N/A' };
const CK_ORDEM = ['anuncio', 'titulo', 'descricao', 'ficha', 'categoria', 'capa', 'ambientada', 'beneficios', 'objecao', 'como_usar', 'extra', 'video', 'ads', 'afiliados', 'promocao', 'cupom', 'relampago'];
const DS_ST = { aguardando: ['Aguardando você', 'purple'], aprovada: ['Aprovada', 'green'], recusada: ['Recusada', 'gray'] };
function Avaliacoes({ one }) {
  const { isAdmin } = useApp();
  const { data } = useData('/ad-evaluations', [], { live: ['gc', 'ads'] });
  const [q, setQ] = useState('');
  const [plat, setPlat] = useState('');
  const [conta, setConta] = useState('');
  const [sit, setSit] = useState('');
  const [aberto, setAberto] = useState(() => new Set());
  if (!data) return <Loading />;
  const undo = async (e) => { if (!confirm('Desfazer o que o agente marcou nesta vistoria? Itens que alguém mexeu depois ficam como estão.')) return; try { const r = await api(`/ad-evaluations/${e.id}/undo`, { method: 'POST' }); emitLocal(); toast(`${plural(r.desfeitos, 'item voltou', 'itens voltaram')} ao que era`, 'success'); } catch (er) { toast(er.message, 'error'); } };
  const decide = async (ids, ok) => { try { const r = await api('/demand-suggestions/decide', { method: 'POST', body: { ids, ok } }); emitLocal(); if (r.juntos_do_sku) toast(`${ok ? 'Aprovado' : 'Recusado'} junto: ${plural(r.juntos_do_sku, 'pedido igual', 'pedidos iguais')} do mesmo SKU (fotos e clips são um por produto)`, 'success'); } catch (er) { toast(er.message, 'error'); } };
  const abre = (id) => setAberto((x) => { const n = new Set(x); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const doCli = data.filter((e) => e.business_id === one.id);
  const busca = q.trim().toLowerCase();
  const passa = (e, { semPlat, semSit } = {}) => (semPlat || ((!plat || e.channel_id === Number(plat)) && (!conta || e.account_id === Number(conta))))
    && (semSit || !sit || situacaoVistoria(e)[sit]) && (!busca || `${e.sku} ${e.ad_code} ${e.title}`.toLowerCase().includes(busca));
  const canais = [...new Map(doCli.map((e) => [e.channel_id, { id: e.channel_id, nome: e.channel_name }])).values()].sort((x, y) => x.nome.localeCompare(y.nome));
  const contas = [...new Map(doCli.filter((e) => !plat || e.channel_id === Number(plat)).map((e) => [e.account_id, { id: e.account_id, nome: e.account_name, canal: e.channel_id }])).values()];
  const contasPorCanal = canais.some((c) => doCli.filter((e) => e.channel_id === c.id).reduce((s, e) => s.add(e.account_id), new Set()).size > 1);
  const lista = doCli.filter((e) => passa(e));
  const nPlat = (id) => doCli.filter((e) => (!id || e.channel_id === id) && passa(e, { semPlat: true })).length;
  const nSit = (k) => doCli.filter((e) => (!k || situacaoVistoria(e)[k]) && passa(e, { semSit: true })).length;
  return (
    <div>
      <PedirAvaliacao one={one} />
      <div className="card av-card">
        <div className="av-topo"><h3 className="grow">Última vistoria de cada anúncio</h3><input placeholder="Buscar SKU, ID ou título…" value={q} onChange={(e) => setQ(e.target.value)} style={{ width: 260 }} /></div>
        <p className="small muted av-sub">O agente nunca troca o que uma pessoa marcou.</p>
        {canais.length > 1 && (
          <div className="av-ln"><span className="av-lb">Plataforma</span><div className="av-chips">
            <Chip on={!plat} onClick={() => { setPlat(''); setConta(''); }}>Todos · {nPlat(0)}</Chip>
            {canais.map((c) => <Chip key={c.id} on={plat === String(c.id)} onClick={() => { setPlat(String(c.id)); setConta(''); }}>{c.nome} · {nPlat(c.id)}</Chip>)}
            {contasPorCanal && <select className="sm" value={conta} onChange={(e) => setConta(e.target.value)} style={{ marginLeft: 6 }}><option value="">Todas as contas</option>{contas.map((c) => <option key={c.id} value={c.id}>{canais.find((x) => x.id === c.canal)?.nome} · {c.nome}</option>)}</select>}
          </div></div>
        )}
        <div className="av-ln"><span className="av-lb">Situação</span><div className="av-chips">
          {[['', 'Todos'], ['espera', 'Esperando você'], ['andamento', 'Em andamento'], ['resolvido', 'Resolvido']].map(([k, l]) => <Chip key={k} on={sit === k} onClick={() => setSit(k)}>{l} · {nSit(k)}</Chip>)}
        </div></div>
        {!lista.length ? <Empty>{doCli.length ? 'Nenhuma vistoria com esse filtro.' : 'Nenhum anúncio vistoriado ainda.'}</Empty> : <div className="vt-lista">{lista.map((e) => (
          <VistoriaLinha key={e.id} e={e} aberto={aberto.has(e.id)} onAbrir={() => abre(e.id)} decide={decide} undo={isAdmin ? undo : null} />
        ))}</div>}
      </div>
    </div>
  );
}

// situação de uma vistoria: cada anúncio cai em uma só.
// Esperando você = pedido aguardando aprovação · Em andamento = pedido aprovado cujo item ainda não ficou ✓, ou item M sem pedido · Resolvido = o resto
const feito = (e, item) => ['ok', 'na'].includes(e.checks?.[item]?.s);
const situacaoVistoria = (e) => {
  const ped = e.pedidos || [];
  const espera = ped.some((d) => d.status === 'aguardando');
  const comAgentes = ped.filter((d) => d.status === 'aprovada' && !feito(e, d.item)).length;
  const temM = CK_ORDEM.some((k) => e.checks?.[k]?.s === 'm');
  const andamento = !espera && (comAgentes > 0 || temM);
  return { espera, andamento, resolvido: !espera && !andamento, comAgentes };
};
function VistoriaLinha({ e, aberto, onAbrir, decide, undo }) {
  const mudou = new Set((e.changes || []).map((c) => c.k));
  const st = (k) => e.checks?.[k]?.s || null;
  const contam = CK_ORDEM.filter((k) => st(k) !== 'na');
  const ok = contam.filter((k) => st(k) === 'ok').length;
  const ped = e.pedidos || [];
  const esperando = ped.filter((d) => d.status === 'aguardando');
  const sit = situacaoVistoria(e);
  const problemas = CK_ORDEM.filter((k) => st(k) === 'm' || (!st(k) && ped.some((d) => d.item === k)));
  const semPedido = CK_ORDEM.filter((k) => !st(k) && !ped.some((d) => d.item === k));
  const extras = ped.filter((d) => !problemas.includes(d.item));
  const linhaPedido = (d) => (
    <div key={d.id} className="vt-ped">
      <span className="vt-txt">{d.o_que_melhorar}{d.prioridade === 'alta' && <span className="tag danger" style={{ marginLeft: 6 }}>Alta</span>}{d.juntos > 1 && <div className="small muted">Vale para o SKU: decide junto {d.juntos} pedidos de {d.destino === 'foto' ? 'fotos' : 'clips'} deste produto (todos os canais)</div>}</span>
      <span className="muted small nowrap">{d.destino_nome}</span>
      <span className="nowrap" style={{ textAlign: 'right' }}>{d.status === 'aguardando' ? <><button className="btn sm" onClick={() => decide([d.id], false)}>Recusar</button> <button className="btn sm primary" onClick={() => decide([d.id], true)}>Aprovar</button></>
        : d.status === 'aprovada' ? (feito(e, d.item) ? <span className="small vt-okt">Feito ✓</span> : <span className="small vt-andt">Aprovado · com o agente</span>)
          : <span className="small muted">{DS_ST[d.status]?.[0] || d.status}</span>}</span>
    </div>
  );
  return (
    <div className={'vt-linha' + (e.undone_at ? ' desfeita' : '')}>
      <div className="vt-cab" onClick={onAbrir}>
        <span className={'vt-seta' + (aberto ? ' on' : '')}>›</span>
        <div className="vt-id">
          <div className="vt-tit">{e.title || e.sku || '—'}</div>
          <div className="small muted">{e.channel_name}{e.account_name ? ` · ${e.account_name}` : ''} · <span className="mono">{e.sku || 'sem SKU'}</span>{e.ad_code && <> · <span onClick={(x) => x.stopPropagation()}><AdLink i={e} /></span></>} · vistoria {fmtDateTime(e.created_at)}{e.vistorias > 1 ? ` (${e.vistorias}ª)` : ''}{e.undone_at ? ' · desfeita' : ''}</div>
          {!aberto && problemas.length > 0 && <div className="vt-probs">{problemas.slice(0, 6).map((k) => <span key={k} className={'vt-pb ' + (st(k) === 'm' ? 'm' : 'p')}>{CK_LABEL[k]}</span>)}{problemas.length > 6 && <span className="vt-pb p">+{problemas.length - 6}</span>}</div>}
        </div>
        <div className="vt-dir">
          <div className="vt-bar" title={`${ok} de ${contam.length} itens do checklist ok`}>{CK_ORDEM.map((k) => <i key={k} className={st(k) || 'pend'} title={`${CK_LABEL[k]}: ${st(k) === 'ok' ? 'ok' : st(k) === 'm' ? 'precisa melhorar' : st(k) === 'na' ? 'não se aplica' : 'pendente'}${mudou.has(k) ? ' (marcado nesta vistoria)' : ''}`} />)}<b>{ok}/{contam.length}</b></div>
          {esperando.length > 0 ? <div className="vt-res"><span className="vt-espera">{esperando.length} esperando você</span>{esperando.length > 1 && <button className="btn sm" onClick={(x) => { x.stopPropagation(); decide(esperando.map((d) => d.id), true); }}>Aprovar todos</button>}</div>
            : sit.andamento ? <div className="vt-res"><span className="vt-and">{sit.comAgentes ? `${sit.comAgentes} com os agentes` : 'Em andamento'}</span></div>
              : <div className="vt-res"><span className="vt-ok">Resolvido</span></div>}
        </div>
      </div>
      {aberto && (
        <div className="vt-corpo">
          {problemas.map((k) => (
            <div key={k} className="vt-prob">
              <span><span className={'vt-pb ' + (st(k) === 'm' ? 'm' : 'p')}>{CK_LABEL[k]}{st(k) === 'm' ? ' · M' : ''}</span>{mudou.has(k) && <div className="small muted" style={{ marginTop: 2 }}>marcado agora</div>}</span>
              <div>{ped.filter((d) => d.item === k).map(linhaPedido)}{!ped.some((d) => d.item === k) && <span className="small muted">Sem pedido do agente</span>}</div>
            </div>
          ))}
          {extras.length > 0 && <div className="vt-prob"><span><span className="vt-pb p">Outros</span></span><div>{extras.map(linhaPedido)}</div></div>}
          <div className="small muted vt-pe">{semPedido.length > 0 && <>Pendentes sem pedido: {semPedido.map((k) => CK_LABEL[k]).join(', ')}</>}
            {undo && !e.undone_at && mudou.size > 0 && <>{semPedido.length > 0 && ' · '}<button className="link small" onClick={() => undo(e)}>Desfazer esta vistoria</button></>}</div>
        </div>
      )}
    </div>
  );
}

const REQ_ST = { pendente: ['Na fila do agente', 'purple'], em_andamento: ['Avaliando', 'orange'], concluido: ['Concluído', 'green'], cancelado: ['Cancelado', 'gray'] };
const CURVAS_FILTRO = [['A+', 'A+'], ['A-', 'A-'], ['B+', 'B+'], ['B-', 'B-'], ['C+', 'C+'], ['C-', 'C-'], ['S', 'Sem curva']];
const STATUS_FILTRO = [['ativo', 'Ativos'], ['pausado', 'Pausados'], ['em_revisao', 'Em revisão'], ['inativo', 'Inativos']];
const descreveFiltro = (f, chName) => [f.canais?.length ? f.canais.map(chName).join(', ') : 'todos os marketplaces', f.curvas?.length ? `curva ${f.curvas.map((c) => (c === 'S' ? 'sem curva' : c)).join(', ')}` : 'todas as curvas',
  (f.status || []).map((x) => STATUS_FILTRO.find((y) => y[0] === x)?.[1].toLowerCase() || x).join(' e '), f.pular_dias ? `sem os avaliados nos últimos ${f.pular_dias} dias` : null].filter(Boolean).join(' · ');
const plural = (n, um, varios) => `${n} ${n === 1 ? um : varios}`;
const Chip = ({ on, onClick, children }) => <button type="button" className={'av-chip' + (on ? ' on' : '')} onClick={onClick}>{on && '✓ '}{children}</button>;
const etiquetasPedido = (e, chName) => {
  const f = e.filtro;
  if (!f) return [e.ad_ids?.length ? plural(e.ad_ids.length, 'anúncio escolhido', 'anúncios escolhidos') : 'Todos os anúncios'];
  return [f.canais?.length ? f.canais.map(chName).join(', ') : 'Todos os marketplaces', f.curvas?.length ? `Curva ${f.curvas.map((c) => (c === 'S' ? 'sem curva' : c)).join(', ')}` : 'Todas as curvas',
    (f.status || []).map((x) => STATUS_FILTRO.find((y) => y[0] === x)?.[1] || x).join(', '), f.pular_dias ? `Sem os avaliados em ${f.pular_dias} dias` : null].filter(Boolean);
};
function PedirAvaliacao({ one }) {
  const { isAdmin, channels } = useApp();
  const reqs = useData('/eval-requests', [], { live: ['gc', 'ads'] });
  const ads = useData('/ads', [], { live: ['ads'] });
  const [f, setF] = useState({ modo: 'filtro', q: '', sel: [], canais: [], curvas: [], status: ['ativo', 'pausado'], pular: true, pular_dias: 15 });
  const [conta, setConta] = useState(null);
  const bid = one.id;
  const lista = (ads.data?.ads || []).filter((a) => !bid || a.business_id === bid);
  const achados = f.q.trim().length < 2 ? [] : lista.filter((a) => `${a.sku} ${a.ad_code} ${a.title}`.toLowerCase().includes(f.q.trim().toLowerCase())).slice(0, 30);
  const chName = (id) => (channels || []).find((c) => c.id === id)?.name || '';
  const canaisDoCliente = [...new Set(lista.map((a) => a.channel_id))].filter(Boolean).sort((x, y) => chName(x).localeCompare(chName(y)));
  const filtro = { canais: f.canais, curvas: f.curvas, status: f.status, pular_dias: f.pular ? f.pular_dias : 0 };
  const chave = JSON.stringify([bid, filtro]);
  useEffect(() => {
    if (f.modo !== 'filtro' || !bid || !isAdmin) return undefined;
    setConta(null);
    const t = setTimeout(() => { api('/eval-requests/contar', { method: 'POST', body: { business_id: bid, filtro } }).then((r) => setConta(r)).catch(() => setConta({ total: 0, no_filtro: 0, pulados: 0 })); }, 300);
    return () => clearTimeout(t);
  }, [chave, f.modo]); // eslint-disable-line react-hooks/exhaustive-deps
  const total = f.modo === 'escolher' ? f.sel.length : conta?.total ?? null;
  const alterna = (k, v) => setF({ ...f, [k]: f[k].includes(v) ? f[k].filter((x) => x !== v) : [...f[k], v] });
  const pedir = async () => {
    if (!total) return toast('Nenhum anúncio com essa escolha', 'error');
    if (!confirm(f.modo === 'filtro' ? `Pedir ao agente para avaliar ${plural(total, 'anúncio', 'anúncios')}?\n${descreveFiltro(filtro, chName)}\nQuem fatura mais é avaliado primeiro.` : `Pedir ao agente para avaliar ${plural(total, 'anúncio', 'anúncios')}?`)) return;
    try { const r = await api('/eval-requests', { method: 'POST', body: f.modo === 'filtro' ? { business_id: bid, filtro } : { business_id: bid, ad_ids: f.sel } }); toast(`Pedido feito: ${plural(r.total, 'anúncio', 'anúncios')} na fila do agente`, 'success'); setF({ ...f, sel: [], q: '' }); emitLocal(); }
    catch (e) { toast(e.message, 'error'); }
  };
  const d = reqs.data;
  return (
    <div>
      {isAdmin && (
        <div className="card av-card">
          <div className="av-topo">
            <h3 className="grow">Pedir avaliação</h3>
            <div className="mini-seg"><button className={f.modo === 'filtro' ? 'on' : ''} onClick={() => setF({ ...f, modo: 'filtro' })}>Por filtro</button><button className={f.modo === 'escolher' ? 'on' : ''} onClick={() => setF({ ...f, modo: 'escolher' })}>Escolher anúncios</button></div>
          </div>
          <p className="small muted av-sub">O agente só avalia o que você pede aqui (ou os selecionados na página Anúncios). Quem fatura mais é avaliado primeiro.</p>
          {f.modo === 'filtro' && (<>
            <div className="av-ln"><span className="av-lb">Marketplace</span><div className="av-chips">
              <Chip on={!f.canais.length} onClick={() => setF({ ...f, canais: [] })}>Todos</Chip>
              {canaisDoCliente.map((c) => <Chip key={c} on={f.canais.includes(c)} onClick={() => alterna('canais', c)}>{chName(c)}</Chip>)}
            </div></div>
            <div className="av-ln"><span className="av-lb">Curva</span><div>
              <div className="av-chips"><Chip on={!f.curvas.length} onClick={() => setF({ ...f, curvas: [] })}>Todas</Chip>{CURVAS_FILTRO.map(([k, l]) => <Chip key={k} on={f.curvas.includes(k)} onClick={() => alterna('curvas', k)}>{l}</Chip>)}</div>
              <div className="av-dica">Curva de cada conta de cada marketplace, pelo faturamento dos últimos 30 dias</div>
            </div></div>
            <div className="av-ln"><span className="av-lb">Status</span><div>
              <div className="av-chips">{STATUS_FILTRO.map(([k, l]) => <Chip key={k} on={f.status.includes(k)} onClick={() => (f.status.length > 1 || !f.status.includes(k)) && alterna('status', k)}>{l}</Chip>)}</div>
              <div className="av-dica">Excluídos na plataforma nunca entram; anúncio de canal sem leitura de status entra</div>
            </div></div>
            <div className="av-ln"><span className="av-lb">Já avaliados</span>
              <label className="check small"><input type="checkbox" checked={f.pular} onChange={(e) => setF({ ...f, pular: e.target.checked })} /> Pular os avaliados nos últimos <input type="number" min="1" max="365" value={f.pular_dias} onChange={(e) => setF({ ...f, pular_dias: Math.max(1, parseInt(e.target.value, 10) || 15) })} style={{ width: 56 }} disabled={!f.pular} /> dias</label>
            </div>
          </>)}
          {f.modo === 'escolher' && (
            <div style={{ marginTop: 4 }}>
              <input placeholder="Buscar por SKU, ID ou título…" value={f.q} onChange={(e) => setF({ ...f, q: e.target.value })} style={{ width: 360 }} />
              {achados.length > 0 && <div className="gc-ro small" style={{ marginTop: 6 }}>{achados.map((a) => (
                <label key={a.id} className="check" style={{ display: 'flex' }}><input type="checkbox" checked={f.sel.includes(a.id)} onChange={() => setF({ ...f, sel: f.sel.includes(a.id) ? f.sel.filter((x) => x !== a.id) : [...f.sel, a.id] })} />
                  <span className="mono">{a.sku || '—'}</span>&nbsp;<span className="muted">{chName(a.channel_id)} · </span><AdLink i={a} novo="sem ID" />&nbsp;{a.title}</label>
              ))}</div>}
              {f.sel.length > 0 && <p className="small">{plural(f.sel.length, 'anúncio escolhido', 'anúncios escolhidos')} · <button className="link small" onClick={() => setF({ ...f, sel: [] })}>limpar</button></p>}
            </div>
          )}
          <div className="av-rodape">
            <div className="av-nums">
              {f.modo === 'filtro' ? (conta == null ? <span className="muted small">Contando…</span> : <>
                <div><b>{conta.no_filtro}</b><span>no filtro</span></div>
                {conta.pulados > 0 && <div className="av-menos"><b>−{conta.pulados}</b><span>avaliados há menos de {f.pular_dias} dias</span></div>}
                <div className="av-vai"><b>{conta.total}</b><span>vão para a fila</span></div>
              </>) : <div className="av-vai"><b>{f.sel.length}</b><span>{f.sel.length === 1 ? 'escolhido' : 'escolhidos'}</span></div>}
            </div>
            <button className="btn primary" onClick={pedir} disabled={total == null}>{total == null ? 'Contando…' : `Avaliar ${plural(total, 'anúncio', 'anúncios')}`}</button>
          </div>
        </div>
      )}
      {d && d.pedidos.filter((e) => e.business_id === bid).length > 0 && (
        <div className="card av-card">
          <h3 style={{ margin: '0 0 6px' }}>Pedidos</h3>
          <table className="simple av-hist">
            <thead><tr><th style={{ width: 120 }}>Quando</th><th>O quê</th><th style={{ width: 230 }}>Resultado</th><th style={{ width: 90 }} /></tr></thead>
            <tbody>{d.pedidos.filter((e) => e.business_id === bid).map((e) => {
              const andando = ['pendente', 'em_andamento'].includes(e.status);
              return (
                <tr key={e.id}>
                  <td className="small nowrap">{fmtDateTime(e.created_at)}<div className="muted">{e.requested_name}</div></td>
                  <td><div className="av-tags">{etiquetasPedido(e, chName).map((t) => <span key={t}>{t}</span>)}</div></td>
                  <td className="small">
                    {e.status === 'concluido' ? <span className="gc-st green">{plural(e.feitos, 'avaliado', 'avaliados')}</span>
                      : e.status === 'cancelado' ? <span className="gc-st gray">Cancelado · {e.feitos} de {e.total}</span>
                        : <><span className={`gc-st ${REQ_ST[e.status]?.[1] || 'gray'}`}>{REQ_ST[e.status]?.[0]} · {e.feitos} de {e.total}</span><div className="av-barra"><i style={{ width: `${e.total ? Math.round((e.feitos / e.total) * 100) : 0}%` }} /></div></>}
                    {e.melhorias > 0 && <div className="muted" style={{ marginTop: 3 }}>{plural(e.melhorias, 'pedido de melhoria', 'pedidos de melhoria')}{e.melhorias_aguardando > 0 && <> · <b className="av-espera">{e.melhorias_aguardando} esperando você</b></>}</div>}
                  </td>
                  <td style={{ textAlign: 'right' }}>{isAdmin && andando && <button className="btn sm" onClick={async () => { await api(`/eval-requests/${e.id}/cancel`, { method: 'POST' }); emitLocal(); }}>Cancelar</button>}</td>
                </tr>
              );
            })}</tbody>
          </table>
          <p className="small muted" style={{ margin: '8px 0 0' }}>{d.agente_ultimo_contato ? `Última conexão do agente: ${fmtDateTime(d.agente_ultimo_contato)}` : 'O agente ainda não se conectou — gere a chave dele em Configurações → IA e chaves.'}</p>
        </div>
      )}
    </div>
  );
}

const PRIO = { alta: ['Alta', 'danger'], media: ['Média', ''], baixa: ['Baixa', ''] };

const ABA_FUNC = { avaliar: 'avaliacao', ficha: 'ficha', texto: 'texto', anuncios: 'anuncios', novos: 'anuncios', promocoes: 'promocoes', ads: 'ads', fotos: 'fotos', clips: 'clips', funil: 'funil' };
export function GuiaModal({ func, onClose }) {
  const { isAdmin } = useApp();
  const { data } = useData(`/agent-guides/${func}`);
  const [txt, setTxt] = useState(null);
  const v = txt ?? data?.conteudo ?? '';
  const save = async (body) => { try { await api(`/agent-guides/${func}`, { method: 'PUT', body }); emitLocal(); toast(body.voltar_padrao ? 'Voltou ao guia padrão' : 'Guia salvo — a IA já lê a versão nova', 'success'); setTxt(null); } catch (e) { toast(e.message, 'error'); } };
  return (
    <Modal title={`Guia do agente · ${data?.nome || ''}`} wide onClose={onClose} footer={<>
      {isAdmin && data?.origem === 'editado' && data?.tem_padrao && <button className="btn" onClick={() => confirm('Voltar ao guia padrão do sistema? A versão editada é descartada.') && save({ voltar_padrao: true })}>Voltar ao padrão</button>}
      <span className="grow" /><button className="btn" onClick={onClose}>Fechar</button>
      {isAdmin && <button className="btn primary" disabled={txt == null} onClick={() => save({ conteudo: v })}>Salvar</button>}
    </>}>
      {!data ? <Loading /> : (<>
        <p className="small muted" style={{ marginTop: 0 }}>O agente lê este guia pela API (<code>GET /api/agente/guia</code>) sempre que quiser conferir o que fazer.
          {data.origem === 'editado' ? ` Editado por ${data.atualizado_por || '—'} em ${fmtDateTime(data.atualizado_em)}.` : data.origem === 'padrao' ? ' Versão padrão do sistema.' : ' Esta função ainda não tem guia.'}</p>
        <textarea value={v} readOnly={!isAdmin} onChange={(e) => setTxt(e.target.value)} rows={26} style={{ width: '100%', fontFamily: 'ui-monospace, monospace', fontSize: 12.5 }} placeholder="Ainda sem guia para este agente." />
      </>)}
    </Modal>
  );
}

// fila de envio: o que já foi aprovado e o sistema sobe (todo dia às 18h, um envio por anúncio, com a trava de 7 dias)
const NOME_PARTE = { titulo: 'Título', descricao: 'Descrição', fotos: 'Fotos', video: 'Vídeo', ficha: 'Ficha técnica', categoria: 'Categoria', variacoes: 'Variações', anuncio_novo: 'Anúncio novo' };
const curto = (v, n = 160) => { const t = v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v); return t.length > n ? t.slice(0, n) + '…' : t; };
function Mudanca({ m }) {
  const [aberto, setAberto] = useState(false);
  const longo = String(m.de ?? '').length > 160 || String(m.para ?? '').length > 160;
  return (
    <div style={{ marginBottom: 4 }}>
      <b>{m.campo}</b>{' '}
      {aberto ? <div className="small"><div style={{ whiteSpace: 'pre-wrap' }}><span className="muted">De:</span> {String(m.de ?? '(vazio)')}</div><div style={{ whiteSpace: 'pre-wrap' }}><span className="muted">Para:</span> {String(m.para ?? '')}</div></div>
        : <span className="small"><span className="muted" style={{ textDecoration: 'line-through' }}>{curto(m.de) || '(vazio)'}</span> → <span style={{ color: 'var(--tx-00854d)' }}>{curto(m.para)}</span></span>}
      {longo && <> <button className="btn sm" onClick={() => setAberto(!aberto)}>{aberto ? 'menos' : 'ver tudo'}</button></>}
    </div>
  );
}
function Envios({ one }) {
  const { isAdmin } = useApp();
  const { data } = useData('/agents/items?tab=envio', [], { live: ['gc', 'ads'] });
  const [v, setV] = useState('aprovar');
  const [canal, setCanal] = useState('');
  const [pacote, setPacote] = useState(null);
  if (!data) return <Loading />;
  const doCliente = data.filter((i) => i.business_id === one.id && (!canal || String(i.channel_id) === canal));
  const canais = [...new Map(data.filter((i) => i.business_id === one.id).map((i) => [String(i.channel_id), i])).values()];
  const aprovado = (i) => !!i.data?.aprovado_envio;
  const grupos = {
    aprovar: doCliente.filter((i) => i.stage === 'na_fila' && !aprovado(i)),
    subindo: doCliente.filter((i) => i.stage === 'na_fila' && aprovado(i)),
    concluido: doCliente.filter((i) => i.stage === 'enviado'),
    falhou: doCliente.filter((i) => i.stage === 'falhou'),
  };
  const lista = [...grupos[v]].sort((a, b) => v === 'concluido' ? String(b.data?.enviado_em || '').localeCompare(String(a.data?.enviado_em || ''))
    : String(a.sku || '').localeCompare(String(b.sku || '')) || String(a.ad_code || '').localeCompare(String(b.ad_code || '')));
  const agora = async () => { if (!confirm('Colocar agora na fila os aprovados que estão esperando nova tentativa? Cada canal sobe um anúncio por vez; anúncios na trava de 7 dias continuam esperando.')) return; try { const r = await api('/agents/envio-agora', { method: 'POST' }); emitLocal(); toast(`${r.na_fila} anúncio(s) entraram na fila`, 'success'); } catch (e) { toast(e.message, 'error'); } };
  const MSG = { aprovar: 'Aprovado: entrou na fila do canal (sobe um anúncio por vez)', recusar: 'Envio recusado: nada sobe', previa: 'Prévia atualizada', tentar: 'Voltou para a fila de envio' };
  const acao = async (id, qual, body) => {
    try { await api(`/agents/envios/${id}/${qual}`, { method: 'POST', body }); emitLocal(); toast(MSG[qual], 'success'); }
    catch (e) {
      // galeria com menos de 6 fotos: pergunta antes de subir assim
      if (qual === 'aprovar' && /menos de \d+/.test(e.message) && confirm(`${e.message}\n\nSubir mesmo assim?`)) return acao(id, 'aprovar', { ...(body || {}), confirmar_poucas_fotos: true });
      toast(e.message, 'error');
    }
  };
  const restaurar = async (i) => {
    if (!confirm('Voltar a galeria de fotos que estava no ar antes deste envio? Entra como um envio novo: você vê a prévia e aprova antes de subir.')) return;
    try { await api(`/agents/envios/${i.id}/restaurar-fotos`, { method: 'POST' }); emitLocal(); toast('Galeria anterior em Aguardando aprovação', 'success'); } catch (e) { toast(e.message, 'error'); }
  };
  const recusar = (id) => { const m = window.prompt('Por que recusar o envio? (nada sobe para a plataforma)', ''); if (m !== null) acao(id, 'recusar', { motivo: m }); };
  const aptos = grupos.aprovar.filter((i) => i.data?.previa?.ok && !i.data?.previa?.manual && !anuncioBloqueado(i.plat_status));
  const aprovarTodos = async () => { if (!aptos.length || !confirm(`Aprovar e subir ${aptos.length} anúncio(s) com prévia? (anúncios excluídos na plataforma ficam de fora)`)) return; for (const i of aptos) await api(`/agents/envios/${i.id}/aprovar`, { method: 'POST' }).catch(() => {}); emitLocal(); toast(`${aptos.length} envio(s) na fila`, 'success'); };
  const hojeISO = new Date().toISOString().slice(0, 10);
  const espera = (i) => { const d = i.data || {}; return i.fila_envio ? 'fila' : d.trava_ate && d.trava_ate > hojeISO ? 'trava' : (d.erro_envio || d.erro_envio_em) ? 'tentar' : 'entrando'; };
  const ABAS = [['aprovar', 'Aguardando aprovação'], ['subindo', 'Subindo'], ['concluido', 'Concluído'], ['falhou', 'Falhou']];
  return (
    <div>
      <h3>Envios para as plataformas</h3>
      <div className="gc-rules small">Quem sobe é o <b>sistema</b>, pela API. Cada anúncio tem <b>um envio só, com a última versão</b> de cada parte. Antes de subir, o sistema mostra <b>o que vai mudar</b> e <b>nada sobe sem você aprovar</b>. Aprovou, entra na <b>fila do canal</b>: cada canal (Mercado Livre, Shopee, Magalu) tem a sua fila e elas rodam ao mesmo tempo, <b>um anúncio por vez</b> em cada uma. Depois o anúncio fica <b>7 dias sem nova alteração</b>. Se a plataforma recusar o conteúdo, volta sozinho para o agente com o motivo; anúncio excluído na plataforma não pode ser aprovado.</div>
      <div className="row gap wrap" style={{ margin: '8px 0' }}>
        <div className="mini-seg gc-views">{ABAS.map(([k, l]) => <button key={k} className={v === k ? 'on' : ''} onClick={() => setV(k)}>{l} <b>{grupos[k].length}</b></button>)}</div>
        {canais.length > 1 && <div className="mini-seg"><button className={!canal ? 'on' : ''} onClick={() => setCanal('')}>Todos os canais</button>{canais.map((c) => <button key={c.channel_id} className={canal === String(c.channel_id) ? 'on' : ''} onClick={() => setCanal(String(c.channel_id))}>{c.channel_name}</button>)}</div>}
        {v === 'aprovar' && aptos.length > 0 && <button className="btn sm" onClick={aprovarTodos}>Aprovar todos com prévia ({aptos.length})</button>}
        {isAdmin && v === 'subindo' && grupos.subindo.some((i) => espera(i) === 'tentar') && <button className="btn sm" onClick={agora}>Tentar agora os que falharam</button>}
      </div>
      {v === 'subindo' && <FilaAoVivo one={one} canal={canal} />}
      {pacote && <PacoteManual i={pacote} onClose={() => setPacote(null)} recusar={recusar} />}
      {!lista.length ? <Empty>{{ aprovar: 'Nenhum envio esperando sua aprovação.', subindo: 'Nada esperando para subir.', concluido: 'Nada enviado ainda.', falhou: 'Nenhum envio falhou.' }[v]}</Empty> : (
        <div className="card table-wrap">
          <table className="simple">
            <thead><tr><th>Anúncio</th><th>O que sobe (última versão)</th><th>{v === 'concluido' ? 'O que mudou na plataforma' : v === 'falhou' ? 'O que a plataforma respondeu' : 'O que vai mudar na plataforma'}</th><th style={{ width: 230 }}>{{ aprovar: 'Aprovação', subindo: 'Situação', concluido: 'Enviado', falhou: 'Por que falhou' }[v]}</th></tr></thead>
            <tbody>{lista.map((i) => {
              const d = i.data || {}; const p = v === 'concluido' ? d.envio : v === 'falhou' ? (d.ultima_tentativa || d.previa) : d.previa;
              const partes = Object.keys(d.envio_partes || {});
              const bloq = anuncioBloqueado(i.plat_status);
              return (
                <tr key={i.id}>
                  <td className="small" style={{ verticalAlign: 'top', minWidth: 230 }}><span className="chan" style={{ background: i.channel_color }}>{i.channel_name}</span> <span className="mono">{i.sku || '—'}</span> <AdLink i={i} /><div className="ellip">{i.ad_title || i.title}</div>{d.curva && <div className="muted">curva {d.curva === 'S' ? 'sem curva' : d.curva}</div>}</td>
                  <td className="small" style={{ verticalAlign: 'top' }}>{partes.map((k) => <div key={k}><b>{NOME_PARTE[k] || k}</b> <span className="muted">· {d.partes_origem?.[k]?.origem || d.origem} · {fmtDateTime(d.partes_origem?.[k]?.em || i.created_at)}</span></div>)}
                    {(d.n_versoes_anteriores ?? (d.versoes_anteriores || []).length) > 0 && <div className="muted">{d.n_versoes_anteriores ?? d.versoes_anteriores.length} versão(ões) anterior(es) substituída(s)</div>}
                    {partes.includes('fotos') && <GaleriaEnvio i={i} />}</td>
                  <td className="small" style={{ verticalAlign: 'top', maxWidth: 520 }}>
                    {!p ? <span className="muted">⏳ calculando a prévia…</span>
                      : p.ok === false && !(p.mudaria || []).length ? <><span style={{ color: 'var(--tx-c4273f)' }}>{p.erro || d.erro_envio}</span>{v === 'aprovar' && <> <button className="btn sm" onClick={() => acao(i.id, 'previa')}>Refazer prévia</button></>}</>
                      : !(p.mudaria || []).length ? <span className="muted">Nada mudaria: a plataforma já está igual.</span>
                      : p.mudaria.map((m, n) => <div key={n}>{v === 'falhou' && <span className={`gc-st ${m.ok === false ? 'red' : 'green'}`} style={{ marginRight: 4 }}>{m.ok === false ? 'recusado' : 'subiu'}</span>}<Mudanca m={m} />{v === 'falhou' && m.ok === false && m.erro && <div style={{ color: 'var(--tx-c4273f)' }}>{m.erro}</div>}</div>)}
                    {v !== 'falhou' && (p?.avisos || []).filter((a) => !/modo teste/i.test(a)).map((a, n) => <div key={n} className="muted">⚠ {a}</div>)}
                  </td>
                  <td className="small" style={{ verticalAlign: 'top' }}>
                    {v === 'aprovar' && <>{bloq ? <div style={{ color: 'var(--tx-c4273f)' }}><b>{i.plat_status === 'excluido' ? 'Anúncio excluído na plataforma' : 'Anúncio não existe mais na conta'}</b>: não dá para subir alteração. <div style={{ marginTop: 4 }}><button className="btn sm" onClick={() => recusar(i.id)}>Recusar</button></div></div>
                      : d.previa?.manual ? <><button className="btn sm primary" onClick={() => setPacote(i)}>Ver pacote e subir na mão</button></>
                      : d.previa ? <><button className="btn sm primary" onClick={() => acao(i.id, 'aprovar')}>Aprovar e subir</button> <button className="btn sm" onClick={() => recusar(i.id)}>Recusar</button></> : <span className="muted">espere a prévia</span>}
                      {d.trava_ate && <div className="gc-st orange" style={{ marginTop: 4 }}>Trava de 7 dias até {d.trava_ate.split('-').reverse().join('/')}</div>}</>}
                    {v === 'subindo' && <><span className="gc-st green">Aprovado</span><div className="muted">{d.aprovado_envio?.por} · {fmtDateTime(d.aprovado_envio?.em)}</div>
                      <div style={{ marginTop: 4 }}>{{
                        fila: i.fila_envio?.subindo ? <span className="gc-st blue">⏫ Subindo agora…</span> : <span className="gc-st blue">Na fila do canal: {i.fila_envio?.posicao}º de {i.fila_envio?.na_fila}</span>,
                        trava: <span className="gc-st orange">Sobe quando a trava acabar: {String(d.trava_ate).split('-').reverse().join('/')}</span>,
                        tentar: <><div style={{ color: 'var(--tx-c4273f)' }}>Não subiu ({fmtDateTime(d.erro_envio_em)}): {d.erro_envio || 'sem motivo informado'}</div><div className="muted">Tenta de novo 1 h depois da falha ({Number(d.tentativas_envio) || 0} de 3).</div></>,
                        entrando: <span className="muted">Entra na fila em até 10 min</span>,
                      }[espera(i)]}</div></>}
                    {v === 'concluido' && <>{fmtDateTime(d.enviado_em)}<div className="muted">{d.manual ? `subido na mão · ${d.manual.por}${d.manual.codigo ? ` · ${d.manual.codigo}` : ''}` : d.real ? 'enviado' : 'teste (nada mudou)'}{i.ad_id && d.real ? ' · travado 7 dias' : ''}</div>
                      {d.galeria_anterior?.fotos?.length > 0 && <div style={{ marginTop: 4 }}><button className="btn sm" onClick={() => restaurar(i)}>Restaurar galeria anterior</button></div>}</>}
                    {v === 'falhou' && <Falha i={i} acao={acao} recusar={recusar} />}
                  </td>
                </tr>
              );
            })}</tbody>
          </table>
        </div>
      )}
    </div>
  );
}

// fotos do envio: antes (no ar) → depois (a galeria aprovada, na ordem), com a origem de cada foto
// anúncio novo (criar/duplicar): tudo o que precisa para subir na mão, pronto para copiar
function PacoteManual({ i, onClose, recusar }) {
  const { data: it } = useData(`/agents/items/${i.id}`, [i.id]);
  const [codigo, setCodigo] = useState('');
  const n = it?.data?.envio_partes?.anuncio_novo;
  const copiar = (t) => { navigator.clipboard?.writeText(String(t ?? '')).then(() => toast('Copiado', 'success')).catch(() => {}); };
  const fichaTxt = (f) => (Array.isArray(f) ? f.map((x) => `${x.nome || x.id}: ${x.valor}`) : Object.entries(f || {}).map(([a, b]) => `${a}: ${b}`)).join('\n');
  const linha = (rot, val, txt) => (
    <tr><th style={{ width: 150, verticalAlign: 'top' }}>{rot}</th><td style={{ whiteSpace: 'pre-wrap' }}>{val ?? <span className="muted">—</span>}</td>
      <td style={{ width: 70, verticalAlign: 'top' }}>{(txt ?? val) != null && <button className="btn sm" onClick={() => copiar(txt ?? val)}>Copiar</button>}</td></tr>
  );
  const subi = async () => {
    try { await api(`/agents/envios/${i.id}/subido-manual`, { method: 'POST', body: { codigo } }); emitLocal(); toast('Marcado como subido. Entra no catálogo na próxima leitura da plataforma.', 'success'); onClose(); }
    catch (e) { toast(e.message, 'error'); }
  };
  return (
    <Modal title={`Pacote para subir na mão · ${i.channel_name || ''} · ${i.sku || ''}`} wide onClose={onClose}
      footer={<><button className="btn" onClick={() => { recusar(i.id); onClose(); }}>Recusar</button><span className="grow" />
        <input className="sm" placeholder="Código do anúncio criado (opcional)" value={codigo} onChange={(e) => setCodigo(e.target.value)} style={{ width: 240 }} />
        <button className="btn primary" disabled={!n} onClick={subi}>Subi na mão</button></>}>
      {!it ? <Loading /> : !n ? <p className="muted">Este envio não tem anúncio novo.</p> : (<>
        {n.conta && <p className="small" style={{ marginTop: 0 }}>Conta de destino: <b>{n.conta}</b>{n.duplicado_de && <> · duplicado de {n.duplicado_de.marketplace} ({n.duplicado_de.conta}, {n.duplicado_de.link ? <a href={n.duplicado_de.link} target="_blank" rel="noreferrer">{n.duplicado_de.ad_code}</a> : n.duplicado_de.ad_code})</>}</p>}
        <table className="simple small"><tbody>
          {linha('Título', n.titulo)}
          {linha('Preço', n.preco != null ? Number(n.preco).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }) : null, n.preco != null ? String(n.preco).replace('.', ',') : null)}
          {linha('Estoque', n.estoque)}
          {linha('Frete', n.frete_gratis == null ? null : `${n.frete_gratis ? 'Grátis' : 'Pago'}${n.logistica ? ` · ${n.logistica}` : ''}`)}
          {linha('Categoria', n.categoria == null ? null : typeof n.categoria === 'object' ? `${n.categoria.nome || ''} ${n.categoria.id ? `(${n.categoria.id})` : ''}` : String(n.categoria))}
          {linha('Descrição', n.descricao)}
          {linha('Ficha técnica', n.ficha ? fichaTxt(n.ficha) : null)}
          {n.variacoes && linha('Variações', JSON.stringify(n.variacoes, null, 1))}
        </tbody></table>
        <div style={{ marginTop: 10 }}><b className="small">Fotos, na ordem ({(n.fotos || []).length})</b>
          <div className="row gap-s wrap" style={{ marginTop: 4 }}>{(n.fotos || []).map((f, k) => {
            const url = typeof f === 'number' ? `/api/gc/files/${f}` : f;
            return <a key={k} href={url} target="_blank" rel="noreferrer" download={`${i.sku || 'foto'}-${k + 1}.jpg`} title={`Foto ${k + 1} — clique para abrir/baixar`}><img src={url} alt="" style={{ width: 84, height: 84, objectFit: 'cover', borderRadius: 4, border: '1px solid var(--bd-e6e9ef)' }} /></a>;
          })}{!(n.fotos || []).length && <span className="muted small">sem fotos</span>}</div>
        </div>
      </>)}
    </Modal>
  );
}
function GaleriaEnvio({ i }) {
  const [ver, setVer] = useState(false);
  const { data } = useData(ver ? `/agents/envios/${i.id}/galeria` : null, [ver, i.id]);
  const n = i.data?.n_fotos_envio ?? (Array.isArray(i.data?.envio_partes?.fotos) ? i.data.envio_partes.fotos.length : 0);
  const mini = { width: 54, height: 54, objectFit: 'cover', borderRadius: 4, border: '1px solid var(--bd-e6e9ef)' };
  return (
    <div style={{ marginTop: 4 }}>
      <button className="link small" onClick={() => setVer(!ver)}>{ver ? 'Esconder as fotos' : `Ver as fotos: antes → depois (${n})`}</button>
      {n < 6 && <span className="gc-st orange" style={{ marginLeft: 6 }}>só {n} foto(s)</span>}
      {ver && (!data ? <div className="muted small">carregando…</div> : <div style={{ marginTop: 4 }}>
        <div className="muted small">{data.antes_guardado ? 'Antes (guardado no envio)' : 'Antes (no ar agora)'} · {data.antes.length}</div>
        <div className="row gap-s wrap">{data.antes.map((f, k) => <img key={k} src={f.url} alt="" title={f.ficou === false ? 'saiu (cópia no Drive)' : ''} style={{ ...mini, opacity: f.ficou === false ? 0.45 : 1 }} />)}{!data.antes.length && <span className="muted small">—</span>}</div>
        <div className="muted small" style={{ marginTop: 6 }}>Depois · {data.depois.length}</div>
        <div className="row gap-s wrap">{data.depois.map((f) => (
          <span key={f.n} style={{ textAlign: 'center' }} title={`${f.n}ª ${f.funcao || ''} · ${f.origem === 'plataforma' ? 'já estava na plataforma' : 'feita pelo agente'}`}>
            <img src={f.id ? `/api/gc/files/${f.id}` : f.url} alt="" style={{ ...mini, outline: `2px solid ${f.origem === 'plataforma' ? '#579bfc' : '#a25ddc'}` }} />
            <div className="small muted">{f.n}ª</div>
          </span>))}</div>
        <div className="small muted">Contorno azul = já estava na plataforma · roxo = feita pelo agente</div>
      </div>)}
    </div>
  );
}

// por que o envio falhou e o que dá para fazer
function Falha({ i, acao, recusar }) {
  const d = i.data || {}; const f = d.falha || {};
  const PARTE = { titulo: 'Título', descricao: 'Descrição', ficha: 'Ficha técnica', categoria: 'Categoria' };
  return (
    <div>
      {f.tipo === 'excluido' ? <div style={{ color: 'var(--tx-c4273f)' }}><b>Anúncio excluído/fechado na plataforma.</b> Não dá para alterar; o sistema parou de tentar.</div>
        : f.tipo === 'devolvido' ? <div><span className="gc-st purple">Devolvido ao agente</span><div style={{ marginTop: 4 }}>A plataforma recusou <b>{(f.partes || []).map((k) => PARTE[k] || k).join(', ')}</b>. O agente de Título e descrição refaz com o motivo; a nova versão volta para <b>Aguardando aprovação</b>.</div></div>
        : <div style={{ color: 'var(--tx-c4273f)' }}><b>Falhou {Number(d.tentativas_envio) || 3} vezes.</b> {d.erro_envio}</div>}
      {d.subiu_em_parte?.length > 0 && <div className="gc-st orange" style={{ marginTop: 4 }}>Subiu em parte: {d.subiu_em_parte.join(', ')}</div>}
      <div className="muted" style={{ marginTop: 4 }}>{fmtDateTime(d.erro_envio_em || f.em)}</div>
      <div style={{ marginTop: 6 }}>{f.tipo !== 'excluido' && !anuncioBloqueado(i.plat_status) && <button className="btn sm" onClick={() => acao(i.id, 'tentar')}>Tentar de novo</button>} <button className="btn sm" onClick={() => recusar(i.id)}>Recusar</button></div>
    </div>
  );
}

// a fila de envio em tempo real: uma coluna por canal, o que está subindo agora e a ordem dos próximos
function FilaAoVivo({ one, canal }) {
  const { data } = useData('/agents/envios/fila', [], { live: ['gc'] });
  if (!data) return null;
  const lanes = data.map((l) => ({ ...l, subindo: l.subindo?.business_id === one.id ? l.subindo : null, fila: l.fila.filter((x) => x.business_id === one.id) }))
    .filter((l) => (l.subindo || l.fila.length) && (!canal || String(l.channel_id) === canal));
  if (!lanes.length) return <div className="card small muted" style={{ padding: 12, marginBottom: 10 }}>Nenhum anúncio subindo agora. Os aprovados entram na fila do canal em até 10 min (ou na hora, ao aprovar).</div>;
  return (
    <div style={{ display: 'grid', gridTemplateColumns: `repeat(${Math.min(lanes.length, 3)}, minmax(0, 1fr))`, gap: 10, marginBottom: 12 }}>
      {lanes.map((l) => (
        <div key={l.channel_id} className="card" style={{ padding: 12 }}>
          <div style={{ marginBottom: 8 }}><span className="chan" style={{ background: l.cor }}>{l.canal}</span> <span className="muted small">{(l.subindo ? 1 : 0) + l.fila.length} na fila</span></div>
          {l.subindo ? <div className="small" style={{ padding: 8, borderRadius: 8, background: 'var(--bg-e5f0ff)', marginBottom: 6 }}><b>⏫ Subindo agora</b><div><span className="mono">{l.subindo.sku}</span> <AdLink i={l.subindo} /></div><div className="ellip">{l.subindo.title}</div></div>
            : <div className="small muted" style={{ marginBottom: 6 }}>Começando o próximo…</div>}
          {l.fila.map((x, n) => <div key={x.id} className="small" style={{ padding: '4px 0', borderTop: '1px solid var(--bd-eef0f4)' }}><b>{n + 1}º</b> <span className="mono">{x.sku}</span> <AdLink i={x} /> <span className="muted ellip">{x.title}</span></div>)}
        </div>
      ))}
    </div>
  );
}

// ---------- Anúncios novos: do trabalho do agente 6 até a criação pela API (cinco canais) ----------
const CANAL_NOME = { mercadolivre: 'Mercado Livre', shopee: 'Shopee', magalu: 'Magalu', tiktokshop: 'TikTok Shop', amazon: 'Amazon' };
function etapaNovo(r) {
  if (r.tab === 'anuncio') return r.stage === 'aguardando_aprovacao' ? 'aprovar' : r.stage === 'liberar_pausado' ? 'aprovar' : 'agente';
  if (r.stage === 'enviado') return 'criados';
  if (r.stage === 'falhou' || r.falha) return 'falhou';
  if (r.stage === 'recusado_envio' || r.stage === 'substituido') return 'fora';
  if (r.aprovado_envio) return 'criando';
  if (r.previa?.manual) return 'manual';
  if (!r.previa) return 'previa';
  return r.previa.ok ? 'pronto' : 'erro';
}
const ETAPAS_NOVO = [['agente', 'Agente montando'], ['aprovar', 'Aprovar textos e preço'], ['erro', 'Prévia com erro'], ['pronto', 'Pronto para criar'], ['criando', 'Criando'], ['manual', 'Subir na mão'], ['criados', 'Criados'], ['falhou', 'Falhou']];
function AnunciosNovos({ one }) {
  const { data } = useData('/anuncios-novos', [], { live: ['gc', 'ads'] });
  const [et, setEt] = useState('');
  const [abre, setAbre] = useState(null);
  if (!data) return <Loading />;
  const lista = data.filter((r) => r.business_id === one.id).map((r) => ({ ...r, etapa: etapaNovo(r) })).filter((r) => r.etapa !== 'fora');
  const n = (k) => lista.filter((r) => r.etapa === k).length;
  const vis = lista.filter((r) => !et || r.etapa === et);
  const destino = (r) => { const nv = r.novo || {}; const dup = r.duplicar || {}; return `${r.canal || dup.marketplace || ''}${nv.conta || dup.conta ? ` · ${nv.conta || dup.conta}` : ''}`; };
  return (
    <div>
      <div className="gc-rules small">Todo anúncio que ainda não existe na plataforma: <b>duplicar</b> de outro canal, <b>falta neste canal</b> e <b>criar do zero</b>. O agente 6 monta título, descrição, categoria e ficha do canal; você aprova os textos e o <b>preço</b>; a <b>prévia oficial</b> da plataforma diz o que ela recusaria; com a prévia ok, <b>Aprovar e criar</b> publica pela API (Mercado Livre entra <b>pausado</b>). Com a subida desligada em Configurações, só roda a prévia.</div>
      <div className="av-chips" style={{ margin: '10px 0' }}>
        <Chip on={!et} onClick={() => setEt('')}>Todos · {lista.length}</Chip>
        {ETAPAS_NOVO.filter(([k]) => n(k) || et === k).map(([k, l]) => <Chip key={k} on={et === k} onClick={() => setEt(k)}>{l} · {n(k)}</Chip>)}
      </div>
      {!vis.length ? <Empty>Nenhum anúncio novo {et ? 'nesta etapa' : 'para este cliente'}. Eles entram por Anúncios → Falta subir (Duplicar) ou pela varredura.</Empty> : (
        <div className="card table-wrap">
          <table className="simple gc-q">
            <thead><tr><th>SKU</th><th>Produto</th><th>Destino</th><th>Origem</th><th>Situação</th><th /></tr></thead>
            <tbody>{vis.map((r) => (
              <tr key={r.id} className="click" onClick={() => setAbre(r)}>
                <td><b className="mono nowrap">{r.sku || '—'}</b></td>
                <td><span className="small ellip" title={r.novo?.titulo || r.title}>{r.novo?.titulo || r.title}</span></td>
                <td className="small nowrap">{destino(r)}</td>
                <td className="small">{r.duplicar ? `duplicar de ${r.duplicar.base?.marketplace || ''}` : KIND[r.kind] || (r.tab === 'envio' ? 'envio' : r.kind)}</td>
                <td className="small">
                  <span className={'gc-st ' + ({ agente: 'orange', aprovar: 'purple', erro: 'red', pronto: 'blue', criando: 'orange', manual: 'gray', criados: 'green', falhou: 'red', previa: 'gray' }[r.etapa] || 'gray')}>{(ETAPAS_NOVO.find(([k]) => k === r.etapa) || [0, 'Prévia rodando'])[1]}</span>
                  {r.etapa === 'erro' && r.previa?.erro && <div className="muted ellip" style={{ maxWidth: 320 }} title={r.previa.erro}>{r.previa.erro}</div>}
                  {r.etapa === 'criados' && r.envio?.item_id && <div className="muted">{r.envio.link ? <a href={r.envio.link} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()}>{r.envio.item_id}</a> : r.envio.item_id}{r.envio.status ? ` · ${r.envio.status}` : ''}{r.manual ? ' · subido na mão' : ''}</div>}
                  {r.etapa === 'falhou' && <div className="muted ellip" style={{ maxWidth: 320 }} title={r.erro_envio}>{r.erro_envio}</div>}
                </td>
                <td className="small" style={{ textAlign: 'right' }}><button className="btn sm">Abrir</button></td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      )}
      {abre && (abre.tab === 'anuncio' ? <ItemAnuncioNovo id={abre.id} onClose={() => setAbre(null)} /> : <NovoDetalhe id={abre.id} onClose={() => setAbre(null)} />)}
    </div>
  );
}
function ItemAnuncioNovo({ id, onClose }) {
  const { data } = useData(`/agents/items/${id}`, [id], { live: ['gc'] });
  if (!data) return null;
  return <AnuncioDetail it={data} onClose={onClose} />;
}
const DADOS_NOVO = [['sku', 'SKU'], ['marca', 'Marca'], ['gtin', 'EAN / GTIN'], ['condicao', 'Condição', ['novo', 'usado']], ['preco', 'Preço (R$)'], ['estoque', 'Estoque'],
  ['peso', 'Peso da embalagem (g)'], ['comprimento', 'Comprimento (cm)'], ['largura', 'Largura (cm)'], ['altura', 'Altura (cm)'], ['garantia', 'Garantia (ex.: 90 dias)']];
const DADOS_CANAL = { mercadolivre: [['tipo_anuncio', 'Tipo de anúncio', ['classico', 'premium', 'gold_special', 'gold_pro']], ['frete_gratis', 'Frete grátis', 'bool']], magalu: [['ncm', 'NCM (8 dígitos)'], ['origem', 'Origem', ['nacional', 'importado']]] };
function NovoDetalhe({ id, onClose }) {
  const { data: it } = useData(`/anuncios-novos/${id}`, [id], { live: ['gc'] });
  const [ed, setEd] = useState(null);
  const [busca, setBusca] = useState('');
  const [sug, setSug] = useState(null);
  const [atr, setAtr] = useState(null);
  const [fv, setFv] = useState({});
  const [rodando, setRodando] = useState(false);
  const [pacote, setPacote] = useState(false);
  if (!it) return null;
  const n = it.data?.envio_partes?.anuncio_novo || {};
  const p = it.data?.previa;
  const canal = it.canal_api;
  const v = { ...n, ...(ed || {}) };
  const campos = [...DADOS_NOVO, ...(DADOS_CANAL[canal] || [])];
  const esperando = it.stage === 'na_fila' && !it.data?.aprovado_envio;
  const salvar = async (extra = {}) => {
    setRodando(true);
    try { const r = await api(`/anuncios-novos/${id}/dados`, { method: 'POST', body: { campos: { ...(ed || {}), ...extra } } }); setEd(null); emitLocal(); toast(r.mudou ? `Salvo. Prévia: ${r.previa?.ok ? 'pode criar' : 'ainda com erro'}` : 'Nada mudou', r.previa?.ok === false ? 'error' : 'success'); }
    catch (e) { toast(e.message, 'error'); } finally { setRodando(false); }
  };
  const previa = async () => { setRodando(true); try { await api(`/agents/envios/${id}/previa`, { method: 'POST' }); emitLocal(); } catch (e) { toast(e.message, 'error'); } finally { setRodando(false); } };
  const buscar = async () => { try { setSug(await api(`/anuncios-novos/${id}/categorias`, { method: 'POST', body: { texto: busca } })); } catch (e) { toast(e.message, 'error'); } };
  const carregarAtr = async (catId) => {
    try {
      const r = await api(`/anuncios-novos/${id}/atributos`, { method: 'POST', body: { categoria_id: catId } });
      setAtr(r);
      const atual = Array.isArray(n.ficha) ? n.ficha : [];
      const ini = {}; for (const a of r.atributos || []) { const x = atual.find((y) => String(y.id) === String(a.id) || (y.nome && a.nome && y.nome.toLowerCase() === a.nome.toLowerCase())); if (x) ini[a.id] = x.valor; }
      setFv(ini);
    } catch (e) { toast(e.message, 'error'); }
  };
  const salvarFicha = () => salvar({ ficha: (atr?.atributos || []).filter((a) => String(fv[a.id] ?? '').trim()).map((a) => ({ id: a.id, nome: a.nome, valor: String(fv[a.id]).trim() })) });
  const aprovar = async () => {
    if (!confirm(`Criar este anúncio em ${CANAL_NOME[canal] || canal} (${it.conta?.nome || ''})?${canal === 'mercadolivre' ? '\nEle entra PAUSADO.' : ''}\nCom a subida desligada em Configurações, só roda a prévia.`)) return;
    try { await api(`/agents/envios/${id}/aprovar`, { method: 'POST' }); emitLocal(); toast('Aprovado: entrou na fila de criação', 'success'); onClose(); } catch (e) { toast(e.message, 'error'); }
  };
  const recusar = async () => { const m = window.prompt('Por que recusar? (nada é criado)', ''); if (m === null) return; try { await api(`/agents/envios/${id}/recusar`, { method: 'POST', body: { motivo: m } }); emitLocal(); onClose(); } catch (e) { toast(e.message, 'error'); } };
  const obrigVazios = (atr?.atributos || []).filter((a) => a.obrigatorio && !String(fv[a.id] ?? '').trim());
  return (
    <Modal title={`Anúncio novo · ${n.sku || it.sku || ''} → ${CANAL_NOME[canal] || it.conta?.canal || ''}${it.conta ? ` · ${it.conta.nome}` : ''}`} wide onClose={onClose}
      footer={<><span className="small muted">{it.data?.completado_da_ficha?.length ? `Da ficha do produto: ${it.data.completado_da_ficha.join(', ')}` : ''}</span><span className="grow" />
        {esperando && <button className="btn" onClick={recusar}>Recusar</button>}
        {esperando && <button className="btn" onClick={() => setPacote(true)}>Ver pacote / subir na mão</button>}
        {esperando && !p?.manual && <button className="btn primary" disabled={!p?.ok || rodando} title={p?.ok ? '' : 'A prévia da plataforma ainda não deixa criar'} onClick={aprovar}>Aprovar e criar</button>}</>}>
      {it.aviso_conta && <div className="av-alerta" style={{ marginBottom: 10 }}><b>Atenção</b><span className="grow">{it.aviso_conta}</span></div>}
      <div className="nv-previa" data-ok={p?.ok ? '1' : '0'}>
        <div className="row" style={{ alignItems: 'center', gap: 8 }}>
          <b className="grow">{!p ? 'Prévia ainda não rodou' : p.manual ? 'Este canal sobe na mão' : p.ok ? `Prévia ok: ${CANAL_NOME[p.canal] || p.canal} aceitaria` : 'A plataforma recusaria'}</b>
          {esperando && <button className="btn sm" disabled={rodando} onClick={previa}>{rodando ? 'Rodando…' : 'Rodar prévia de novo'}</button>}
        </div>
        {p?.erro && !p.ok && <div className="small" style={{ marginTop: 4 }}>{p.erro}</div>}
        {(p?.erros || []).length > 0 && <ul className="small" style={{ margin: '6px 0 0', paddingLeft: 18 }}>{p.erros.map((x, k) => <li key={k}>{x}</li>)}</ul>}
        {(p?.avisos || []).length > 0 && <ul className="small muted" style={{ margin: '6px 0 0', paddingLeft: 18 }}>{p.avisos.map((x, k) => <li key={k}>{x}</li>)}</ul>}
        {it.data?.envio?.item_id && <div className="small" style={{ marginTop: 6 }}>Criado: <b>{it.data.envio.link ? <a href={it.data.envio.link} target="_blank" rel="noreferrer">{it.data.envio.item_id}</a> : it.data.envio.item_id}</b>{it.data.envio.status ? ` · ${it.data.envio.status}` : ''}</div>}
      </div>

      <div className="fc-grupo">Dados do produto {esperando && ed && <span style={{ textTransform: 'none', letterSpacing: 0, fontWeight: 400 }}> · <button className="link small" disabled={rodando} onClick={() => salvar()}>salvar e rodar a prévia</button> · <button className="link small" onClick={() => setEd(null)}>descartar</button></span>}</div>
      <div className="nv-grid">{campos.map(([k, l, op]) => (
        <label key={k} className="nv-campo"><span>{l}</span>
          {op === 'bool' ? <input type="checkbox" disabled={!esperando} checked={!!v[k]} onChange={(e) => setEd({ ...(ed || {}), [k]: e.target.checked })} />
            : Array.isArray(op) ? <select disabled={!esperando} value={v[k] ?? ''} onChange={(e) => setEd({ ...(ed || {}), [k]: e.target.value })}><option value="">—</option>{op.map((o) => <option key={o}>{o}</option>)}</select>
              : <input disabled={!esperando} value={v[k] ?? ''} onChange={(e) => setEd({ ...(ed || {}), [k]: e.target.value })} />}
        </label>
      ))}</div>

      <div className="fc-grupo">Categoria em {CANAL_NOME[canal] || 'destino'}</div>
      <div className="small"><b>{n.categoria?.id ? `${n.categoria.id}${n.categoria.nome ? ` · ${n.categoria.nome}` : ''}` : 'sem categoria do canal'}</b>{n.categoria?.caminho && <span className="muted"> · {n.categoria.caminho}</span>}</div>
      {esperando && !it.sem_api && <div className="row gap-s" style={{ marginTop: 6 }}><input placeholder="Buscar categoria (ex.: lança confete)" value={busca} onChange={(e) => setBusca(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && buscar()} style={{ width: 300 }} /><button className="btn sm" onClick={buscar}>Buscar</button>{n.categoria?.id && <button className="btn sm" onClick={() => carregarAtr(n.categoria.id)}>Ficha desta categoria</button>}</div>}
      {sug && <div className="nv-sug">{(sug.sugestoes || []).length ? sug.sugestoes.map((c) => (
        <button key={c.id} className="nv-sug-i" onClick={async () => { await salvar({ categoria: { id: c.id, nome: c.nome, caminho: c.caminho } }); setSug(null); carregarAtr(c.id); }}><b>{c.id} · {c.nome}</b><span className="muted">{c.caminho}</span></button>
      )) : <span className="small muted">Nenhuma categoria com esse termo. Tente outra palavra.</span>}</div>}

      {atr && (<>
        <div className="fc-grupo">Ficha de {atr.categoria?.nome || 'categoria'} ({(atr.atributos || []).filter((a) => a.obrigatorio).length} obrigatórios){obrigVazios.length > 0 && <span className="fc-selo" style={{ marginLeft: 6 }}>{obrigVazios.length} obrigatório(s) vazio(s)</span>}</div>
        <div className="nv-grid">{(atr.atributos || []).slice(0, 80).map((a) => (
          <label key={a.id} className={'nv-campo' + (a.obrigatorio ? ' obr' : '')}><span>{a.nome}{a.obrigatorio ? ' *' : ''}{a.unidades ? ` (${a.unidades.join('/')})` : ''}</span>
            {a.lista_fechada && a.valores_aceitos ? <select value={fv[a.id] ?? ''} onChange={(e) => setFv({ ...fv, [a.id]: e.target.value })}><option value="">—</option>{a.valores_aceitos.map((o) => <option key={o}>{o}</option>)}</select>
              : <input list={a.valores_aceitos ? `va-${a.id}` : undefined} value={fv[a.id] ?? ''} onChange={(e) => setFv({ ...fv, [a.id]: e.target.value })} />}
            {a.valores_aceitos && !a.lista_fechada && <datalist id={`va-${a.id}`}>{a.valores_aceitos.slice(0, 200).map((o) => <option key={o} value={o} />)}</datalist>}
          </label>
        ))}</div>
        {esperando && <div style={{ marginTop: 8 }}><button className="btn sm primary" disabled={rodando} onClick={salvarFicha}>Salvar ficha e rodar a prévia</button></div>}
      </>)}

      <div className="fc-grupo">Textos aprovados</div>
      <div className="small"><b>{n.titulo}</b> <span className="muted">({String(n.titulo || '').length} caracteres)</span></div>
      {n.descricao && <div className="small muted" style={{ whiteSpace: 'pre-wrap', maxHeight: 140, overflow: 'auto', marginTop: 4 }}>{n.descricao}</div>}
      <div className="small" style={{ marginTop: 6 }}>{(n.fotos || []).length} foto(s) · ficha com {Array.isArray(n.ficha) ? n.ficha.length : 0} atributo(s)</div>
      {pacote && <PacoteManual i={{ id, channel_name: it.conta?.canal, sku: it.sku }} onClose={() => setPacote(false)} recusar={() => recusar()} />}
    </Modal>
  );
}
