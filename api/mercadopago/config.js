// GET /api/mercadopago/config — só informação pública (Public Key é pública).
const mp = require('../_mp');
module.exports = (req, res) => {
  const c = mp.cfg();
  res.json({ configurado: !!c.token, publicKey: c.publicKey || null,
    webhookConfigurado: !!c.webhookSecret,
    transparenteConfigurado: mp.transparenteConfigurado(),
    transparentePublicKey: c.transparentePublicKey || null,
    transparenteWebhookConfigurado: !!c.transparenteWebhookSecret });
};
