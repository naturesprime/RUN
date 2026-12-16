// GET /api/atleta/carteirinha — carteirinha do atleta da sessão.
// O QR contém apenas um token opaco (sem CPF/telefone/e-mail); a validação
// acontece no endpoint do ADM. POST {acao:'rotacionar'} gera um token novo
// e invalida o QR anterior.
const crypto = require('crypto');
const A = require('../_atleta');
module.exports = A.comAtleta(async (req, res, db, atleta) => {
  if (A.temIdInjetado(req, null)) return res.status(403).json({ erro: 'Você só pode ver a própria carteirinha.' });
  if (req.method === 'POST') {
    const d = await A.corpo(req);
    if (d.acao !== 'rotacionar') return res.status(400).json({ erro: 'Ação inválida.' });
    atleta.cardToken = crypto.randomBytes(24).toString('base64url');
    await A.salvar(db);
  } else if (req.method !== 'GET') return res.status(405).json({ erro: 'metodo' });
  if (!atleta.cardToken) { atleta.cardToken = crypto.randomBytes(24).toString('base64url'); await A.salvar(db); }
  const qrConteudo = 'NPR-CARD:' + atleta.cardToken;
  let qrSvg = null;
  try {
    const QRCode = require('qrcode');
    qrSvg = await QRCode.toString(qrConteudo, { type: 'svg', margin: 1, width: 220 });
  } catch (e) { /* sem a lib, a página mostra o código em texto */ }
  return res.json({
    ok: true,
    carteirinha: {
      nome: atleta.nome, numero: atleta.numero, equipe: atleta.equipe || '',
      cidade: atleta.cidade || '', estado: atleta.estado || '',
      foto: atleta.foto || null, qrConteudo, qrSvg
    }
  });
});
