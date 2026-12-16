// GET /api/atleta/me — perfil do atleta da sessão (e resumo p/ o Início).
const A = require('../_atleta');
module.exports = A.comAtleta(async (req, res, db, atleta) => {
  if (req.method !== 'GET') return res.status(405).json({ erro: 'metodo' });
  if (A.temIdInjetado(req, null)) return res.status(400).json({ erro: 'Requisição inválida.' });
  const inscricoes = A.inscricoesDoAtleta(db, atleta);
  const hoje = new Date().toISOString().slice(0, 10);
  const proximas = inscricoes
    .map(i => A.inscricaoResumo(db, i))
    .filter(i => i.status !== 'Cancelada' && (!i.dataEvento || i.dataEvento >= hoje))
    .sort((a, b) => String(a.dataEvento).localeCompare(String(b.dataEvento)));
  return res.json({
    ok: true, atleta: A.perfilPublico(atleta),
    resumo: {
      totalInscricoes: inscricoes.length,
      proximas: proximas.slice(0, 3),
      pagamentosPendentes: inscricoes.filter(i => i.pagamento === 'Pendente' && i.status !== 'Cancelada').length
    }
  });
});
