// POST /api/mercadopago/status (renovação; arquivo _renovar p/ não passar do limite de funções) { transacao, modo: 'pix' | 'checkoutpro' }
// - modo pix: gera um NOVO Pix para a mesma inscrição quando o anterior
//   expirou ou foi recusado (clique duplo devolve a cobrança válida atual).
// - modo checkoutpro: botão alternativo "pagar pela página do Mercado
//   Pago" (Checkout Pro) para a mesma inscrição.
// Nunca confirma pagamento: confirmação só via webhook HMAC + consulta à
// API (ou polling que consulta a API). Valor sempre do registro no servidor.
const crypto = require('crypto');
const { ler, salvar } = require('./_store');
const mp = require('./_mp');
const corpo = req => new Promise(r => { let b = ''; req.on('data', c => b += c);
  req.on('end', () => { try { r(JSON.parse(b)); } catch (e) { r({}); } }); });

module.exports = async (req, res) => {
  try {
    if (req.method !== 'POST') return res.status(405).json({ erro: 'metodo' });
    if (!mp.configurado() && !mp.transparenteConfigurado())
      return res.status(501).json({ ok: false, erro: 'Mercado Pago ainda não configurado.' });
    const d = await corpo(req);
    const modo = d.modo === 'checkoutpro' ? 'checkoutpro' : 'pix';
    const db = await ler();
    db.inscricoes = db.inscricoes || []; db.pagamentos = db.pagamentos || [];
    const anterior = db.pagamentos.find(p => p.id === String(d.transacao || ''));
    if (!anterior) return res.status(404).json({ erro: 'Transação não encontrada.' });
    const insc = db.inscricoes.find(i => i.id === anterior.inscricaoId);
    if (!insc) return res.status(404).json({ erro: 'Inscrição não encontrada.' });
    if (insc.pagamento === 'Confirmado' || anterior.status === 'Confirmado')
      return res.status(409).json({ erro: 'Esta inscrição já está paga.' });
    const evento = (db.eventos || []).find(e => e.id === insc.eventoId);
    const valor = +anterior.valor || +insc.valor || 0;
    if (valor <= 0) return res.status(409).json({ erro: 'Valor da inscrição não definido.' });
    const respostaDe = reg => ({ ok: true, transacaoId: reg.id, numero: insc.numero,
      evento: evento && evento.nome, valor: reg.valor, status: reg.status, metodo: reg.metodo,
      nome: insc.nome || '', distancia: insc.distancia || '', camiseta: insc.camiseta || '',
      expiraEm: reg.expiraEm || null, qrCodeBase64: reg.qrCodeBase64 || null,
      pixCopiaCola: reg.pixCopiaCola || null, checkoutUrl: reg.checkoutUrl || null,
      transparente: !!reg.mpOrderId });
    const idem = String(req.headers['idempotency-key'] || '').slice(0, 80);
    if (idem) { const reg = db.pagamentos.find(p => p.idempotencyKey === idem);
      if (reg && reg.inscricaoId === insc.id) return res.json(respostaDe(reg)); }
    // Clique duplo / cobrança ainda válida: devolve a atual, sem duplicar.
    const valida = db.pagamentos.find(p => p.inscricaoId === insc.id && p.status === 'Pendente'
      && !(p.expiraEm && new Date(p.expiraEm) < new Date())
      && (modo === 'pix' ? !!p.pixCopiaCola : !!p.checkoutUrl));
    if (valida) return res.json(respostaDe(valida));

    const transacaoId = crypto.randomUUID();
    const expiraEm = new Date(Date.now() + 24 * 3600 * 1000).toISOString();
    const reg = { id: transacaoId, inscricaoId: insc.id, eventoId: insc.eventoId,
      atleta: insc.nome, valor, metodo: modo === 'pix' ? 'Pix' : 'Mercado Pago',
      status: 'Pendente', statusMp: 'pending', idempotencyKey: idem || transacaoId,
      criadoEm: new Date().toISOString(), expiraEm, renovacaoDe: anterior.id };
    db.pagamentos.push(reg);
    insc.transacaoId = transacaoId; insc.formaPagamento = reg.metodo;
    await salvar(db); // transação existe ANTES da cobrança
    const origem = 'https://' + (req.headers.host || 'natures-prime-run.vercel.app');
    const descricao = 'Inscrição ' + ((evento && evento.nome) || 'Nature\'s Prime Run');
    try {
      if (modo === 'pix' && mp.transparenteConfigurado()) {
        const ordem = await mp.criarOrdemPix({ valor, descricao, email: insc.email,
          nome: insc.nome, cpf: String(insc.cpf || '').replace(/\D/g, ''), transacaoId });
        const pag = mp.pagamentoDaOrdem(ordem); const pm = pag.payment_method || {};
        if (!pm.qr_code) throw new Error('Mercado Pago não devolveu o QR Code Pix');
        reg.mpOrderId = String(ordem.id); reg.mpPaymentId = String(pag.id || ordem.id);
        reg.qrCodeBase64 = pm.qr_code_base64 || null; reg.pixCopiaCola = pm.qr_code;
        reg.statusMp = pag.status_detail || pag.status || 'waiting_transfer';
      } else {
        const pref = await mp.criarPreferencia({ valor, descricao, email: insc.email,
          transacaoId, notificationUrl: origem + '/api/mercadopago/webhook',
          somentePix: modo === 'pix',
          backUrl: origem + '/inscricao.html?transacao=' + transacaoId });
        reg.mpPreferenceId = String(pref.id);
        reg.checkoutUrl = pref.init_point || pref.sandbox_init_point || null;
        if (!reg.checkoutUrl) throw new Error('Mercado Pago não devolveu link de pagamento');
      }
    } catch (e) {
      reg.status = 'Rejeitado'; reg.erro = String(e.message || e);
      console.error('Mercado Pago recusou renovação:', e.status || '', reg.erro);
      await salvar(db);
      return res.status(502).json({ ok: false, transacaoId,
        erro: 'Não foi possível gerar a nova cobrança agora. Tente novamente em instantes ou fale com a organização.' });
    }
    insc.mpPaymentId = reg.mpPaymentId || insc.mpPaymentId;
    await salvar(db);
    return res.status(201).json(respostaDe(reg));
  } catch (e) { return res.status(500).json({ erro: 'Não foi possível concluir agora. Tente novamente.' }); }
};
