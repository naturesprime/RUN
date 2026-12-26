// GET /api/mercadopago/status?transacao=<id> — atleta consulta a situação.
// Consulta a API do MP e sincroniza; retorno de página de sucesso NUNCA aprova.
const { ler, salvar } = require('../_store');
const C = require('../_checkin');
const mp = require('../_mp');
module.exports = async (req, res) => {
  try {
    if (req.method === 'POST') return require('../_renovar')(req, res); // gerar novo Pix / fallback
    if (req.method !== 'GET') return res.status(405).json({ erro: 'metodo' });
    const url = new URL(req.url, 'https://x');
    const transacao = url.searchParams.get('transacao') || '';
    const db = await ler();
    let reg = (db.pagamentos || []).find(p => p.id === transacao);
    if (!reg) return res.status(404).json({ erro: 'Transação não encontrada.' });
    if (reg.status !== 'Confirmado' && reg.mpOrderId && mp.transparenteConfigurado()) {
      try { await mp.sincronizarOrdem(await mp.consultarOrdem(reg.mpOrderId)); } catch (e) { /* mantém último status conhecido */ }
      const db2 = await ler();
      reg = (db2.pagamentos || []).find(p => p.id === transacao) || reg;
      var insc = (db2.inscricoes || []).find(i => i.id === reg.inscricaoId);
      var evento = (db2.eventos || []).find(e => e.id === reg.eventoId);
    } else if (reg.mpPaymentId && mp.configurado() && reg.status !== 'Confirmado') {
      try { await mp.sincronizarPagamento(await mp.consultarPagamento(reg.mpPaymentId)); } catch (e) { /* mantém último status conhecido */ }
      const db2 = await ler();
      reg = (db2.pagamentos || []).find(p => p.id === transacao) || reg;
      var insc = (db2.inscricoes || []).find(i => i.id === reg.inscricaoId);
      var evento = (db2.eventos || []).find(e => e.id === reg.eventoId);
    } else {
      var insc = (db.inscricoes || []).find(i => i.id === reg.inscricaoId);
      var evento = (db.eventos || []).find(e => e.id === reg.eventoId);
    }
    // Inscrição confirmada: garante o código de check-in e devolve o QR
    // para a tela de confirmação (kit/presença). Sem dados pessoais no QR.
    let checkin = null;
    if (insc && C.confirmada(insc)) {
      const dbAtual = (typeof db2 !== 'undefined' && db2) ? db2 : db;
      if (C.garantirCodigo(dbAtual, insc)) await salvar(dbAtual);
      checkin = { codigo: insc.checkinCodigo, qrSvg: await C.qrSvg(insc.checkinCodigo),
        nome: insc.nome, distancia: insc.distancia || '', camiseta: insc.camiseta || '',
        kitRetiradoEm: insc.kitRetiradoEm || null, presencaEm: insc.presencaEm || null };
    }
    return res.json({ ok: true, checkin, transacaoId: reg.id, numero: insc && insc.numero,
      evento: evento && evento.nome, valor: reg.valor, metodo: reg.metodo,
      nome: insc ? insc.nome : '', distancia: insc ? (insc.distancia || '') : '', camiseta: insc ? (insc.camiseta || '') : '',
      status: reg.status, statusMp: reg.statusMp || null, expiraEm: reg.expiraEm || null,
      expirado: reg.status !== 'Confirmado' && !!reg.expiraEm && new Date(reg.expiraEm) < new Date(),
      qrCodeBase64: reg.status === 'Confirmado' ? null : (reg.qrCodeBase64 || null),
      pixCopiaCola: reg.status === 'Confirmado' ? null : (reg.pixCopiaCola || null),
      checkoutUrl: reg.checkoutUrl || null, transparente: !!reg.mpOrderId,
      confirmadoEm: reg.confirmadoEm || null });
  } catch (e) { return res.status(500).json({ erro: String(e && e.message || e) }); }
};
