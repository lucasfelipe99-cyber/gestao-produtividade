// Central de anúncios: cliente → marketplace → conta → anúncio
// Tudo aqui usa tabelas novas (ads, mkt_accounts, sku_info…). A estrutura antiga (tarefas em grupo) não é alterada.
import { normAbc } from './curva.js';
import ExcelJS from 'exceljs';
import { one, many, q, tx, broadcast } from './db.js';
import { dashboardTenants, dashboardSalesRows, dashboardEnabled } from './dashboard.js';

export const CHECK_KEYS = ['anuncio', 'titulo', 'descricao', 'ficha', 'categoria', 'capa', 'ambientada', 'beneficios', 'objecao', 'como_usar', 'extra', 'video', 'ads', 'afiliados', 'promocao', 'cupom', 'relampago'];
export const DEFAULT_WEIGHTS = { anuncio: 5, titulo: 6, descricao: 5, ficha: 5, categoria: 4, capa: 15, ambientada: 10, beneficios: 8, objecao: 5, como_usar: 5, extra: 4, video: 8, ads: 10, afiliados: 10, promocao: 7, cupom: 7, relampago: 6 };
const CLASSES = ['alta', 'estrategico', 'geral'];

// código do anúncio a partir do link (ou o próprio texto, se já for o código)
export function adCodeFrom(value) {
  const t = String(value ?? '').trim();
  if (!t) return null;
  let m;
  if ((m = /MLB[-_ ]?(\d{6,})/i.exec(t))) return `MLB${m[1]}`;
  if ((m = /MLBU[-_ ]?(\d{4,})/i.exec(t))) return `MLBU${m[1]}`;
  if (/^https?:\/\//i.test(t)) {
    if ((m = /shopee[^/]*\/.*?[-.]i\.(\d+)\.(\d+)/i.exec(t)) || (m = /shopee[^/]*\/product\/(\d+)\/(\d+)/i.exec(t))) return m[2];
    if ((m = /amazon\.[^/]+\/(?:.*\/)?(?:dp|gp\/product)\/([A-Z0-9]{10})/i.exec(t))) return m[1].toUpperCase();
    if ((m = /tiktok[^/]*\/.*?(?:product|view\/product)\/(\d{6,})/i.exec(t))) return m[1];
    if ((m = /magazineluiza\.com\.br\/.*\/p\/([a-z0-9]+)/i.exec(t))) return m[1];
    if ((m = /shein\.com[^?]*-p-(\d+)/i.exec(t))) return m[1];
    if ((m = /temu\.com[^?]*-g-(\d+)/i.exec(t))) return m[1];
    return null;
  }
  return t.replace(/\.0+$/, '').slice(0, 120);
}
const normCode = (c) => (c ? String(c).trim().toUpperCase().replace(/^MLB[-_ ]/, 'MLB') : null);
const isUrl = (v) => /^https?:\/\/\S+$/i.test(String(v || '').trim());

class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const isAdmin = (u) => u.role === 'admin';
const txt = (v, n = 2000) => { const t = String(v ?? '').trim(); return t ? t.slice(0, n) : null; };
const int = (v) => { const n = parseInt(v, 10); return Number.isFinite(n) && n > 0 ? n : null; };

// --------------------------------------------------------------------------------------------
// MIGRAÇÃO (uma vez): copia os SKUs/anúncios da "Gestão de SKU" para a estrutura nova
// --------------------------------------------------------------------------------------------
export async function migrateToAds() {
  if (await one("SELECT 1 AS x FROM app_meta WHERE key='v30_migracao_anuncios'")) return;
  const size = await one('SELECT pg_size_pretty(pg_database_size(current_database())) AS s');
  console.log('[v30] Banco antes da migração:', size.s);
  const before = await one(`SELECT count(DISTINCT i.id)::int AS skus,
      COALESCE(sum(jsonb_array_length(i.listings)),0)::int AS anuncios,
      (SELECT count(*)::int FROM group_items i2 JOIN group_tasks g2 ON g2.id=i2.group_id, jsonb_array_elements(i2.listings) l, jsonb_each(COALESCE(l->'checks','{}'::jsonb)) c
        WHERE g2.fixed AND g2.business_id IS NOT NULL) AS marcacoes
    FROM group_items i JOIN group_tasks g ON g.id=i.group_id WHERE g.fixed AND g.business_id IS NOT NULL`);
  console.log('[v30] Origem (Gestão de SKU):', JSON.stringify(before));
  const result = await tx(async (db) => {
    // 1) cópia de segurança de TODAS as tabelas, num esquema separado
    await db.query('CREATE SCHEMA IF NOT EXISTS backup_v30');
    const tables = (await db.query(`SELECT tablename FROM pg_tables WHERE schemaname='public' AND tablename NOT LIKE 'backup\\_%' ORDER BY 1`)).rows.map((r) => r.tablename);
    for (const t of tables) await db.query(`CREATE TABLE IF NOT EXISTS backup_v30."${t}" AS TABLE public."${t}"`);
    // 2) contas "Conta principal" + anúncios + SKUs
    const items = (await db.query(`SELECT i.*, g.business_id, g.company_id, g.id AS gid FROM group_items i JOIN group_tasks g ON g.id=i.group_id
      WHERE g.fixed AND g.business_id IS NOT NULL ORDER BY g.id, i.position, i.id`)).rows;
    const acc = new Map();
    const accountFor = async (companyId, businessId, channelId) => {
      const k = `${businessId}:${channelId}`;
      if (acc.has(k)) return acc.get(k);
      let r = (await db.query(`SELECT id FROM mkt_accounts WHERE business_id=$1 AND channel_id=$2 ORDER BY position, id LIMIT 1`, [businessId, channelId])).rows[0];
      if (!r) r = (await db.query(`INSERT INTO mkt_accounts (company_id, business_id, channel_id, name) VALUES ($1,$2,$3,'Conta principal') RETURNING id`, [companyId, businessId, channelId])).rows[0];
      acc.set(k, r.id); return r.id;
    };
    const ownerVotes = new Map();
    const okDate = (v) => (v && !Number.isNaN(new Date(v).getTime()) ? v : null);
    const chans = (await db.query('SELECT id, company_id, name FROM channels')).rows;
    const HOSTS = [[/mercadoli[vb]re|mlb-?\d/i, /mercado ?livre/i], [/shopee/i, /shopee/i], [/tiktok/i, /tiktok/i], [/magazineluiza|magalu/i, /magalu|magazine/i],
      [/amazon/i, /amazon/i], [/shein/i, /shein/i], [/americanas/i, /americanas/i], [/temu/i, /temu/i]];
    const channelFor = async (companyId, l) => {
      const c = parseInt(l.channel_id, 10);
      if (c && chans.some((x) => x.id === c)) return c;
      const hit = HOSTS.find(([re]) => re.test(`${l.link || ''} ${l.code || ''}`));
      const byHost = hit && chans.find((x) => x.company_id === companyId && hit[1].test(x.name));
      if (byHost) return byHost.id;
      let other = chans.find((x) => x.company_id === companyId && x.name === 'Sem marketplace');
      if (!other) { other = (await db.query(`INSERT INTO channels (company_id, name, color) VALUES ($1,'Sem marketplace','#9aa0b4') RETURNING id, company_id, name`, [companyId])).rows[0]; chans.push(other); }
      return other.id;
    };
    let ads = 0, marks = 0, skus = 0;
    for (const i of items) {
      const sku = txt(i.sku, 120) || `#${i.id}`;
      const ins = await db.query(`INSERT INTO sku_info (company_id, business_id, sku, description, drive_link, drive_by, drive_at, checks, legacy, created_by, created_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT (business_id, lower(sku)) DO NOTHING RETURNING id`,
        [i.company_id, i.business_id, sku, i.description, i.drive_link, i.drive_by, i.drive_at, JSON.stringify(i.checks || {}),
          JSON.stringify({ group_id: i.gid, item_ids: [i.id], curva: i.curva, faturamento: i.faturamento, abc: i.abc, roles: i.roles, assignee_id: i.assignee_id }), i.created_by, i.created_at]);
      if (ins.rowCount) skus++;
      else await db.query(`UPDATE sku_info SET drive_link=COALESCE(drive_link,$3), description=COALESCE(description,$4),
          checks = $5::jsonb || checks, legacy = jsonb_set(legacy, '{item_ids}', (legacy->'item_ids') || to_jsonb($6::int))
        WHERE business_id=$1 AND lower(sku)=lower($2)`, [i.business_id, sku, i.drive_link, i.description, JSON.stringify(i.checks || {}), i.id]);
      const roles = i.roles || {};
      const resp = roles.performance || roles.anunciado || i.assignee_id || null;
      for (const l of Array.isArray(i.listings) ? i.listings : []) {
        const channelId = await channelFor(i.company_id, l);
        const accountId = await accountFor(i.company_id, i.business_id, channelId);
        const checks = {};
        for (const [k, v] of Object.entries(l.checks || {})) { checks[k] = { s: 'ok', by: v?.by ?? null, name: v?.name ?? null, at: okDate(v?.at) }; marks++; }
        await db.query(`INSERT INTO ads (company_id, business_id, channel_id, account_id, ad_code, link, sku, title, checks, responsible_id, legacy,
            created_by, created_at, link_by, link_at, updated_at)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15, now())`,
          [i.company_id, i.business_id, channelId, accountId, normCode(l.code) || adCodeFrom(l.link), l.link || null, txt(i.sku, 120), i.description,
            JSON.stringify(checks), resp, JSON.stringify({ group_id: i.gid, item_id: i.id, listing_id: l.id, curva: i.curva, faturamento: i.faturamento, roles }),
            l.by || i.created_by, okDate(l.at) || i.created_at, (l.link || l.code) ? (l.link_by || l.by || null) : null, (l.link || l.code) ? (okDate(l.link_at) || okDate(l.at) || null) : null]);
        ads++;
        if (roles.estrategico) {
          const k = `${i.company_id}:${i.business_id}:${channelId}`;
          const m = ownerVotes.get(k) || new Map(); m.set(roles.estrategico, (m.get(roles.estrategico) || 0) + 1); ownerVotes.set(k, m);
        }
      }
    }
    // 3) responsável estratégico por cliente/marketplace = quem mais tinha a função "Estratégico" ali
    for (const [k, m] of ownerVotes) {
      const [companyId, businessId, channelId] = k.split(':').map(Number);
      const uid = [...m].sort((a, b) => b[1] - a[1])[0][0];
      await db.query(`INSERT INTO client_channel_owners (business_id, channel_id, company_id, user_id) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING`, [businessId, channelId, companyId, uid]);
    }
    // 4) conferência: tem que bater exatamente com a origem, senão desfaz tudo
    const after = (await db.query(`SELECT count(*)::int AS anuncios, (SELECT count(*)::int FROM ads a2, jsonb_each(a2.checks)) AS marcacoes FROM ads`)).rows[0];
    if (after.anuncios !== before.anuncios || after.marcacoes !== before.marcacoes || ads !== before.anuncios || marks !== before.marcacoes) {
      throw new Error(`Conferência falhou: origem ${JSON.stringify(before)} x destino ${JSON.stringify(after)}`);
    }
    await db.query("INSERT INTO app_meta (key) VALUES ('v30_migracao_anuncios')");
    return { tabelas_copiadas: tables.length, skus_origem: before.skus, skus_novos: skus, anuncios: after.anuncios, marcacoes: after.marcacoes, contas: acc.size, responsaveis_estrategicos: ownerVotes.size };
  });
  console.log('[v30] Migração concluída e conferida:', JSON.stringify(result));
}

// --------------------------------------------------------------------------------------------
// ROTAS
// --------------------------------------------------------------------------------------------
let syncImpl = null;
const NO_SALES = /Não encontrei vendas/i; // arquivo ou Dashboard sem vendas no mês
/**
 * Sincronização automática: para cada cliente vinculado a um cliente do Dashboard, puxa as vendas do mês
 * (e do mês anterior nos 3 primeiros dias) e grava com a mesma rotina da tela. Nunca mexe no checklist.
 */
export async function syncAllFromDashboard(onlyBusinessId = null) { return syncImpl ? syncImpl(onlyBusinessId) : []; }
/** Aviso do Dashboard ("acabei de publicar a base deste cliente"): sincroniza na hora os clientes vinculados a ele. */
export async function syncFromDashboardTenant(tenant, months) { return syncImpl ? syncImpl(null, null, { tenant, months }) : []; }

export function registerAds(app, { requireTab }) {
  const T = requireTab('anuncios');
  const ready = async () => !!(await one("SELECT 1 AS x FROM app_meta WHERE key='v30_migracao_anuncios'"));
  const assertBiz = async (db, u, businessId) => {
    if (!businessId || !(await db.query('SELECT 1 FROM businesses WHERE id=$1 AND company_id=$2', [businessId, u.company_id])).rowCount) throw new HttpError(400, 'Cliente inválido');
  };
  const assertChannel = async (db, u, channelId) => {
    if (!channelId || !(await db.query('SELECT 1 FROM channels WHERE id=$1 AND company_id=$2', [channelId, u.company_id])).rowCount) throw new HttpError(400, 'Marketplace inválido');
  };
  const assertUser = async (db, u, userId) => {
    if (userId && !(await db.query('SELECT 1 FROM users WHERE id=$1 AND company_id=$2', [userId, u.company_id])).rowCount) throw new HttpError(400, 'Colaborador inválido');
  };
  const accountOf = async (db, u, accountId) => {
    const a = (await db.query('SELECT * FROM mkt_accounts WHERE id=$1 AND company_id=$2', [accountId, u.company_id])).rows[0];
    if (!a) throw new HttpError(400, 'Conta inválida');
    return a;
  };
  const mainAccount = async (db, u, businessId, channelId) => {
    let a = (await db.query('SELECT * FROM mkt_accounts WHERE business_id=$1 AND channel_id=$2 ORDER BY active DESC, position, id LIMIT 1', [businessId, channelId])).rows[0];
    if (a && !a.active) { await db.query('UPDATE mkt_accounts SET active=TRUE WHERE id=$1', [a.id]); a.active = true; }
    if (!a) a = (await db.query(`INSERT INTO mkt_accounts (company_id, business_id, channel_id, name) VALUES ($1,$2,$3,'Conta principal') RETURNING *`, [u.company_id, businessId, channelId])).rows[0];
    return a;
  };
  const AD_COLS = `a.id, a.business_id, a.channel_id, a.account_id, a.ad_code, a.link, a.sku, a.title, a.classification, a.checks, a.responsible_id,
    a.notes, a.extra, a.created_at, a.updated_at, a.updated_by, a.legacy->>'curva' AS legacy_curva, a.plat_status, a.plat_status_raw, a.plat_status_at, a.sku_api, a.sku_manual, a.origem`;

  // tudo que a planilha precisa
  app.get('/api/ads', T, wrap(async (req, res) => {
    const u = req.user;
    const biz = int(req.query.business_id);
    const p = [u.company_id]; let w = '';
    if (biz) { p.push(biz); w = ` AND a.business_id=$2`; }
    const [ads, accounts, owners, config, skus] = await Promise.all([
      many(`SELECT ${AD_COLS} FROM ads a JOIN businesses bz ON bz.id=a.business_id AND NOT bz.archived JOIN channels cz ON cz.id=a.channel_id AND NOT cz.archived
        WHERE a.company_id=$1 AND NOT a.archived${w} ORDER BY a.business_id, a.channel_id, a.sku NULLS LAST, a.id`, p),
      many(`SELECT id, business_id, channel_id, name, active, position FROM mkt_accounts WHERE company_id=$1 ORDER BY business_id, channel_id, position, id`, [u.company_id]),
      many(`SELECT business_id, channel_id, user_id, ad_user_id FROM client_channel_owners WHERE company_id=$1`, [u.company_id]),
      many(`SELECT channel_id, classification, weights FROM score_config WHERE company_id=$1`, [u.company_id]),
      many(`SELECT id, business_id, sku, description, drive_link, checks, created_at FROM sku_info WHERE company_id=$1 AND NOT archived${biz ? ' AND business_id=$2' : ''} ORDER BY lower(sku)`, p),
    ]);
    res.json({ ready: await ready(), ads, accounts, owners, config, skus, default_weights: DEFAULT_WEIGHTS, keys: CHECK_KEYS });
  }));

  // novo anúncio manual
  app.post('/api/ads', T, wrap(async (req, res) => {
    const u = req.user, b = req.body || {};
    const r = await tx(async (db) => {
      const businessId = int(b.business_id), channelId = int(b.channel_id);
      await assertBiz(db, u, businessId); await assertChannel(db, u, channelId);
      const a = b.account_id ? await accountOf(db, u, int(b.account_id)) : await mainAccount(db, u, businessId, channelId);
      if (a.business_id !== businessId || a.channel_id !== channelId) throw new HttpError(400, 'A conta não é deste cliente/marketplace');
      const raw = txt(b.ad, 2000);
      const code = adCodeFrom(raw), link = isUrl(raw) ? raw : null;
      if (code && (await db.query('SELECT 1 FROM ads WHERE account_id=$1 AND upper(ad_code)=upper($2) AND NOT archived', [a.id, code])).rowCount) throw new HttpError(400, `O anúncio ${code} já está cadastrado nesta conta`);
      const cls = CLASSES.includes(b.classification) ? b.classification : 'geral';
      let resp = int(b.responsible_id); await assertUser(db, u, resp);
      if (!resp) resp = (await db.query('SELECT ad_user_id FROM client_channel_owners WHERE business_id=$1 AND channel_id=$2', [businessId, channelId])).rows[0]?.ad_user_id || null;
      return (await db.query(`INSERT INTO ads (company_id, business_id, channel_id, account_id, ad_code, link, sku, title, classification, responsible_id, notes, created_by, link_by, link_at, updated_by)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$12) RETURNING id`,
        [u.company_id, businessId, channelId, a.id, code, link, txt(b.sku, 120), txt(b.title, 500), cls, resp, txt(b.notes, 2000), u.id, raw ? u.id : null, raw ? new Date() : null])).rows[0];
    });
    broadcast(u.company_id, { type: 'ads' });
    res.json(r);
  }));

  // aplica uma alteração num anúncio (usado na edição de célula e em massa)
  async function applyChange(db, u, ad, b) {
    const set = []; const p = [ad.id];
    const put = (col, v) => { p.push(v); set.push(`${col}=$${p.length}`); };
    if ('ad' in b) {
      const raw = txt(b.ad, 2000);
      const code = adCodeFrom(raw);
      if (code && code !== ad.ad_code && (await db.query('SELECT 1 FROM ads WHERE account_id=$1 AND upper(ad_code)=upper($2) AND id<>$3 AND NOT archived', [ad.account_id, code, ad.id])).rowCount) throw new HttpError(400, `O anúncio ${code} já existe nesta conta`);
      put('ad_code', code); put('link', isUrl(raw) ? raw : (code === ad.ad_code ? ad.link : null));
      if (raw) { put('link_by', u.id); set.push('link_at=now()'); }
    }
    if ('sku' in b) { put('sku', txt(b.sku, 120)); set.push('sku_manual=true'); } // corrigido à mão: a leitura da API não troca mais
    if ('title' in b) put('title', txt(b.title, 500));
    if ('notes' in b) put('notes', txt(b.notes, 4000));
    if ('classification' in b) { if (!CLASSES.includes(b.classification)) throw new HttpError(400, 'Classificação inválida'); put('classification', b.classification); }
    if ('responsible_id' in b) { const r = int(b.responsible_id); await assertUser(db, u, r); put('responsible_id', r); }
    if ('account_id' in b) {
      const a = await accountOf(db, u, int(b.account_id));
      if (a.business_id !== ad.business_id || a.channel_id !== ad.channel_id) throw new HttpError(400, 'A conta precisa ser do mesmo cliente e marketplace');
      put('account_id', a.id);
    }
    if ('archived' in b) { if (!isAdmin(u)) throw new HttpError(403, 'Só administradores podem arquivar anúncios'); put('archived', !!b.archived); }
    if (b.check) {
      const key = b.check.key;
      if (!CHECK_KEYS.includes(key)) throw new HttpError(400, 'Item do checklist inválido');
      const st = b.check.state;
      if (st === 'ok' || st === 'na' || st === 'm') { p.push(key, JSON.stringify({ s: st, by: u.id, name: u.name, at: new Date().toISOString() })); set.push(`checks = checks || jsonb_build_object($${p.length - 1}::text, $${p.length}::jsonb)`); }
      else { p.push(key); set.push(`checks = checks - $${p.length}::text`); }
    }
    if (!set.length) return;
    p.push(u.id);
    await db.query(`UPDATE ads SET ${set.join(', ')}, updated_by=$${p.length}, updated_at=now() WHERE id=$1`, p);
  }

  app.patch('/api/ads/:id', T, wrap(async (req, res) => {
    const u = req.user;
    const row = await tx(async (db) => {
      const ad = (await db.query('SELECT * FROM ads WHERE id=$1 AND company_id=$2 FOR UPDATE', [req.params.id, u.company_id])).rows[0];
      if (!ad) throw new HttpError(404, 'Anúncio não encontrado');
      await applyChange(db, u, ad, req.body || {});
      return (await db.query(`SELECT ${AD_COLS} FROM ads a WHERE a.id=$1`, [ad.id])).rows[0];
    });
    broadcast(u.company_id, { type: 'ads' });
    res.json(row);
  }));

  // alterações em massa
  app.post('/api/ads/bulk', T, wrap(async (req, res) => {
    const u = req.user;
    const ids = [...new Set((req.body?.ids || []).map(int).filter(Boolean))].slice(0, 5000);
    if (!ids.length) throw new HttpError(400, 'Selecione os anúncios');
    const change = req.body?.change || {};
    const n = await tx(async (db) => {
      const ads = (await db.query('SELECT * FROM ads WHERE company_id=$1 AND id = ANY($2::int[]) FOR UPDATE', [u.company_id, ids])).rows;
      for (const ad of ads) await applyChange(db, u, ad, change);
      return ads.length;
    });
    broadcast(u.company_id, { type: 'ads' });
    res.json({ updated: n });
  }));

  // contas por cliente/marketplace
  app.post('/api/mkt-accounts', T, wrap(async (req, res) => {
    const u = req.user, b = req.body || {};
    if (!isAdmin(u)) throw new HttpError(403, 'Só administradores cadastram contas');
    const name = txt(b.name, 80); if (!name) throw new HttpError(400, 'Informe o nome da conta');
    const r = await tx(async (db) => {
      await assertBiz(db, u, int(b.business_id)); await assertChannel(db, u, int(b.channel_id));
      const pos = (await db.query('SELECT COALESCE(max(position),0)+1 AS p FROM mkt_accounts WHERE business_id=$1 AND channel_id=$2', [int(b.business_id), int(b.channel_id)])).rows[0].p;
      try {
        return (await db.query('INSERT INTO mkt_accounts (company_id, business_id, channel_id, name, position) VALUES ($1,$2,$3,$4,$5) RETURNING *', [u.company_id, int(b.business_id), int(b.channel_id), name, pos])).rows[0];
      } catch (e) { if (e.code === '23505') throw new HttpError(400, 'Já existe uma conta com esse nome'); throw e; }
    });
    broadcast(u.company_id, { type: 'ads' });
    res.json(r);
  }));
  app.patch('/api/mkt-accounts/:id', T, wrap(async (req, res) => {
    const u = req.user, b = req.body || {};
    if (!isAdmin(u)) throw new HttpError(403, 'Só administradores alteram contas');
    const a = await one('SELECT * FROM mkt_accounts WHERE id=$1 AND company_id=$2', [req.params.id, u.company_id]);
    if (!a) throw new HttpError(404, 'Conta não encontrada');
    const name = 'name' in b ? txt(b.name, 80) : a.name; if (!name) throw new HttpError(400, 'Informe o nome da conta');
    try { await q('UPDATE mkt_accounts SET name=$2, active=$3 WHERE id=$1', [a.id, name, 'active' in b ? !!b.active : a.active]); }
    catch (e) { if (e.code === '23505') throw new HttpError(400, 'Já existe uma conta com esse nome'); throw e; }
    broadcast(u.company_id, { type: 'ads' });
    res.json({ ok: true });
  }));
  app.put('/api/client-channel-owner', T, wrap(async (req, res) => {
    const u = req.user, b = req.body || {};
    if (!isAdmin(u)) throw new HttpError(403, 'Só administradores definem os responsáveis dos canais');
    const col = b.kind === 'anuncio' ? 'ad_user_id' : 'user_id';
    const r = await tx(async (db) => {
      await assertBiz(db, u, int(b.business_id)); await assertChannel(db, u, int(b.channel_id)); await assertUser(db, u, int(b.user_id));
      await db.query(`INSERT INTO client_channel_owners (business_id, channel_id, company_id, ${col}, updated_at) VALUES ($1,$2,$3,$4,now())
        ON CONFLICT (business_id, channel_id) DO UPDATE SET ${col}=EXCLUDED.${col}, updated_at=now()`, [int(b.business_id), int(b.channel_id), u.company_id, int(b.user_id)]);
      // responsável de anúncio: aplica nos anúncios do cliente/canal (todos, ou só os que estão sem responsável)
      let applied = 0;
      if (col === 'ad_user_id' && b.apply && int(b.user_id)) {
        applied = (await db.query(`UPDATE ads SET responsible_id=$3, updated_at=now(), updated_by=$4 WHERE business_id=$1 AND channel_id=$2 AND NOT archived
          ${b.apply === 'empty' ? 'AND responsible_id IS NULL' : 'AND responsible_id IS DISTINCT FROM $3'}`, [int(b.business_id), int(b.channel_id), int(b.user_id), u.id])).rowCount;
      }
      return { applied };
    });
    broadcast(u.company_id, { type: 'ads' });
    res.json({ ok: true, ...r });
  }));

  // pesos da pontuação
  app.put('/api/score-config', T, wrap(async (req, res) => {
    const u = req.user, b = req.body || {};
    if (!isAdmin(u)) throw new HttpError(403, 'Só administradores alteram os pesos');
    const ch = int(b.channel_id) || null, cls = CLASSES.includes(b.classification) ? b.classification : null;
    if (ch) await assertChannel({ query: q }, u, ch);
    if (b.reset) {
      if (!ch && !cls) await q('DELETE FROM score_config WHERE company_id=$1 AND channel_id IS NULL AND classification IS NULL', [u.company_id]);
      else await q('DELETE FROM score_config WHERE company_id=$1 AND COALESCE(channel_id,0)=$2 AND COALESCE(classification,\'\')=$3', [u.company_id, ch || 0, cls || '']);
    } else {
      const w = {};
      for (const k of CHECK_KEYS) { const v = Number(b.weights?.[k]); if (!Number.isFinite(v) || v < 0 || v > 100) throw new HttpError(400, 'Pesos devem ser números de 0 a 100'); w[k] = v; }
      if (!Object.values(w).some((v) => v > 0)) throw new HttpError(400, 'Defina ao menos um peso maior que zero');
      await q(`INSERT INTO score_config (company_id, channel_id, classification, weights, updated_by) VALUES ($1,$2,$3,$4,$5)
        ON CONFLICT (company_id, COALESCE(channel_id, 0), COALESCE(classification, '')) DO UPDATE SET weights=EXCLUDED.weights, updated_by=EXCLUDED.updated_by, updated_at=now()`,
        [u.company_id, ch, cls, JSON.stringify(w), u.id]);
    }
    broadcast(u.company_id, { type: 'ads' });
    res.json({ ok: true });
  }));

  // ---------------- importação da base de anúncios ----------------
  const FIELDS = ['ad_code', 'link', 'sku', 'title', 'status', 'price', 'stock'];
  const GUESS = {
    ad_code: /^(#\s*)?(de\s+)?(id|codigo|cod|numero|n|#)\s*(do|de|da)?\s*(anuncio|item|produto|publicacao|listing)|^(item|listing|product|produto|anuncio)\s*id$|^mlb$|^asin$|^id$|^# de anuncio$/,
    link: /link|url|permalink/,
    sku: /^(sku|seller sku|sku do vendedor|sku de referencia|sku principal|codigo sku|parent sku|sku pai|referencia|cod\.? ?referencia)\b/,
    title: /^(titulo|nome do produto|nome|produto|title|product name|descricao do produto)\b/,
    status: /^(status|situacao|estado)\b/,
    price: /^(preco|price|valor)\b/,
    stock: /^(estoque|stock|quantidade disponivel|disponivel)\b/,
  };
  const norm = (t) => String(t ?? '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim();
  const cellVal = (v) => {
    if (v == null) return '';
    if (typeof v === 'object') {
      if (v instanceof Date) return v.toISOString().slice(0, 10);
      if (v.hyperlink && !v.text) return String(v.hyperlink);
      return String(v.text ?? v.result ?? (v.richText ? v.richText.map((r) => r.text).join('') : v.hyperlink ?? '')).trim();
    }
    return String(v).trim();
  };
  const cellLink = (v) => (v && typeof v === 'object' && v.hyperlink ? String(v.hyperlink) : '');
  function parseCsv(text) {
    const first = text.split('\n')[0];
    const sep = (first.match(/;/g) || []).length > (first.match(/,/g) || []).length ? ';' : first.includes('\t') ? '\t' : ',';
    const rows = []; let row = [], cur = '', inq = false;
    for (let k = 0; k < text.length; k++) {
      const c = text[k];
      if (inq) { if (c === '"' && text[k + 1] === '"') { cur += '"'; k++; } else if (c === '"') inq = false; else cur += c; }
      else if (c === '"') inq = true;
      else if (c === sep) { row.push(cur); cur = ''; }
      else if (c === '\n' || c === '\r') { if (c === '\r' && text[k + 1] === '\n') k++; row.push(cur); rows.push(row); row = []; cur = ''; }
      else cur += c;
    }
    if (cur || row.length) { row.push(cur); rows.push(row); }
    return rows.map((r) => r.map((c) => ({ v: c.trim(), h: '' })));
  }
  async function readFile(filename, data, sheetIdx = 0) {
    if (!data) throw new HttpError(400, 'Envie o arquivo');
    const buf = Buffer.from(String(data).replace(/^data:[^,]*,/, ''), 'base64');
    if (/\.(csv|txt|tsv)$/i.test(filename || '')) {
      let text = buf.toString('utf8').replace(/^﻿/, '');
      if (text.includes('�')) text = buf.toString('latin1');
      return { sheets: ['CSV'], rows: parseCsv(text) };
    }
    const wb = new ExcelJS.Workbook();
    try { await wb.xlsx.load(buf); } catch { throw new HttpError(400, 'Não consegui ler o arquivo. Envie em .xlsx ou .csv (arquivos .xls antigos: abra e salve como .xlsx)'); }
    const sheets = wb.worksheets.map((w) => w.name);
    const ws = wb.worksheets[Math.min(sheetIdx, wb.worksheets.length - 1)];
    if (!ws) throw new HttpError(400, 'O arquivo está vazio');
    const rows = [];
    ws.eachRow({ includeEmpty: false }, (r, n) => {
      const raw = Array.isArray(r.values) ? r.values : [];
      const vals = [];
      for (let c = 1; c < raw.length; c++) { const v = raw[c]; vals.push({ v: cellVal(v), h: cellLink(v) }); }
      rows[n - 1] = vals;
    });
    for (let k = 0; k < rows.length; k++) if (!rows[k]) rows[k] = [];
    return { sheets, rows };
  }
  const guessHeaderRow = (rows) => {
    let best = 0, score = -1;
    for (let k = 0; k < Math.min(rows.length, 15); k++) {
      const cells = rows[k].map((c) => norm(c.v)).filter(Boolean);
      const s = cells.filter((c) => Object.values(GUESS).some((re) => re.test(c))).length * 3 + cells.length;
      if (s > score) { score = s; best = k; }
    }
    return best;
  };
  const guessMapping = (headers) => {
    const m = {};
    for (const f of FIELDS) { const idx = headers.findIndex((h, k) => GUESS[f].test(norm(h)) && !Object.values(m).includes(k)); if (idx >= 0) m[f] = idx; }
    return m;
  };
  async function analyse(db, u, body) {
    const accountId = int(body.account_id);
    const a = await accountOf(db, u, accountId);
    if (a.business_id !== int(body.business_id) || a.channel_id !== int(body.channel_id)) throw new HttpError(400, 'A conta não é deste cliente/marketplace');
    const { sheets, rows } = await readFile(body.filename, body.data, int(body.sheet) ? int(body.sheet) : 0);
    const saved = await one('SELECT header_row, mapping FROM import_mappings WHERE company_id=$1 AND channel_id=$2 AND kind=$3', [u.company_id, a.channel_id, 'anuncios']);
    const headerRow = Number.isInteger(body.header_row) ? body.header_row : saved ? saved.header_row : guessHeaderRow(rows);
    const headers = (rows[headerRow] || []).map((c) => c.v);
    let mapping = body.mapping;
    if (!mapping) {
      mapping = guessMapping(headers);
      if (saved?.mapping) for (const [f, name] of Object.entries(saved.mapping)) { const k = headers.findIndex((h) => norm(h) === norm(name)); if (k >= 0) mapping[f] = k; }
    }
    const out = { sheets, header_row: headerRow, headers, mapping, sample_rows: rows.slice(0, 12).map((r) => r.map((c) => c.v)), fields: FIELDS };
    if (!('ad_code' in mapping) && !('link' in mapping)) return { ...out, ready: false };
    const get = (r, f) => (f in mapping && mapping[f] !== null && mapping[f] !== '' ? r[mapping[f]] || { v: '', h: '' } : { v: '', h: '' });
    const existing = (await db.query('SELECT id, upper(ad_code) AS code, sku, title, link FROM ads WHERE account_id=$1 AND NOT archived AND ad_code IS NOT NULL', [a.id])).rows;
    const byCode = new Map(); const dupDb = new Set();
    for (const e of existing) { if (byCode.has(e.code)) dupDb.add(e.code); else byCode.set(e.code, e); }
    const seen = new Map(); const recs = []; let noId = 0; const dupFile = new Set();
    for (let k = headerRow + 1; k < rows.length; k++) {
      const r = rows[k];
      if (!r.some((c) => c.v)) continue;
      const codeCell = get(r, 'ad_code'), linkCell = get(r, 'link');
      const link = isUrl(linkCell.v) ? linkCell.v : isUrl(linkCell.h) ? linkCell.h : isUrl(codeCell.h) ? codeCell.h : null;
      const code = normCode(adCodeFrom(codeCell.v) || adCodeFrom(link));
      if (!code) { noId++; continue; }
      const rec = { line: k + 1, code, link, sku: txt(get(r, 'sku').v, 120), title: txt(get(r, 'title').v, 500),
        extra: Object.fromEntries(['status', 'price', 'stock'].map((f) => [f, txt(get(r, f).v, 120)]).filter(([, v]) => v)) };
      if (seen.has(code)) { dupFile.add(code); Object.assign(seen.get(code), Object.fromEntries(Object.entries(rec).filter(([, v]) => v))); continue; } // mesma linha repetida (variações): junta
      seen.set(code, rec); recs.push(rec);
    }
    let created = 0, updated = 0, same = 0;
    for (const r of recs) {
      const e = byCode.get(r.code);
      if (!e) { r.action = 'novo'; created++; }
      else if ((r.sku && r.sku !== e.sku) || (r.title && r.title !== e.title) || (r.link && r.link !== e.link) || Object.keys(r.extra).length) { r.action = 'atualizar'; r.id = e.id; updated++; }
      else { r.action = 'igual'; r.id = e.id; same++; }
    }
    const inFile = new Set(recs.map((r) => r.code));
    const notInFile = existing.filter((e) => !inFile.has(e.code)).length;
    return { ...out, ready: true, account: a, recs,
      counts: { linhas: recs.length, novos: created, atualizar: updated, iguais: same, sem_id: noId, repetidos_no_arquivo: dupFile.size, duplicados_no_sistema: dupDb.size, no_sistema_fora_do_arquivo: notInFile },
      preview: recs.slice(0, 30).map(({ line, code, sku, title, action }) => ({ line, code, sku, title, action })),
      dup_codes: [...dupFile].slice(0, 20) };
  }
  app.post('/api/ads/import/preview', T, wrap(async (req, res) => {
    const r = await tx((db) => analyse(db, req.user, req.body || {}));
    delete r.recs; delete r.account;
    res.json(r);
  }));
  app.post('/api/ads/import/apply', T, wrap(async (req, res) => {
    const u = req.user, b = req.body || {};
    const out = await tx(async (db) => {
      const r = await analyse(db, u, b);
      if (!r.ready) throw new HttpError(400, 'Relacione a coluna do ID do anúncio (ou do link)');
      const a = r.account;
      for (const x of r.recs) {
        if (x.action === 'novo') {
          await db.query(`INSERT INTO ads (company_id, business_id, channel_id, account_id, ad_code, link, sku, title, extra, created_by, updated_by, legacy, responsible_id)
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$10,'{"import":true}'::jsonb,
              (SELECT ad_user_id FROM client_channel_owners WHERE business_id=$2 AND channel_id=$3))`, [u.company_id, a.business_id, a.channel_id, a.id, x.code, x.link, x.sku, x.title, JSON.stringify(x.extra), u.id]);
        } else if (x.action === 'atualizar') {
          // só completa/atualiza dados do arquivo; checklist, classificação, responsável e observações nunca são tocados
          await db.query(`UPDATE ads SET sku=COALESCE($2, sku), title=COALESCE($3, title), link=COALESCE($4, link), extra = extra || $5::jsonb, updated_at=now(), updated_by=$6 WHERE id=$1`,
            [x.id, x.sku, x.title, x.link, JSON.stringify(x.extra), u.id]);
        }
      }
      const headers = r.headers;
      const named = Object.fromEntries(Object.entries(r.mapping).filter(([, k]) => k !== '' && k != null).map(([f, k]) => [f, headers[k]]));
      await db.query(`INSERT INTO import_mappings (company_id, channel_id, kind, header_row, mapping) VALUES ($1,$2,'anuncios',$3,$4)
        ON CONFLICT (company_id, channel_id, kind) DO UPDATE SET header_row=EXCLUDED.header_row, mapping=EXCLUDED.mapping, updated_at=now()`, [u.company_id, a.channel_id, r.header_row, JSON.stringify(named)]);
      await db.query(`INSERT INTO ad_imports (company_id, kind, business_id, channel_id, account_id, filename, mapping, counts, user_id) VALUES ($1,'anuncios',$2,$3,$4,$5,$6,$7,$8)`,
        [u.company_id, a.business_id, a.channel_id, a.id, txt(b.filename, 200), JSON.stringify(named), JSON.stringify(r.counts), u.id]);
      return r.counts;
    });
    broadcast(u.company_id, { type: 'ads' });
    res.json(out);
  }));
  app.get('/api/ads/imports', T, wrap(async (req, res) => {
    res.json(await many(`SELECT i.id, i.kind, i.filename, i.counts, i.created_at, b.name AS business, c.name AS channel, a.name AS account, u.name AS user_name
      FROM ad_imports i LEFT JOIN businesses b ON b.id=i.business_id LEFT JOIN channels c ON c.id=i.channel_id LEFT JOIN mkt_accounts a ON a.id=i.account_id
      LEFT JOIN users u ON u.id=i.user_id WHERE i.company_id=$1 ORDER BY i.created_at DESC LIMIT 100`, [req.user.company_id]));
  }));

  // ---------------- catálogo de SKUs por cliente (SKU + descrição) ----------------
  const upsertSku = async (db, u, businessId, sku, description) => {
    const ex = (await db.query('SELECT id, description, archived FROM sku_info WHERE business_id=$1 AND lower(sku)=lower($2)', [businessId, sku])).rows[0];
    if (!ex) {
      await db.query('INSERT INTO sku_info (company_id, business_id, sku, description, created_by) VALUES ($1,$2,$3,$4,$5)', [u.company_id, businessId, sku, description, u.id]);
      return 'novo';
    }
    if (ex.archived || (description && description !== ex.description)) {
      await db.query('UPDATE sku_info SET description=COALESCE($2, description), archived=FALSE WHERE id=$1', [ex.id, description]);
      return 'atualizado';
    }
    return 'igual';
  };
  // cria anúncio pendente (sem link e sem Drive) em cada canal ativo do cliente onde o SKU ainda não tem anúncio
  const fillMissing = async (db, u, businessId, skus) => {
    if (!skus.length) return 0;
    const r = await db.query(`
      WITH ch AS (SELECT DISTINCT ON (channel_id) channel_id, id AS account_id FROM mkt_accounts
                  WHERE business_id=$1 AND active ORDER BY channel_id, position, id),
           s AS (SELECT si.sku, si.description FROM sku_info si WHERE si.business_id=$1 AND NOT si.archived AND lower(si.sku) = ANY($3::text[]))
      INSERT INTO ads (company_id, business_id, channel_id, account_id, sku, title, created_by, updated_by, responsible_id)
      SELECT $2, $1, ch.channel_id, ch.account_id, s.sku, s.description, $4, $4,
             (SELECT ad_user_id FROM client_channel_owners o WHERE o.business_id=$1 AND o.channel_id=ch.channel_id)
      FROM s CROSS JOIN ch JOIN channels c ON c.id=ch.channel_id AND NOT c.archived
      WHERE NOT EXISTS (SELECT 1 FROM ads a WHERE a.business_id=$1 AND a.channel_id=ch.channel_id AND lower(a.sku)=lower(s.sku) AND NOT a.archived)`,
      [businessId, u.company_id, skus.map((x) => x.toLowerCase()), u.id]);
    return r.rowCount;
  };
  app.post('/api/skus', T, wrap(async (req, res) => {
    const u = req.user, b = req.body || {};
    const sku = txt(b.sku, 120); if (!sku) throw new HttpError(400, 'Informe o SKU');
    const r = await tx(async (db) => {
      await assertBiz(db, u, int(b.business_id));
      const result = await upsertSku(db, u, int(b.business_id), sku, txt(b.description, 1000));
      return { result, anuncios_criados: await fillMissing(db, u, int(b.business_id), [sku]) };
    });
    broadcast(u.company_id, { type: 'ads' });
    res.json(r);
  }));
  app.patch('/api/skus/:id', T, wrap(async (req, res) => {
    const u = req.user, b = req.body || {};
    const s0 = await one('SELECT * FROM sku_info WHERE id=$1 AND company_id=$2', [req.params.id, u.company_id]);
    if (!s0) throw new HttpError(404, 'SKU não encontrado');
    if ('archived' in b && !isAdmin(u)) throw new HttpError(403, 'Só administradores removem SKUs');
    await q(`UPDATE sku_info SET description=$2, drive_link=$3, archived=$4,
        drive_by=CASE WHEN $3 IS DISTINCT FROM drive_link AND $3 IS NOT NULL THEN $5 ELSE drive_by END,
        drive_at=CASE WHEN $3 IS DISTINCT FROM drive_link AND $3 IS NOT NULL THEN now() ELSE drive_at END WHERE id=$1`,
      [s0.id, 'description' in b ? txt(b.description, 1000) : s0.description, 'drive_link' in b ? (isUrl(b.drive_link) ? String(b.drive_link).trim() : null) : s0.drive_link,
        'archived' in b ? !!b.archived : s0.archived, u.id]);
    broadcast(u.company_id, { type: 'ads' });
    res.json({ ok: true });
  }));
  app.post('/api/skus/import', T, wrap(async (req, res) => {
    const u = req.user, b = req.body || {};
    const { rows } = await readFile(b.filename, b.data);
    const hi = rows.findIndex((r) => r.some((c) => /^(sku|cod|codigo|referencia|ref)\b/.test(norm(c.v))));
    if (hi < 0) throw new HttpError(400, 'Não encontrei a coluna "SKU". A planilha precisa ter as colunas SKU e Descrição.');
    const h = rows[hi].map((c) => norm(c.v));
    const cs = h.findIndex((c) => /^(sku|cod|codigo|referencia|ref)\b/.test(c));
    const cd = h.findIndex((c, k) => k !== cs && /descri|nome|produto|titulo/.test(c));
    const out = { novos: 0, atualizados: 0, iguais: 0 };
    await tx(async (db) => {
      await assertBiz(db, u, int(b.business_id));
      const seen = new Set();
      for (const r of rows.slice(hi + 1)) {
        const sku = txt(r[cs]?.v, 120); if (!sku || seen.has(sku.toLowerCase())) continue;
        seen.add(sku.toLowerCase());
        const k = await upsertSku(db, u, int(b.business_id), sku, cd >= 0 ? txt(r[cd]?.v, 1000) : null);
        out[k === 'novo' ? 'novos' : k === 'atualizado' ? 'atualizados' : 'iguais']++;
      }
      out.anuncios_criados = await fillMissing(db, u, int(b.business_id), [...seen]);
    });
    broadcast(u.company_id, { type: 'ads' });
    res.json(out);
  }));
  // cria anúncios pendentes (sem link do anúncio e sem Drive) para os SKUs que faltam em cada canal
  app.post('/api/skus/create-ads', T, wrap(async (req, res) => {
    const u = req.user, b = req.body || {};
    const businessId = int(b.business_id);
    const items = (Array.isArray(b.items) ? b.items : []).slice(0, 5000);
    const n = await tx(async (db) => {
      await assertBiz(db, u, businessId);
      let created = 0;
      for (const it of items) {
        const chId = int(it.channel_id); const sku = txt(it.sku, 120);
        if (!chId || !sku) continue;
        await assertChannel(db, u, chId);
        const accId = int(it.account_id);
        const a = accId ? (await db.query('SELECT * FROM mkt_accounts WHERE id=$1 AND business_id=$2 AND channel_id=$3 AND company_id=$4', [accId, businessId, chId, u.company_id])).rows[0] : null;
        if (accId && !a) continue;
        // não duplica: já existe anúncio desse SKU no canal (ou na conta, quando a conta é informada)
        if ((await db.query(`SELECT 1 FROM ads WHERE business_id=$1 AND channel_id=$2 AND lower(sku)=lower($3) AND NOT archived ${a ? 'AND account_id=$4' : ''}`, a ? [businessId, chId, sku, a.id] : [businessId, chId, sku])).rowCount) continue;
        const acc = a || await mainAccount(db, u, businessId, chId);
        const desc = (await db.query('SELECT description FROM sku_info WHERE business_id=$1 AND lower(sku)=lower($2)', [businessId, sku])).rows[0]?.description || null;
        await db.query(`INSERT INTO ads (company_id, business_id, channel_id, account_id, sku, title, created_by, updated_by, responsible_id)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$7,(SELECT ad_user_id FROM client_channel_owners WHERE business_id=$2 AND channel_id=$3))`, [u.company_id, businessId, chId, acc.id, sku, desc, u.id]);
        created++;
      }
      return created;
    });
    broadcast(u.company_id, { type: 'ads' });
    res.json({ created: n });
  }));

  // ======================= BASE DE VENDAS (formato padrão: relatório consolidado) =======================
  // colunas: Marketplace | Marketplace venda (conta) | SKU | Id anúncio | Data | Categoria | Sub Categoria | Valor completo | Type | Descrição | Categoria2
  const METRIC = (cat, sub) => {
    const c = norm(cat), s = norm(sub);
    if (c.includes('quantidade')) return 'qty';
    if (c.includes('faturamento')) return s.includes('cancel') ? 'cancel' : 'gross';
    if (c.includes('imposto')) return 'tax';
    if (c.includes('materia prima') || c.includes('custo')) return 'cogs';
    if (c.includes('despesas')) return s.includes('comiss') ? 'commission' : s.includes('frete') ? 'freight' : s.includes('publicidade') ? 'ads_cost' : s.includes('rebate') ? 'rebate' : s.includes('afiliad') ? 'affiliate_fee' : null;
    if (c === 'ads f' || c.startsWith('ads')) return 'ads_rev';
    if (c.includes('clique')) return 'clicks';
    if (c.includes('visita')) return 'visits';
    return null;
  };
  const MCOLS = ['qty', 'gross', 'cancel', 'tax', 'commission', 'freight', 'ads_cost', 'rebate', 'affiliate_fee', 'cogs', 'ads_rev', 'clicks', 'visits'];
  const toDay = (v) => {
    if (!v) return null;
    if (/^\d{4}-\d{2}-\d{2}/.test(v)) return v.slice(0, 10);
    const m = /^(\d{1,2})\/(\d{1,2})\/(\d{2,4})/.exec(v);
    if (m) return `${m[3].length === 2 ? '20' + m[3] : m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
    const n = Number(v); if (n > 30000 && n < 80000) return new Date(Math.round((n - 25569) * 864e5)).toISOString().slice(0, 10);
    return null;
  };
  const toNum = (v) => { if (v == null || v === '') return 0; const s = String(v).trim(); const n = Number(/,\d{1,3}$/.test(s) ? s.replace(/\./g, '').replace(',', '.') : s); return Number.isFinite(n) ? n : 0; };
  async function parseSales(db, u, body) {
    const businessId = int(body.business_id);
    await assertBiz(db, u, businessId);
    // origem: arquivo enviado ou vendas puxadas do Marketplace Dashboard (mesmas colunas do relatório consolidado)
    const { rows } = body.source === 'dashboard' ? await dashboardSalesRows(body.tenant, body.month) : await readFile(body.filename, body.data);
    const hi = rows.findIndex((r) => { const h = r.map((c) => norm(c.v)); return h.includes('marketplace') && h.some((x) => /^id anuncio/.test(x)) && h.some((x) => /^valor/.test(x)); });
    if (hi < 0) throw new HttpError(400, 'Não reconheci o relatório de vendas. Ele precisa das colunas: Marketplace, Marketplace venda, SKU, Id anúncio, Data, Categoria, Sub Categoria, Valor completo e Type.');
    const h = rows[hi].map((c) => norm(c.v));
    const col = (re) => h.findIndex((x) => re.test(x));
    const C = { mkt: col(/^marketplace$/), acc: col(/^marketplace venda|^conta/), sku: col(/^sku/), ad: col(/^id anuncio/), day: col(/^data$/), cat: col(/^categoria$/), sub: col(/^sub ?categoria/),
      val: col(/^valor/), type: col(/^type$|^tipo$|^origem/), desc: col(/^descricao/), cat2: col(/^categoria ?2/) };
    for (const k of ['mkt', 'acc', 'ad', 'day', 'cat', 'val']) if (C[k] < 0) throw new HttpError(400, `Coluna obrigatória não encontrada: ${{ mkt: 'Marketplace', acc: 'Marketplace venda', ad: 'Id anúncio', day: 'Data', cat: 'Categoria', val: 'Valor completo' }[k]}`);
    const chans = (await db.query('SELECT id, name FROM channels WHERE company_id=$1 AND NOT archived', [u.company_id])).rows;
    const chanMap = body.channel_map || {};
    const chanOf = (name) => {
      if (chanMap[name]) return int(chanMap[name]);
      const n = norm(name);
      return (chans.find((c) => norm(c.name) === n) || chans.find((c) => norm(c.name).replace(/\s/g, '').startsWith(n.replace(/\s/g, '')) || n.replace(/\s/g, '').startsWith(norm(c.name).replace(/\s/g, ''))))?.id || null;
    };
    const agg = new Map(); const unknownMetric = new Map(); const unknownChan = new Set();
    let from = null, to = null, lines = 0;
    for (let k = hi + 1; k < rows.length; k++) {
      const r = rows[k];
      const mkt = txt(r[C.mkt]?.v, 80); if (!mkt) continue;
      const day = toDay(r[C.day]?.v); if (!day) continue;
      const metric = METRIC(r[C.cat]?.v, C.sub >= 0 ? r[C.sub]?.v : '');
      if (!metric) { const key = `${r[C.cat]?.v} / ${C.sub >= 0 ? r[C.sub]?.v : ''}`; unknownMetric.set(key, (unknownMetric.get(key) || 0) + 1); continue; }
      const ch = chanOf(mkt); if (!ch) { unknownChan.add(mkt); continue; }
      const acc = txt(r[C.acc]?.v, 120) || 'Conta principal';
      const code = txt(r[C.ad]?.v, 120);
      const origin = (C.type >= 0 && txt(r[C.type]?.v, 40)) || 'Organico';
      const key = `${ch}|${acc}|${code}|${day}|${origin}`;
      let a = agg.get(key);
      if (!a) { a = { ch, mkt, acc, code, day, origin, sku: C.sku >= 0 ? txt(r[C.sku]?.v, 120) : null, title: C.desc >= 0 ? txt(r[C.desc]?.v, 500) : null, category: C.cat2 >= 0 ? txt(r[C.cat2]?.v, 120) : null }; for (const m of MCOLS) a[m] = 0; agg.set(key, a); }
      a[metric] += toNum(r[C.val]?.v);
      if (a.sku === '0' || a.sku === 'X') a.sku = null;
      if (a.title === 'X') a.title = null;
      lines++;
      if (!from || day < from) from = day; if (!to || day > to) to = day;
    }
    // trava contra mistura de clientes: venda com ID de anúncio que é de OUTRO cliente não entra neste cliente.
    // Se metade ou mais dos anúncios vendidos de uma conta do relatório forem de outro cliente, a conta inteira fica de fora (e não é criada).
    // O que fica de fora vai para a quarentena (sales_quarentena), guardado, até alguém decidir.
    const proprios = new Set((await db.query(`SELECT channel_id, upper(ad_code) AS code FROM ads WHERE business_id=$1 AND NOT archived AND coalesce(ad_code,'') <> ''`, [businessId])).rows.map((r) => `${r.channel_id}|${r.code}`));
    const doOutro = new Map();
    for (const r of (await db.query(`SELECT a.channel_id, upper(a.ad_code) AS code, a.business_id, b.name FROM ads a JOIN businesses b ON b.id=a.business_id
        WHERE a.company_id=$1 AND a.business_id <> $2 AND NOT a.archived AND NOT b.archived AND coalesce(a.ad_code,'') <> ''`, [u.company_id, businessId])).rows) {
      const k = `${r.channel_id}|${r.code}`;
      if (!proprios.has(k)) doOutro.set(k, { id: r.business_id, nome: r.name });
    }
    const outroDe = (a) => (a.code ? doOutro.get(`${a.ch}|${normCode(a.code)}`) : null) || null;
    const porFonte = new Map();
    for (const a of agg.values()) {
      if (!a.code || !(a.gross || a.qty)) continue;
      const k = `${a.ch}|${a.acc}`; const f = porFonte.get(k) || { total: 0, outros: 0, outro: null };
      f.total++; const o = outroDe(a); if (o) { f.outros++; f.outro = o; }
      porFonte.set(k, f);
    }
    const quarentena = [];
    for (const [key, a] of agg) {
      const f = porFonte.get(`${a.ch}|${a.acc}`);
      const fonteToda = !!(f && f.outros && f.outros * 2 >= f.total);
      const o = outroDe(a) || (fonteToda ? f.outro : null);
      if (!o) continue;
      quarentena.push({ ...a, outro: o, fonte_toda: fonteToda });
      agg.delete(key);
    }
    if (!agg.size && !quarentena.length) throw new HttpError(400, unknownChan.size ? `Nenhum marketplace do arquivo está cadastrado: ${[...unknownChan].join(', ')}` : body.source === 'dashboard' ? 'Não encontrei vendas deste cliente no Dashboard nesse mês' : 'Não encontrei vendas no arquivo');
    // contas do relatório → contas do sistema
    const sources = new Map();
    for (const a of agg.values()) {
      const k = `${a.ch}|${a.acc}`;
      const s = sources.get(k) || { key: k, channel_id: a.ch, mkt: a.mkt, source: a.acc, gross: 0, cancel: 0, qty: 0, codes: new Set() };
      s.gross += a.gross; s.cancel += a.cancel; s.qty += a.qty; if (a.code && (a.gross || a.qty)) s.codes.add(a.code);
      sources.set(k, s);
    }
    const accounts = (await db.query('SELECT id, channel_id, name FROM mkt_accounts WHERE business_id=$1 ORDER BY position, id', [businessId])).rows;
    const saved = (await db.query('SELECT channel_id, source_name, account_id FROM sales_account_map WHERE business_id=$1', [businessId])).rows;
    const bodyMap = body.account_map || {};
    const byChannel = new Map();
    for (const s of sources.values()) { const l = byChannel.get(s.channel_id) || []; l.push(s); byChannel.set(s.channel_id, l); }
    for (const [ch, list] of byChannel) {
      list.sort((x, y) => y.gross - x.gross);
      const accs = accounts.filter((a) => a.channel_id === ch);
      const used = new Set();
      for (const s of list) {
        let v = bodyMap[s.key];
        if (v == null) v = saved.find((m) => m.channel_id === ch && norm(m.source_name) === norm(s.source))?.account_id;
        if (v == null) v = accs.find((a) => norm(a.name) === norm(s.source))?.id;
        if (v == null) { const free = accs.find((a) => !used.has(a.id)); v = free && !list.some((o) => o !== s && norm(o.source) === norm(free.name)) ? free.id : 'new'; }
        s.account = v === 'new' ? 'new' : int(v);
        if (s.account !== 'new') used.add(s.account);
        s.options = accs.map((a) => ({ id: a.id, name: a.name }));
      }
    }
    // vínculo com os anúncios cadastrados (cliente + marketplace + ID do anúncio)
    const ads = (await db.query('SELECT id, channel_id, account_id, upper(ad_code) AS code, lower(sku) AS sku FROM ads WHERE business_id=$1 AND NOT archived', [businessId])).rows;
    const findAd = (a, accountId) => {
      const code = (a.code || '').toUpperCase();
      const hits = ads.filter((x) => x.channel_id === a.ch && x.code && x.code === code);
      if (hits.length) return (hits.find((x) => x.account_id === accountId) || hits[0]).id;
      // o mesmo ID num canal parecido do cliente (ex.: "Mercado Livre 2")
      const other = code ? ads.filter((x) => x.code === code && x.channel_id !== a.ch) : [];
      if (other.length === 1) return other[0].id;
      // sem ID igual: tenta pelo SKU (anúncio do mesmo canal sem ID, ou com um "ID" que não aparece no relatório, ex.: o próprio SKU)
      if (a.sku) {
        const bySku = ads.filter((x) => x.channel_id === a.ch && x.sku === a.sku.toLowerCase() && (!x.code || !fileCodes.get(a.ch)?.has(x.code)));
        if (bySku.length === 1) return bySku[0].id;
        const free = bySku.filter((x) => !x.code);
        if (free.length === 1) return free[0].id;
      }
      return null;
    };
    const fileCodes = new Map();
    for (const a of agg.values()) { if (!a.code) continue; const set = fileCodes.get(a.ch) || new Set(); set.add(a.code.toUpperCase()); fileCodes.set(a.ch, set); }
    const realAd = (a) => a.code && !/^ajuste/i.test(a.code) && (a.gross || a.qty || a.visits || a.clicks);
    const unmatched = new Map();
    for (const a of agg.values()) {
      const s = sources.get(`${a.ch}|${a.acc}`);
      a.ad_id = findAd(a, s.account === 'new' ? null : s.account);
      if (!a.ad_id && realAd(a)) { const k = `${a.ch}|${a.acc}|${a.code}`; const m = unmatched.get(k) || { channel_id: a.ch, mkt: a.mkt, source: a.acc, code: a.code, sku: a.sku, title: a.title, gross: 0, qty: 0 }; m.gross += a.gross + a.cancel; m.qty += a.qty; unmatched.set(k, m); }
    }
    const existing = (await db.query(`SELECT count(*)::int AS n, COALESCE(sum(gross+cancel),0)::float AS fat FROM sales_daily WHERE business_id=$1 AND day BETWEEN $2 AND $3`, [businessId, from, to])).rows[0];
    return { businessId, agg, quarentena, sources: [...sources.values()], unmatched: [...unmatched.values()].sort((x, y) => y.gross - x.gross), from, to, lines, existing,
      unknown_metrics: [...unknownMetric].map(([k, n]) => ({ k, n })), unknown_channels: [...unknownChan], channels: chans };
  }
  const resumoMistura = (list) => {
    if (!list.length) return null;
    const contas = new Map();
    for (const a of list) {
      const k = `${a.mkt} · ${a.acc}`; const c = contas.get(k) || { conta: k, outro_cliente: a.outro.nome, linhas: 0, faturamento: 0, anuncios: new Set() };
      c.linhas++; c.faturamento += a.gross + a.cancel; if (a.code) c.anuncios.add(a.code); contas.set(k, c);
    }
    return { linhas: list.length, faturamento: +list.reduce((s, a) => s + a.gross + a.cancel, 0).toFixed(2),
      contas: [...contas.values()].map((c) => ({ ...c, faturamento: +c.faturamento.toFixed(2), anuncios: c.anuncios.size })) };
  };
  const salesView = (p) => ({
    from: p.from, to: p.to, lines: p.lines, rows: p.agg.size, existing: p.existing,
    sources: p.sources.map((s) => ({ key: s.key, channel_id: s.channel_id, mkt: s.mkt, source: s.source, account: s.account, options: s.options, faturamento: +(s.gross + s.cancel).toFixed(2), bruto: +s.gross.toFixed(2), cancelamento: +s.cancel.toFixed(2), unidades: s.qty, anuncios: s.codes.size })),
    mistura: resumoMistura(p.quarentena),
    unmatched: p.unmatched.slice(0, 200), unmatched_count: p.unmatched.length, unknown_metrics: p.unknown_metrics, unknown_channels: p.unknown_channels, channels: p.channels,
  });
  app.post('/api/sales/preview', T, wrap(async (req, res) => {
    res.json(salesView(await tx((db) => parseSales(db, req.user, req.body || {}))));
  }));
  // grava as vendas (arquivo ou Dashboard) — usada pela tela e pela sincronização automática
  async function applySales(u, b) {
    return tx(async (db) => {
      const p = await parseSales(db, u, b);
      // contas: cria as que forem "nova" e guarda o de/para para as próximas importações
      for (const s of p.sources) {
        if (s.account === 'new') {
          const ex = (await db.query('SELECT id FROM mkt_accounts WHERE business_id=$1 AND channel_id=$2 AND lower(name)=lower($3)', [p.businessId, s.channel_id, s.source])).rows[0];
          s.account = ex ? ex.id : (await db.query('INSERT INTO mkt_accounts (company_id, business_id, channel_id, name, position) VALUES ($1,$2,$3,$4,(SELECT COALESCE(max(position),0)+1 FROM mkt_accounts WHERE business_id=$2 AND channel_id=$3)) RETURNING id', [u.company_id, p.businessId, s.channel_id, txt(s.source, 80)])).rows[0].id;
        } else {
          const a = (await db.query('SELECT id FROM mkt_accounts WHERE id=$1 AND business_id=$2 AND channel_id=$3', [s.account, p.businessId, s.channel_id])).rows[0];
          if (!a) throw new HttpError(400, `Conta inválida para ${s.mkt} / ${s.source}`);
        }
        await db.query(`INSERT INTO sales_account_map (business_id, channel_id, source_name, account_id) VALUES ($1,$2,$3,$4)
          ON CONFLICT (business_id, channel_id, lower(source_name)) DO UPDATE SET account_id=EXCLUDED.account_id`, [p.businessId, s.channel_id, s.source, s.account]);
      }
      const accOf = new Map(p.sources.map((s) => [`${s.channel_id}|${s.source}`, s.account]));
      // anúncios que vendem e ainda não estão na base: cadastra (sem mexer em nada dos existentes)
      let created = 0;
      if (b.create_missing !== false) {
        for (const m of p.unmatched) {
          const accountId = accOf.get(`${m.channel_id}|${m.source}`);
          const id = (await db.query(`INSERT INTO ads (company_id, business_id, channel_id, account_id, ad_code, sku, title, created_by, updated_by, origem, legacy, responsible_id)
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$8,'vendas','{"import":true,"from":"vendas"}'::jsonb,(SELECT ad_user_id FROM client_channel_owners WHERE business_id=$2 AND channel_id=$3)) RETURNING id`,
            [u.company_id, p.businessId, m.channel_id, accountId, normCode(m.code), m.sku, m.title, u.id])).rows[0].id;
          for (const a of p.agg.values()) if (a.ch === m.channel_id && a.acc === m.source && a.code === m.code) a.ad_id = id;
          created++;
        }
      }
      const imp = (await db.query(`INSERT INTO ad_imports (company_id, kind, business_id, filename, counts, user_id) VALUES ($1,'vendas',$2,$3,'{}',$4) RETURNING id`, [u.company_id, p.businessId, txt(b.filename, 200), u.id])).rows[0].id;
      // substitui o período do arquivo nas contas do arquivo (reimportar o mesmo mês não duplica)
      const accIds = [...new Set(p.sources.map((s) => s.account))];
      const del = await db.query('DELETE FROM sales_daily WHERE business_id=$1 AND account_id = ANY($2::int[]) AND day BETWEEN $3 AND $4', [p.businessId, accIds, p.from, p.to]);
      const list = [...p.agg.values()];
      const A = (f) => list.map(f);
      await db.query(`INSERT INTO sales_daily (company_id, business_id, channel_id, account_id, ad_id, ad_code, sku, title, category, day, origin, ${MCOLS.join(', ')}, import_id)
        SELECT $1, $2, x.ch, x.acc, x.ad, x.code, x.sku, x.title, x.cat, x.day, x.origin, ${MCOLS.map((m) => `x.${m}`).join(', ')}, $3
        FROM unnest($4::int[], $5::int[], $6::int[], $7::text[], $8::text[], $9::text[], $10::text[], $11::date[], $12::text[], ${MCOLS.map((_, k) => `$${13 + k}::numeric[]`).join(', ')})
          AS x(ch, acc, ad, code, sku, title, cat, day, origin, ${MCOLS.join(', ')})`,
        [u.company_id, p.businessId, imp, A((a) => a.ch), A((a) => accOf.get(`${a.ch}|${a.acc}`)), A((a) => a.ad_id || null), A((a) => a.code), A((a) => a.sku), A((a) => a.title), A((a) => a.category),
          A((a) => a.day), A((a) => a.origin), ...MCOLS.map((m) => A((a) => +Number(a[m] || 0).toFixed(3)))]);
      // quarentena: guarda o que foi barrado por mistura (reimportar o mesmo período substitui o que estava pendente)
      if (p.quarentena.length) {
        const fontes = [...new Set(p.quarentena.map((a) => `${a.ch}|${a.acc}`))];
        await db.query(`DELETE FROM sales_quarentena WHERE business_id=$1 AND origem='importacao' AND status='pendente' AND day BETWEEN $2 AND $3
          AND (channel_id::text || '|' || source_name) = ANY($4::text[])`, [p.businessId, p.from, p.to, fontes]);
        for (const a of p.quarentena) {
          const valores = Object.fromEntries(MCOLS.map((m) => [m, +Number(a[m] || 0).toFixed(3)]));
          await db.query(`INSERT INTO sales_quarentena (company_id, business_id, outro_business_id, channel_id, source_name, ad_code, sku, title, day, origin, valores, gross, motivo)
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
            [u.company_id, p.businessId, a.outro.id, a.ch, a.acc, a.code, a.sku, a.title, a.day, a.origin, JSON.stringify(valores), +(a.gross + a.cancel).toFixed(2),
              a.fonte_toda ? `A conta "${a.acc}" do relatório vende anúncios de ${a.outro.nome}` : `O anúncio ${a.code} é de ${a.outro.nome}`]);
        }
        console.warn('[mistura de clientes]', JSON.stringify({ cliente: p.businessId, ...resumoMistura(p.quarentena) }));
      }
      const linked = list.filter((a) => a.ad_id).length;
      const fat = list.reduce((s, a) => s + a.gross + a.cancel, 0);
      const mist = resumoMistura(p.quarentena);
      const counts = { periodo: `${p.from} a ${p.to}`, linhas: list.length, ...(mist ? { barradas_mistura: mist } : {}), vinculadas: linked, anuncios_criados: created, substituidas: del.rowCount, faturamento: +fat.toFixed(2) };
      await db.query('UPDATE ad_imports SET counts=$2 WHERE id=$1', [imp, JSON.stringify(counts)]);
      return counts;
    });
  }
  app.post('/api/sales/apply', T, wrap(async (req, res) => {
    const u = req.user, b = req.body || {};
    const out = await applySales(u, b);
    if (b.source === 'dashboard' && b.tenant) await q('UPDATE businesses SET dashboard_tenant=$2, dashboard_synced_at=now(), dashboard_sync=$3 WHERE id=$1 AND company_id=$4', [int(b.business_id), String(b.tenant).slice(0, 120), JSON.stringify({ ...out, mes: b.month, por: u.name || null, auto: false }), u.company_id]);
    broadcast(u.company_id, { type: 'ads' });
    res.json(out);
  }));
  syncImpl = async (onlyBusinessId = null, companyId = null, opts = {}) => {
    if (!dashboardEnabled()) return [];
    const ontem = new Date(Date.now() - 3 * 3600 * 1000 - 86400000).toISOString().slice(0, 10); // ontem em São Paulo
    let months = [ontem.slice(0, 7)];
    if (Number(ontem.slice(8, 10)) <= 3) { const d = new Date(ontem.slice(0, 8) + '01T00:00:00Z'); d.setUTCDate(0); months.unshift(d.toISOString().slice(0, 7)); }
    // aviso do Dashboard: os meses que acabaram de ser publicados lá
    const sent = (opts.months || []).filter((m) => /^\d{4}-\d{2}$/.test(m)).slice(0, 3);
    if (sent.length) months = [...new Set(sent)].sort();
    const linked = await many(`SELECT id, company_id, name, dashboard_tenant FROM businesses WHERE dashboard_tenant IS NOT NULL AND NOT archived
      AND ($1::int IS NULL OR id = $1) AND ($2::int IS NULL OR company_id = $2) AND ($3::text IS NULL OR dashboard_tenant = $3)`, [onlyBusinessId, companyId, opts.tenant || null]);
    const out = [];
    for (const biz of linked) {
      const u = { id: null, company_id: biz.company_id, role: 'admin', name: 'Sincronização automática' };
      const results = [];
      for (const month of months) {
        try { results.push({ mes: month, ...(await applySales(u, { source: 'dashboard', tenant: biz.dashboard_tenant, month, business_id: biz.id, filename: `Dashboard ${month}`, create_missing: true })) }); }
        catch (e) { results.push(NO_SALES.test(e.message) ? { mes: month, sem_vendas: true } : { mes: month, erro: e.message }); }
      }
      // guarda o resultado mais útil: um erro, senão o último mês com vendas
      const last = results.find((r) => r.erro) || [...results].reverse().find((r) => !r.sem_vendas) || results[results.length - 1];
      await q('UPDATE businesses SET dashboard_synced_at=now(), dashboard_sync=$2 WHERE id=$1', [biz.id, JSON.stringify({ ...last, auto: true })]);
      broadcast(biz.company_id, { type: 'ads' });
      out.push({ business: biz.name, results });
    }
    return out;
  };
  // clientes do Dashboard (para escolher qual corresponde ao cliente daqui)
  app.get('/api/dashboard/tenants', T, wrap(async (_req, res) => {
    res.json({ enabled: dashboardEnabled(), tenants: dashboardEnabled() ? await dashboardTenants() : [] });
  }));
  // sincroniza agora um cliente já vinculado (mesma rotina da sincronização automática)
  app.post('/api/dashboard/sync', T, wrap(async (req, res) => {
    const u = req.user;
    const r = await syncImpl(int(req.body?.business_id), u.company_id);
    if (!r.length) throw new HttpError(400, 'Este cliente não está vinculado ao Dashboard.');
    res.json(r[0]);
  }));
  // tira o vínculo de um cliente com o Dashboard (para de sincronizar sozinho)
  app.post('/api/dashboard/unlink', T, wrap(async (req, res) => {
    const u = req.user;
    await q('UPDATE businesses SET dashboard_tenant=NULL WHERE id=$1 AND company_id=$2', [int(req.body?.business_id), u.company_id]);
    broadcast(u.company_id, { type: 'ads' });
    res.json({ ok: true });
  }));

  // vendas do mês por anúncio (até a última data importada)
  app.get('/api/sales/summary', T, wrap(async (req, res) => {
    const u = req.user;
    const months = (await many(`SELECT DISTINCT to_char(day,'YYYY-MM') AS m FROM sales_daily WHERE company_id=$1 ORDER BY 1 DESC`, [u.company_id])).map((r) => r.m);
    const month = /^\d{4}-\d{2}$/.test(req.query.month || '') ? req.query.month : months[0] || null;
    const settings = normAbc((await one('SELECT abc FROM company_settings WHERE company_id=$1', [u.company_id]))?.abc);
    if (!month) return res.json({ month: null, months, ref: {}, ads: {}, unlinked: [], settings });
    const p = [u.company_id, `${month}-01`];
    const [ads, ref, unlinked] = await Promise.all([
      many(`SELECT ad_id, sum(gross+cancel)::float AS fat, sum(gross)::float AS bruto, sum(qty)::float AS qty, sum(visits)::float AS visits, sum(clicks)::float AS clicks,
          sum(ads_cost)::float AS ads_cost, sum(ads_rev)::float AS ads_rev,
          sum(gross+cancel+tax+commission+freight+ads_cost+rebate+affiliate_fee+cogs)::float AS margem
        FROM sales_daily WHERE company_id=$1 AND ad_id IS NOT NULL AND day >= $2::date AND day < ($2::date + interval '1 month') GROUP BY ad_id`, p),
      many(`SELECT business_id, max(day) AS ref, sum(gross+cancel)::float AS fat FROM sales_daily WHERE company_id=$1 AND day >= $2::date AND day < ($2::date + interval '1 month') GROUP BY business_id`, p),
      many(`SELECT business_id, count(DISTINCT ad_code)::int AS n, sum(gross+cancel)::float AS fat FROM sales_daily WHERE company_id=$1 AND ad_id IS NULL AND (gross<>0 OR qty<>0)
        AND day >= $2::date AND day < ($2::date + interval '1 month') GROUP BY business_id`, p),
    ]);
    // acesso restrito: só vendas dos clientes liberados
    let adsL = ads, refL = ref;
    if (u.scope) {
      const okAds = new Set((await many('SELECT id FROM ads WHERE company_id=$1 AND business_id = ANY($2::int[])', [u.company_id, u.scope])).map((r) => r.id));
      adsL = ads.filter((r) => okAds.has(r.ad_id)); refL = ref.filter((r) => u.scope.includes(r.business_id));
    }
    res.json({ month, months, settings, ref: Object.fromEntries(refL.map((r) => [r.business_id, { ref: r.ref, fat: r.fat }])),
      ads: Object.fromEntries(adsL.map((r) => [r.ad_id, r])), unlinked });
  }));
  app.put('/api/company-settings', T, wrap(async (req, res) => {
    const u = req.user;
    if (!isAdmin(u)) throw new HttpError(403, 'Só administradores');
    const v = ['ap', 'a', 'bp', 'b', 'cp'].map((k) => Number(req.body?.abc?.[k]));
    const [ap, a, bp, b, cp] = v;
    if (!(ap > 0 && a > ap && bp > a && b > bp && cp > b && cp < 100)) throw new HttpError(400, 'Use percentuais em ordem: A+ < A- < B+ < B- < C+ < 100 (ex.: 50, 80, 90, 95, 98)');
    await q(`INSERT INTO company_settings (company_id, abc) VALUES ($1,$2) ON CONFLICT (company_id) DO UPDATE SET abc=EXCLUDED.abc`, [u.company_id, JSON.stringify({ ap, a, bp, b, cp })]);
    broadcast(u.company_id, { type: 'ads' });
    res.json({ ok: true });
  }));



  // cópia completa dos dados (para guardar fora do sistema)
  app.get('/api/admin/backup', wrap(async (req, res) => {
    const u = req.user;
    if (!isAdmin(u)) throw new HttpError(403, 'Apenas administradores');
    const tables = (await many(`SELECT tablename FROM pg_tables WHERE schemaname='public' AND tablename NOT LIKE 'backup\\_%' ORDER BY 1`)).map((r) => r.tablename);
    const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="backup-gestao-${stamp}.json"`);
    res.write(`{"gerado_em":${JSON.stringify(new Date().toISOString())},"tabelas":{`);
    let first = true;
    for (const t of tables) {
      const hasCompany = (await one(`SELECT 1 AS x FROM information_schema.columns WHERE table_schema='public' AND table_name=$1 AND column_name='company_id'`, [t]));
      const rows = t === 'companies' ? await many('SELECT * FROM companies WHERE id=$1', [u.company_id])
        : hasCompany ? await many(`SELECT * FROM "${t}" WHERE company_id=$1`, [u.company_id]) : await many(`SELECT * FROM "${t}"`);
      if (t === 'users') rows.forEach((r) => { delete r.password_hash; });
      res.write(`${first ? '' : ','}${JSON.stringify(t)}:${JSON.stringify(rows)}`);
      first = false;
    }
    res.end('}}');
  }));
}
