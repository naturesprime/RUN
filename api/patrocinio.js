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

      const id = Date.now().toString(36) + '-' + crypto.randomBytes(8).toString('hex');
      const proposta = {
        id, nome, empresa, whatsapp, email, mensagem,
        status: 'nova',
        criadoEm: new Date().toISOString(),
        consentimentoEm: new Date().toISOString(),
      };
      await kv.putJson('proposta/' + id, proposta);
      return res.status(201).json({ ok: true, id });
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
