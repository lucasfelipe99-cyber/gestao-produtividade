// Agentes → Chaves e custos: conexão dos agentes externos (chaves geradas pelo app), chaves do Claude/Grok no Render, modelos, preços, limite e custo do mês
import React, { useState } from 'react';
import { api, useData, toast, emitLocal, fmtDateTime } from '../lib.js';
import { Loading, Modal } from '../ui.jsx';
import { useApp } from '../App.jsx';
import { GuiaModal } from './Contas.jsx';

const usd = (v) => `US$ ${(Number(v) || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 4 })}`;

function RaizDrive({ data, isAdmin }) {
  const [link, setLink] = useState(null);
  const salvar = async () => { try { await api('/drive/raiz', { method: 'PUT', body: { link } }); emitLocal(); setLink(null); toast('Pasta raiz salva', 'success'); } catch (e) { toast(e.message, 'error'); } };
  return (
    <div className="small" style={{ marginTop: 8 }}>
      <b>Pasta raiz dos clientes:</b>{' '}
      {data.pasta_raiz ? <a href={data.pasta_raiz} target="_blank" rel="noreferrer">abrir pasta</a> : <span className="muted">ainda não definida — o sistema cria "Gestão de Demandas — Clientes" no Drive da conta conectada no primeiro envio</span>}
      {isAdmin && (link == null
        ? <> <button className="btn sm" onClick={() => setLink(data.pasta_raiz || '')}>{data.pasta_raiz ? 'Trocar' : 'Usar uma pasta que já existe'}</button></>
        : <div className="row" style={{ gap: 6, marginTop: 4 }}><input style={{ minWidth: 380 }} placeholder="https://drive.google.com/drive/folders/…" value={link} onChange={(e) => setLink(e.target.value)} /><button className="btn sm primary" onClick={salvar}>Salvar</button><button className="btn sm" onClick={() => setLink(null)}>Cancelar</button></div>)}
      <div className="muted">Se as pastas dos clientes já existem dentro dela com o nome do cliente, o sistema usa as que existem.</div>
    </div>
  );
}

function GoogleDrive({ isAdmin }) {
  const { data } = useData('/drive/conexao');
  const aviso = new URLSearchParams(window.location.search).get('drive');
  const sair = async () => { if (!confirm('Desconectar o Google Drive? Os vídeos aprovados deixam de ser salvos até conectar de novo.')) return; try { await api('/google/connection', { method: 'DELETE' }); emitLocal(); toast('Google Drive desconectado', 'success'); } catch (e) { toast(e.message, 'error'); } };
  if (!data) return null;
  return (
    <div className="card pad" style={{ marginBottom: 14 }}>
      <h3 style={{ marginTop: 0 }}>Google Drive</h3>
      <p className="small muted">As <b>fotos</b> e os <b>vídeos</b> aprovados são salvos no Drive, sempre organizados assim: <b>pasta raiz → pasta do cliente → pasta do SKU → Fotos / Clips</b>. O sistema cria o que faltar e nunca faz duas pastas para o mesmo cliente nem para o mesmo SKU (se o SKU já tem pasta cadastrada, usa ela). Conecte com a conta Google da iComm que tem acesso às pastas dos clientes.</p>
      {aviso && <p className="small" style={{ color: aviso === 'ok' ? '#00854d' : '#c4273f' }}>{aviso === 'ok' ? '✓ Google Drive conectado' : `Não conectou — ${aviso}`}</p>}
      {data.modo === 'conta_google' ? (
        <p>✓ Conectado como <b>{data.email || 'conta Google'}</b> <span className="small muted">desde {fmtDateTime(data.conectado_em)}</span>
          {data.erro && <span className="small" style={{ color: 'var(--tx-c4273f)' }}> · {data.erro}</span>}
          {isAdmin && <> <a className="btn sm" href="/api/google/connect">Trocar conta</a> <button className="btn sm" onClick={sair}>Desconectar</button></>}</p>
      ) : null}
      {data.configurado && <RaizDrive data={data} isAdmin={isAdmin} />}
      {data.modo === 'conta_google' ? null : (
        <>
          {data.modo === 'conta_servico' && <p className="small">Usando a conta de serviço <b>{data.email}</b> (precisa compartilhar cada pasta com ela).</p>}
          {data.oauth_disponivel
            ? (isAdmin ? <a className="btn primary" href="/api/google/connect">Conectar Google Drive</a> : <p className="small muted">Peça a um administrador para conectar.</p>)
            : <p className="small" style={{ color: 'var(--tx-c4273f)' }}>Para o botão funcionar, falta cadastrar <b>GOOGLE_OAUTH_CLIENT_ID</b> e <b>GOOGLE_OAUTH_CLIENT_SECRET</b> no Render. No Google Cloud, use este endereço de redirecionamento: <code>{data.redirect_uri}</code></p>}
        </>
      )}
    </div>
  );
}

export default function AiSettings() {
  const { isAdmin } = useApp();
  const { data } = useData('/ai/settings');
  const usage = useData('/ai/usage', [], { live: ['gc'] });
  const [f, setF] = useState(null);
  const [testing, setTesting] = useState(false);
  if (!data) return <Loading />;
  const v = f || { claude_model: data.claude_model, grok_model: data.grok_model, grok_image_model: data.grok_image_model, prices: data.prices, upload_enabled: data.upload_enabled, auto_aprovar_curva: data.auto_aprovar_curva, monthly_limit_usd: data.monthly_limit_usd ?? '', agents_enabled: data.agents_enabled, daily_items: data.daily_items };
  const set = (k, x) => setF({ ...v, [k]: x });
  const save = async () => {
    const body = { ...v };
    try { await api('/ai/settings', { method: 'PUT', body }); setF(null); emitLocal(); toast('Configuração de IA salva', 'success'); } catch (e) { toast(e.message, 'error'); }
  };
  const removeKey = async (k) => { if (!confirm('Apagar esta chave?')) return; await api('/ai/settings', { method: 'PUT', body: { [k]: '' } }); emitLocal(); };
  const test = async () => {
    setTesting(true);
    try { const r = await api('/ai/test', { method: 'POST' }); toast(`Claude: ${r.claude_erro || 'ok'} · Grok: ${r.grok_erro || 'ok'}`, r.claude_erro || r.grok_erro ? 'error' : 'success'); }
    catch (e) { toast(e.message, 'error'); } finally { setTesting(false); }
  };
  const total = (usage.data?.rows || []).reduce((a, r) => a + r.cost, 0);
  return (
    <div className="ai-set">
      <GoogleDrive isAdmin={isAdmin} />
      <div className="card pad">
        <h3 style={{ marginTop: 0 }}>Como funciona</h3>
        <p className="small" style={{ margin: 0 }}>
          O <b>app</b> é o centro: lê as contas, monta a fila de cada função e guarda tudo o que acontece. Cada <b>agente</b> (Avaliar anúncios, Ficha técnica do produto, Título e descrição, Fotos, Clips, Criar anúncio, Promoções, Ads, Fotos, Clips, Pesquisa + Funil) se conecta com a sua chave,
          pega o trabalho dele e devolve o resultado, usando o Claude pela chave única. Você só <b>aprova ou reprova</b>. Título e descrição (com as palavras-chave) são feitos pelo agente Título e descrição, com o Claude e a JoomPulse; aprovados, passam para o Criar anúncio subir.
        </p>
      </div>

      {isAdmin && <AgentKeys />}

      <div className="card pad">
        <h3 style={{ marginTop: 0 }}>Agentes automáticos</h3>
        <p className="small" style={{ marginTop: 0 }}>A cada 15 minutos o sistema lê a planilha de Anúncios (pontuação e checklist), os Produtos por canal e as vendas, coloca na fila o que precisa ser feito e o Claude e o Grok trabalham. Você só aprova ou reprova nas telas dos agentes.</p>
        <div className="row gap wrap">
          <label className="check"><input type="checkbox" checked={!!v.agents_enabled} disabled={!isAdmin} onChange={(e) => set('agents_enabled', e.target.checked)} /> <b>Agentes ligados</b></label>
          <label className="small">Máximo de itens trabalhados por dia <input type="number" style={{ width: 80 }} value={v.daily_items} disabled={!isAdmin} onChange={(e) => set('daily_items', e.target.value)} /></label>
          {isAdmin && <button className="btn sm" onClick={async () => { await api('/agents/run', { method: 'POST' }); toast('Rodando agora — os resultados aparecem em alguns minutos', 'success'); }}>Rodar agora</button>}
        </div>
        <p className="muted small" style={{ marginBottom: 0 }}>{data.last_run_at ? `Última rodada: ${fmtDateTime(data.last_run_at)} — ${data.last_run_result || ''}` : 'Ainda não rodou.'}{data.last_scan_at ? ` · Última leitura das contas: ${fmtDateTime(data.last_scan_at)}` : ''}</p>
      </div>

      <div className="card pad">
        <h3 style={{ marginTop: 0 }}>Chaves do Claude e do Grok (no Render)</h3>
        <p className="small" style={{ marginTop: 0 }}>Por segurança as chaves das APIs ficam só nas variáveis de ambiente do Render (serviço → <b>Environment</b>), nunca no app:
          <code>ANTHROPIC_API_KEY</code> para o Claude e <code>XAI_API_KEY</code> para o Grok. Depois de salvar lá, o Render reinicia o serviço sozinho.</p>
        <div className="ai-keys">
          {[['claude', 'Claude (Anthropic)', data.anthropic_src, data.anthropic, 'anthropic_key'], ['grok', 'Grok (xAI)', data.xai_src, data.xai, 'xai_key']].map(([k, l, src, masked, field]) => (
            <div key={k}>
              <b>{l}</b>
              <p className="small">{src === 'render' ? <span className="gc-st green">Configurada no Render</span>
                : src === 'app' ? <><span className="gc-st orange">Salva no app ({masked})</span> {isAdmin && <button className="link small" onClick={() => removeKey(field)}>apagar do app</button>}<br /><span className="muted">Coloque no Render e apague daqui.</span></>
                  : <span className="tag danger">sem chave</span>}</p>
              {k === 'claude' ? <label className="small">Modelo <input value={v.claude_model} onChange={(e) => set('claude_model', e.target.value)} disabled={!isAdmin} /></label>
                : <><label className="small">Modelo de texto <input value={v.grok_model} onChange={(e) => set('grok_model', e.target.value)} disabled={!isAdmin} /></label>
                  <label className="small">Modelo de imagem <input value={v.grok_image_model} onChange={(e) => set('grok_image_model', e.target.value)} disabled={!isAdmin} /></label></>}
            </div>
          ))}
        </div>

        <h4>Preço por 1 milhão de tokens (US$) — para calcular o custo de cada etapa</h4>
        <div className="row gap wrap small">
          {[['claude_in', 'Claude entrada'], ['claude_out', 'Claude saída'], ['grok_in', 'Grok entrada'], ['grok_out', 'Grok saída'], ['grok_image', 'Grok por imagem']].map(([k, l]) => (
            <label key={k}>{l} <input type="number" step="0.01" style={{ width: 80 }} value={v.prices?.[k] ?? ''} disabled={!isAdmin} onChange={(e) => set('prices', { ...v.prices, [k]: e.target.value })} /></label>
          ))}
        </div>
        <p className="muted small">Confira os preços atuais na página de preços de cada fornecedor; o texto repetido (padrões) costuma sair mais barato por ficar em cache.</p>
        <div className="row gap wrap" style={{ marginTop: 8 }}>
          <label className="small">Limite de gasto por mês (US$) <input type="number" style={{ width: 90 }} value={v.monthly_limit_usd} disabled={!isAdmin} onChange={(e) => set('monthly_limit_usd', e.target.value)} placeholder="sem limite" /></label>
          <label className="check small"><input type="checkbox" checked={!!v.upload_enabled} disabled={!isAdmin} onChange={(e) => set('upload_enabled', e.target.checked)} /> Subida nos marketplaces ligada</label>
          <span className="muted small">{v.upload_enabled ? '' : 'Piloto: nada mexe em anúncio real (como pede o plano).'}</span>
          <label className="check small" style={{ marginTop: 8 }}><input type="checkbox" checked={!!v.auto_aprovar_curva} disabled={!isAdmin} onChange={(e) => set('auto_aprovar_curva', e.target.checked)} /> Aprovação automática por curva (B- para baixo e sem curva)</label>
          <span className="muted small">{v.auto_aprovar_curva ? 'Curvas A+, A- e B+ esperam você; o resto segue sozinho. Anúncio novo e envio para a plataforma sempre esperam você.' : 'Desligada: tudo passa pela sua aprovação, em qualquer curva.'}</span>
        </div>
        {isAdmin && <div className="row gap" style={{ marginTop: 12 }}><button className="btn primary" onClick={save}>Salvar</button><button className="btn" disabled={testing} onClick={test}>{testing ? 'Testando…' : 'Testar conexão'}</button></div>}
      </div>

      <div className="card pad">
        <h3 style={{ marginTop: 0 }}>Custo deste mês <span className="muted small">{usd(total)}</span></h3>
        {!usage.data?.rows?.length ? <p className="muted small">Nenhuma chamada ainda.</p> : (
          <table className="simple">
            <thead><tr><th>IA</th><th>Função</th><th>Chamadas</th><th>Itens</th><th>Tokens (entrada · saída · cache)</th><th>Imagens</th><th>Custo</th><th>Erros</th></tr></thead>
            <tbody>{usage.data.rows.map((r) => (
              <tr key={r.provider + r.func}><td><span className={'ai-who ' + r.provider}>{r.provider === 'claude' ? 'Claude' : 'Grok'}</span></td><td>{data.funcs.find((x) => x.key === r.func)?.label || (r.func.startsWith('agente:') ? `Agente · ${FUNC_OPTS.find((x) => x[0] === r.func.slice(7))?.[1] || r.func.slice(7)}` : r.func)}</td><td>{r.calls}</td><td>{r.items}</td>
                <td className="small">{(r.tin || 0).toLocaleString('pt-BR')} · {(r.tout || 0).toLocaleString('pt-BR')} · {(r.cached || 0).toLocaleString('pt-BR')}</td><td>{r.images || 0}</td><td><b>{usd(r.cost)}</b></td><td>{r.errors || ''}</td></tr>
            ))}</tbody>
          </table>
        )}
        {usage.data?.last?.some((x) => !x.ok) && (
          <details className="small" style={{ marginTop: 8 }}><summary>Últimos erros</summary>
            {usage.data.last.filter((x) => !x.ok).map((x) => <div key={x.id} className="muted">{fmtDateTime(x.created_at)} · {x.provider} · {x.func}: {x.error}</div>)}
          </details>
        )}
      </div>
    </div>
  );
}

const FUNC_OPTS = [['avaliacao', 'Avaliar anúncios'], ['ficha', 'Ficha técnica do produto (Grok + Claude)'], ['texto', 'Título e descrição (Grok + Claude)'], ['anuncios', 'Criar anúncio'], ['promocoes', 'Promoções e cupons'], ['ads', 'Ads'], ['fotos', 'Fotos (Grok Imagine)'], ['clips', 'Clips (vídeos do produto)'], ['funil', 'Pesquisa + Funil']];
function AgentKeys() {
  const { data } = useData('/agent-keys', [], { live: ['gc'] });
  const hooks = useData('/agent-webhooks', [], { live: ['gc'] });
  const [shown, setShown] = useState(null);
  const [hook, setHook] = useState(null);
  const [guia, setGuia] = useState(null);
  const keys = data?.keys || [];
  const actives = (func) => keys.filter((k) => !k.revoked_at && k.func === func);
  const gen = async (func) => {
    if (actives(func).length && !confirm(`Gerar uma chave nova para o agente ${FUNC_OPTS.find((x) => x[0] === func)[1]}? A chave atual para de funcionar na hora.`)) return;
    try { const r = await api('/agent-keys', { method: 'POST', body: { func } }); setShown({ func, key: r.key }); emitLocal(); } catch (e) { toast(e.message, 'error'); }
  };
  const revoke = async (k) => { if (!confirm(`Revogar a chave "${k.name}"? O agente para de conseguir entrar na hora.`)) return; await api(`/agent-keys/${k.id}`, { method: 'DELETE' }); emitLocal(); };
  const outras = keys.filter((k) => !k.revoked_at && !FUNC_OPTS.some(([f]) => f === k.func));
  const base = `${window.location.origin}/api/agente`;
  const Cell = ({ func }) => {
    const ks = actives(func);
    return (
      <td className="small">
        {ks.length ? ks.map((k) => <div key={k.id}><span className="mono">{k.key_prefix}</span> <span className="muted">{k.last_used_at ? `usada ${fmtDateTime(k.last_used_at)} · ${k.uses} chamadas` : 'ainda não conectou'}</span> <button className="link small" onClick={() => revoke(k)}>revogar</button></div>) : <span className="muted">sem chave</span>}
      </td>
    );
  };
  return (
    <div className="card pad">
      <h3 style={{ marginTop: 0 }}>Chaves dos agentes</h3>
      <p className="small" style={{ marginTop: 0 }}>Cada agente tem a sua chave e só enxerga o trabalho dele. O <b>Claude</b> tem uma chave única (no Render) e quem usa são os agentes.
        Cole a chave na configuração do agente. A chave aparece <b>uma única vez</b> e o app guarda só uma impressão digital (hash). Gerar de novo troca a chave e a anterior para de funcionar.</p>
      <table className="simple">
        <thead><tr><th>Agente</th><th>Chave</th><th /><th>Aviso ao agente (webhook)</th></tr></thead>
        <tbody>{FUNC_OPTS.map(([f, l]) => { const w = (hooks.data || []).find((x) => x.func === f); return (
          <tr key={f}><td><b>{l}</b><div><button className="link small" onClick={() => setGuia(f)}>guia (.md)</button></div></td><Cell func={f} /><td className="nowrap"><button className="btn sm" onClick={() => gen(f)}>{actives(f).length ? 'Trocar chave' : 'Gerar chave'}</button></td>
            <td className="small">{w ? <><span className={'gc-st ' + (!w.active ? 'gray' : w.last_error ? 'orange' : 'green')}>{!w.active ? 'Desligado' : 'Ligado'}</span> <span className="muted">{w.last_at ? `último aviso ${fmtDateTime(w.last_at)} ${w.last_error ? '— erro: ' + w.last_error : '— ok'}` : 'nenhum aviso ainda'}</span><br /></> : <span className="muted">sem aviso — o agente só trabalha quando consultar a fila </span>}
              <button className="link small" onClick={() => setHook({ func: f, label: l, url: w?.url || '', chave: '', tem_chave: !!w?.tem_chave, active: w ? w.active : true, existe: !!w })}>{w ? 'configurar' : 'cadastrar aviso'}</button></td>
          </tr>); })}</tbody>
      </table>
      {outras.length > 0 && <p className="small muted">Chaves antigas ainda ativas: {outras.map((k) => <span key={k.id}>{k.name} ({k.key_prefix}) <button className="link small" onClick={() => revoke(k)}>revogar</button> </span>)}</p>}
      <details className="small" style={{ marginTop: 10 }}><summary>Como o agente usa a chave</summary>
        <p>Endereço: <code>{base}</code> · cabeçalho <code>Authorization: Bearer SUA_CHAVE</code></p>
        <ul>
          <li><code>GET /fila</code> — o que a função dele precisa fazer agora (cliente, canal, SKU, checklist do anúncio, motivo de reprovação).</li>
          <li><code>POST /itens/:id/resultado</code> — entrega o trabalho (<code>resultado</code>, <code>draft</code> do anúncio, <code>imagens</code> em base64, <code>resumo</code>). Vai para a sua aprovação.</li>
          <li><code>POST /itens/:id/descartar</code> — quando não precisa fazer (ex.: o produto já existe no canal).</li>
          <li><code>GET /aprovados</code> e <code>POST /itens/:id/no-ar</code> — depois que você aprova, o agente coloca no ar e avisa.</li>
          <li><code>POST /sugestoes</code> — sugere algo novo (ex.: oportunidade da pesquisa) para você aprovar.</li>
          <li>Agente <b>Avaliar anúncios</b>: <code>GET /fila</code> traz os pedidos que você fez (só avalia o que foi pedido), <code>GET /anuncios?ids=</code> (planilha com o checklist e o que está na plataforma, <code>?limite=&offset=&cliente=</code>) e <code>POST /anuncios/:id/avaliacao</code> com <code>{'{ checks: { capa: "ok" | "m" | "na" | "pendente" }, notas }'}</code>. Ele nunca troca o que uma pessoa marcou.</li>
        </ul>
        <p className="muted"><b>Cada cliente é um:</b> o agente trabalha um cliente de cada vez (<code>GET /clientes</code> e <code>?cliente=</code> na fila), e toda gravação leva <code>cliente_id</code> — se não for o cliente do item, o sistema recusa e nada é gravado.</p>
        <p className="muted">O agente nunca aprova nada e só enxerga a função da chave dele. Limite de 120 chamadas por minuto por chave.</p>
      </details>
      {hook && <HookModal h={hook} onClose={() => setHook(null)} />}
      {guia && <GuiaModal func={guia} onClose={() => setGuia(null)} />}
      {shown && (
        <Modal title="Chave gerada — copie agora" onClose={() => setShown(null)} footer={<><span className="grow" /><button className="btn primary" onClick={() => setShown(null)}>Já copiei</button></>}>
          <p className="small">Agente <b>{FUNC_OPTS.find((x) => x[0] === shown.func)?.[1]}</b>. Esta é a única vez que a chave aparece.</p>
          <div className="gc-ro mono" style={{ wordBreak: 'break-all' }}>{shown.key}</div>
          <p className="small"><button className="btn sm" onClick={async () => { try { await navigator.clipboard.writeText(shown.key); toast('Chave copiada', 'success'); } catch { toast('Selecione e copie a chave', 'error'); } }}>Copiar chave</button></p>
          <p className="small muted">Cole direto na configuração segura do agente (variável secreta ou campo de chave). Não mande por WhatsApp nem cole em conversa — se acontecer, troque a chave.</p>
          <p className="small">Endereço: <code>{base}</code></p>
        </Modal>
      )}
    </div>
  );
}

function HookModal({ h, onClose }) {
  const [f, setF] = useState(h);
  const save = async () => { try { await api(`/agent-webhooks/${f.func}`, { method: 'PUT', body: { url: f.url, chave: f.chave, active: f.active } }); emitLocal(); toast('Aviso salvo', 'success'); onClose(); } catch (e) { toast(e.message, 'error'); } };
  const test = async () => { try { await save(); const r = await api(`/agent-webhooks/${f.func}/test`, { method: 'POST' }); emitLocal(); toast(r.enviado ? `Aviso de teste entregue (HTTP ${r.status})` : `Falhou: ${r.erro || r.motivo}`, r.enviado ? 'success' : 'error'); } catch (e) { toast(e.message, 'error'); } };
  const del = async () => { if (!confirm('Remover o aviso deste agente?')) return; await api(`/agent-webhooks/${f.func}`, { method: 'PUT', body: { remover: true } }); emitLocal(); onClose(); };
  return (
    <Modal title={`Aviso ao agente · ${f.label}`} onClose={onClose} footer={<>{f.existe && <button className="btn" onClick={del}>Remover</button>}<span className="grow" /><button className="btn" onClick={test}>Salvar e testar</button><button className="btn primary" onClick={save}>Salvar</button></>}>
      <p className="small" style={{ marginTop: 0 }}>Quando entrar trabalho na fila deste agente (um pedido de avaliação, por exemplo), o sistema faz um <b>POST</b> neste endereço com o número do pedido e o cliente. Assim o agente começa na hora.</p>
      <label className="small">Endereço (https)<input style={{ width: '100%' }} value={f.url} onChange={(e) => setF({ ...f, url: e.target.value })} placeholder="https://…" /></label>
      <label className="small" style={{ display: 'block', marginTop: 8 }}>Chave da rotina (vai no cabeçalho Authorization: Bearer)
        <input type="password" autoComplete="off" style={{ width: '100%' }} value={f.chave} onChange={(e) => setF({ ...f, chave: e.target.value })} placeholder={f.tem_chave ? 'chave guardada — deixe vazio para manter' : 'cole a chave da rotina'} /></label>
      <p className="small muted">A chave fica criptografada e nunca volta para a tela.</p>
      <label className="check small"><input type="checkbox" checked={f.active} onChange={(e) => setF({ ...f, active: e.target.checked })} /> Aviso ligado</label>
    </Modal>
  );
}
