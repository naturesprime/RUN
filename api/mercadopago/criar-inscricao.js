// POST /api/mercadopago/criar-inscricao
// Fluxo do atleta: cria inscrição + transação única + cobrança no Mercado Pago.
// Valor SEMPRE do evento no servidor (nunca do navegador). Idempotência:
// header Idempotency-Key repetido (ou mesmo CPF ativo no evento) devolve a
// mesma transação, sem duplicar inscrição nem cobrança.
const crypto = require('crypto');
const { ler, salvar } = require('../_store');
const mp = require('../_mp');
const { ajustarEvento } = require('../_evento-ajustes');
const digitos = v => String(v || '').replace(/\D/g, '');
function cpfValido(v) { const d = digitos(v); if (d.length !== 11 || /^(\d)\1{10}$/.test(d)) return false;
  for (const t of [9, 10]) { let s = 0; for (let i = 0; i < t; i++) s += +d[i] * (t + 1 - i);
    if (((s * 10) % 11) % 10 !== +d[t]) return false; } return true; }
const corpo = req => new Promise(r => { let b = ''; req.on('data', c => b += c); req.on('end', () => { try { r(JSON.parse(b)); } catch (e) { r({}); } }); });
module.exports = async (req, res) => {
  try {
    if (req.method !== 'POST') return res.status(405).json({ erro: 'metodo' });
    if (!mp.configurado()) return res.status(501).json({ ok: false, erro: 'Mercado Pago ainda não configurado: falta MERCADOPAGO_ACCESS_TOKEN nas variáveis de ambiente da Vercel (configuração do dono). Nenhuma cobrança foi criada.' });
    const d = await corpo(req);
    const metodo = d.metodo === 'cartao_transparente' ? 'cartao_transparente'
      : d.metodo === 'cartao' ? 'cartao' : 'pix';
    if (metodo === 'cartao_transparente' && !mp.transparenteConfigurado())
      return res.status(501).json({ erro: 'Cartão no site ainda não ativado (falta a aplicação Checkout Transparente). Use Pix ou pague pela página do Mercado Pago.' });
    if (metodo === 'cartao_transparente' && (!/^[A-Za-z0-9_-]{16,80}$/.test(String(d.cardToken || '')) || !/^[a-z0-9_]{2,30}$/.test(String(d.paymentMethodId || ''))))
      return res.status(400).json({ erro: 'Dados do cartão não foram tokenizados. Confira o cartão e tente de novo.' });
    const cpf = digitos(d.cpf);
    if (!d.eventoId || !String(d.nome || '').trim() || !/.+@.+\..+/.test(d.email || '')) return res.status(400).json({ erro: 'Informe evento, nome completo e e-mail válido.' });
    if (!cpfValido(cpf)) return res.status(400).json({ erro: 'CPF inválido — confira os números.' });
    if (d.consentimento !== true && d.consentimento !== 'on' && d.consentimento !== 'true')
      return res.status(400).json({ erro: 'É preciso aceitar a Política de Privacidade e os Termos de Uso.' });
    const db = await ler();
    db.inscricoes = db.inscricoes || []; db.pagamentos = db.pagamentos || [];
    const evento = ajustarEvento((db.eventos || []).find(e => e.id === d.eventoId));
    if (!evento) return res.status(404).json({ erro: 'Evento não encontrado.' });
    const hoje = new Date().toISOString().slice(0, 10);
    if (!['Publicado', 'Inscrições abertas'].includes(evento.status) || (evento.encerramento && hoje > evento.encerramento))
      return res.status(409).json({ erro: 'Inscrições não estão abertas para este evento.' });
    const distancias = (evento.distancias || []).filter(Boolean);
    if (distancias.length && !distancias.includes(String(d.distancia || '')))
      return res.status(400).json({ erro: 'Escolha a distância da prova: ' + distancias.join(' ou ') + '.' });
    const valor = +evento.valor || 0;
    if (valor <= 0) return res.status(409).json({ erro: 'Evento sem valor de inscrição definido; fale com a organização.' });
    const idem = String(req.headers['idempotency-key'] || '').slice(0, 80);
    const respostaDe = reg => {
      const insc = db.inscricoes.find(i => i.id === reg.inscricaoId);
      return { ok: true, transacaoId: reg.id, numero: insc && insc.numero, evento: evento.nome, valor: reg.valor,
        nome: insc ? insc.nome : '', distancia: insc ? (insc.distancia || '') : '', camiseta: insc ? (insc.camiseta || '') : '',
        status: reg.status, metodo: reg.metodo, expiraEm: reg.expiraEm || null,
        qrCodeBase64: reg.qrCodeBase64 || null, pixCopiaCola: reg.pixCopiaCola || null,
        checkoutUrl: reg.checkoutUrl || null, transparente: !!reg.mpOrderId, jaExistia: true };
    };
    if (idem) { const reg = db.pagamentos.find(p => p.idempotencyKey === idem); if (reg) return res.json(respostaDe(reg)); }
    const existente = db.inscricoes.find(i => i.eventoId === evento.id && digitos(i.cpf) === cpf && i.status !== 'Cancelada');
    if (existente) {
      if (existente.pagamento === 'Confirmado') return res.status(409).json({ erro: 'Este CPF já tem inscrição paga neste evento (nº ' + existente.numero + ').' });
      const reg = db.pagamentos.find(p => p.inscricaoId === existente.id && p.status !== 'Rejeitado'
        && !(p.expiraEm && new Date(p.expiraEm) < new Date()));
      if (reg) return res.json(respostaDe(reg)); // reaproveita cobrança pendente válida, sem duplicar
      var inscricaoReaproveitada = existente; // cobrança expirada/recusada: gera nova p/ mesma inscrição
    }
    const ativas = db.inscricoes.filter(i => i.eventoId === evento.id && i.status !== 'Cancelada').length;
    if ((+evento.vagas || 0) > 0 && ativas >= +evento.vagas) return res.status(409).json({ erro: 'Evento esgotado — sem vagas restantes.' });
    // Vínculo com a conta do atleta: só se houver sessão válida E o CPF/e-mail
    // da inscrição forem os da conta (nunca vincula a conta de outra pessoa).
    let atletaId = null;
    try {
      const A = require('../_atleta');
      const conta = await A.atletaDaSessao(req);
      if (conta && conta.cpf === cpf && conta.email === String(d.email).trim().toLowerCase()) atletaId = conta.id;
    } catch (e) { /* sem sessão: inscrição segue avulsa, vinculada depois por CPF+e-mail */ }
    const transacaoId = crypto.randomUUID();
    const numero = db.inscricoes.reduce((m, i) => Math.max(m, +i.numero || 0), 0) + 1;
    const inscricao = { id: crypto.randomUUID(), numero, eventoId: evento.id, nome: String(d.nome).trim(), cpf,
      telefone: String(d.telefone || ''), email: String(d.email).trim(), equipe: String(d.equipe || ''),
      distancia: String(d.distancia || ''), categoria: String(d.categoria || ''), camiseta: String(d.camiseta || 'M'),
      valor, pagamento: 'Pendente', status: 'Ativa', criadoEm: new Date().toISOString(),
      formaPagamento: metodo === 'pix' ? 'Pix' : 'Cartão', transacaoId, origem: 'site', atletaId,
      consentimento: { aceitoEm: new Date().toISOString(), versaoDocumentos: '2026-12-23' } };
    const expiraEm = new Date(Date.now() + 24 * 3600 * 1000).toISOString();
    const reg = { id: transacaoId, inscricaoId: inscricao.id, eventoId: evento.id, atleta: inscricao.nome,
      valor, metodo: inscricao.formaPagamento, status: 'Pendente', statusMp: 'pending',
      idempotencyKey: idem || transacaoId, criadoEm: inscricao.criadoEm, expiraEm };
    if (typeof inscricaoReaproveitada !== 'undefined' && inscricaoReaproveitada) {
      Object.assign(inscricaoReaproveitada, { nome: inscricao.nome, telefone: inscricao.telefone,
        email: inscricao.email, equipe: inscricao.equipe, distancia: inscricao.distancia,
        camiseta: inscricao.camiseta, valor, pagamento: 'Pendente',
        formaPagamento: inscricao.formaPagamento, transacaoId });
      reg.inscricaoId = inscricaoReaproveitada.id;
      inscricao.id = inscricaoReaproveitada.id; inscricao.numero = inscricaoReaproveitada.numero;
    } else db.inscricoes.push(inscricao);
    db.pagamentos.push(reg);
    await salvar(db); // inscrição e transação existem ANTES da cobrança
    const origem = 'https://' + (req.headers.host || 'natures-prime-run.vercel.app');
    try {
      if (metodo === 'pix' && mp.transparenteConfigurado()) {
        try {
          const ordem = await mp.criarOrdemPix({ valor, descricao: 'Inscrição ' + evento.nome,
            email: inscricao.email, nome: inscricao.nome, cpf, transacaoId });
          const pag = mp.pagamentoDaOrdem(ordem); const pm = pag.payment_method || {};
          if (!pm.qr_code) throw new Error('Mercado Pago não devolveu o QR Code Pix');
          reg.mpOrderId = String(ordem.id); reg.mpPaymentId = String(pag.id || ordem.id);
          reg.qrCodeBase64 = pm.qr_code_base64 || null; reg.pixCopiaCola = pm.qr_code;
          reg.statusMp = pag.status_detail || pag.status || 'waiting_transfer';
          const inscReal = db.inscricoes.find(i => i.id === reg.inscricaoId);
          if (inscReal) inscReal.mpPaymentId = reg.mpPaymentId;
        } catch (ePix) {
          // Transparente recusou: fallback Checkout Pro Pix (página do MP).
          console.error('Pix transparente recusado, usando Checkout Pro Pix:', ePix.message);
          const pref = await mp.criarPreferencia({ valor, descricao: 'Inscrição ' + evento.nome, email: inscricao.email,
            transacaoId, notificationUrl: origem + '/api/mercadopago/webhook', somentePix: true,
            backUrl: origem + '/inscricao.html?transacao=' + transacaoId });
          reg.mpPreferenceId = String(pref.id); reg.checkoutUrl = pref.init_point || pref.sandbox_init_point || null;
          if (!reg.checkoutUrl) throw ePix;
        }
      } else if (metodo === 'pix') {
        try {
          const p = await mp.criarPix({ valor, descricao: 'Inscrição ' + evento.nome, email: inscricao.email,
            nome: inscricao.nome, cpf, transacaoId, expiraEm, notificationUrl: origem + '/api/mercadopago/webhook' });
          const td = (p.point_of_interaction && p.point_of_interaction.transaction_data) || {};
          reg.mpPaymentId = String(p.id); reg.qrCodeBase64 = td.qr_code_base64 || null; reg.pixCopiaCola = td.qr_code || null;
          const inscReal2 = db.inscricoes.find(i => i.id === reg.inscricaoId);
          if (inscReal2) inscReal2.mpPaymentId = reg.mpPaymentId;
        } catch (ePix) {
          // Aplicação Checkout Pro recusa Pix direto (Unauthorized use of live
          // credentials): gera Pix pela página oficial do Mercado Pago.
          console.error('Pix direto recusado, usando Checkout Pro Pix:', ePix.message);
          const pref = await mp.criarPreferencia({ valor, descricao: 'Inscrição ' + evento.nome, email: inscricao.email,
            transacaoId, notificationUrl: origem + '/api/mercadopago/webhook', somentePix: true,
            backUrl: origem + '/inscricao.html?transacao=' + transacaoId });
          reg.mpPreferenceId = String(pref.id); reg.checkoutUrl = pref.init_point || pref.sandbox_init_point || null;
          if (!reg.checkoutUrl) throw ePix;
        }
      } else if (metodo === 'cartao_transparente') {
        const ordem = await mp.criarOrdemCartao({ valor, descricao: 'Inscrição ' + evento.nome,
          email: inscricao.email, nome: inscricao.nome, cpf, transacaoId,
          token: String(d.cardToken), paymentMethodId: String(d.paymentMethodId),
          installments: d.installments });
        const pag = mp.pagamentoDaOrdem(ordem);
        reg.mpOrderId = String(ordem.id); reg.mpPaymentId = String(pag.id || ordem.id);
        reg.statusMp = pag.status_detail || pag.status || ordem.status || 'pending';
        // Sincroniza já com a resposta da API (aprovado/recusado); webhook confirma depois também.
        await salvar(db);
        await mp.sincronizarOrdem(ordem);
        const db3 = await ler(); const reg3 = (db3.pagamentos || []).find(x => x.id === transacaoId);
        if (reg3) { Object.assign(reg, reg3); }
        const insc3 = (db3.inscricoes || []).find(x => x.id === reg.inscricaoId);
        const inscLocal = db.inscricoes.find(x => x.id === reg.inscricaoId);
        if (insc3 && inscLocal) Object.assign(inscLocal, insc3);
        if (reg.status === 'Rejeitado')
          return res.status(402).json({ ok: false, transacaoId,
            erro: 'Cartão recusado pelo Mercado Pago. Confira os dados, tente outro cartão ou pague no Pix.' });
      } else {
        const pref = await mp.criarPreferencia({ valor, descricao: 'Inscrição ' + evento.nome, email: inscricao.email,
          transacaoId, notificationUrl: origem + '/api/mercadopago/webhook',
          backUrl: origem + '/inscricao.html?transacao=' + transacaoId });
        reg.mpPreferenceId = String(pref.id); reg.checkoutUrl = pref.init_point || pref.sandbox_init_point || null;
      }
    } catch (e) {
      reg.status = 'Rejeitado'; reg.erro = String(e.message || e);
      // Detalhe do Mercado Pago (sem credenciais) para diagnóstico nos logs e na resposta.
      const causas = ((e.detalhe && e.detalhe.cause) || []).map(c => (c.code ? c.code + ': ' : '') + (c.description || '')).filter(Boolean).join('; ');
      reg.erroDetalhe = causas || null;
      console.error('Mercado Pago recusou cobrança', e.status || '', reg.erro, causas);
      await salvar(db);
      return res.status(502).json({ ok: false, transacaoId, detalhe: reg.erro + (causas ? ' (' + causas + ')' : ''),
        erro: 'Não foi possível gerar a cobrança no Mercado Pago. Sua inscrição ficou registrada como pendente; tente novamente ou fale com a organização.' });
    }
    await salvar(db);
    const r = respostaDe(reg); delete r.jaExistia;
    return res.status(201).json(r);
  } catch (e) { return res.status(500).json({ erro: String(e && e.message || e) }); }
};
