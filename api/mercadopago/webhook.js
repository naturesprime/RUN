// POST /api/mercadopago/webhook — notificações oficiais do Mercado Pago.
// Valida assinatura HMAC (MERCADOPAGO_WEBHOOK_SECRET) e consulta o pagamento
// diretamente na API antes de atualizar a inscrição. Sem secret: recusa (501).
const mp = require('../_mp');
module.exports = async (req, res) => {
  try {
    if (req.method !== 'POST') return res.status(405).json({ erro: 'metodo' });
    if (!mp.cfg().webhookSecret) return res.status(501).json({ ok: false, erro: 'Webhook não configurado: falta MERCADOPAGO_WEBHOOK_SECRET.' });
    let b = ''; req.on('data', c => b += c);
    req.on('end', async () => {
      try {
        let d = {}; try { d = JSON.parse(b); } catch (e) {}
        const dataId = String((d.data && d.data.id) || (req.query && req.query['data.id']) || '');
        if (!mp.assinaturaValida(req, dataId)) return res.status(401).json({ ok: false, erro: 'assinatura inválida' });
        const tipo = d.type || d.topic || '';
        if (tipo && !String(tipo).includes('payment')) return res.json({ ok: true, ignorado: tipo });
        if (!dataId) return res.status(400).json({ ok: false, erro: 'sem id do pagamento' });
        const pagamento = await mp.consultarPagamento(dataId); // verdade vem da API, não do corpo
        const r = await mp.sincronizarPagamento(pagamento);
        return res.json({ ok: true, ...r });
      } catch (e) { return res.status(502).json({ ok: false, erro: String(e && e.message || e) }); }
    });
  } catch (e) { return res.status(500).json({ erro: String(e && e.message || e) }); }
};
