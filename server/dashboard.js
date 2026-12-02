// Conexão com o Marketplace Dashboard: busca as vendas já importadas lá (servidor → servidor).
// Variáveis: DASHBOARD_URL (padrão: o dashboard no Render) e DASHBOARD_TOKEN (o mesmo INTEGRATION_TOKEN do dashboard).
const BASE = () => (process.env.DASHBOARD_URL || 'https://marketplace-dashboard-saas.onrender.com').replace(/\/+$/, '');
export const dashboardEnabled = () => (process.env.DASHBOARD_TOKEN || '').length >= 24;

class DashError extends Error { constructor(status, msg) { super(msg); this.status = status; } }

async function call(path) {
  if (!dashboardEnabled()) throw new DashError(400, 'A ligação com o Dashboard não está configurada (DASHBOARD_TOKEN).');
  let res;
  try {
    res = await fetch(BASE() + '/api/integration' + path, { headers: { Authorization: 'Bearer ' + process.env.DASHBOARD_TOKEN, 'Accept-Encoding': 'gzip' }, signal: AbortSignal.timeout(120000) });
  } catch (e) {
    throw new DashError(502, 'Não consegui falar com o Dashboard agora. Tente de novo em alguns minutos.');
  }
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new DashError(res.status === 404 ? 400 : 502, (body && body.error) || `O Dashboard respondeu ${res.status}.`);
  return body;
}

/** Clientes do dashboard (slug, nome, última venda). */
export async function dashboardTenants() {
  return (await call('/tenants')).tenants || [];
}

/** Vendas de um mês do cliente no formato de linhas do leitor de planilhas ([{ v }]), com o cabeçalho na primeira linha. */
export async function dashboardSalesRows(slug, month) {
  if (!slug) throw new DashError(400, 'Escolha o cliente do Dashboard.');
  if (!/^\d{4}-\d{2}$/.test(String(month || ''))) throw new DashError(400, 'Escolha o mês.');
  const r = await call(`/sales?tenant=${encodeURIComponent(slug)}&month=${month}`);
  const rows = [r.header.map((v) => ({ v }))];
  for (const row of r.rows) rows.push(row.map((v) => ({ v })));
  return { rows, tenant: r.tenant, lastSale: r.lastSale, start: r.start, end: r.end };
}
