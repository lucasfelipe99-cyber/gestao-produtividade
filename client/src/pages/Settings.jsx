import React, { useState } from 'react';
import { useData } from '../lib.js';
import { Loading } from '../ui.jsx';
import { AccountsPanel, WeightsPanel, usePeople } from './Ads.jsx';
import Team from './Team.jsx';

// Configurações: canais de cada cliente, contas, responsável estratégico, pontuação e cadastros
export default function Settings() {
  const { data } = useData('/ads');
  const people = usePeople();
  const [tab, setTab] = useState(() => new URLSearchParams(window.location.search).get('aba') || 'clientes');
  return (
    <div>
      <div className="page-head"><div><h1>Configurações</h1><p className="muted">Clientes e quem acessa cada um, usuários da equipe, canais, pontuação e cadastros</p></div></div>
      <div className="mini-seg" style={{ marginBottom: 14 }}>
        {[['clientes', 'Clientes e acessos'], ['usuarios', 'Usuários da equipe'], ['canais', 'Canais dos clientes'], ['pontuacao', 'Pesos da pontuação'], ['cadastros', 'Cadastros gerais']].map(([k, l]) => <button key={k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{l}</button>)}
      </div>
      {['clientes', 'usuarios', 'cadastros'].includes(tab) ? <Team section={tab} /> : !data ? <Loading /> : (
        <div className="card pad">{tab === 'canais' ? <AccountsPanel data={data} people={people} /> : <WeightsPanel data={data} />}</div>
      )}
    </div>
  );
}
