// Área do Patrocinador — acesso próprio e isolado (separado do ADM e do
// atleta). Contas em arquivos KV individuais (api/_kv.js), senha scrypt
// (mesmo padrão do atleta, api/_atleta.js), sessão com token opaco e cookie
// próprio HttpOnly. Identidade SEMPRE da sessão: nenhum endpoint aceita id
// de outro patrocinador vindo do navegador para leitura dos dados dele.
// Sem função serverless nova: as rotas vivem em api/patrocinio.js (?acao=).
const crypto = require('crypto');
const kv = require('./_kv');
const { hashSenha, conferirSenha, hashToken, emailNorm, texto } = require('./_atleta');

const COOKIE = 'npr_patrocinador';
const SESSAO_MS = 7 * 24 * 3600 * 1000;
const MAX_TENTATIVAS = 5;
const BLOQUEIO_MS = 15 * 60 * 1000;
const ID_OK = /^[a-z0-9][a-z0-9-]{2,63}$/;

const chavePat = id => 'patrocinador/' + id;
const chaveEmail = email => 'patrocinador-email/' + hashToken(emailNorm(email)).slice(0, 40);
const chaveSessao = token => 'patrocinador-sessao/' + hashToken(token);
const chaveCliques = id => 'patrocinador-cliques/' + id;
const chaveTentativas = email => 'patrocinador-tentativas/' + hashToken(emailNorm(email)).slice(0, 40);

const novoId = prefixo => prefixo + Date.now().toString(36) + '-' + crypto.randomBytes(6).toString('hex');
// Senha temporária gerada no servidor e mostrada UMA vez no painel ADM
// (nunca passa pelo chat). O patrocinador troca no primeiro acesso.
function senhaTemporaria() {
  const alfabeto = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
  let s = '';
  for (const b of crypto.randomBytes(14)) s += alfabeto[b % alfabeto.length];
  return s;
}

async function porId(id) { return id && ID_OK.test(String(id)) ? kv.getJson(chavePat(id)) : null; }
async function porEmail(email) {
  const ref = await kv.getJson(chaveEmail(email));
  return ref ? porId(ref.id) : null;
}
async function salvar(p) {
  p.atualizadoEm = new Date().toISOString();
  await kv.putJson(chavePat(p.id), p);
  await kv.putJson(chaveEmail(p.email), { id: p.id });
}
async function listarTodos() {
  return (await kv.listar('patrocinador/')).map(r => r.valor)
    .filter(p => p && p.id)
    .sort((a, b) => String(a.empresa || a.nome).localeCompare(String(b.empresa || b.nome), 'pt-BR'));
}
async function remover(p) {
  await revogarSessoes(p.id);
  await kv.delChave(chaveEmail(p.email));
  await kv.delChave(chaveCliques(p.id));
  await kv.delChave(chavePat(p.id));
}

function cookieSessao(token) {
  return COOKIE + '=' + token + '; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=' + (SESSAO_MS / 1000);
}
function cookieLimpo() { return COOKIE + '=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0'; }
function tokenDoCookie(req) {
  const c = req.headers.cookie || '';
  for (const parte of c.split(';')) {
    const [k, ...v] = parte.trim().split('=');
    if (k === COOKIE) return v.join('=');
  }
  return '';
}
async function criarSessao(patrocinadorId) {
  const token = crypto.randomBytes(32).toString('base64url');
  const agora = Date.now();
  await kv.putJson(chaveSessao(token), { patrocinadorId, criadoEm: agora, expiraEm: agora + SESSAO_MS });
  return token;
}
async function revogarSessao(req) {
  const t = tokenDoCookie(req);
  if (t) await kv.delChave(chaveSessao(t));
}
async function revogarSessoes(patrocinadorId, excetoToken) {
  const sessoes = await kv.listar('patrocinador-sessao/');
  for (const s of sessoes)
    if (s.valor && s.valor.patrocinadorId === patrocinadorId && s.chave !== chaveSessao(excetoToken || ''))
      await kv.delChave(s.chave);
}
async function daSessao(req) {
  const token = tokenDoCookie(req);
  if (!token || token.length < 20) return null;
  const sessao = await kv.getJson(chaveSessao(token));
  if (!sessao || sessao.expiraEm <= Date.now()) return null;
  const p = await porId(sessao.patrocinadorId);
  return p && p.ativo !== false ? p : null;
}

// ---- Contrato, benefícios, pagamentos e vencimento ----
function contratoPadrao() {
  return {
    valorMensal: 400, periodoInicio: '', periodoFim: '', diaVencimento: 10,
    beneficios: [
      { id: novoId('ben-'), titulo: 'Logo na camisa oficial da equipe', status: 'pendente', entregueEm: null, nota: '' },
      { id: novoId('ben-'), titulo: 'Logo e link na área de patrocinadores do site', status: 'pendente', entregueEm: null, nota: '' },
      { id: novoId('ben-'), titulo: 'Divulgação no grupo da equipe (900+ atletas)', status: 'pendente', entregueEm: null, nota: '' },
      { id: novoId('ben-'), titulo: 'Posts e stories no Instagram @naturesprime_run', status: 'pendente', entregueEm: null, nota: '' },
      { id: novoId('ben-'), titulo: 'Divulgação nos eventos da equipe', status: 'pendente', entregueEm: null, nota: '' }
    ]
  };
}
const dataISO = d => d.toISOString().slice(0, 10);
// Próxima mensalidade a partir do dia de vencimento e dos pagamentos pagos.
// Pagamento manual com referencia "AAAA-MM" ou pagoEm dentro do mês quita
// aquele mês. Sem contrato/início, devolve null (nada inventado).
function proximoVencimento(p, hoje) {
  const c = p.contrato || {};
  if (!c.valorMensal || !c.diaVencimento) return null;
  const agora = hoje ? new Date(hoje) : new Date();
  const pagos = new Set();
  for (const pg of (p.pagamentos || [])) {
    if (pg.status !== 'pago') continue;
    if (/^\d{4}-\d{2}$/.test(String(pg.referencia || ''))) pagos.add(pg.referencia);
    else if (pg.pagoEm) pagos.add(String(pg.pagoEm).slice(0, 7));
  }
  const inicio = /^\d{4}-\d{2}/.test(String(c.periodoInicio || ''))
    ? new Date(c.periodoInicio.slice(0, 7) + '-01T12:00:00Z')
    : new Date(Date.UTC(agora.getUTCFullYear(), agora.getUTCMonth(), 1, 12));
  const fim = /^\d{4}-\d{2}/.test(String(c.periodoFim || ''))
    ? new Date(c.periodoFim.slice(0, 7) + '-01T12:00:00Z') : null;
  for (let i = 0; i < 36; i++) {
    const mes = new Date(Date.UTC(inicio.getUTCFullYear(), inicio.getUTCMonth() + i, 1, 12));
    if (fim && mes > fim) return null; // período encerrado, tudo pago
    const ref = mes.toISOString().slice(0, 7);
    if (pagos.has(ref)) continue;
    const ultimoDia = new Date(Date.UTC(mes.getUTCFullYear(), mes.getUTCMonth() + 1, 0)).getUTCDate();
    const dia = Math.min(Math.max(1, c.diaVencimento | 0), ultimoDia);
    const venc = new Date(Date.UTC(mes.getUTCFullYear(), mes.getUTCMonth(), dia, 12));
    const dias = Math.round((venc - new Date(Date.UTC(agora.getUTCFullYear(), agora.getUTCMonth(), agora.getUTCDate(), 12))) / 86400000);
    return { referencia: ref, vencimento: dataISO(venc), valor: c.valorMensal, diasRestantes: dias,
      situacao: dias < 0 ? 'vencida' : dias <= 7 ? 'vencendo' : 'em-dia' };
  }
  return null;
}

// Pagamentos já registrados no sistema (Mercado Pago, via proposta) +
// mensalidades registradas manualmente pelo ADM. Só os deste patrocinador.
function pagamentosDoPatrocinador(p, db) {
  const doSistema = (db && db.pagamentos || [])
    .filter(r => r.tipo === 'patrocinio' && p.propostaId && r.propostaId === p.propostaId)
    .map(r => ({
      id: r.id, origem: 'Mercado Pago', referencia: String(r.criadoEm || '').slice(0, 7),
      valor: r.valor, status: r.status === 'Confirmado' ? 'pago'
        : /Rejeitado|Reembolsado|Cancelado/.test(String(r.status || '')) ? 'recusado' : 'pendente',
      statusOriginal: r.status || '', criadoEm: r.criadoEm || null,
      pagoEm: r.confirmadoEm || r.pagoEm || null,
      descricao: r.descricao || 'Mensalidade de patrocínio'
    }));
  const manuais = (p.pagamentos || []).map(pg => ({ ...pg, origem: pg.origem || 'Registro da equipe' }));
  return [...manuais, ...doSistema]
    .sort((a, b) => String(b.pagoEm || b.criadoEm || b.referencia).localeCompare(String(a.pagoEm || a.criadoEm || a.referencia)));
}

// ---- Cliques no cartão/link (medição simples e honesta) ----
async function registrarClique(idPublico) {
  const todos = await listarTodos();
  const p = todos.find(x => x.id === idPublico || (x.siteId && x.siteId === idPublico));
  if (!p || p.ativo === false) return null;
  const atual = await kv.getJson(chaveCliques(p.id)) || { total: 0, porMes: {} };
  const mes = new Date().toISOString().slice(0, 7);
  atual.total = (atual.total || 0) + 1;
  atual.porMes = atual.porMes || {};
  atual.porMes[mes] = (atual.porMes[mes] || 0) + 1;
  atual.atualizadoEm = new Date().toISOString();
  await kv.putJson(chaveCliques(p.id), atual);
  return atual;
}
async function cliquesDe(id) {
  return await kv.getJson(chaveCliques(id)) || { total: 0, porMes: {} };
}

// Visão segura (sem hash de senha) para ADM e para o próprio patrocinador.
function visao(p, db, cliques) {
  return {
    id: p.id, nome: p.nome, empresa: p.empresa, email: p.email,
    instagram: p.instagram || '', link: p.link || '', descricao: p.descricao || '',
    siteId: p.siteId || '', propostaId: p.propostaId || '',
    ativo: p.ativo !== false, temAcesso: !!p.senhaHash,
    trocarSenha: !!p.trocarSenha, ultimoLoginEm: p.ultimoLoginEm || null,
    contrato: p.contrato || contratoPadrao(),
    pagamentos: pagamentosDoPatrocinador(p, db),
    proximoVencimento: proximoVencimento(p),
    cliques: cliques || { total: 0, porMes: {} },
    criadoEm: p.criadoEm
  };
}

// Números agregados reais da equipe (sem nenhum dado pessoal).
async function numerosEquipe(db) {
  let atletas = null;
  try { atletas = (await kv.listar('atleta/')).length; } catch (e) { atletas = null; }
  const eventos = (db && db.eventos || []);
  return {
    atletasCadastrados: atletas,
    inscricoes: (db && db.inscricoes || []).length,
    eventosPublicados: eventos.filter(e => /public|inscri/i.test(String(e.status || ''))).length,
    eventosTotal: eventos.length
  };
}

module.exports = {
  COOKIE, MAX_TENTATIVAS, BLOQUEIO_MS, ID_OK, texto, emailNorm,
  hashSenha, conferirSenha, senhaTemporaria, novoId,
  porId, porEmail, salvar, listarTodos, remover,
  cookieSessao, cookieLimpo, tokenDoCookie, criarSessao, revogarSessao,
  revogarSessoes, daSessao, chaveTentativas, kv,
  contratoPadrao, proximoVencimento, pagamentosDoPatrocinador,
  registrarClique, cliquesDe, visao, numerosEquipe
};
