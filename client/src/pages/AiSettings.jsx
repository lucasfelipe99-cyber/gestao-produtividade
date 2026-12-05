// Configurações → IA: chaves das APIs do Claude e do Grok, modelos, preços, limite mensal, padrões (.md) de cada função e custo do mês
import React, { useState } from 'react';
import { api, useData, toast, emitLocal, fmtDateTime } from '../lib.js';
import { Loading, Modal } from '../ui.jsx';
import { useApp } from '../App.jsx';

const usd = (v) => `US$ ${(Number(v) || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 4 })}`;

export default function AiSettings() {
  const { isAdmin } = useApp();
  const { data } = useData('/ai/settings');
  const usage = useData('/ai/usage');
  const [f, setF] = useState(null);
  const [edit, setEdit] = useState(null);
  const [testing, setTesting] = useState(false);
  if (!data) return <Loading />;
  const v = f || { anthropic_key: '', xai_key: '', claude_model: data.claude_model, grok_model: data.grok_model, grok_image_model: data.grok_image_model, prices: data.prices, upload_enabled: data.upload_enabled, monthly_limit_usd: data.monthly_limit_usd ?? '', agents_enabled: data.agents_enabled, daily_items: data.daily_items };
  const set = (k, x) => setF({ ...v, [k]: x });
  const save = async () => {
    const body = { ...v };
    if (!body.anthropic_key) delete body.anthropic_key;
    if (!body.xai_key) delete body.xai_key;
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
      <div className="card pad">
        <h3 style={{ marginTop: 0 }}>Como funciona</h3>
        <p className="small" style={{ margin: 0 }}>
          O <b>app</b> é o centro: guarda a fila, aplica as regras fixas (sem gastar token), faz as contas e só depois chama a IA.
          O <b>Claude produz</b> (escreve anúncios, roteiros e pesquisas) e o <b>Grok analisa e decide</b> (double check, escolhas, causa raiz) e gera as fotos.
          Os dois não conversam direto: cada chamada começa do zero, só com a ficha do item e o padrão daquela função — a memória fica aqui no app. Cada chamada fica registrada com tokens e custo.
        </p>
      </div>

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
        <h3 style={{ marginTop: 0 }}>Chaves das APIs</h3>
        {!isAdmin && <p className="muted small">Só administradores alteram.</p>}
        <div className="ai-keys">
          <div>
            <b>Claude (Anthropic)</b>
            <p className="muted small">Crie em <a href="https://console.anthropic.com/settings/keys" target="_blank" rel="noreferrer">console.anthropic.com → API Keys</a> e cole aqui. Começa com <code>sk-ant-</code>.</p>
            {data.anthropic ? <p className="small">Chave salva: <code>{data.anthropic}</code> {isAdmin && <button className="link small" onClick={() => removeKey('anthropic_key')}>apagar</button>}</p> : <p className="small tag danger" style={{ display: 'inline-block' }}>sem chave</p>}
            {isAdmin && <input type="password" placeholder={data.anthropic ? 'Trocar chave…' : 'Colar a chave do Claude'} value={v.anthropic_key} onChange={(e) => set('anthropic_key', e.target.value)} autoComplete="off" />}
            <label className="small">Modelo <input value={v.claude_model} onChange={(e) => set('claude_model', e.target.value)} disabled={!isAdmin} /></label>
          </div>
          <div>
            <b>Grok (xAI)</b>
            <p className="muted small">Crie em <a href="https://console.x.ai" target="_blank" rel="noreferrer">console.x.ai → API Keys</a> e cole aqui. Começa com <code>xai-</code>.</p>
            {data.xai ? <p className="small">Chave salva: <code>{data.xai}</code> {isAdmin && <button className="link small" onClick={() => removeKey('xai_key')}>apagar</button>}</p> : <p className="small tag danger" style={{ display: 'inline-block' }}>sem chave</p>}
            {isAdmin && <input type="password" placeholder={data.xai ? 'Trocar chave…' : 'Colar a chave do Grok'} value={v.xai_key} onChange={(e) => set('xai_key', e.target.value)} autoComplete="off" />}
            <label className="small">Modelo de texto <input value={v.grok_model} onChange={(e) => set('grok_model', e.target.value)} disabled={!isAdmin} /></label>
            <label className="small">Modelo de imagem <input value={v.grok_image_model} onChange={(e) => set('grok_image_model', e.target.value)} disabled={!isAdmin} /></label>
          </div>
        </div>
        <p className="muted small">As chaves ficam criptografadas no banco e nunca voltam para a tela (só os 4 últimos caracteres). Ninguém da equipe consegue ler a chave depois de salva.</p>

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
        </div>
        {isAdmin && <div className="row gap" style={{ marginTop: 12 }}><button className="btn primary" onClick={save}>Salvar</button><button className="btn" disabled={testing} onClick={test}>{testing ? 'Testando…' : 'Testar conexão'}</button></div>}
      </div>

      <div className="card pad">
        <h3 style={{ marginTop: 0 }}>Padrões de cada função (.md)</h3>
        <p className="muted small">Cada função tem um padrão curto. Ele vai no começo de toda chamada daquela função. Edite para ajustar o estilo da equipe.</p>
        <table className="simple">
          <thead><tr><th>IA</th><th>Função</th><th>Situação</th><th /></tr></thead>
          <tbody>{data.funcs.map((x) => (
            <tr key={x.key}><td><span className={'ai-who ' + x.who.toLowerCase()}>{x.who}</span></td><td>{x.label}</td><td className="small muted">{x.custom ? 'personalizado' : 'padrão do sistema'}</td>
              <td><button className="link small" onClick={() => setEdit(x)}>{isAdmin ? 'editar' : 'ver'}</button></td></tr>
          ))}</tbody>
        </table>
      </div>

      <div className="card pad">
        <h3 style={{ marginTop: 0 }}>Custo deste mês <span className="muted small">{usd(total)}</span></h3>
        {!usage.data?.rows?.length ? <p className="muted small">Nenhuma chamada ainda.</p> : (
          <table className="simple">
            <thead><tr><th>IA</th><th>Função</th><th>Chamadas</th><th>Itens</th><th>Tokens (entrada · saída · cache)</th><th>Imagens</th><th>Custo</th><th>Erros</th></tr></thead>
            <tbody>{usage.data.rows.map((r) => (
              <tr key={r.provider + r.func}><td><span className={'ai-who ' + r.provider}>{r.provider === 'claude' ? 'Claude' : 'Grok'}</span></td><td>{data.funcs.find((x) => x.key === r.func)?.label || r.func}</td><td>{r.calls}</td><td>{r.items}</td>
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
      {edit && <PromptEdit x={edit} canEdit={isAdmin} onClose={() => setEdit(null)} />}
    </div>
  );
}

function PromptEdit({ x, canEdit, onClose }) {
  const [c, setC] = useState(x.content);
  const save = async (content) => {
    try { await api(`/ai/prompts/${x.key}`, { method: 'PUT', body: { content } }); emitLocal(); toast('Padrão salvo', 'success'); onClose(); } catch (e) { toast(e.message, 'error'); }
  };
  return (
    <Modal title={`${x.who} — ${x.label}`} wide onClose={onClose} footer={<>
      {canEdit && x.custom && <button className="btn" onClick={() => save('')}>Voltar ao padrão do sistema</button>}
      <span className="grow" /><button className="btn" onClick={onClose}>Fechar</button>
      {canEdit && <button className="btn primary" onClick={() => save(c)}>Salvar</button>}
    </>}>
      <textarea rows={16} value={c} onChange={(e) => setC(e.target.value)} disabled={!canEdit} style={{ width: '100%', fontFamily: 'ui-monospace, monospace', fontSize: 12.5 }} />
    </Modal>
  );
}
