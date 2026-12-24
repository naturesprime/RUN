// Integração Strava (OAuth oficial) — tokens só no servidor, isolados por
// atleta no KV privado (strava/<atletaId>). Escopo mínimo: activity:read
// (atividades visíveis para todos/seguidores; atividade "Só você" do Strava
// NÃO é importada). Nada aqui expõe token ao navegador.
const crypto = require('crypto');
const A = require('./_atleta');

const ESCOPO = 'activity:read';
const DIAS_IMPORTACAO = 90;
const MAX_PAGINAS = 3; // 3 x 100 atividades recentes, respeitando rate limit

const configurado = () => !!(process.env.STRAVA_CLIENT_ID && process.env.STRAVA_CLIENT_SECRET);
const chaveStrava = id => 'strava/' + id;
const chaveEstado = estado => 'strava-estado/' + A.hashToken(estado).slice(0, 40);

function redirectUri() {
  return process.env.STRAVA_REDIRECT_URI ||
    'https://natures-prime-run.vercel.app/api/atleta/strava-callback';
}
function urlAutorizacao(estado) {
  const q = new URLSearchParams({
    client_id: process.env.STRAVA_CLIENT_ID,
    redirect_uri: redirectUri(),
    response_type: 'code',
    approval_prompt: 'auto',
    scope: ESCOPO,
    state: estado
  });
  return 'https://www.strava.com/oauth/authorize?' + q.toString();
}
async function criarEstado(atletaId) {
  const estado = crypto.randomBytes(24).toString('base64url');
  await A.kv.putJson(chaveEstado(estado), { atletaId, expiraEm: Date.now() + 10 * 60 * 1000 });
  return estado;
}
async function consumirEstado(estado) {
  if (!estado) return null;
  const reg = await A.kv.getJson(chaveEstado(estado));
  await A.kv.delChave(chaveEstado(estado)); // uso único, mesmo se expirado
  if (!reg || reg.expiraEm <= Date.now()) return null;
  return reg.atletaId;
}
async function docStrava(atletaId) { return A.kv.getJson(chaveStrava(atletaId)); }
async function salvarDocStrava(atletaId, doc) { await A.kv.putJson(chaveStrava(atletaId), doc); }
async function apagarDocStrava(atletaId) { await A.kv.delChave(chaveStrava(atletaId)); }

// Status seguro para o navegador: nunca inclui tokens.
function statusPublico(doc) {
  if (!configurado()) return { configurado: false, conectado: false };
  if (!doc || !doc.refreshToken) return { configurado: true, conectado: false };
  return { configurado: true, conectado: true,
    nomeStrava: doc.nomeStrava || '', conectadoEm: doc.conectadoEm || null,
    ultimaImportacaoEm: doc.ultimaImportacaoEm || null,
    totalImportados: Array.isArray(doc.importadosIds) ? doc.importadosIds.length : 0 };
}

async function postToken(params, fetchFn) {
  const f = fetchFn || fetch;
  const r = await f('https://www.strava.com/oauth/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: process.env.STRAVA_CLIENT_ID,
      client_secret: process.env.STRAVA_CLIENT_SECRET,
      ...params
    }).toString()
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) {
    const e = new Error('O Strava recusou a autorização. Tente conectar novamente.');
    e.status = r.status; throw e;
  }
  return j;
}
function docDeToken(j, anterior) {
  const atleta = j.athlete || {};
  return {
    accessToken: j.access_token,
    refreshToken: j.refresh_token || (anterior && anterior.refreshToken) || '',
    expiraEm: (j.expires_at ? j.expires_at * 1000 : Date.now() + 6 * 3600 * 1000),
    escopo: j.scope || ESCOPO,
    stravaAthleteId: atleta.id ? String(atleta.id) : (anterior && anterior.stravaAthleteId) || '',
    nomeStrava: [atleta.firstname, atleta.lastname].filter(Boolean).join(' ') ||
      (anterior && anterior.nomeStrava) || '',
    conectadoEm: (anterior && anterior.conectadoEm) || new Date().toISOString(),
    ultimaImportacaoEm: (anterior && anterior.ultimaImportacaoEm) || null,
    importadosIds: (anterior && anterior.importadosIds) || []
  };
}
async function trocarCodigo(codigo, fetchFn) {
  return postToken({ code: codigo, grant_type: 'authorization_code' }, fetchFn);
}
// Access token válido; renova (refresh pode rotacionar) e persiste se preciso.
async function accessTokenValido(atletaId, doc, fetchFn) {
  if (doc.accessToken && doc.expiraEm > Date.now() + 60 * 1000) return doc;
  const j = await postToken({ grant_type: 'refresh_token', refresh_token: doc.refreshToken }, fetchFn);
  const novo = docDeToken(j, doc);
  await salvarDocStrava(atletaId, novo);
  return novo;
}
async function desautorizar(doc, fetchFn) {
  if (!doc || !doc.accessToken) return;
  const f = fetchFn || fetch;
  try {
    await f('https://www.strava.com/oauth/deauthorize', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ access_token: doc.accessToken }).toString()
    });
  } catch (e) { /* desconectar localmente mesmo se o Strava falhar */ }
}

const TIPOS_CORRIDA = ['Run', 'TrailRun', 'VirtualRun'];
function mapearAtividade(at, hojeStr) {
  if (!at || !at.id) return null;
  const tipoStrava = at.sport_type || at.type;
  if (!TIPOS_CORRIDA.includes(tipoStrava)) return null;
  // Privacidade: com activity:read o Strava nem devolve "Só você"; se um dia
  // devolver, não importamos atividade privada.
  if (at.visibility && at.visibility !== 'everyone' && at.visibility !== 'followers_only') return null;
  const distanciaKm = Math.round((+at.distance || 0) / 10) / 100;
  const tempoSeg = Math.round(+at.moving_time || +at.elapsed_time || 0);
  const data = String(at.start_date_local || at.start_date || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(data) || data > hojeStr) return null;
  if (!(distanciaKm >= 0.1 && distanciaKm <= 200)) return null;
  if (!(tempoSeg >= 60 && tempoSeg <= 24 * 3600)) return null;
  const pace = tempoSeg / distanciaKm;
  if (pace < 90 || pace > 25 * 60) return null;
  const tipo = at.workout_type === 1 ? 'prova'
    : at.workout_type === 2 ? 'longao'
    : at.workout_type === 3 ? 'intervalado' : 'leve';
  return {
    id: crypto.randomUUID(), data, distanciaKm, tempoSeg, tipo,
    sensacao: 'moderado', tenisId: null,
    observacao: 'Importado do Strava', origem: 'strava',
    stravaId: String(at.id), criadoEm: new Date().toISOString()
  };
}
async function buscarAtividades(doc, fetchFn) {
  const f = fetchFn || fetch;
  const depois = Math.floor((Date.now() - DIAS_IMPORTACAO * 24 * 3600 * 1000) / 1000);
  const todas = [];
  for (let pagina = 1; pagina <= MAX_PAGINAS; pagina++) {
    const url = 'https://www.strava.com/api/v3/athlete/activities?after=' + depois +
      '&per_page=100&page=' + pagina;
    const r = await f(url, { headers: { Authorization: 'Bearer ' + doc.accessToken } });
    if (r.status === 429) {
      const e = new Error('Limite de consultas do Strava atingido. Aguarde alguns minutos e tente de novo.');
      e.status = 429; throw e;
    }
    if (!r.ok) {
      const e = new Error('Não foi possível ler suas atividades no Strava agora. Tente novamente.');
      e.status = r.status; throw e;
    }
    const lista = await r.json().catch(() => []);
    if (!Array.isArray(lista) || !lista.length) break;
    todas.push(...lista);
    if (lista.length < 100) break;
  }
  return todas;
}

module.exports = {
  ESCOPO, configurado, redirectUri, urlAutorizacao, criarEstado, consumirEstado,
  docStrava, salvarDocStrava, apagarDocStrava, statusPublico, docDeToken,
  trocarCodigo, accessTokenValido, desautorizar, mapearAtividade, buscarAtividades
};
