// GET /api/atleta/pagamentos — somente cobranças das inscrições do atleta.
// Link de pagamento (Mercado Pago) e Pix só quando a cobrança é dele e está pendente.
const A = require('../_atleta');
module.exports = A.comAtleta(async (req, res, db, atleta) => {
  if (req.method !== 'GET') return res.status(405).json({ erro: 'metodo' });
  if (A.temIdInjetado(req, null)) return res.status(403).json({ erro: 'Você só pode ver os próprios pagamentos.' });
  const minhas = A.inscricoesDoAtleta(db, atleta);
  const porInscricao = new Map(minhas.map(i => [i.id, i]));
  const lista = (db.pagamentos || [])
    .filter(p => porInscricao.has(p.inscricaoId))
    .map(p => {
      const insc = porInscricao.get(p.inscricaoId);
      const pendente = p.status === 'Pendente';
      return {
        id: p.id, evento: A.inscricaoResumo(db, insc).evento,
        numeroInscricao: insc.numero, valor: p.valor, metodo: p.metodo,
        status: p.status, vencimento: p.expiraEm || null,
        criadoEm: p.criadoEm || null, pagoEm: p.confirmadoEm || null,
        comprovante: p.status === 'Confirmado' && p.mpPaymentId ? 'Mercado Pago nº ' + p.mpPaymentId : null,
        linkPagamento: pendente ? (p.checkoutUrl || null) : null,
        pixCopiaCola: pendente ? (p.pixCopiaCola || null) : null
      };
    })
    .sort((a, b) => String(b.criadoEm).localeCompare(String(a.criadoEm)));
  return res.json({ ok: true, pagamentos: lista });
});
