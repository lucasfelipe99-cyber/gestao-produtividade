// status do anúncio na plataforma (lido pela API): ativo, pausado, em revisão, inativo, excluído
export const STATUS_ANUNCIO = {
  ativo: ['Ativo', 'green'], pausado: ['Pausado', 'gray'], em_revisao: ['Em revisão', 'orange'], inativo: ['Inativo', 'orange'],
  excluido: ['Excluído', 'red'], nao_encontrado: ['Não existe na conta', 'red'],
};
export const anuncioBloqueado = (s) => s === 'excluido' || s === 'nao_encontrado';
export default function StatusAnuncio({ s, raw, em }) {
  if (!s) return null;
  const [l, c] = STATUS_ANUNCIO[s] || [s, 'gray'];
  const quando = em ? new Date(em).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '';
  return <span className={`gc-st ${c}`} style={{ marginLeft: 6 }} title={`Status na plataforma${raw ? `: ${raw}` : ''}${quando ? ` · lido em ${quando}` : ''}${anuncioBloqueado(s) ? ' — não recebe trabalho dos agentes e não pode subir alteração' : ''}`}>{l}</span>;
}
