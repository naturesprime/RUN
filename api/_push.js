// Notificações Web Push (PWA) — opt-in do atleta, inscrições isoladas por
// atleta no KV privado (push/<atletaId>). Sem VAPID_PUBLIC_KEY /
// VAPID_PRIVATE_KEY / VAPID_SUBJECT na Vercel, nada é enviado nem simulado:
// a tela mostra "aguardando ativação". Payload só com o aviso (título, texto
// curto, link interno) — nenhum dado pessoal.
const A = require('./_atleta');

const configurado = () => !!(
  process.env.VAPID_PUBLIC_KEY &&
  process.env.VAPID_PRIVATE_KEY &&
  process.env.VAPID_SUBJECT);

const chavePush = id => 'push/' + id;
async function docPush(atletaId) { return A.kv.getJson(chavePush(atletaId)); }
async function salvarDocPush(atletaId, doc) { await A.kv.putJson(chavePush(atletaId), doc); }
async function apagarDocPush(atletaId) { await A.kv.delChave(chavePush(atletaId)); }

const MAX_INSCRICOES = 5; // aparelhos por atleta

function base64urlValido(s, min, max) {
  return typeof s === 'string' && s.length >= min && s.length <= max &&
    /^[A-Za-z0-9_-]+={0,2}$/.test(s);
}

// Valida a PushSubscription vinda do navegador. Endpoint só https de
// serviço de push conhecido ou qualquer https (navegadores variam);
// chaves p256dh/auth em base64url com tamanho plausível.
function validarInscricao(d) {
  const sub = d && d.inscricao;
  if (!sub || typeof sub !== 'object') return { erro: 'Inscrição de notificação inválida.' };
  let url;
  try { url = new URL(String(sub.endpoint || '')); } catch (e) { url = null; }
  if (!url || url.protocol !== 'https:' || url.username || url.password ||
      String(sub.endpoint).length > 1000)
    return { erro: 'Endereço de notificação inválido.' };
  const keys = sub.keys || {};
  if (!base64urlValido(keys.p256dh, 80, 200) || !base64urlValido(keys.auth, 16, 60))
    return { erro: 'Chaves de notificação inválidas.' };
  return { inscricao: {
    endpoint: String(sub.endpoint),
    keys: { p256dh: keys.p256dh, auth: keys.auth },
    criadoEm: new Date().toISOString()
  } };
}

// Link do aviso: só caminho interno do site (nunca URL externa).
function linkInterno(link) {
  const s = String(link || '').trim();
  if (/^\/?[a-z0-9-]+\.html(\?[a-z0-9=&_-]*)?$/i.test(s))
    return s.startsWith('/') ? s : '/' + s;
  return '/atleta.html';
}

function montarPayload(d) {
  const titulo = A.texto(d && d.titulo, 80);
  const texto = A.texto(d && d.texto, 180);
  if (titulo.length < 3) return { erro: 'Informe um título com pelo menos 3 caracteres.' };
  if (texto.length < 3) return { erro: 'Informe um texto curto para o aviso.' };
  return { payload: { titulo, texto, link: linkInterno(d && d.link),
    tag: A.texto(d && d.tag, 40) || 'natures-prime-run' } };
}

// Modelos automáticos preparados (só disparam com configuração + opt-in).
const MODELOS = {
  'prova-kit': d => ({
    titulo: '🏁 Prova chegando!',
    texto: A.texto('Confira o kit e a largada de ' + (d.nome || 'sua próxima prova') +
      (d.data ? ' (' + d.data + ')' : '') + '.', 180),
    link: '/atleta.html', tag: 'prova-kit' }),
  'desafio-novo': d => ({
    titulo: '🏆 Novo Desafio do Mês!',
    texto: A.texto((d.nome || 'Desafio da equipe') +
      (d.metaKm ? ' — meta de ' + d.metaKm + ' km.' : '.') +
      ' Entre na Área do Atleta!', 180),
    link: '/atleta.html', tag: 'desafio-novo' }),
  'treinao-novo': d => ({
    titulo: '👥 Novo treinão da equipe!',
    texto: A.texto((d.nome || 'Treinão da equipe') +
      (d.data ? ' em ' + d.data : '') + '. Confirme sua presença!', 180),
    link: '/atleta.html', tag: 'treinao-novo' })
};
function payloadModelo(tipo, dados) {
  const fn = MODELOS[tipo];
  if (!fn) return { erro: 'Modelo de aviso inválido.' };
  return montarPayload(fn(dados || {}));
}

function statusPublico(doc) {
  return { configurado: configurado(),
    chavePublica: configurado() ? process.env.VAPID_PUBLIC_KEY : null,
    aparelhos: doc && Array.isArray(doc.inscricoes) ? doc.inscricoes.length : 0,
    consentimentoEm: (doc && doc.consentimentoEm) || null };
}

// Envia para todos os atletas que aceitaram. sender injetável p/ testes;
// padrão usa a biblioteca web-push com as chaves VAPID do ambiente.
// Inscrição expirada (404/410) é removida. Sem configuração: não simula.
async function enviarParaTodos(payload, sender) {
  if (!configurado() && !sender)
    return { configurado: false, enviados: 0, falhas: 0, removidas: 0, atletas: 0 };
  let enviar = sender;
  if (!enviar) {
    const webpush = require('web-push');
    webpush.setVapidDetails(process.env.VAPID_SUBJECT,
      process.env.VAPID_PUBLIC_KEY, process.env.VAPID_PRIVATE_KEY);
    enviar = (inscricao, corpo) => webpush.sendNotification(inscricao, corpo,
      { TTL: 24 * 3600, urgency: 'normal' });
  }
  const corpo = JSON.stringify(payload);
  const docs = await A.kv.listar('push/');
  let enviados = 0, falhas = 0, removidas = 0, atletas = 0;
  for (const { chave, valor } of docs) {
    const atletaId = chave.slice('push/'.length);
    const inscricoes = (valor && valor.inscricoes) || [];
    if (!inscricoes.length) continue;
    atletas++;
    const vivas = [];
    for (const inscricao of inscricoes) {
      try {
        await enviar({ endpoint: inscricao.endpoint, keys: inscricao.keys }, corpo);
        enviados++; vivas.push(inscricao);
      } catch (e) {
        const status = e && (e.statusCode || e.status);
        if (status === 404 || status === 410) removidas++;
        else { falhas++; vivas.push(inscricao); }
      }
    }
    if (vivas.length !== inscricoes.length)
      await salvarDocPush(atletaId, { ...valor, inscricoes: vivas });
  }
  return { configurado: true, enviados, falhas, removidas, atletas };
}

async function totalInscritos() {
  const docs = await A.kv.listar('push/');
  let atletas = 0, aparelhos = 0;
  for (const { valor } of docs) {
    const n = ((valor && valor.inscricoes) || []).length;
    if (n) { atletas++; aparelhos += n; }
  }
  return { atletas, aparelhos };
}

module.exports = { configurado, docPush, salvarDocPush, apagarDocPush,
  validarInscricao, montarPayload, payloadModelo, linkInterno,
  statusPublico, enviarParaTodos, totalInscritos, MAX_INSCRICOES,
  MODELOS: Object.keys(MODELOS) };
