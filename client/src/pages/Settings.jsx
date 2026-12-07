import React, { useState } from 'react';
import { useData } from '../lib.js';
import { Loading } from '../ui.jsx';
import { AccountsPanel, WeightsPanel, usePeople, ImportAds, ImportSales, ImportsLog } from './Ads.jsx';
import SkuCatalog from './Skus.jsx';
import { Icon } from '../ui.jsx';
import Team from './Team.jsx';

// Configurações: canais de cada cliente, contas, responsável estratégico, pontuação e cadastros
import Integracoes from './Integracoes.jsx';
import AiSettings from './AiSettings.jsx';

export default function Settings() {
  const { data } = useData('/ads', [], { live: ['ads', 'changed'] });
  const people = usePeople();
  const [tab, setTab] = useState(() => new URLSearchParams(window.location.search).get('aba') || 'importacoes');
  return (
    <div>
      <div className="page-head"><div><h1>Configurações</h1><p className="muted">Clientes e quem acessa cada um, usuários da equipe, canais, pontuação e cadastros</p></div></div>
      <div className="mini-seg" style={{ marginBottom: 14 }}>
        {[['importacoes', 'Importações'], ['clientes', 'Clientes e acessos'], ['usuarios', 'Usuários da equipe'], ['canais', 'Canais dos clientes'], ['pontuacao', 'Pesos da pontuação'], ['cadastros', 'Cadastros gerais'], ['ia', 'IA e chaves'], ['integracoes', 'Integrações']].map(([k, l]) => <button key={k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{l}</button>)}
      </div>
      {tab === 'ia' ? <AiSettings /> : ['clientes', 'usuarios', 'cadastros'].includes(tab) ? <Team section={tab} /> : tab === 'integracoes' ? <Integracoes /> : tab === 'importacoes' ? (!data ? <Loading /> : <Imports data={data} />) : !data ? <Loading /> : (
        <div className="card pad">{tab === 'canais' ? <AccountsPanel data={data} people={people} /> : <WeightsPanel data={data} />}</div>
      )}
    </div>
  );
}

// tudo o que alimenta o sistema por arquivo fica aqui (os administradores sobem; as telas só mostram)
function Imports({ data }) {
  const [m, setM] = useState(null);
  return (
    <div>
      <div className="imp-grid">
        <div className="card pad imp-card">
          <b>Relatório de anúncios</b>
          <p className="muted small">Planilha de anúncios do marketplace: cria os que faltam e completa os que já existem (checklist e responsáveis continuam iguais).</p>
          <button className="btn primary" onClick={() => setM('ads')}><Icon name="download" size={15} /> Importar anúncios</button>
        </div>
        <div className="card pad imp-card">
          <b>Vendas</b>
          <p className="muted small">Relatório consolidado do mês (curva ABC, margem, ADS) ou puxar direto do Marketplace Dashboard.</p>
          <button className="btn primary" onClick={() => setM('sales')}><Icon name="chart" size={15} /> Importar vendas</button>
        </div>
        <div className="card pad imp-card">
          <b>Forecast</b>
          <p className="muted small">Planejamento comercial por produto.</p>
          <button className="btn" disabled>Em breve</button>
        </div>
        <div className="card pad imp-card">
          <b>Histórico</b>
          <p className="muted small">Tudo o que já foi importado, por quem e quando.</p>
          <button className="btn" onClick={() => setM('log')}>Ver importações</button>
        </div>
      </div>
      <div className="card pad" style={{ marginTop: 12 }}>
        <b>Planilha de SKUs do cliente</b>
        <p className="muted small" style={{ marginTop: 4 }}>SKU e descrição de cada cliente. Ao subir, cada SKU ganha um anúncio vazio nos canais onde ainda não tem (etiqueta NOVO por 7 dias).</p>
        <SkuCatalog data={data} />
      </div>
      {m === 'ads' && <ImportAds onClose={() => setM(null)} biz="all" accounts={data.accounts} />}
      {m === 'sales' && <ImportSales onClose={() => setM(null)} biz="all" />}
      {m === 'log' && <ImportsLog onClose={() => setM(null)} />}
    </div>
  );
}
