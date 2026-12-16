// GET /api/atleta/inscricoes — somente as inscrições do atleta da sessão.
// ?historico=1 devolve só eventos já realizados (data passada).
const A = require('../_atleta');
module.exports = A.comAtleta(async (req, res, db, atleta) => {
  if (req.method !== 'GET') return res.status(405).json({ erro: 'metodo' });
  if (A.temIdInjetado(req, null)) return res.status(403).json({ erro: 'Você só pode ver as próprias inscrições.' });
  const historico = new URL(req.url, 'https://x').searchParams.get('historico') === '1';
  const hoje = new Date().toISOString().slice(0, 10);
  const lista = A.inscricoesDoAtleta(db, atleta)
    .map(i => A.inscricaoResumo(db, i))
    .filter(i => historico ? (i.dataEvento && i.dataEvento < hoje) : true)
    .sort((a, b) => String(b.dataEvento).localeCompare(String(a.dataEvento)));
  return res.json({ ok: true, inscricoes: lista });
});
