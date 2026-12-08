// Tipo de produto de cada cliente: Assessoria (o sistema completo de sempre) ou Consultoria (versão simplificada).
// O "modo" escolhido no topo (Assessoria / Consultoria / Todos) vira o escopo de clientes da pessoa,
// usando o mesmo isolamento por cliente que o sistema já tem (scope.js). Assim:
//  - Assessoria: os clientes de consultoria somem de todas as telas e respostas;
//  - Consultoria: só os clientes de consultoria;
//  - Todos: os dois tipos (só para quem tem acesso à consultoria).
// Enquanto não houver nenhum cliente de consultoria, nada muda para ninguém.
import { pool } from './db.js';

export const TIPOS = ['assessoria', 'consultoria'];
export const MODOS = ['assessoria', 'consultoria', 'todos'];
// abas da versão Consultoria (o administrador escolhe quais cada colaborador vê)
export const CONS_TABS = ['resumo', 'anuncios', 'tarefas', 'clientes'];
// o aluno (login do cliente de consultoria) vê sempre estas
export const ALUNO_TABS = ['resumo', 'anuncios', 'tarefas', 'conta'];

const cache = new Map(); // company_id -> { at, cons: Set, todos: number[] }
const TTL = 30000;
export function limparTipos(companyId) { if (companyId == null) cache.clear(); else cache.delete(Number(companyId)); }

async function tiposDaEmpresa(companyId) {
  const c = cache.get(companyId);
  if (c && Date.now() - c.at < TTL) return c;
  const rows = (await pool.query('SELECT id, tipo FROM businesses WHERE company_id=$1', [companyId])).rows;
  const v = { at: Date.now(), cons: new Set(rows.filter((r) => r.tipo === 'consultoria').map((r) => r.id)), todos: rows.map((r) => r.id) };
  cache.set(companyId, v);
  return v;
}
export async function idsConsultoria(companyId) { return (await tiposDaEmpresa(companyId)).cons; }
export async function ehConsultoria(companyId, businessId) { return businessId != null && (await tiposDaEmpresa(companyId)).cons.has(Number(businessId)); }

// quem pode ver a consultoria: administrador, ou colaborador com alguma aba de consultoria liberada
export const podeConsultoria = (u) => u.role === 'admin' || (u.role === 'member' && (u.tabs_consultoria || []).length > 0);

// aplica o modo ao escopo da pessoa (chamado na autenticação, antes do seletor de cliente)
export async function aplicarModo(u, pedido, { semFiltro = false } = {}) {
  const t = await tiposDaEmpresa(u.company_id);
  if (u.role === 'client') { u.modo = t.cons.has(Number(u.business_id)) ? 'consultoria' : 'assessoria'; return; }
  u.scopeBase = u.scope; // os clientes liberados para a pessoa, antes do modo (usado pelas rotas da Consultoria)
  let modo = MODOS.includes(pedido) ? pedido : 'assessoria';
  if (!podeConsultoria(u)) modo = 'assessoria';
  u.modo = modo;
  if (modo === 'todos' || semFiltro) return;
  if (modo === 'assessoria') {
    if (!t.cons.size) return; // nenhum cliente de consultoria: exatamente como sempre foi
    u.scope = (u.scope || t.todos).filter((id) => !t.cons.has(id));
  } else u.scope = (u.scope || t.todos).filter((id) => t.cons.has(id));
}

// trava central dos módulos de assessoria (agentes, Relatório de Vendas, Drive, Ads, promoções, funil, envios):
// SQL que só deixa passar clientes de assessoria. Uso: `AND ${SO_ASSESSORIA('a.business_id')}`
export const SO_ASSESSORIA = (col) => `NOT EXISTS (SELECT 1 FROM businesses bt WHERE bt.id=${col} AND bt.tipo='consultoria')`;
