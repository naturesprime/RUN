// Área do Atleta — autenticação e isolamento de dados no servidor.
// Conta do atleta fica no mesmo JSON do Blob (db.atletas), separada do ADM.
// Senha: scrypt (crypto nativo) com salt; nunca em texto puro.
// Sessão: token opaco aleatório; no servidor guarda só o hash (db.sessoesAtleta),
// cookie HttpOnly + Secure + SameSite=Lax. Identidade SEMPRE da sessão —
// nenhum endpoint aceita user_id/athleteId vindo do navegador.
const crypto = require('crypto');
const { ler, salvar } = require('./_store');
const kv = require('./_kv');

const COOKIE = 'npr_atleta';
const SESSAO_MS = 7 * 24 * 3600 * 1000;
const MAX_TENTATIVAS = 5;
const BLOQUEIO_MS = 15 * 60 * 1000;

const digitos = v => String(v || '').replace(/\D/g, '');
const emailNorm = v => String(v || '').trim().toLowerCase();
const texto = (v, max) => String(v || '').trim().slice(0, max || 200);

function cpfValido(v) {
  const d = digitos(v);
  if (d.length !== 11 || /^(\d)\1{10}$/.test(d)) return false;
  for (const t of [9, 10]) {
    let s = 0;
    for (let i = 0; i < t; i++) s += +d[i] * (t + 1 - i);
    if (((s * 10) % 11) % 10 !== +d[t]) return false;
  }
  return true;
}

const corpo = req => new Promise(r => {
  let b = '';
  req.on('data', c => { b += c; if (b.length > 600000) req.destroy(); });
  req.on('end', () => { try { r(JSON.parse(b)); } catch (e) { r({}); } });
  req.on('error', () => r({}));
});

// Recusa qualquer tentativa de indicar outro atleta pelo corpo/query.
function temIdInjetado(req, d) {
  const chaves = ['user_id', 'userId', 'athleteId', 'atletaId', 'atleta_id', 'idAtleta'];
  if (d && chaves.some(k => d[k] !== undefined)) return true;
  try {
    const q = new URL(req.url, 'https://x').searchParams;
    if (chaves.some(k => q.has(k))) return true;
  } catch (e) { /* url inválida */ }
  return false;
}

function hashSenha(senha) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(senha), salt, 64, { N: 16384, r: 8, p: 1 });
  return 'scrypt$16384$8$1$' + salt.toString('base64') + '$' + hash.toString('base64');
}
function conferirSenha(senha, armazenado) {
  try {
    const p = String(armazenado || '').split('$');
    if (p.length !== 6 || p[0] !== 'scrypt') return false;
    const esperado = Buffer.from(p[5], 'base64');
    const calculado = crypto.scryptSync(String(senha), Buffer.from(p[4], 'base64'),
      esperado.length, { N: +p[1], r: +p[2], p: +p[3] });
    return calculado.length === esperado.length && crypto.timingSafeEqual(calculado, esperado);
  } catch (e) { return false; }
}

const hashToken = t => crypto.createHash('sha256').update(String(t)).digest('hex');
function cookieSessao(token) {
  return COOKIE + '=' + token + '; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=' + (SESSAO_MS / 1000);
}
function cookieLimpo() {
  return COOKIE + '=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0';
}
function tokenDoCookie(req) {
  const c = req.headers.cookie || '';
  for (const parte of c.split(';')) {
    const [k, ...v] = parte.trim().split('=');
    if (k === COOKIE) return v.join('=');
  }
  return '';
}

function garantirColecoes(db) {
  db.inscricoes = db.inscricoes || [];
  db.pagamentos = db.pagamentos || [];
  db.eventos = db.eventos || [];
  return db;
}

// Sessões e contas em arquivos individuais (api/_kv.js).
const chaveAtleta = id => 'atleta/' + id;
const chaveEmail = email => 'atleta-email/' + hashToken(email).slice(0, 40);
const chaveCpf = cpf => 'atleta-cpf/' + hashToken(cpf).slice(0, 40);
const chaveCartao = token => 'atleta-cartao/' + hashToken(token).slice(0, 40);
const chaveSessao = token => 'sessao/' + hashToken(token);

async function salvarAtleta(atleta) { await kv.putJson(chaveAtleta(atleta.id), atleta); }
async function atletaPorId(id) { return id ? kv.getJson(chaveAtleta(id)) : null; }
async function atletaPorEmail(email) {
  const ref = await kv.getJson(chaveEmail(email));
  return ref ? atletaPorId(ref.id) : null;
}
async function atletaPorCpf(cpf) {
  const ref = await kv.getJson(chaveCpf(cpf));
  return ref ? atletaPorId(ref.id) : null;
}
async function indexarAtleta(atleta) {
  await kv.putJson(chaveEmail(atleta.email), { id: atleta.id });
  await kv.putJson(chaveCpf(atleta.cpf), { id: atleta.id });
  if (atleta.cardToken) await kv.putJson(chaveCartao(atleta.cardToken), { id: atleta.id });
}

// Cria sessão no servidor e devolve o token (só vai no cookie HttpOnly).
async function criarSessao(atletaId) {
  const token = crypto.randomBytes(32).toString('base64url');
  const agora = Date.now();
  await kv.putJson(chaveSessao(token), { atletaId, criadoEm: agora, expiraEm: agora + SESSAO_MS });
  return token;
}
async function revogarSessao(token) { if (token) await kv.delChave(chaveSessao(token)); }
async function revogarSessoesDoAtleta(atletaId, excetoToken) {
  const sessoes = await kv.listar('sessao/');
  for (const s of sessoes)
    if (s.valor.atletaId === atletaId && s.chave !== chaveSessao(excetoToken || ''))
      await kv.delChave(s.chave);
}

// Resolve o atleta autenticado exclusivamente pela sessão. null se inválida.
async function atletaDaSessao(req) {
  const token = tokenDoCookie(req);
  if (!token) return null;
  const sessao = await kv.getJson(chaveSessao(token));
  if (!sessao || sessao.expiraEm <= Date.now()) return null;
  const atleta = await atletaPorId(sessao.atletaId);
  return atleta && atleta.ativo !== false ? atleta : null;
}

function perfilPublico(a) {
  return {
    id: a.id, numero: a.numero, nome: a.nome, cpf: a.cpf, rg: a.rg || '',
    nascimento: a.nascimento || '', sexo: a.sexo || '', apelido: a.apelido || '',
    equipe: a.equipe || '', cidade: a.cidade || '', estado: a.estado || '',
    telefone: a.telefone || '', email: a.email, camiseta: a.camiseta || '',
    foto: a.foto || null, criadoEm: a.criadoEm, emailVerificado: a.emailVerificado !== false
  };
}

// Inscrições do atleta: vínculo direto (atletaId) ou mesmo CPF **e** e-mail
// da conta (inscrição feita no checkout antes do cadastro). Nunca só um dos dois.
function inscricoesDoAtleta(db, atleta) {
  // Fase 0: com provedor de e-mail ativo, inscrição avulsa (checkout) só
  // vincula por CPF+e-mail depois da verificação de posse do e-mail —
  // ninguém assume inscrições de terceiro só sabendo CPF+e-mail dele.
  // Contas antigas (sem o campo) e ambiente sem e-mail seguem como antes.
  const exigeVerificacao = require('./_email').configurado() && atleta.emailVerificado === false;
  return (db.inscricoes || []).filter(i =>
    i.atletaId === atleta.id ||
    (!exigeVerificacao && digitos(i.cpf) === atleta.cpf && emailNorm(i.email) === atleta.email));
}

function eventoResumo(db, eventoId) {
  const e = (db.eventos || []).find(x => x.id === eventoId);
  if (!e) return { nome: 'Evento removido', data: '', horario: '', local: '', cidade: '', kits: '' };
  return { nome: e.nome, data: e.data || '', horario: e.horario || '', local: e.local || '',
    cidade: e.cidade || '', kits: e.kits || '', status: e.status || '' };
}

function inscricaoResumo(db, i) {
  const ev = eventoResumo(db, i.eventoId);
  return {
    id: i.id, numero: i.numero, eventoId: i.eventoId, evento: ev.nome,
    dataEvento: ev.data, horario: ev.horario, local: ev.local, cidade: ev.cidade,
    distancia: i.distancia || '', categoria: i.categoria || '', camiseta: i.camiseta || '',
    valor: i.valor, status: i.status, pagamento: i.pagamento,
    formaPagamento: i.formaPagamento || '', kitRetirada: ev.kits || '',
    criadoEm: i.criadoEm || null,
    checkinCodigo: i.pagamento === 'Confirmado' && i.status !== 'Cancelada' ? (i.checkinCodigo || null) : null,
    kitRetiradoEm: i.kitRetiradoEm || null, presencaEm: i.presencaEm || null,
    canceladoEm: i.canceladoEm || null, motivoCancelamento: i.motivoCancelamento || ''
  };
}

// Wrapper: exige sessão de atleta válida antes de executar o handler.
function comAtleta(handler) {
  return async (req, res) => {
    try {
      const db = garantirColecoes(await ler());
      const atleta = await atletaDaSessao(req);
      if (!atleta) return res.status(401).json({ erro: 'Sessão inválida ou expirada. Faça login novamente.' });
      return await handler(req, res, db, atleta);
    } catch (e) { return res.status(500).json({ erro: String(e && e.message || e) }); }
  };
}

module.exports = {
  COOKIE, MAX_TENTATIVAS, BLOQUEIO_MS,
  digitos, emailNorm, texto, cpfValido, corpo, temIdInjetado,
  hashSenha, conferirSenha, hashToken, cookieSessao, cookieLimpo, tokenDoCookie,
  garantirColecoes, criarSessao, revogarSessao, revogarSessoesDoAtleta, atletaDaSessao,
  salvarAtleta, atletaPorId, atletaPorEmail, atletaPorCpf, indexarAtleta, chaveCartao, kv, perfilPublico,
  inscricoesDoAtleta, inscricaoResumo, comAtleta, ler, salvar
};
