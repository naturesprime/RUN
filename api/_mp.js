// Integração oficial Mercado Pago — somente backend.
// Variáveis de ambiente (Vercel, configuradas pelo dono; nunca no navegador/chat):
//   MERCADOPAGO_ACCESS_TOKEN   - segredo, só servidor
//   MERCADOPAGO_PUBLIC_KEY     - pública, frontend onde necessário
//   MERCADOPAGO_WEBHOOK_SECRET - segredo de assinatura do webhook
// Checkout Transparente (aplicação SEPARADA, tipo Checkout Transparente /
// API de Orders; a aplicação Checkout Pro atual recusa cobrança direta):
//   MERCADOPAGO_TRANSPARENTE_ACCESS_TOKEN   - segredo, só servidor
//   MERCADOPAGO_TRANSPARENTE_PUBLIC_KEY     - pública, tokenização no navegador
//   MERCADOPAGO_TRANSPARENTE_WEBHOOK_SECRET - segredo do webhook "order"
// Sem essas variáveis, Pix/cartão seguem pelo Checkout Pro (fallback).
//   MERCADOPAGO_API_BASE       - opcional, só testes locais (mock); padrão API oficial
const crypto = require('crypto');
const { ler, salvar } = require('./_store');
const cfg = () => ({
  token: process.env.MERCADOPAGO_ACCESS_TOKEN || '',
  publicKey: process.env.MERCADOPAGO_PUBLIC_KEY || '',
  webhookSecret: process.env.MERCADOPAGO_WEBHOOK_SECRET || '',
  base: (process.env.MERCADOPAGO_API_BASE || 'https://api.mercadopago.com').replace(/\/$/, ''),
  transparenteToken: process.env.MERCADOPAGO_TRANSPARENTE_ACCESS_TOKEN || '',
  transparentePublicKey: process.env.MERCADOPAGO_TRANSPARENTE_PUBLIC_KEY || '',
  transparenteWebhookSecret: process.env.MERCADOPAGO_TRANSPARENTE_WEBHOOK_SECRET || '',
});
const transparenteConfigurado = () => !!cfg().transparenteToken;
const configurado = () => !!cfg().token;
async function mpFetch(caminho, opcoes = {}, tokenForcado) {
  const { base } = cfg();
  const token = tokenForcado || cfg().token;
  const r = await fetch(base + caminho, {
    ...opcoes,
    headers: { 'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json', ...(opcoes.headers || {}) },
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error('Mercado Pago recusou: ' + ((j && j.message) || ('HTTP ' + r.status))); e.status = r.status; e.detalhe = j; throw e; }
  return j;
}
// Pix direto (QR Code + Copia e Cola) via Payments API.
async function criarPix({ valor, descricao, email, nome, cpf, transacaoId, expiraEm, notificationUrl }) {
  return mpFetch('/v1/payments', {
    method: 'POST',
    headers: { 'X-Idempotency-Key': transacaoId },
    body: JSON.stringify({
      transaction_amount: +valor,
      description: descricao,
      payment_method_id: 'pix',
      external_reference: transacaoId,
      notification_url: notificationUrl,
      date_of_expiration: expiraEm,
      payer: { email, first_name: (nome || '').split(' ')[0] || 'Atleta', identification: cpf ? { type: 'CPF', number: cpf } : undefined },
    }),
  });
}
// Cartão de crédito + parcelamento via Checkout Pro (preferência oficial).
async function criarPreferencia({ valor, descricao, email, transacaoId, notificationUrl, backUrl, somentePix }) {
  return mpFetch('/checkout/preferences', {
    method: 'POST',
    headers: { 'X-Idempotency-Key': transacaoId },
    body: JSON.stringify({
      items: [{ title: descricao, quantity: 1, unit_price: +valor, currency_id: 'BRL' }],
      payer: { email },
      external_reference: transacaoId,
      notification_url: notificationUrl,
      back_urls: { success: backUrl, pending: backUrl, failure: backUrl },
      auto_return: 'approved',
      payment_methods: somentePix
        ? { excluded_payment_types: [{ id: 'credit_card' }, { id: 'debit_card' }, { id: 'ticket' }, { id: 'atm' }, { id: 'prepaid_card' }] }
        : { excluded_payment_types: [{ id: 'ticket' }], installments: 12 },
    }),
  });
}
// ---- Checkout Transparente: API de Orders (POST /v1/orders) ----
// Pix: QR Code + Copia e Cola na própria página, sem sair do site.
async function criarOrdemPix({ valor, descricao, email, nome, cpf, transacaoId }) {
  return mpFetch('/v1/orders', {
    method: 'POST',
    headers: { 'X-Idempotency-Key': transacaoId },
    body: JSON.stringify({
      type: 'online', processing_mode: 'automatic',
      total_amount: (+valor).toFixed(2), external_reference: transacaoId,
      description: String(descricao || '').slice(0, 150),
      payer: { email, first_name: (nome || '').split(' ')[0] || 'Atleta',
        identification: cpf ? { type: 'CPF', number: cpf } : undefined },
      transactions: { payments: [{ amount: (+valor).toFixed(2), expiration_time: 'P1D',
        payment_method: { id: 'pix', type: 'bank_transfer' } }] },
    }),
  }, cfg().transparenteToken);
}
// Cartão: recebe SÓ o token gerado no navegador pelo SDK oficial do MP
// (dados do cartão nunca passam pelo nosso servidor).
async function criarOrdemCartao({ valor, descricao, email, nome, cpf, transacaoId, token, paymentMethodId, installments }) {
  return mpFetch('/v1/orders', {
    method: 'POST',
    headers: { 'X-Idempotency-Key': transacaoId },
    body: JSON.stringify({
      type: 'online', processing_mode: 'automatic',
      total_amount: (+valor).toFixed(2), external_reference: transacaoId,
      description: String(descricao || '').slice(0, 150),
      payer: { email, first_name: (nome || '').split(' ')[0] || 'Atleta',
        identification: cpf ? { type: 'CPF', number: cpf } : undefined },
      transactions: { payments: [{ amount: (+valor).toFixed(2),
        payment_method: { id: paymentMethodId, type: 'credit_card', token,
          installments: Math.max(1, Math.min(12, +installments || 1)) } }] },
    }),
  }, cfg().transparenteToken);
}
const consultarOrdem = id => mpFetch('/v1/orders/' + encodeURIComponent(id), {}, cfg().transparenteToken);
const pagamentoDaOrdem = ordem => (((ordem || {}).transactions || {}).payments || [])[0] || {};
const MAPA_ORDEM = { processed: 'Confirmado', accredited: 'Confirmado', approved: 'Confirmado',
  action_required: 'Pendente', waiting_transfer: 'Pendente', pending: 'Pendente',
  in_process: 'Pendente', processing: 'Pendente', created: 'Pendente',
  failed: 'Rejeitado', rejected: 'Rejeitado', cancelled: 'Rejeitado', canceled: 'Rejeitado',
  expired: 'Rejeitado', refunded: 'Reembolsado', charged_back: 'Reembolsado' };
// Aplica uma ORDER consultada NA API do MP (webhook HMAC ou polling que
// consulta a API). Retorno de página nunca confirma.
async function sincronizarOrdem(ordem) {
  const pag = pagamentoDaOrdem(ordem);
  const detalhe = String(pag.status_detail || ordem.status_detail || '').toLowerCase();
  const bruto = String(pag.status || ordem.status || '').toLowerCase();
  const status = MAPA_ORDEM[detalhe] || MAPA_ORDEM[bruto] || 'Pendente';
  return sincronizarPagamento({
    id: pag.id || ordem.id, external_reference: ordem.external_reference,
    status: status === 'Confirmado' ? 'approved' : status === 'Rejeitado' ? 'rejected'
      : status === 'Reembolsado' ? 'refunded' : 'pending',
    statusDetalheOrdem: detalhe || bruto,
    transaction_amount: pag.amount != null ? +pag.amount : (ordem.total_amount != null ? +ordem.total_amount : undefined),
    payment_method_id: (pag.payment_method || {}).id || '',
    date_approved: status === 'Confirmado' ? (ordem.last_updated_date || new Date().toISOString()) : undefined,
    _ordemId: ordem.id,
  });
}
const consultarPagamento = id => mpFetch('/v1/payments/' + encodeURIComponent(id));
// Validação de autenticidade do webhook (assinatura HMAC-SHA256 oficial).
function assinaturaValida(req, dataId, secretForcado) {
  const secret = secretForcado || cfg().webhookSecret;
  if (!secret) return false;
  const sig = String(req.headers['x-signature'] || '');
  const partes = Object.fromEntries(sig.split(',').map(p => p.trim().split('=')));
  const ts = partes.ts, v1 = partes.v1;
  if (!ts || !v1 || !dataId) return false;
  // IDs de order (ORD...) entram em minúsculas no manifesto (doc oficial).
  const manifest = `id:${String(dataId).toLowerCase()};request-id:${req.headers['x-request-id'] || ''};ts:${ts};`;
  const esperado = crypto.createHmac('sha256', secret).update(manifest).digest('hex');
  const a = Buffer.from(esperado), b = Buffer.from(v1);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
const MAPA = { approved: 'Confirmado', pending: 'Pendente', in_process: 'Pendente', authorized: 'Pendente', rejected: 'Rejeitado', cancelled: 'Rejeitado', refunded: 'Reembolsado', charged_back: 'Reembolsado' };
// Aplica um pagamento consultado NA API do MP à inscrição vinculada.
// Nunca aprovar por retorno de página: só esta função, com dado da API, confirma.
async function sincronizarPagamento(pagamentoMp) {
  const db = await ler();
  db.pagamentos = db.pagamentos || [];
  const ref = pagamentoMp.external_reference || '';
  let reg = db.pagamentos.find(p => p.id === ref) || db.pagamentos.find(p => String(p.mpPaymentId) === String(pagamentoMp.id));
  if (!reg) return { encontrado: false };
  const antes = reg.status;
  reg.mpPaymentId = String(pagamentoMp.id);
  if (pagamentoMp._ordemId) reg.mpOrderId = String(pagamentoMp._ordemId);
  reg.statusMp = pagamentoMp.statusDetalheOrdem || pagamentoMp.status;
  reg.status = MAPA[pagamentoMp.status] || 'Pendente';
  reg.valor = pagamentoMp.transaction_amount != null ? +pagamentoMp.transaction_amount : reg.valor;
  reg.metodo = (pagamentoMp.payment_method_id || reg.metodo || '').toLowerCase() === 'pix' ? 'Pix' : (reg.metodo || 'Cartão');
  reg.atualizadoEm = new Date().toISOString();
  if (reg.status === 'Confirmado' && !reg.confirmadoEm) reg.confirmadoEm = pagamentoMp.date_approved || reg.atualizadoEm;
  const insc = (db.inscricoes || []).find(i => i.id === reg.inscricaoId);
  if (insc) {
    // Inscrição já confirmada não volta atrás por notificação atrasada.
    if (!(insc.pagamento === 'Confirmado' && reg.status !== 'Confirmado')) {
      insc.pagamento = reg.status;
      if (reg.status === 'Confirmado') insc.pagamentoConfirmadoEm = reg.confirmadoEm;
    }
    insc.transacaoId = reg.id; insc.mpPaymentId = reg.mpPaymentId;
    insc.formaPagamento = reg.metodo; insc.comprovante = 'Mercado Pago #' + reg.mpPaymentId;
    if (insc.pagamento === 'Confirmado') require('./_checkin').garantirCodigo(db, insc);
  }
  await salvar(db);
  // Patrocínio: proposta só vira "paga" aqui, com pagamento consultado na API
  // (webhook HMAC + consulta), nunca pelo retorno à página de sucesso.
  if (reg.tipo === 'patrocinio' && reg.propostaId) {
    try {
      const kv = require('./_kv');
      const proposta = await kv.getJson('proposta/' + reg.propostaId);
      if (proposta && !(proposta.status === 'paga' && reg.status !== 'Confirmado')) {
        proposta.status = reg.status === 'Confirmado' ? 'paga'
          : reg.status === 'Rejeitado' ? 'aceita-pagamento-recusado'
          : reg.status === 'Reembolsado' ? 'reembolsada' : 'aceita-aguardando-pagamento';
        proposta.mpPaymentId = reg.mpPaymentId;
        proposta.metodoPagamento = reg.metodo;
        if (reg.status === 'Confirmado') proposta.pagoEm = reg.confirmadoEm;
        proposta.atualizadoEm = reg.atualizadoEm;
        await kv.putJson('proposta/' + reg.propostaId, proposta);
      }
    } catch (e) { console.error('Falha ao atualizar proposta de patrocínio:', e.message); }
  }
  // Loja da Equipe: pedido só vira "pago" (e o estoque só baixa) aqui,
  // com pagamento consultado na API — nunca pelo retorno à página.
  if (reg.tipo === 'loja' && reg.pedidoId) {
    try {
      await require('./_loja').sincronizarPedidoLoja(reg.pedidoId, reg.status,
        { confirmadoEm: reg.confirmadoEm, mpPaymentId: reg.mpPaymentId, metodo: reg.metodo });
    } catch (e) { console.error('Falha ao atualizar pedido da loja:', e.message); }
  }
  return { encontrado: true, transacaoId: reg.id, status: reg.status, mudou: antes !== reg.status, inscricaoId: reg.inscricaoId, eventoId: reg.eventoId, pedidoId: reg.pedidoId || null };
}
module.exports = { cfg, configurado, transparenteConfigurado, criarPix, criarPreferencia, criarOrdemPix, criarOrdemCartao, consultarOrdem, sincronizarOrdem, pagamentoDaOrdem, consultarPagamento, assinaturaValida, sincronizarPagamento, MAPA };
