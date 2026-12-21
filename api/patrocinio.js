// Propostas de patrocínio enviadas pelo formulário público "Quero patrocinar".
// POST é público (site/GitHub Pages -> Vercel, com CORS); leitura e gestão
// são só do ADM logado. Cada proposta é um arquivo KV individual
// (api/_kv.js): nunca entra no JSON compartilhado, então um salvamento do
// painel não apaga proposta recém-chegada, e contato de terceiro nunca
// aparece em resposta pública.
const crypto = require('crypto');
const kv = require('./_kv');
const { autenticado } = require('./_auth');

const STATUS = ['nova', 'lida', 'contatada'];
// Proposta padrão da equipe (definida pelo dono): R$ 400/mês, mar-dez/2027,
// logo na camisa oficial. Na aceitação cobra-se só a 1ª mensalidade.
const VALOR_MENSALIDADE = 400;
const CLAUSULA_ATRASO = 'Multa de 2% sobre a mensalidade em atraso + juros de 1% ao mês, pro rata die.';
const TERMOS_VERSAO = '2026-12-21';
const ID_OK = /^[a-z0-9-]{8,64}$/;

function cors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PATCH,DELETE,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
}
function lerCorpo(req) {
  return new Promise(resolve => {
    if (req.body && typeof req.body === 'object') return resolve(req.body);
    let b = '';
    req.on('data', c => { b += c; if (b.length > 20000) req.destroy(); });
    req.on('end', () => { try { resolve(JSON.parse(b || '{}')); } catch (e) { resolve(null); } });
    req.on('error', () => resolve(null));
  });
}
const texto = (v, max) => String(v == null ? '' : v).trim().slice(0, max);

module.exports = async (req, res) => {
  cors(res);
  try {
    if (req.method === 'OPTIONS') return res.status(204).end();

    if (req.method === 'POST') {
      const b = await lerCorpo(req);
      if (!b) return res.status(400).json({ erro: 'Dados inválidos. Confira o formulário e tente de novo.' });
      if (texto(b.site, 50)) return res.json({ ok: true }); // honeypot anti-spam
      const nome = texto(b.nome, 120);
      const empresa = texto(b.empresa, 160);
      const whatsapp = texto(b.whatsapp, 30);
      const digitos = whatsapp.replace(/\D/g, '');
      const email = texto(b.email, 160);
      const mensagem = texto(b.mensagem, 2000);
      if (nome.length < 2) return res.status(400).json({ erro: 'Informe seu nome.' });
      if (empresa.length < 2) return res.status(400).json({ erro: 'Informe o nome da empresa.' });
      if (digitos.length < 10 || digitos.length > 15)
        return res.status(400).json({ erro: 'Informe um WhatsApp válido com DDD.' });
      if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
        return res.status(400).json({ erro: 'E-mail inválido. Confira ou deixe em branco.' });
      if (mensagem.length < 5) return res.status(400).json({ erro: 'Conte um pouco da sua proposta.' });
      if (b.consentimento !== true)
        return res.status(400).json({ erro: 'É preciso autorizar o contato para enviar.' });

      // Limite simples por IP: 5 propostas por hora.
      const ip = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
      const chaveRate = 'proposta-rate/' + crypto.createHash('sha256').update(ip).digest('hex').slice(0, 32);
      const agora = Date.now();
      const rate = await kv.getJson(chaveRate);
      const janela = rate && rate.inicio > agora - 60 * 60 * 1000 ? rate : { inicio: agora, total: 0 };
      if (janela.total >= 5)
        return res.status(429).json({ erro: 'Muitas propostas enviadas. Aguarde um pouco e tente de novo.' });
      janela.total += 1;
      await kv.putJson(chaveRate, janela);

      const aceitar = b.aceitarProposta === true;
      if (aceitar && !email)
        return res.status(400).json({ erro: 'Para aceitar e pagar, informe também seu e-mail (o Mercado Pago pede).' });
      // Idempotência do aceite: clique duplo não gera duas cobranças.
      const idem = texto(b.idempotencyKey, 80);
      if (aceitar && idem) {
        const anterior = await kv.getJson('proposta-idem/' + crypto.createHash('sha256').update(idem).digest('hex').slice(0, 32));
        if (anterior && anterior.id) {
          const existente = await kv.getJson('proposta/' + anterior.id);
          if (existente && existente.checkoutUrl)
            return res.json({ ok: true, id: existente.id, checkoutUrl: existente.checkoutUrl, valor: VALOR_MENSALIDADE, jaExistia: true });
        }
      }
      const id = Date.now().toString(36) + '-' + crypto.randomBytes(8).toString('hex');
      const proposta = {
        id, nome, empresa, whatsapp, email, mensagem,
        status: aceitar ? 'aceita-aguardando-pagamento' : 'nova',
        criadoEm: new Date().toISOString(),
        consentimentoEm: new Date().toISOString(),
        termosVersao: TERMOS_VERSAO,
        clausulaAtraso: CLAUSULA_ATRASO,
      };
      if (!aceitar) {
        await kv.putJson('proposta/' + id, proposta);
        return res.status(201).json({ ok: true, id });
      }
      // Aceite da proposta padrão: cobrança única da 1ª mensalidade (R$ 400)
      // via Checkout Pro. Sem recorrência automática; demais mensalidades
      // são combinadas com a equipe. Confirmação só pelo webhook + API.
      const mp = require('./_mp');
      if (!mp.configurado()) {
        proposta.status = 'nova';
        await kv.putJson('proposta/' + id, proposta);
        return res.status(501).json({ ok: false, id, erro: 'Sua proposta foi registrada, mas o pagamento online ainda não está configurado. A equipe entra em contato pelo WhatsApp.' });
      }
      proposta.aceiteEm = new Date().toISOString();
      proposta.valorPrimeiraMensalidade = VALOR_MENSALIDADE;
      proposta.periodo = 'março a dezembro de 2027';
      await kv.putJson('proposta/' + id, proposta);
      if (idem) await kv.putJson('proposta-idem/' + crypto.createHash('sha256').update(idem).digest('hex').slice(0, 32), { id });
      const { ler, salvar } = require('./_store');
      const db = await ler(); db.pagamentos = db.pagamentos || [];
      const transacaoId = 'patrocinio-' + id;
      const reg = { id: transacaoId, tipo: 'patrocinio', propostaId: id, atleta: empresa,
        valor: VALOR_MENSALIDADE, metodo: 'Mercado Pago', status: 'Pendente', statusMp: 'pending',
        criadoEm: proposta.criadoEm, descricao: 'Patrocínio Nature\'s Prime Run — 1ª mensalidade' };
      db.pagamentos.push(reg);
      await salvar(db); // transação existe ANTES da cobrança (webhook encontra)
      const origem = 'https://' + (req.headers.host || 'natures-prime-run.vercel.app');
      try {
        const pref = await mp.criarPreferencia({
          valor: VALOR_MENSALIDADE,
          descricao: "Patrocínio Nature's Prime Run — 1ª mensalidade (proposta mar-dez/2027)",
          email, transacaoId,
          notificationUrl: origem + '/api/mercadopago/webhook',
          backUrl: origem + '/?patrocinio=' + id + '#patrocinadores',
        });
        proposta.checkoutUrl = pref.init_point || pref.sandbox_init_point || null;
        proposta.mpPreferenceId = String(pref.id);
        proposta.transacaoId = transacaoId;
        if (!proposta.checkoutUrl) throw new Error('Mercado Pago não devolveu link de pagamento');
        reg.mpPreferenceId = proposta.mpPreferenceId; reg.checkoutUrl = proposta.checkoutUrl;
        await kv.putJson('proposta/' + id, proposta);
        const db2 = await ler(); db2.pagamentos = db2.pagamentos || [];
        const reg2 = db2.pagamentos.find(x => x.id === transacaoId);
        if (reg2) { reg2.mpPreferenceId = reg.mpPreferenceId; reg2.checkoutUrl = reg.checkoutUrl; await salvar(db2); }
        return res.status(201).json({ ok: true, id, checkoutUrl: proposta.checkoutUrl, valor: VALOR_MENSALIDADE });
      } catch (e) {
        console.error('Mercado Pago recusou cobrança de patrocínio:', e.message);
        proposta.status = 'nova'; proposta.erroPagamento = String(e.message || e);
        await kv.putJson('proposta/' + id, proposta);
        return res.status(502).json({ ok: false, id, erro: 'Sua proposta foi registrada, mas não foi possível gerar a cobrança agora. A equipe entra em contato pelo WhatsApp.' });
      }
    }

    // Daqui pra baixo: só ADM logado.
    if (!autenticado(req)) return res.status(401).json({ erro: 'login necessario' });

    if (req.method === 'GET') {
      const itens = (await kv.listar('proposta/')).map(r => r.valor)
        .filter(p => p && p.id)
        .sort((a, b) => String(b.criadoEm).localeCompare(String(a.criadoEm)));
      return res.json({ propostas: itens });
    }
    if (req.method === 'PATCH') {
      const b = await lerCorpo(req);
      if (!b || !ID_OK.test(String(b.id || '')) || !STATUS.includes(b.status))
        return res.status(400).json({ erro: 'Dados inválidos.' });
      const atual = await kv.getJson('proposta/' + b.id);
      if (!atual) return res.status(404).json({ erro: 'Proposta não encontrada.' });
      atual.status = b.status;
      atual.atualizadoEm = new Date().toISOString();
      await kv.putJson('proposta/' + b.id, atual);
      return res.json({ ok: true, proposta: atual });
    }
    if (req.method === 'DELETE') {
      const b = await lerCorpo(req);
      const id = String((b && b.id) || '');
      if (!ID_OK.test(id)) return res.status(400).json({ erro: 'Dados inválidos.' });
      await kv.delChave('proposta/' + id);
      return res.json({ ok: true });
    }
    return res.status(405).json({ erro: 'metodo' });
  } catch (e) {
    return res.status(500).json({ erro: 'Não foi possível concluir agora. Tente novamente em instantes.' });
  }
};
