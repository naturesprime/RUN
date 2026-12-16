// /api/atleta/<acao> — cadastro, login, logout, me, perfil, inscricoes,
// pagamentos, carteirinha, senha, validar-carteirinha.
// Uma só função serverless (limite do plano); handlers em api/_atleta-rotas.js.
const rotas = require('../_atleta-rotas');
module.exports = async (req, res) => {
  const acao = String((req.query && req.query.acao) || '').toLowerCase();
  const handler = rotas[acao];
  if (!handler) return res.status(404).json({ erro: 'Rota não encontrada.' });
  return handler(req, res);
};
