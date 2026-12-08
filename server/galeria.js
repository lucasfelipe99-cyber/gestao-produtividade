// Galeria completa de fotos de um anúncio.
// A API das plataformas TROCA a galeria inteira pela lista enviada — por isso o envio sempre manda a galeria final completa:
//  - o agente de fotos lê a galeria atual e decide cada foto: manter (já estava), trocar, criar ou tirar;
//  - as que ficam ("já estava na plataforma") são baixadas e passam pela aprovação foto a foto, como as novas;
//  - toda foto aprovada vai para o Drive (pasta do SKU / Fotos), na ordem da galeria;
//  - antes de subir, as fotos que saem do anúncio são guardadas em Fotos/antes do envio (para "Restaurar galeria anterior").
import { pool } from './db.js';

const Q = async (sql, p) => (await pool.query(sql, p)).rows;
const one = async (sql, p) => (await pool.query(sql, p)).rows[0] || null;
class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }

export const MIN_FOTOS = 6;   // abaixo disso o envio pede confirmação
export const MAX_FOTOS = 12;

// mesma foto em links diferentes (http/https, tamanhos -O/-F, 2X, .jpg/.webp): compara pelo "nome" da imagem
export function chaveFoto(url) {
  const s = String(url || '').split('?')[0].split('#')[0];
  const nome = s.slice(s.lastIndexOf('/') + 1).toLowerCase().replace(/\.(jpe?g|png|webp|gif)$/, '').replace(/-[a-z]$/, '').replace(/^d_nq_np_2x_/, 'd_nq_np_').replace(/^d_q_np_2x_/, 'd_q_np_');
  return nome || s.toLowerCase();
}
export const urlsDaGaleria = (fotos) => (Array.isArray(fotos) ? fotos : []).map((f) => (typeof f === 'string' ? f : f?.url || f?.secure_url || '')).filter(Boolean);

export async function baixarImagem(url, rotulo = 'a foto') {
  if (!/^https?:\/\//.test(String(url || ''))) throw new HttpError(400, `Link inválido para ${rotulo}`);
  const local = /^http:\/\/(127\.0\.0\.1|localhost)[:/]/.test(String(url));
  const r = await fetch(local ? String(url) : String(url).replace(/^http:\/\//, 'https://'), { signal: AbortSignal.timeout(60000) }).catch(() => null);
  if (!r?.ok) throw new HttpError(400, `Não consegui baixar ${rotulo} (${String(url).slice(0, 90)})`);
  const mime = (r.headers.get('content-type') || 'image/jpeg').split(';')[0];
  if (!mime.startsWith('image/')) throw new HttpError(400, `O link de ${rotulo} não é uma imagem`);
  const buf = Buffer.from(await r.arrayBuffer());
  if (!buf.length || buf.length > 10 * 1024 * 1024) throw new HttpError(400, `${rotulo} vazia ou acima de 10 MB`);
  return { buf, mime };
}

// a galeria atual do anúncio (o que está no ar), pela leitura mais recente
export async function galeriaAtual(adId) {
  if (!adId) return [];
  const ad = await one('SELECT * FROM ads WHERE id=$1', [adId]);
  if (!ad) return [];
  try {
    const { detalheAnuncio } = await import('./relatorios.js');
    const d = await detalheAnuncio(ad);
    if (d?.ok && Array.isArray(d.fotos)) return urlsDaGaleria(d.fotos);
  } catch { /* usa a última leitura guardada */ }
  return galeriaGuardada(ad);
}
// a última leitura guardada da galeria (sem chamar a plataforma)
export async function galeriaGuardada(ad) {
  if (!ad?.account_id || !ad?.ad_code) return [];
  const l = await one('SELECT photo_urls FROM platform_listings WHERE account_id=$1 AND item_id=$2', [ad.account_id, String(ad.ad_code)]);
  const v = l?.photo_urls;
  return urlsDaGaleria(typeof v === 'string' ? JSON.parse(v || '[]') : v);
}

// valida e aplica o plano da galeria entregue pelo agente:
//   galeria: [{ posicao, funcao, acao: manter|trocar|criar, url_plataforma (manter), slot (trocar/criar), substitui?, motivo? }]
//   remover: [{ url_plataforma, motivo }]
// devolve o plano normalizado; insere as fotos "manter" (baixadas da plataforma) para aprovação
export async function aplicarPlano(it, b, slotsEntregues) {
  const gal = Array.isArray(b.galeria) ? b.galeria : null;
  if (!gal) return null;
  if (!gal.length) throw new HttpError(400, 'A "galeria" veio vazia');
  if (gal.length > MAX_FOTOS) throw new HttpError(400, `A galeria passa de ${MAX_FOTOS} fotos`);
  const plano = gal.map((g, i) => ({
    posicao: parseInt(g.posicao, 10) || i + 1, funcao: String(g.funcao || g.slot || '').trim().toLowerCase().slice(0, 40) || `foto ${i + 1}`,
    acao: ['manter', 'trocar', 'criar'].includes(g.acao) ? g.acao : null, url: g.url_plataforma || g.url || null,
    slot: g.slot ? (String(g.slot).trim().toLowerCase() === 'capa' ? '1' : String(g.slot).trim().toLowerCase()) : null,
    substitui: g.substitui || null, motivo: g.motivo ? String(g.motivo).slice(0, 300) : null,
  })).sort((a, c) => a.posicao - c.posicao);
  const pos = plano.map((p) => p.posicao);
  if (new Set(pos).size !== pos.length) throw new HttpError(400, 'Duas fotos com a mesma "posicao" na galeria');
  plano.forEach((p, i) => { p.posicao = i + 1; }); // ordem contínua 1..N
  for (const p of plano) {
    if (!p.acao) throw new HttpError(400, `Na posição ${p.posicao}, diga a "acao": manter, trocar ou criar`);
    if (p.acao === 'manter' && !p.url) throw new HttpError(400, `Na posição ${p.posicao} (manter), mande o "url_plataforma" da foto que já está no anúncio`);
    if (p.acao !== 'manter' && !p.slot) throw new HttpError(400, `Na posição ${p.posicao} (${p.acao}), diga o "slot" da imagem que você está mandando em "imagens"`);
  }
  const slotsPlano = plano.filter((p) => p.acao !== 'manter').map((p) => p.slot);
  const capaAprovada = !!(await one(`SELECT 1 AS x FROM gc_files WHERE item_id=$1 AND slot='1' AND status='aprovada'`, [it.id]));
  if (capaAprovada && !slotsPlano.includes('1')) throw new HttpError(400, 'A capa que o gestor aprovou precisa estar na "galeria" (slot "capa", normalmente na posição 1)');
  const semImagem = slotsPlano.filter((s) => !slotsEntregues.includes(s) && !(s === '1' && capaAprovada));
  if (semImagem.length) throw new HttpError(400, `Faltou mandar em "imagens" a foto do slot: ${semImagem.join(', ')}`);
  const foraDoPlano = slotsEntregues.filter((s) => !slotsPlano.includes(s));
  if (foraDoPlano.length) throw new HttpError(400, `Estas imagens não estão na "galeria": ${foraDoPlano.join(', ')} — diga a posição de cada uma`);
  const remover = (Array.isArray(b.remover) ? b.remover : []).map((r) => ({ url: r.url_plataforma || r.url, motivo: String(r.motivo || '').slice(0, 300) })).filter((r) => r.url);
  // toda foto que está no ar precisa ter destino: fica (manter), é trocada (substitui) ou sai (remover)
  const atual = await galeriaAtual(it.ad_id);
  if (atual.length) {
    const decididas = new Set([...plano.filter((p) => p.acao === 'manter').map((p) => chaveFoto(p.url)), ...plano.filter((p) => p.substitui).map((p) => chaveFoto(p.substitui)), ...remover.map((r) => chaveFoto(r.url))]);
    const sem = atual.filter((u) => !decididas.has(chaveFoto(u)));
    if (sem.length) throw new HttpError(400, `Faltou decidir ${sem.length} foto(s) que está(ão) no anúncio — para cada uma: "manter" na galeria, "substitui" numa troca, ou em "remover": ${sem.slice(0, 5).join(' , ')}`);
  }
  // as que ficam: baixa da plataforma e põe para aprovação ("já estava na plataforma")
  for (const p of plano.filter((x) => x.acao === 'manter')) {
    const { buf, mime } = await baixarImagem(p.url, `a foto da posição ${p.posicao}`);
    await pool.query(`INSERT INTO gc_files (company_id, item_id, slot, mime, data, origem, url_origem, posicao, funcao, acao) VALUES ($1,$2,$3,$4,$5,'plataforma',$6,$7,$8,'manter')`,
      [it.company_id, it.id, `plat_${p.posicao}`, mime, buf, p.url, p.posicao, p.funcao]);
  }
  // a capa já aprovada (etapa anterior) ganha a posição dela no plano
  const capa = plano.find((p) => p.slot === '1');
  if (capa) await pool.query(`UPDATE gc_files SET posicao=$2, funcao=$3, acao=$4 WHERE item_id=$1 AND slot='1' AND status IN ('aprovada','gerada')`, [it.id, capa.posicao, capa.funcao, capa.acao]);
  return { plano, remover, atual, em: new Date().toISOString() };
}

// posição e função da imagem nova (do plano desta entrega; numa rodada de refazer, herda da foto anterior do mesmo slot)
export async function marcaDaImagem(it, plano, slot) {
  const p = plano?.plano?.find((x) => x.slot === slot);
  if (p) return { posicao: p.posicao, funcao: p.funcao, acao: p.acao };
  const ant = await one(`SELECT posicao, funcao, acao FROM gc_files WHERE item_id=$1 AND slot=$2 AND posicao IS NOT NULL ORDER BY id DESC LIMIT 1`, [it.id, slot]);
  return ant ? { posicao: ant.posicao, funcao: ant.funcao, acao: ant.acao === 'manter' ? 'trocar' : ant.acao } : { posicao: null, funcao: null, acao: null };
}

// a lista de fotos que vai para o envio, na ordem da galeria aprovada.
// Sem plano (entrega antiga): junta as novas às que já estão no ar — nunca diminui a galeria.
export async function fotosParaEnvio(it) {
  const aprov = await Q(`SELECT id, slot, posicao, url_origem FROM gc_files WHERE item_id=$1 AND status='aprovada' AND origem IN ('agente','plataforma')
    ORDER BY posicao NULLS LAST, (slot='1') DESC, id`, [it.id]);
  if (it.data?.galeria?.plano) return { fotos: aprov.map((f) => f.id), juntou: false };
  const atual = await galeriaAtual(it.ad_id);
  const capa = aprov.find((f) => f.slot === '1');
  const resto = aprov.filter((f) => f.slot !== '1').map((f) => f.id);
  const fotos = [...(capa ? [capa.id] : []), ...atual.filter((u, i) => !(capa && i === 0)), ...resto].slice(0, MAX_FOTOS);
  return { fotos, juntou: true };
}

// antes de subir as fotos: guarda as que saem do anúncio (cópia no Drive, Fotos/antes do envio) e a galeria antiga, para restaurar
export async function guardarAntesDoEnvio(envioItem, fotosNovas) {
  const atual = await galeriaAtual(envioItem.ad_id);
  if (!atual.length) return null;
  const ids = fotosNovas.filter((f) => typeof f === 'number');
  const ficam = ids.length ? await Q(`SELECT id, url_origem FROM gc_files WHERE id = ANY($1::int[]) AND url_origem IS NOT NULL`, [ids]) : [];
  const urlsNovas = fotosNovas.filter((f) => typeof f === 'string');
  const chavesFicam = new Set([...ficam.map((f) => chaveFoto(f.url_origem)), ...urlsNovas.map(chaveFoto)]);
  const anterior = [];
  for (const [i, u] of atual.entries()) {
    const fica = ficam.find((f) => chaveFoto(f.url_origem) === chaveFoto(u));
    if (fica) { anterior.push({ posicao: i + 1, url: u, foto: fica.id, ficou: true }); continue; }
    if (urlsNovas.some((x) => chaveFoto(x) === chaveFoto(u))) { anterior.push({ posicao: i + 1, url: u, foto: null, ficou: true }); continue; }
    let id = null;
    try {
      const { buf, mime } = await baixarImagem(u, `a foto ${i + 1} do anúncio`);
      id = (await one(`INSERT INTO gc_files (company_id, item_id, slot, mime, data, status, origem, url_origem, posicao, funcao)
        VALUES ($1,$2,$3,$4,$5,'antes_envio','antes_envio',$6,$7,'antes do envio') RETURNING id`, [envioItem.company_id, envioItem.id, `antes_${i + 1}`, mime, buf, u, i + 1])).id;
    } catch (e) { console.warn('[galeria] não guardei a foto que sai', u, e.message); }
    anterior.push({ posicao: i + 1, url: u, foto: id, ficou: false });
  }
  if (chavesFicam.size || anterior.length) {
    const { enfileirarFotos } = await import('./drive.js');
    enfileirarFotos(envioItem.id);
  }
  return { em: new Date().toISOString(), fotos: anterior };
}
