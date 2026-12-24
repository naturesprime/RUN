// GET /api/mercadopago/transacoes — módulo ADM Mercado Pago (só login do dono).
const { autenticado } = require('../_auth');
const { ler } = require('../_store');
const mp = require('../_mp');
module.exports = async (req, res) => {
  try {
    if (req.method !== 'GET') return res.status(405).json({ erro: 'metodo' });
    if (!(await autenticado(req))) return res.status(401).json({ erro: 'login necessario' });
    const db = await ler();
    const pagamentos = (db.pagamentos || []).slice().sort((a, b) => String(b.criadoEm).localeCompare(String(a.criadoEm)));
    const evNome = id => { const e = (db.eventos || []).find(x => x.id === id); return e ? e.nome : '—'; };
    const lista = pagamentos.map(p => ({ id: p.id, inscricaoId: p.inscricaoId, eventoId: p.eventoId,
      evento: evNome(p.eventoId), atleta: p.atleta || '', valor: p.valor, metodo: p.metodo,
      status: p.status, statusMp: p.statusMp || null, mpPaymentId: p.mpPaymentId || null,
      criadoEm: p.criadoEm, confirmadoEm: p.confirmadoEm || null, expiraEm: p.expiraEm || null }));
    const soma = st => lista.filter(p => p.status === st).reduce((s, p) => s + (+p.valor || 0), 0);
    const conta = st => lista.filter(p => p.status === st).length;
    // Duplicados: mesma inscrição com 2+ pagamentos aprovados, ou mesmo mpPaymentId repetido.
    const duplicados = [];
    const porInsc = {}, porMp = {};
    for (const p of lista) {
      if (p.status === 'Confirmado') (porInsc[p.inscricaoId] = porInsc[p.inscricaoId] || []).push(p);
      if (p.mpPaymentId) (porMp[p.mpPaymentId] = porMp[p.mpPaymentId] || []).push(p);
    }
    for (const [inscricaoId, ps] of Object.entries(porInsc)) if (ps.length > 1)
      duplicados.push({ tipo: 'inscricao-com-dois-pagamentos-aprovados', inscricaoId, atleta: ps[0].atleta, evento: ps[0].evento, transacoes: ps.map(p => p.id) });
    for (const [mpPaymentId, ps] of Object.entries(porMp)) if (ps.length > 1)
      duplicados.push({ tipo: 'mesmo-pagamento-mercado-pago-repetido', mpPaymentId, transacoes: ps.map(p => p.id) });
    const c = mp.cfg();
    return res.json({ ok: true, configurado: !!c.token, webhookConfigurado: !!c.webhookSecret, transparenteConfigurado: mp.transparenteConfigurado(),
      resumo: { totalRecebido: soma('Confirmado'), aprovados: conta('Confirmado'),
        pendentes: conta('Pendente'), totalPendente: soma('Pendente'),
        rejeitados: conta('Rejeitado'), reembolsados: conta('Reembolsado') },
      transacoes: lista, duplicados });
  } catch (e) { return res.status(500).json({ erro: String(e && e.message || e) }); }
};
