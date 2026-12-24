// POST /api/mercadopago/webhook — notificações oficiais do Mercado Pago.
// Valida assinatura HMAC e consulta o recurso diretamente na API antes de
// atualizar a inscrição. Dois tópicos:
//  - payment (Checkout Pro): secret MERCADOPAGO_WEBHOOK_SECRET
//  - order   (Checkout Transparente): secret
//            MERCADOPAGO_TRANSPARENTE_WEBHOOK_SECRET
// Sem nenhum secret: recusa (501). Corpo da notificação nunca confirma.
const mp = require('../_mp');
module.exports = async (req, res) => {
  try {
    if (req.method !== 'POST') return res.status(405).json({ erro: 'metodo' });
    const c = mp.cfg();
    if (!c.webhookSecret && !c.transparenteWebhookSecret)
      return res.status(501).json({ ok: false, erro: 'Webhook não configurado: falta MERCADOPAGO_WEBHOOK_SECRET.' });
    let b = ''; req.on('data', ch => b += ch);
    req.on('end', async () => {
      try {
        let d = {}; try { d = JSON.parse(b); } catch (e) {}
        const url = new URL(req.url, 'https://x');
        const dataId = String(url.searchParams.get('data.id') || (d.data && d.data.id) || '');
        const tipo = String(d.type || d.topic || url.searchParams.get('type') || '');
        const ehOrdem = tipo.includes('order') || /^ORD/i.test(dataId);
        const secret = ehOrdem ? (c.transparenteWebhookSecret || c.webhookSecret) : c.webhookSecret;
        if (!dataId) return res.status(400).json({ ok: false, erro: 'sem id do recurso' });
        if (!mp.assinaturaValida(req, dataId, secret))
          return res.status(401).json({ ok: false, erro: 'assinatura inválida' });
        if (ehOrdem) {
          const ordem = await mp.consultarOrdem(dataId); // verdade vem da API
          const r = await mp.sincronizarOrdem(ordem);
          return res.json({ ok: true, tipo: 'order', ...r });
        }
        if (tipo && !tipo.includes('payment')) return res.json({ ok: true, ignorado: tipo });
        const pagamento = await mp.consultarPagamento(dataId);
        const r = await mp.sincronizarPagamento(pagamento);
        return res.json({ ok: true, tipo: 'payment', ...r });
      } catch (e) { return res.status(502).json({ ok: false, erro: String(e && e.message || e) }); }
    });
  } catch (e) { return res.status(500).json({ erro: String(e && e.message || e) }); }
};
