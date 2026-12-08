// Aprovação por parte do anúncio: título, descrição, ficha técnica, categoria e variações são aprovados um a um.
// Parte aprovada fica travada (o agente não muda mais); parte reprovada volta sozinha para o agente refazer.
export const PARTES = [['titulo', 'Título'], ['descricao', 'Descrição'], ['ficha', 'Ficha técnica da plataforma'], ['categoria', 'Categoria'], ['variacoes', 'Variações']];
const temValor = (v) => v != null && !(typeof v === 'string' && !v.trim()) && !(Array.isArray(v) && !v.length) && !(typeof v === 'object' && !Array.isArray(v) && !Object.keys(v).length);

// quais partes este item está propondo (melhorar: só as que foram pedidas; criar: todas que vieram no rascunho)
// o agente Título e descrição propõe essas três partes de cada anúncio: título, descrição e a ficha técnica da plataforma
// (os atributos que o canal pede, montados a partir da ficha do produto do sistema); categoria e variações ficam com o Criar anúncio
export const PARTES_TEXTO = ['titulo', 'descricao', 'ficha'];
export const temPartes = (tab) => tab === 'anuncio' || tab === 'texto';
export function partesPropostas(it) {
  const d = it.data || {}, draft = d.draft || {};
  const KEYS = it.tab === 'texto' ? PARTES_TEXTO : PARTES.map(([k]) => k);
  const pedidas = [...(d.faltam || []).map((x) => x.k), ...(d.melhorias || []).map((m) => m.item)].filter((k) => KEYS.includes(k));
  const base = it.kind !== 'criar' && pedidas.length ? [...new Set(pedidas)] : KEYS;
  const out = base.filter((k) => temValor(draft[k]) || d.partes?.[k]?.s === 'aprovado');
  const r = out.length ? out : KEYS.filter((k) => temValor(draft[k]));
  // duplicar para outro canal: o preço é sempre decidido pelo gestor na aprovação (o agente não propõe preço)
  if (it.kind === 'duplicar' && r.length && !r.includes('preco')) r.push('preco');
  return r;
}

// o agente entregou um rascunho novo: partes já aprovadas voltam ao valor aprovado; reprovadas voltam a aguardar
export function aplicarTravas(data) {
  const d = { ...(data || {}) };
  const partes = { ...(d.partes || {}) };
  const draft = { ...(d.draft || {}) };
  for (const [k, p] of Object.entries(partes)) {
    if (p.s === 'aprovado') draft[k] = p.valor;
    else delete partes[k];
  }
  d.partes = partes; d.draft = draft; delete d.refazer;
  return d;
}

// situação das partes: o que falta decidir, o que foi aprovado e o que foi reprovado
export function situacao(it) {
  const props = partesPropostas(it);
  const partes = it.data?.partes || {};
  return {
    propostas: props,
    aguardando: props.filter((k) => !partes[k]),
    aprovadas: props.filter((k) => partes[k]?.s === 'aprovado'),
    reprovadas: props.filter((k) => partes[k]?.s === 'reprovado'),
  };
}
export const nomeParte = (k) => (k === 'preco' ? 'Preço' : (PARTES.find((p) => p[0] === k) || [k, k])[1]);
