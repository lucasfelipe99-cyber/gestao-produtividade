// Isolamento entre clientes (mesma ideia do Marketplace Dashboard):
//  - administrador: todos os clientes;
//  - colaborador: todos (padrão) ou só os clientes liberados para ele;
//  - cliente (login do cliente): só a própria empresa, só leitura e só as abas liberadas.
// Três camadas: lista branca de rotas para o login de cliente, checagem do cliente dono de cada registro
// acessado por :id, e um filtro final em toda resposta JSON que tira itens de outros clientes.
import { pool } from './db.js';

class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }

export const CLIENT_TABS = ['resumo', 'anuncios', 'projetos'];

// carrega o escopo do usuário (null = sem restrição)
export async function loadScope(u) {
  if (u.role === 'admin') return null;
  if (u.role === 'client') return u.business_id ? [u.business_id] : [];
  if (u.all_clients !== false) return null;
  return (await pool.query('SELECT business_id FROM user_businesses WHERE user_id=$1', [u.id])).rows.map((r) => r.business_id);
}
export const inScope = (u, bid) => !u.scope || (bid != null && u.scope.includes(Number(bid)));

// ---- 1) login de cliente: só leitura e só estas rotas ----
const CLIENT_GET = [
  [/^\/api\/me$/], [/^\/api\/stream$/], [/^\/api\/(businesses|channels|categories|teams|users)$/], [/^\/api\/users\/directory$/],
  [/^\/api\/alerts$/], [/^\/api\/timer\/active$/],
  [/^\/api\/client-kpis$/, 'resumo'], [/^\/api\/client-resumo$/, 'resumo'],
  [/^\/api\/ads$/, 'anuncios'], [/^\/api\/sales\/summary$/, 'anuncios'],
  [/^\/api\/projects$/, 'projetos'], [/^\/api\/projects\/templates$/, 'projetos'], [/^\/api\/projects\/\d+$/, 'projetos'], [/^\/api\/projects-gantt$/, 'projetos'], [/^\/api\/project-due-tasks$/, 'projetos'],
];
const CLIENT_WRITE = [/^\/api\/auth\/logout$/, /^\/api\/me\/password$/, /^\/api\/notifications\/read$/];
// aluno (login de cliente de consultoria): só o básico e as rotas da Consultoria; pode marcar as tarefas dele e conectar o Mercado Livre
const ALUNO_GET = [/^\/api\/me$/, /^\/api\/stream$/, /^\/api\/(businesses|channels|categories|teams|users)$/, /^\/api\/alerts$/, /^\/api\/timer\/active$/,
  /^\/api\/cons\/(contas|resumo|anuncios|tarefas)$/, /^\/api\/cons\/ml\/retorno$/];
const ALUNO_WRITE = [/^\/api\/auth\/logout$/, /^\/api\/me\/password$/, /^\/api\/notifications\/read$/,
  /^\/api\/cons\/ml\/conectar$/, /^\/api\/cons\/contas\/\d+\/atualizar$/, /^\/api\/cons\/tarefas\/\d+$/];
export function clientGuard(req, _res, next) {
  const u = req.user;
  if (!u || u.role !== 'client') return next();
  const path = req.path.startsWith('/api') ? req.path : '/api' + req.path;
  if (u.modo === 'consultoria') {
    const ok = (req.method === 'GET' || req.method === 'HEAD') ? ALUNO_GET.some((re) => re.test(path)) : ALUNO_WRITE.some((re) => re.test(path)) && (req.method !== 'PATCH' || /^\/api\/cons\/tarefas\/\d+$/.test(path));
    return ok ? next() : next(new HttpError(403, 'Esta área não está liberada para o seu acesso.'));
  }
  if (req.method === 'GET' || req.method === 'HEAD') {
    const hit = CLIENT_GET.find(([re]) => re.test(path));
    if (hit && (!hit[1] || (u.allowed_tabs || CLIENT_TABS).includes(hit[1]))) return next();
  } else if (CLIENT_WRITE.some((re) => re.test(path))) return next();
  next(new HttpError(403, req.method === 'GET' ? 'Esta área não está liberada para o seu acesso.' : 'Seu acesso é somente para visualização.'));
}

// ---- 2) registro acessado por :id ou cliente informado no corpo: precisa ser de um cliente liberado ----
const BY_ID = [
  [/^\/api\/ads\/(\d+)/, 'SELECT business_id FROM ads WHERE id=$1'],
  [/^\/api\/skus\/(\d+)/, 'SELECT business_id FROM sku_info WHERE id=$1'],
  [/^\/api\/mkt-accounts\/(\d+)/, 'SELECT business_id FROM mkt_accounts WHERE id=$1'],
  [/^\/api\/projects\/(\d+)/, 'SELECT business_id FROM projects WHERE id=$1'],
  [/^\/api\/project-stages\/(\d+)/, 'SELECT p.business_id FROM project_stages s JOIN projects p ON p.id=s.project_id WHERE s.id=$1'],
  [/^\/api\/project-tasks\/(\d+)/, 'SELECT p.business_id FROM project_tasks t JOIN projects p ON p.id=t.project_id WHERE t.id=$1'],
  [/^\/api\/routine-checks\/(\d+)/, 'SELECT business_id FROM routine_checks WHERE id=$1'],
  [/^\/api\/routine-files\/(\d+)/, 'SELECT k.business_id FROM routine_files f JOIN routine_checks k ON k.id=f.check_id WHERE f.id=$1'],
  [/^\/api\/client-board\/(\d+)/, 'SELECT $1::int AS business_id'],
  [/^\/api\/groups\/(\d+)/, 'SELECT business_id FROM group_tasks WHERE id=$1'],
  [/^\/api\/group-items\/(\d+)/, 'SELECT g.business_id FROM group_items i JOIN group_tasks g ON g.id=i.group_id WHERE i.id=$1'],
  [/^\/api\/gc\/items\/(\d+)/, 'SELECT business_id FROM gc_items WHERE id=$1'],
  [/^\/api\/agents\/items\/(\d+)/, 'SELECT business_id FROM gc_items WHERE id=$1'],
  [/^\/api\/agents\/coupons\/(\d+)/, 'SELECT business_id FROM gc_coupons WHERE id=$1'],
  [/^\/api\/gc\/targets\/(\d+)/, 'SELECT $1::int AS business_id'],
  [/^\/api\/client-posts\/(\d+)/, 'SELECT business_id FROM client_posts WHERE id=$1'],
];
const NO = () => new HttpError(403, 'Você não tem acesso a este cliente.');
export async function recordGuard(req, _res, next) {
  try {
    const u = req.user;
    if (!u?.scope) return next();
    const path = req.path.startsWith('/api') ? req.path : '/api' + req.path;
    for (const [re, sql] of BY_ID) {
      const m = path.match(re);
      if (!m) continue;
      const row = (await pool.query(sql, [Number(m[1])])).rows[0];
      // registro sem cliente (ex.: objetivo geral) segue para a rota; com cliente fora do escopo, bloqueia
      if (row && row.business_id != null && !inScope(u, row.business_id)) throw NO();
      break;
    }
    if (req.method !== 'GET') {
      const b = req.body || {};
      const ids = [b.business_id, ...(Array.isArray(b.business_ids) ? b.business_ids : [])].filter((x) => x != null && x !== '');
      if (ids.some((x) => !inScope(u, x))) throw NO();
      // edição em massa de anúncios
      if (/^\/api\/ads\/bulk/.test(path) && Array.isArray(b.ids) && b.ids.length) {
        const bad = (await pool.query('SELECT 1 FROM ads WHERE id = ANY($1::int[]) AND NOT (business_id = ANY($2::int[])) LIMIT 1', [b.ids.map(Number).filter(Boolean), u.scope])).rowCount;
        if (bad) throw NO();
      }
    }
    // filtros por cliente na URL (?business=, ?business_id=)
    for (const k of ['business', 'business_id']) {
      const v = Number(req.query[k]);
      if (v && !inScope(u, v)) throw NO();
    }
    next();
  } catch (e) { next(e); }
}

// ---- 3) filtro final: tira de toda resposta os itens de clientes fora do escopo ----
function prune(v, allowed, depth = 0) {
  if (depth > 6 || v == null || typeof v !== 'object') return v;
  if (Array.isArray(v)) {
    const out = [];
    for (const x of v) {
      if (x && typeof x === 'object' && !Array.isArray(x) && typeof x.business_id === 'number' && !allowed.has(x.business_id)) continue;
      out.push(prune(x, allowed, depth + 1));
    }
    return out;
  }
  if (v instanceof Date) return v;
  const o = {};
  for (const [k, x] of Object.entries(v)) o[k] = prune(x, allowed, depth + 1);
  return o;
}
export function responseFilter(req, res, next) {
  const u = req.user;
  if (!u?.scope) return next();
  const allowed = new Set(u.scope);
  const json = res.json.bind(res);
  res.json = (body) => {
    // um único registro de outro cliente também não sai
    if (body && typeof body === 'object' && !Array.isArray(body) && typeof body.business_id === 'number' && !allowed.has(body.business_id)) {
      res.status(403); return json({ error: 'Você não tem acesso a este cliente.' });
    }
    return json(prune(body, allowed));
  };
  next();
}

// canais de cada pessoa (Agentes): administrador vê todos; colaborador vê só os canais em que é responsável
// (anúncio ou estratégico) em Configurações → canais dos clientes. Retorna null = sem restrição, ou Set de "cliente:canal".
export async function channelPairs(u) {
  if (u.role === 'admin') return null;
  const rows = (await pool.query('SELECT business_id, channel_id FROM client_channel_owners WHERE company_id=$1 AND (user_id=$2 OR ad_user_id=$2)', [u.company_id, u.id])).rows;
  return new Set(rows.filter((r) => !u.scope || u.scope.includes(r.business_id)).map((r) => `${r.business_id}:${r.channel_id}`));
}
export const seesPair = (pairs, u, bid, cid) => (!u.scope || u.scope.includes(Number(bid))) && (!pairs || pairs.has(`${bid}:${cid}`));
