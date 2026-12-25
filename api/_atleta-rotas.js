// Rotas da Área do Atleta (handlers). Um único arquivo de função
// (api/atleta/[acao].js) para respeitar o limite de funções do plano.
const crypto = require('crypto');
const A = require('./_atleta');
const { autenticado } = require('./_auth');
const emailSvc = require('./_email');
const C = require('./_checkin');
const ST = require('./_strava');
const RES = require('./_resultados');
const RANK = require('./_ranking');
const PUSH = require('./_push');
const CRM = require('./_crm');
// Garante código de check-in das inscrições confirmadas do atleta e
// anexa o QR (SVG) ao resumo. Salva só se gerou algum código novo.
async function comCheckin(db, lista) {
  let gerou = false;
  for (const i of lista) if (C.garantirCodigo(db, i)) gerou = true;
  if (gerou) await A.salvar(db);
  const resumos = [];
  for (const i of lista) {
    const r = A.inscricaoResumo(db, i);
    r.checkinQrSvg = r.checkinCodigo ? await C.qrSvg(r.checkinCodigo) : null;
    resumos.push(r);
  }
  return resumos;
}
const VERSAO_DOCUMENTOS = '2026-12-23';

const cadastro = async (req, res) => {
  try {
    if (req.method !== 'POST') return res.status(405).json({ erro: 'metodo' });
    const d = await A.corpo(req);
    if (A.temIdInjetado(req, d)) return res.status(400).json({ erro: 'Requisição inválida.' });
    const nome = A.texto(d.nome, 120);
    const cpf = A.digitos(d.cpf);
    const email = A.emailNorm(d.email);
    const senha = String(d.senha || '');
    if (nome.length < 3) return res.status(400).json({ erro: 'Informe o nome completo.' });
    if (!A.cpfValido(cpf)) return res.status(400).json({ erro: 'CPF inválido — confira os números.' });
    if (!/.+@.+\..+/.test(email)) return res.status(400).json({ erro: 'E-mail inválido.' });
    if (senha.length < 8) return res.status(400).json({ erro: 'A senha precisa ter pelo menos 8 caracteres.' });
    if (d.consentimento !== true && d.consentimento !== 'on' && d.consentimento !== 'true')
      return res.status(400).json({ erro: 'É preciso aceitar a Política de Privacidade e os Termos de Uso para criar a conta.' });
    if (await A.atletaPorEmail(email))
      return res.status(409).json({ erro: 'Já existe uma conta com este e-mail. Faça login.' });
    if (await A.atletaPorCpf(cpf))
      return res.status(409).json({ erro: 'Já existe uma conta com este CPF. Faça login.' });
    const existentes = await A.kv.listar('atleta/');
    const numero = 'NPR-' + String(existentes.reduce((m, r) =>
      Math.max(m, parseInt(String(r.valor.numero || '').replace(/\D/g, ''), 10) || 0), 0) + 1).padStart(6, '0');
    const atleta = {
      id: crypto.randomUUID(), numero, nome, cpf, email,
      rg: A.texto(d.rg, 30), nascimento: A.texto(d.nascimento, 10),
      sexo: ['F', 'M', 'Outro'].includes(d.sexo) ? d.sexo : '',
      apelido: A.texto(d.apelido, 60), equipe: A.texto(d.equipe, 80) || "Nature's Prime Run",
      cidade: A.texto(d.cidade, 80), estado: A.texto(d.estado, 2).toUpperCase(),
      telefone: A.texto(d.telefone, 30),
      camiseta: ['P', 'M', 'G', 'GG', 'XG'].includes(d.camiseta) ? d.camiseta : 'M',
      foto: null, senhaHash: A.hashSenha(senha),
      cardToken: crypto.randomBytes(24).toString('base64url'),
      ativo: true, criadoEm: new Date().toISOString(),
      emailVerificado: false,
      consentimento: { aceitoEm: new Date().toISOString(), versaoDocumentos: VERSAO_DOCUMENTOS }
    };
    await A.salvarAtleta(atleta);
    await A.indexarAtleta(atleta);
    const verificacao = await enviarTokenEmail(atleta, 'verificacao');
    const token = await A.criarSessao(atleta.id);
    res.setHeader('Set-Cookie', A.cookieSessao(token));
    return res.status(201).json({ ok: true, atleta: A.perfilPublico(atleta), emailVerificacaoEnviado: verificacao.enviado });
  } catch (e) { return res.status(500).json({ erro: String(e && e.message || e) }); }
};

const login = async (req, res) => {
  try {
    if (req.method !== 'POST') return res.status(405).json({ erro: 'metodo' });
    const d = await A.corpo(req);
    const email = A.emailNorm(d.email);
    const senha = String(d.senha || '');
    const ip = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
    const chave = 'tentativa/' + A.hashToken(email + '|' + ip).slice(0, 32);
    const agora = Date.now();
    const tent = await A.kv.getJson(chave);
    if (tent && tent.bloqueadoAte > agora)
      return res.status(429).json({ erro: 'Muitas tentativas. Aguarde alguns minutos e tente novamente.' });
    const atleta = await A.atletaPorEmail(email);
    const ok = atleta && atleta.ativo !== false && A.conferirSenha(senha, atleta.senhaHash);
    if (!ok) {
      const t = tent && tent.ultimaFalha > agora - A.BLOQUEIO_MS ? tent : { falhas: 0, bloqueadoAte: 0 };
      t.falhas += 1;
      t.ultimaFalha = agora;
      if (t.falhas >= A.MAX_TENTATIVAS) { t.bloqueadoAte = agora + A.BLOQUEIO_MS; t.falhas = 0; }
      await A.kv.putJson(chave, t);
      return res.status(401).json({ erro: 'E-mail ou senha incorretos.' });
    }
    await A.kv.delChave(chave);
    const token = await A.criarSessao(atleta.id);
    res.setHeader('Set-Cookie', A.cookieSessao(token));
    return res.json({ ok: true, atleta: A.perfilPublico(atleta) });
  } catch (e) { return res.status(500).json({ erro: String(e && e.message || e) }); }
};

const logout = async (req, res) => {
  try {
    if (req.method !== 'POST') return res.status(405).json({ erro: 'metodo' });
    await A.revogarSessao(A.tokenDoCookie(req));
    res.setHeader('Set-Cookie', A.cookieLimpo());
    return res.json({ ok: true });
  } catch (e) { return res.status(500).json({ erro: String(e && e.message || e) }); }
};

const me = A.comAtleta(async (req, res, db, atleta) => {
  if (req.method !== 'GET') return res.status(405).json({ erro: 'metodo' });
  if (A.temIdInjetado(req, null)) return res.status(400).json({ erro: 'Requisição inválida.' });
  const inscricoes = A.inscricoesDoAtleta(db, atleta);
  const hoje = new Date().toISOString().slice(0, 10);
  const proximas = (await comCheckin(db, inscricoes))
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

const LIVRES = ['apelido', 'equipe', 'cidade', 'estado', 'telefone', 'sexo', 'camiseta'];
const SENSIVEIS = ['nome', 'rg', 'nascimento'];
const perfil = A.comAtleta(async (req, res, db, atleta) => {
  if (req.method !== 'PUT' && req.method !== 'PATCH') return res.status(405).json({ erro: 'metodo' });
  const d = await A.corpo(req);
  if (A.temIdInjetado(req, d) || (d.id !== undefined && d.id !== atleta.id))
    return res.status(403).json({ erro: 'Você só pode alterar o próprio cadastro.' });
  if (d.cpf !== undefined && A.digitos(d.cpf) !== atleta.cpf)
    return res.status(400).json({ erro: 'O CPF não pode ser alterado por aqui. Fale com a organização.' });
  if (d.email !== undefined && A.emailNorm(d.email) !== atleta.email)
    return res.status(400).json({ erro: 'O e-mail de acesso não pode ser alterado por aqui. Fale com a organização.' });
  const mudaSensivel = SENSIVEIS.some(k => d[k] !== undefined && A.texto(d[k], 120) !== String(atleta[k] || ''));
  if (mudaSensivel && !A.conferirSenha(String(d.senhaAtual || ''), atleta.senhaHash))
    return res.status(403).json({ erro: 'Confirme sua senha atual para alterar nome, RG ou nascimento.' });
  for (const k of [...LIVRES, ...SENSIVEIS]) {
    if (d[k] === undefined) continue;
    let v = A.texto(d[k], k === 'nome' ? 120 : 80);
    if (k === 'estado') v = v.slice(0, 2).toUpperCase();
    if (k === 'sexo' && !['F', 'M', 'Outro', ''].includes(v)) continue;
    if (k === 'camiseta' && !['P', 'M', 'G', 'GG', 'XG'].includes(v)) continue;
    if (k === 'nome' && v.length < 3) return res.status(400).json({ erro: 'Informe o nome completo.' });
    atleta[k] = v;
  }
  if (d.foto !== undefined) {
    if (d.foto === null || d.foto === '') atleta.foto = null;
    else if (typeof d.foto === 'string' && /^data:image\/(png|jpeg|webp);base64,/.test(d.foto) && d.foto.length <= 300000)
      atleta.foto = d.foto;
    else return res.status(400).json({ erro: 'Foto inválida ou grande demais (máx. ~200 KB).' });
  }
  atleta.atualizadoEm = new Date().toISOString();
  await A.salvarAtleta(atleta);
  return res.json({ ok: true, atleta: A.perfilPublico(atleta) });
});

const inscricoes = A.comAtleta(async (req, res, db, atleta) => {
  if (req.method !== 'GET') return res.status(405).json({ erro: 'metodo' });
  if (A.temIdInjetado(req, null)) return res.status(403).json({ erro: 'Você só pode ver as próprias inscrições.' });
  const historico = new URL(req.url, 'https://x').searchParams.get('historico') === '1';
  const hoje = new Date().toISOString().slice(0, 10);
  const minhas = A.inscricoesDoAtleta(db, atleta);
  const lista = (await comCheckin(db, minhas))
    .filter(i => historico ? (i.dataEvento && i.dataEvento < hoje) : true)
    .sort((a, b) => String(b.dataEvento).localeCompare(String(a.dataEvento)));
  const oficiais = RES.resultadosDoAtleta(await RES.docResultados(), atleta, minhas);
  for (const i of lista)
    i.resultadoOficial = oficiais.find(r => r.eventoId && r.eventoId === i.eventoId) || null;
  return res.json({ ok: true, inscricoes: lista });
});

const pagamentos = A.comAtleta(async (req, res, db, atleta) => {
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
        comprovante: (p.status === 'Confirmado' || p.status === 'Cancelado') && p.mpPaymentId ? 'Mercado Pago nº ' + p.mpPaymentId : null,
        linkPagamento: pendente ? (p.checkoutUrl || null) : null,
        pixCopiaCola: pendente ? (p.pixCopiaCola || null) : null
      };
    })
    .sort((a, b) => String(b.criadoEm).localeCompare(String(a.criadoEm)));
  return res.json({ ok: true, pagamentos: lista });
});

const carteirinha = A.comAtleta(async (req, res, db, atleta) => {
  if (A.temIdInjetado(req, null)) return res.status(403).json({ erro: 'Você só pode ver a própria carteirinha.' });
  if (req.method === 'POST') {
    const d = await A.corpo(req);
    if (d.acao !== 'rotacionar') return res.status(400).json({ erro: 'Ação inválida.' });
    if (atleta.cardToken) await A.kv.delChave(A.chaveCartao(atleta.cardToken));
    atleta.cardToken = crypto.randomBytes(24).toString('base64url');
    await A.salvarAtleta(atleta);
    await A.kv.putJson(A.chaveCartao(atleta.cardToken), { id: atleta.id });
  } else if (req.method !== 'GET') return res.status(405).json({ erro: 'metodo' });
  if (!atleta.cardToken) {
    atleta.cardToken = crypto.randomBytes(24).toString('base64url');
    await A.salvarAtleta(atleta);
    await A.kv.putJson(A.chaveCartao(atleta.cardToken), { id: atleta.id });
  }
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

const senha = A.comAtleta(async (req, res, db, atleta) => {
  if (req.method !== 'POST') return res.status(405).json({ erro: 'metodo' });
  const d = await A.corpo(req);
  if (A.temIdInjetado(req, d)) return res.status(403).json({ erro: 'Você só pode alterar a própria senha.' });
  if (!A.conferirSenha(String(d.senhaAtual || ''), atleta.senhaHash))
    return res.status(403).json({ erro: 'Senha atual incorreta.' });
  const nova = String(d.novaSenha || '');
  if (nova.length < 8) return res.status(400).json({ erro: 'A nova senha precisa ter pelo menos 8 caracteres.' });
  atleta.senhaHash = A.hashSenha(nova);
  await A.salvarAtleta(atleta);
  await A.revogarSessoesDoAtleta(atleta.id, null);
  const token = await A.criarSessao(atleta.id);
  res.setHeader('Set-Cookie', A.cookieSessao(token));
  return res.json({ ok: true });
});

const validar_carteirinha = async (req, res) => {
  try {
    if (req.method !== 'POST') return res.status(405).json({ erro: 'metodo' });
    if (!(await autenticado(req))) return res.status(403).json({ erro: 'Acesso restrito ao administrador.' });
    const d = await A.corpo(req);
    const codigo = String(d.codigo || '').trim().replace(/^NPR-CARD:/, '');
    if (!codigo) return res.status(400).json({ erro: 'Código não informado.' });
    const ref = await A.kv.getJson(A.chaveCartao(codigo));
    const atleta = ref ? await A.atletaPorId(ref.id) : null;
    if (!atleta || atleta.cardToken !== codigo || atleta.ativo === false)
      return res.status(404).json({ ok: false, erro: 'Carteirinha não reconhecida.' });
    return res.json({
      ok: true, valida: true,
      atleta: { nome: atleta.nome, numero: atleta.numero, equipe: atleta.equipe || '',
        cidade: atleta.cidade || '', estado: atleta.estado || '' }
    });
  } catch (e) { return res.status(500).json({ erro: String(e && e.message || e) }); }
};


// ---- Fase 0: verificação de e-mail, recuperação de senha e LGPD ----
// Tokens temporários de uso único: no servidor fica só o hash, com expiração.
async function enviarTokenEmail(atleta, tipo) {
  const token = crypto.randomBytes(32).toString('base64url');
  const expiraEm = Date.now() + (tipo === 'verificacao' ? 24 : 1) * 3600 * 1000;
  await A.kv.putJson('token-email/' + A.hashToken(token),
    { atletaId: atleta.id, tipo, expiraEm, usado: false });
  const base = process.env.SITE_URL || 'https://natures-prime-run.vercel.app';
  const link = base + '/atleta.html?' + (tipo === 'verificacao' ? 'verificar=' : 'redefinir=') + token;
  return emailSvc.enviar({
    para: atleta.email,
    assunto: tipo === 'verificacao'
      ? "Confirme seu e-mail — Nature's Prime Run"
      : "Redefinir sua senha — Nature's Prime Run",
    texto: (tipo === 'verificacao'
      ? 'Olá! Confirme que este e-mail é seu para liberar o vínculo das suas inscrições:\n'
      : 'Olá! Para criar uma nova senha, acesse o link abaixo (vale por 1 hora):\n')
      + link + '\n\nSe não foi você, ignore esta mensagem.'
  });
}
async function consumirTokenEmail(token, tipo) {
  if (!token) return null;
  const chave = 'token-email/' + A.hashToken(token);
  const reg = await A.kv.getJson(chave);
  if (!reg || reg.tipo !== tipo || reg.usado || reg.expiraEm <= Date.now()) return null;
  reg.usado = true;
  await A.kv.putJson(chave, reg);
  return A.atletaPorId(reg.atletaId);
}

async function limiteEmail(chaveBase) {
  const chave = 'limite-email/' + A.hashToken(chaveBase).slice(0, 32);
  const agora = Date.now(); const reg = await A.kv.getJson(chave);
  const janela = reg && reg.inicio > agora - 3600 * 1000 ? reg : { inicio: agora, n: 0 };
  janela.n += 1; await A.kv.putJson(chave, janela);
  return janela.n <= 3; // máx. 3 envios/hora por e-mail+IP
}
const solicitar_verificacao = A.comAtleta(async (req, res, db, atleta) => {
  if (req.method !== 'POST') return res.status(405).json({ erro: 'metodo' });
  if (atleta.emailVerificado) return res.json({ ok: true, jaVerificado: true });
  const ip = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  if (!(await limiteEmail(atleta.email + '|' + ip)))
    return res.status(429).json({ erro: 'Muitos pedidos. Aguarde uma hora e tente novamente.' });
  const envio = await enviarTokenEmail(atleta, 'verificacao');
  return res.json({ ok: true, enviado: envio.enviado, motivo: envio.motivo || null });
});

const verificar_email = async (req, res) => {
  try {
    if (req.method !== 'POST') return res.status(405).json({ erro: 'metodo' });
    const d = await A.corpo(req);
    const atleta = await consumirTokenEmail(String(d.token || ''), 'verificacao');
    if (!atleta) return res.status(400).json({ erro: 'Link inválido ou expirado. Solicite um novo na sua conta.' });
    atleta.emailVerificado = true;
    await A.salvarAtleta(atleta);
    return res.json({ ok: true });
  } catch (e) { return res.status(500).json({ erro: String(e && e.message || e) }); }
};

const esqueci_senha = async (req, res) => {
  try {
    if (req.method !== 'POST') return res.status(405).json({ erro: 'metodo' });
    const d = await A.corpo(req);
    const atleta = await A.atletaPorEmail(A.emailNorm(d.email));
    // Resposta sempre igual: não revela se o e-mail existe.
    let enviado = false;
    const ip = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
    const dentroLimite = await limiteEmail(A.emailNorm(d.email) + '|' + ip);
    if (dentroLimite && atleta && atleta.ativo !== false)
      enviado = (await enviarTokenEmail(atleta, 'recuperacao')).enviado;
    return res.json({ ok: true, enviado,
      mensagem: 'Se este e-mail tiver conta, enviamos um link para redefinir a senha.' });
  } catch (e) { return res.status(500).json({ erro: String(e && e.message || e) }); }
};

const redefinir_senha = async (req, res) => {
  try {
    if (req.method !== 'POST') return res.status(405).json({ erro: 'metodo' });
    const d = await A.corpo(req);
    const nova = String(d.novaSenha || '');
    if (nova.length < 8) return res.status(400).json({ erro: 'A nova senha precisa ter pelo menos 8 caracteres.' });
    const atleta = await consumirTokenEmail(String(d.token || ''), 'recuperacao');
    if (!atleta) return res.status(400).json({ erro: 'Link inválido ou expirado. Solicite um novo.' });
    atleta.senhaHash = A.hashSenha(nova);
    atleta.emailVerificado = true; // provou posse do e-mail
    await A.salvarAtleta(atleta);
    await A.revogarSessoesDoAtleta(atleta.id, null);
    return res.json({ ok: true });
  } catch (e) { return res.status(500).json({ erro: String(e && e.message || e) }); }
};

// LGPD: exportar meus dados (só os do próprio atleta autenticado).
const exportar_dados = A.comAtleta(async (req, res, db, atleta) => {
  if (req.method !== 'GET') return res.status(405).json({ erro: 'metodo' });
  const inscricoes = A.inscricoesDoAtleta(db, atleta);
  const ids = new Set(inscricoes.map(i => i.id));
  res.setHeader('Content-Disposition', 'attachment; filename="meus-dados-natures-prime-run.json"');
  return res.json({
    exportadoEm: new Date().toISOString(),
    perfil: A.perfilPublico(atleta),
    consentimento: atleta.consentimento || null,
    treinos: await docTreinos(atleta.id),
    strava: ST.statusPublico(await ST.docStrava(atleta.id)),
    notificacoes: PUSH.statusPublico(await PUSH.docPush(atleta.id)),
    mural: await muralDoAtleta(atleta.id),
    pedidosLoja: (await LOJA.docLoja()).pedidos.filter(p => p.atletaId === atleta.id)
      .map(p => LOJA.pedidoPublico(p)),
    rankingAnual: { aparecer: (await docTreinos(atleta.id)).ranking.aparecer === true },
    resultadosOficiais: RES.resultadosDoAtleta(await RES.docResultados(), atleta, inscricoes),
    inscricoes: inscricoes.map(i => A.inscricaoResumo(db, i)),
    pagamentos: (db.pagamentos || []).filter(p => ids.has(p.inscricaoId))
      .map(p => ({ evento: A.inscricaoResumo(db, inscricoes.find(i => i.id === p.inscricaoId)).evento,
        valor: p.valor, metodo: p.metodo, status: p.status,
        criadoEm: p.criadoEm || null, pagoEm: p.confirmadoEm || null }))
  });
});

// LGPD: excluir minha conta. Apaga conta/sessões/índices; inscrições e
// pagamentos são preservados por obrigação legal/fiscal, sem vínculo de conta.
const excluir_conta = A.comAtleta(async (req, res, db, atleta) => {
  if (req.method !== 'POST') return res.status(405).json({ erro: 'metodo' });
  const d = await A.corpo(req);
  if (!A.conferirSenha(String(d.senhaAtual || ''), atleta.senhaHash))
    return res.status(403).json({ erro: 'Confirme sua senha atual para excluir a conta.' });
  await A.revogarSessoesDoAtleta(atleta.id, null);
  const idsMinhasInscricoes = new Set(A.inscricoesDoAtleta(db, atleta).map(i => i.id));
  // LGPD: anonimiza inscrições vinculadas (preserva valores/status por
  // obrigação fiscal, sem nome/CPF/e-mail/telefone).
  for (const i of (db.inscricoes || [])) {
    const minha = i.atletaId === atleta.id ||
      (A.digitos(i.cpf) === atleta.cpf && A.emailNorm(i.email) === atleta.email);
    if (minha) { i.nome = 'Atleta excluído'; delete i.cpf; delete i.email;
      delete i.telefone; delete i.atletaId; i.anonimizadaEm = new Date().toISOString(); }
  }
  if (atleta.cardToken) await A.kv.delChave(A.chaveCartao(atleta.cardToken));
  await A.kv.delChave('atleta-email/' + A.hashToken(atleta.email).slice(0, 40));
  await A.kv.delChave('atleta-cpf/' + A.hashToken(atleta.cpf).slice(0, 40));
  await RES.anonimizarResultadosDoAtleta(atleta.id,
    idsMinhasInscricoes);
  await limparMuralDoAtleta(atleta.id);
  // Loja: anonimiza o comprador (pedido/valor preservados por obrigação fiscal).
  const docLoja = await LOJA.docLoja(); let lojaMudou = false;
  for (const p of docLoja.pedidos) if (p.atletaId === atleta.id) {
    p.comprador = { nome: 'Atleta excluído' }; delete p.atletaId;
    delete p.idempotencyKey; lojaMudou = true;
  }
  if (lojaMudou) await LOJA.salvarDocLoja(docLoja);
  await ST.apagarDocStrava(atleta.id);
  await PUSH.apagarDocPush(atleta.id);
  await A.kv.delChave('treinos/' + atleta.id);
  await A.kv.delChave('atleta/' + atleta.id);
  db.auditoria = db.auditoria || [];
  db.auditoria.push({ tipo: 'exclusao-conta-atleta', atletaNumero: atleta.numero,
    em: new Date().toISOString() });
  await A.salvar(db);
  res.setHeader('Set-Cookie', A.cookieLimpo());
  return res.json({ ok: true });
});

// ---- Registro de Treinos + Desafio Mensal + Metas pessoais ----
// Documento isolado por atleta no KV (treinos/<atletaId>): só a sessão do
// próprio atleta lê/edita. Ranking mostra só nome + km de quem optar por
// aparecer. Desafio atual em desafio/atual, criado/editado só pelo ADM.
const TIPOS_TREINO = ['leve', 'intervalado', 'ritmo', 'longao', 'prova'];
const SENSACOES = ['facil', 'moderado', 'forte'];
const chaveTreinos = id => 'treinos/' + id;
const hojeBR = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());
const arred2 = v => Math.round(v * 100) / 100;

async function docTreinos(atletaId) {
  const d = await A.kv.getJson(chaveTreinos(atletaId));
  return {
    registros: d && Array.isArray(d.registros) ? d.registros : [],
    metas: d && d.metas ? d.metas : { semanalKm: 0, mensalKm: 0 },
    desafio: d && d.desafio ? d.desafio : null,
    desafios: d && d.desafios && typeof d.desafios === 'object' ? d.desafios : {},
    ranking: d && d.ranking ? d.ranking : { aparecer: false },
    tenis: d && Array.isArray(d.tenis) ? d.tenis : []
  };
}
async function salvarDocTreinos(atletaId, doc) { await A.kv.putJson(chaveTreinos(atletaId), doc); }

function inicioSemana(dataStr) { // segunda-feira da semana da data
  const d = new Date(dataStr + 'T12:00:00Z');
  const dia = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - dia);
  return d.toISOString().slice(0, 10);
}
function somaKm(registros, filtro) {
  return arred2(registros.filter(filtro).reduce((t, r) => t + (+r.distanciaKm || 0), 0));
}
const DIA_MS = 24 * 3600 * 1000;
const diaNum = dataStr => Math.floor(Date.parse(dataStr + 'T12:00:00Z') / DIA_MS);
// Sequência (streak): semanas seguidas com >=1 treino e dias seguidos com
// treino. A sequência atual continua "viva" se a semana/dia corrente ainda
// não tem treino mas o período anterior tem (sem punir quem ainda vai treinar).
function sequencia(registros, chaveFn, passo, atual) {
  const periodos = [...new Set(registros.map(r => chaveFn(r.data)))].sort((a, b) => a - b);
  if (!periodos.length) return { atual: 0, recorde: 0, viva: false };
  let recorde = 1, corrida = 1;
  for (let i = 1; i < periodos.length; i++) {
    corrida = periodos[i] === periodos[i - 1] + passo ? corrida + 1 : 1;
    if (corrida > recorde) recorde = corrida;
  }
  const ultimo = periodos[periodos.length - 1];
  let atualSeq = 0;
  if (ultimo === atual || ultimo === atual - passo) {
    atualSeq = 1;
    for (let i = periodos.length - 1; i > 0 && periodos[i - 1] === periodos[i] - passo; i--) atualSeq++;
  }
  return { atual: atualSeq, recorde, viva: atualSeq > 0 && ultimo === atual - passo };
}
function streakTreinos(doc) {
  const hoje = hojeBR();
  const semanaAtual = diaNum(inicioSemana(hoje));
  return {
    semanas: sequencia(doc.registros, d => diaNum(inicioSemana(d)), 7, semanaAtual),
    dias: sequencia(doc.registros, diaNum, 1, diaNum(hoje))
  };
}
// Tênis: km total = km inicial + soma dos treinos registrados com ele.
function tenisResumo(doc) {
  return (doc.tenis || []).map(t => {
    const kmTreinos = somaKm(doc.registros, r => r.tenisId === t.id);
    const kmTotal = arred2((+t.kmInicial || 0) + kmTreinos);
    const meta = +t.metaTrocaKm || 600;
    return { id: t.id, nome: t.nome, kmInicial: +t.kmInicial || 0, metaTrocaKm: meta,
      aposentado: t.aposentado === true, criadoEm: t.criadoEm || null,
      aposentadoEm: t.aposentadoEm || null, kmTreinos, kmTotal,
      pct: Math.min(100, Math.round(kmTotal / meta * 100)),
      status: t.aposentado ? 'aposentado' : kmTotal >= meta ? 'trocar'
        : kmTotal >= meta * 0.8 ? 'atencao' : 'ok' };
  });
}
function resumoTreinos(doc) {
  const hoje = hojeBR(), mes = hoje.slice(0, 7), seg = inicioSemana(hoje);
  return {
    semanaKm: somaKm(doc.registros, r => r.data >= seg && r.data <= hoje),
    mesKm: somaKm(doc.registros, r => r.data.slice(0, 7) === mes),
    totalKm: somaKm(doc.registros, () => true),
    totalTreinos: doc.registros.length,
    streak: streakTreinos(doc)
  };
}
async function limiteEscrita(atletaId) {
  const chave = 'limite-treino/' + A.hashToken(atletaId).slice(0, 32);
  const agora = Date.now(); const reg = await A.kv.getJson(chave);
  const janela = reg && reg.inicio > agora - 3600 * 1000 ? reg : { inicio: agora, n: 0 };
  janela.n += 1; await A.kv.putJson(chave, janela);
  return janela.n <= 60; // máx. 60 escritas/hora por atleta
}
function validarTreino(d, doc) {
  const data = A.texto(d.data, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(data) || isNaN(Date.parse(data + 'T12:00:00Z')))
    return { erro: 'Data inválida.' };
  if (data > hojeBR()) return { erro: 'A data do treino não pode ser no futuro.' };
  const limiteAntigo = new Date(Date.now() - 2 * 365 * 24 * 3600 * 1000).toISOString().slice(0, 10);
  if (data < limiteAntigo) return { erro: 'Data muito antiga (máx. 2 anos atrás).' };
  const distanciaKm = Math.round((+d.distanciaKm) * 100) / 100;
  if (!(distanciaKm >= 0.1 && distanciaKm <= 200))
    return { erro: 'Distância precisa estar entre 0,1 e 200 km.' };
  const tempoSeg = Math.round(+d.tempoSeg);
  if (!(tempoSeg >= 60 && tempoSeg <= 24 * 3600))
    return { erro: 'Tempo precisa estar entre 1 minuto e 24 horas.' };
  const paceSegKm = tempoSeg / distanciaKm;
  if (paceSegKm < 90 || paceSegKm > 25 * 60)
    return { erro: 'Pace fora do plausível (1:30 a 25:00 min/km). Confira distância e tempo.' };
  if (!TIPOS_TREINO.includes(d.tipo)) return { erro: 'Tipo de treino inválido.' };
  if (!SENSACOES.includes(d.sensacao)) return { erro: 'Sensação inválida.' };
  let tenisId = null;
  if (d.tenisId) {
    const tenis = (doc && doc.tenis || []).find(t => t.id === String(d.tenisId));
    if (!tenis) return { erro: 'Tênis não encontrado.' };
    if (tenis.aposentado) return { erro: 'Esse tênis está aposentado. Reative ou escolha outro.' };
    tenisId = tenis.id;
  }
  return { treino: {
    id: crypto.randomUUID(), data, distanciaKm, tempoSeg,
    tipo: d.tipo, sensacao: d.sensacao, tenisId,
    observacao: A.texto(d.observacao, 200), criadoEm: new Date().toISOString()
  } };
}

const treinos = A.comAtleta(async (req, res, db, atleta) => {
  if (A.temIdInjetado(req, null)) return res.status(403).json({ erro: 'Você só pode ver os próprios treinos.' });
  const doc = await docTreinos(atleta.id);
  const muralDoc = await docMural();
  const resposta = () => ({ ok: true,
    muralTreinoIds: muralDoc.itens.filter(i => i.atletaId === atleta.id && i.tipo === 'treino').map(i => i.refId),
    registros: doc.registros.slice().sort((a, b) => b.data.localeCompare(a.data)),
    metas: doc.metas, resumo: resumoTreinos(doc), tenis: tenisResumo(doc) });
  if (req.method === 'GET') return res.json(resposta());
  if (req.method !== 'POST') return res.status(405).json({ erro: 'metodo' });
  const d = await A.corpo(req);
  if (A.temIdInjetado(req, d)) return res.status(403).json({ erro: 'Você só pode alterar os próprios treinos.' });
  if (!(await limiteEscrita(atleta.id)))
    return res.status(429).json({ erro: 'Muitas alterações. Aguarde um pouco e tente novamente.' });
  if (d.acao === 'criar') {
    if (doc.registros.length >= 1000) return res.status(400).json({ erro: 'Limite de registros atingido.' });
    const v = validarTreino(d, doc);
    if (v.erro) return res.status(400).json({ erro: v.erro });
    doc.registros.push(v.treino);
  } else if (d.acao === 'apagar') {
    const antes = doc.registros.length;
    doc.registros = doc.registros.filter(r => r.id !== String(d.id || ''));
    if (doc.registros.length === antes) return res.status(404).json({ erro: 'Treino não encontrado.' });
    await removerMuralPorRef(atleta.id, 'treino', String(d.id || ''));
  } else if (d.acao === 'metas') {
    const semanalKm = Math.round((+d.semanalKm) * 10) / 10;
    const mensalKm = Math.round((+d.mensalKm) * 10) / 10;
    if (!(semanalKm >= 0 && semanalKm <= 500) || !(mensalKm >= 0 && mensalKm <= 2000))
      return res.status(400).json({ erro: 'Meta fora do plausível.' });
    doc.metas = { semanalKm, mensalKm };
  } else if (d.acao === 'tenis-criar') {
    if (doc.tenis.length >= 50) return res.status(400).json({ erro: 'Limite de tênis cadastrados atingido.' });
    const nome = A.texto(d.nome, 60);
    if (nome.length < 2) return res.status(400).json({ erro: 'Informe o nome/modelo do tênis.' });
    const kmInicial = Math.round((+d.kmInicial || 0) * 10) / 10;
    if (!(kmInicial >= 0 && kmInicial <= 5000))
      return res.status(400).json({ erro: 'Km inicial precisa estar entre 0 e 5000.' });
    const metaTrocaKm = d.metaTrocaKm === undefined || d.metaTrocaKm === '' || d.metaTrocaKm === null
      ? 600 : Math.round(+d.metaTrocaKm);
    if (!(metaTrocaKm >= 100 && metaTrocaKm <= 2000))
      return res.status(400).json({ erro: 'Meta de troca precisa estar entre 100 e 2000 km.' });
    doc.tenis.push({ id: crypto.randomUUID(), nome, kmInicial, metaTrocaKm,
      aposentado: false, criadoEm: new Date().toISOString(), aposentadoEm: null });
  } else if (d.acao === 'tenis-aposentar' || d.acao === 'tenis-reativar') {
    const tenis = doc.tenis.find(t => t.id === String(d.id || ''));
    if (!tenis) return res.status(404).json({ erro: 'Tênis não encontrado.' });
    tenis.aposentado = d.acao === 'tenis-aposentar';
    tenis.aposentadoEm = tenis.aposentado ? new Date().toISOString() : null;
  } else return res.status(400).json({ erro: 'Ação inválida.' });
  await salvarDocTreinos(atleta.id, doc);
  return res.json(resposta());
});

async function desafioAtual() { return A.kv.getJson('desafio/atual'); }
async function montarDesafio(atleta) {
  const desafio = await desafioAtual();
  if (!desafio || desafio.ativo === false) return { desafio: null };
  const doc = await docTreinos(atleta.id);
  const participo = !!(doc.desafio && doc.desafio.desafioId === desafio.id && doc.desafio.participa);
  const aparecer = participo && doc.desafio.aparecer === true;
  const meuKm = somaKm(doc.registros, r => r.data.slice(0, 7) === desafio.mes);
  const ranking = [];
  if (participo) {
    const docs = await A.kv.listar('treinos/');
    for (const item of docs) {
      const outro = item.valor || {};
      if (!outro.desafio || outro.desafio.desafioId !== desafio.id ||
          !outro.desafio.participa || outro.desafio.aparecer !== true) continue;
      const km = somaKm(Array.isArray(outro.registros) ? outro.registros : [],
        r => r.data.slice(0, 7) === desafio.mes);
      const donoId = item.chave.slice('treinos/'.length);
      const dono = await A.atletaPorId(donoId);
      if (!dono || dono.ativo === false) continue;
      ranking.push({ nome: dono.apelido || dono.nome, km, completo: km >= desafio.metaKm,
        eu: donoId === atleta.id });
    }
    ranking.sort((a, b) => b.km - a.km);
  }
  const muralDoc = await docMural();
  return {
    muralPublicado: muralDoc.itens.some(i => i.atletaId === atleta.id && i.tipo === 'desafio' && i.refId === desafio.id),
    desafio: { id: desafio.id, nome: desafio.nome, mes: desafio.mes,
      metaKm: desafio.metaKm, descricao: desafio.descricao || '' },
    participo, aparecer, meuKm,
    completo: meuKm >= desafio.metaKm,
    ranking: ranking.slice(0, 100)
  };
}
const desafio = A.comAtleta(async (req, res, db, atleta) => {
  if (A.temIdInjetado(req, null)) return res.status(403).json({ erro: 'Requisição inválida.' });
  if (req.method === 'GET') return res.json({ ok: true, ...(await montarDesafio(atleta)) });
  if (req.method !== 'POST') return res.status(405).json({ erro: 'metodo' });
  const d = await A.corpo(req);
  if (A.temIdInjetado(req, d)) return res.status(403).json({ erro: 'Requisição inválida.' });
  const atual = await desafioAtual();
  if (!atual || atual.ativo === false) return res.status(400).json({ erro: 'Nenhum desafio ativo no momento.' });
  if (!(await limiteEscrita(atleta.id)))
    return res.status(429).json({ erro: 'Muitas alterações. Aguarde um pouco e tente novamente.' });
  const doc = await docTreinos(atleta.id);
  doc.desafio = { desafioId: atual.id, participa: d.participa === true,
    aparecer: d.participa === true && d.aparecer === true,
    atualizadoEm: new Date().toISOString() };
  doc.desafios = doc.desafios || {};
  doc.desafios[atual.id] = { participa: doc.desafio.participa,
    aparecer: doc.desafio.aparecer, nome: atual.nome, mes: atual.mes,
    metaKm: atual.metaKm, atualizadoEm: doc.desafio.atualizadoEm };
  await salvarDocTreinos(atleta.id, doc);
  if (!doc.desafio.participa) await removerMuralPorRef(atleta.id, 'desafio', atual.id);
  return res.json({ ok: true, ...(await montarDesafio(atleta)) });
});

// ADM cria/edita o desafio do mês (sessão ADM, mesma do painel).
const desafio_adm = async (req, res) => {
  try {
    if (!(await autenticado(req))) return res.status(403).json({ erro: 'Acesso restrito ao administrador.' });
    if (req.method === 'GET') return res.json({ ok: true, desafio: await desafioAtual() });
    if (req.method !== 'POST') return res.status(405).json({ erro: 'metodo' });
    const d = await A.corpo(req);
    const nome = A.texto(d.nome, 80);
    const mes = A.texto(d.mes, 7);
    const metaKm = Math.round((+d.metaKm) * 10) / 10;
    if (nome.length < 3) return res.status(400).json({ erro: 'Informe o nome do desafio.' });
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(mes)) return res.status(400).json({ erro: 'Mês inválido (AAAA-MM).' });
    if (!(metaKm >= 1 && metaKm <= 2000)) return res.status(400).json({ erro: 'Meta precisa estar entre 1 e 2000 km.' });
    const anterior = await desafioAtual();
    const mesmo = anterior && anterior.mes === mes;
    const novo = {
      id: mesmo ? anterior.id : crypto.randomUUID(),
      nome, mes, metaKm, descricao: A.texto(d.descricao, 300),
      ativo: d.ativo !== false,
      criadoEm: mesmo ? anterior.criadoEm : new Date().toISOString(),
      atualizadoEm: new Date().toISOString()
    };
    if (anterior && !mesmo) {
      const hist = await A.kv.getJson('desafio/historico');
      const lista = hist && Array.isArray(hist.desafios) ? hist.desafios : [];
      if (!lista.some(x => x.id === anterior.id)) {
        lista.push(anterior);
        await A.kv.putJson('desafio/historico', { desafios: lista.slice(-60) });
      }
    }
    await A.kv.putJson('desafio/atual', novo);
    return res.json({ ok: true, desafio: novo });
  } catch (e) { return res.status(500).json({ erro: String(e && e.message || e) }); }
};


// ---- Treinão da Equipe (confirmação de presença gratuita) ----
// Documento único no KV (treinoes/equipe): treinões + confirmações.
// Atleta vê só nome dos confirmados; ADM vê contato. Sem inscrição paga.
const agoraBR = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Sao_Paulo',
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })
  .format(new Date()).replace(' ', 'T');
async function docTreinoes() {
  const d = await A.kv.getJson('treinoes/equipe');
  return { treinoes: d && Array.isArray(d.treinoes) ? d.treinoes : [] };
}
async function salvarDocTreinoes(doc) { await A.kv.putJson('treinoes/equipe', doc); }
const confirmadosDe = t => (t.confirmacoes || []).filter(c => c.status === 'confirmado');
const esperaDe = t => (t.confirmacoes || []).filter(c => c.status === 'espera')
  .sort((a, b) => String(a.confirmadoEm).localeCompare(String(b.confirmadoEm)));
function promoverEspera(t) {
  if (!t.vagas) return;
  let livres = t.vagas - confirmadosDe(t).length;
  for (const c of esperaDe(t)) {
    if (livres <= 0) break;
    c.status = 'confirmado'; c.promovidoEm = new Date().toISOString(); livres--;
  }
}
function treinaoParaAtleta(t, atletaId) {
  const conf = confirmadosDe(t), esp = esperaDe(t);
  const minha = (t.confirmacoes || []).find(c => c.atletaId === atletaId) || null;
  return {
    id: t.id, titulo: t.titulo, dataHora: t.dataHora, local: t.local,
    distancias: t.distancias, ritmo: t.ritmo, vagas: t.vagas || 0,
    descricao: t.descricao || '', status: t.status,
    confirmados: conf.length, espera: esp.length,
    vagasRestantes: t.vagas ? Math.max(0, t.vagas - conf.length) : null,
    nomesConfirmados: conf.map(c => c.nome),
    minhaSituacao: minha ? minha.status : null,
    minhaPosicaoEspera: minha && minha.status === 'espera'
      ? esp.findIndex(c => c.atletaId === atletaId) + 1 : null,
    presencaMarcada: !!(minha && minha.presencaEm)
  };
}
function validarTreinao(d) {
  const titulo = A.texto(d.titulo, 100);
  const dataHora = A.texto(d.dataHora, 16);
  const local = A.texto(d.local, 160);
  if (titulo.length < 3) return { erro: 'Informe o título do treinão.' };
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(dataHora) || isNaN(Date.parse(dataHora)))
    return { erro: 'Data/hora inválida.' };
  if (local.length < 3) return { erro: 'Informe o local / ponto de encontro.' };
  const vagas = d.vagas === '' || d.vagas == null ? 0 : Math.round(+d.vagas);
  if (!(vagas >= 0 && vagas <= 5000)) return { erro: 'Vagas precisa ser 0 (sem limite) ou até 5000.' };
  return { dados: { titulo, dataHora, local, vagas,
    distancias: A.texto(d.distancias, 80), ritmo: A.texto(d.ritmo, 80),
    descricao: A.texto(d.descricao, 500) } };
}

const treinoes = A.comAtleta(async (req, res, db, atleta) => {
  if (A.temIdInjetado(req, null)) return res.status(403).json({ erro: 'Requisição inválida.' });
  const doc = await docTreinoes();
  const agora = agoraBR();
  const proximos = doc.treinoes
    .filter(t => t.dataHora >= agora.slice(0, 10) + 'T00:00')
    .sort((a, b) => a.dataHora.localeCompare(b.dataHora));
  if (req.method === 'GET')
    return res.json({ ok: true, treinoes: proximos.map(t => treinaoParaAtleta(t, atleta.id)) });
  if (req.method !== 'POST') return res.status(405).json({ erro: 'metodo' });
  const d = await A.corpo(req);
  if (A.temIdInjetado(req, d)) return res.status(403).json({ erro: 'Requisição inválida.' });
  if (!(await limiteEscrita(atleta.id)))
    return res.status(429).json({ erro: 'Muitas alterações. Aguarde um pouco e tente novamente.' });
  const t = doc.treinoes.find(x => x.id === String(d.treinoId || ''));
  if (!t) return res.status(404).json({ erro: 'Treinão não encontrado.' });
  t.confirmacoes = t.confirmacoes || [];
  if (d.acao === 'confirmar') {
    if (t.status !== 'ativo') return res.status(400).json({ erro: 'Este treinão foi cancelado.' });
    if (t.dataHora < agora) return res.status(400).json({ erro: 'Este treinão já aconteceu.' });
    if (t.confirmacoes.some(c => c.atletaId === atleta.id))
      return res.json({ ok: true, treinao: treinaoParaAtleta(t, atleta.id), jaConfirmado: true });
    const lotado = t.vagas > 0 && confirmadosDe(t).length >= t.vagas;
    t.confirmacoes.push({ atletaId: atleta.id, nome: atleta.apelido || atleta.nome,
      nomeCompleto: atleta.nome, numero: atleta.numero || '',
      telefone: atleta.telefone || '', email: atleta.email || '',
      status: lotado ? 'espera' : 'confirmado',
      confirmadoEm: new Date().toISOString(), presencaEm: null });
  } else if (d.acao === 'cancelar') {
    const antes = t.confirmacoes.length;
    const minha = t.confirmacoes.find(c => c.atletaId === atleta.id);
    if (minha && minha.presencaEm)
      return res.status(400).json({ erro: 'Sua presença já foi marcada neste treinão.' });
    t.confirmacoes = t.confirmacoes.filter(c => c.atletaId !== atleta.id);
    if (t.confirmacoes.length === antes)
      return res.status(404).json({ erro: 'Você não estava confirmado neste treinão.' });
    promoverEspera(t);
  } else return res.status(400).json({ erro: 'Ação inválida.' });
  t.atualizadoEm = new Date().toISOString();
  await salvarDocTreinoes(doc);
  return res.json({ ok: true, treinao: treinaoParaAtleta(t, atleta.id) });
});

// ADM: criar/editar/cancelar treinão, ver confirmados (com contato) e
// marcar presença na lista ou pelo QR da carteirinha (NPR-CARD:<token>).
const treinoes_adm = async (req, res) => {
  try {
    if (!(await autenticado(req))) return res.status(403).json({ erro: 'Acesso restrito ao administrador.' });
    const doc = await docTreinoes();
    if (req.method === 'GET') {
      const lista = doc.treinoes.slice()
        .sort((a, b) => b.dataHora.localeCompare(a.dataHora))
        .map(t => ({ ...t,
          confirmados: confirmadosDe(t).length, espera: esperaDe(t).length,
          presencas: (t.confirmacoes || []).filter(c => c.presencaEm).length }));
      return res.json({ ok: true, treinoes: lista });
    }
    if (req.method !== 'POST') return res.status(405).json({ erro: 'metodo' });
    const d = await A.corpo(req);
    if (d.acao === 'criar') {
      const v = validarTreinao(d);
      if (v.erro) return res.status(400).json({ erro: v.erro });
      if (doc.treinoes.length >= 200) return res.status(400).json({ erro: 'Limite de treinões atingido.' });
      const novo = { id: crypto.randomUUID(), ...v.dados, status: 'ativo',
        confirmacoes: [], criadoEm: new Date().toISOString(), atualizadoEm: new Date().toISOString() };
      doc.treinoes.push(novo);
      await salvarDocTreinoes(doc);
      return res.status(201).json({ ok: true, treinao: novo });
    }
    const t = doc.treinoes.find(x => x.id === String(d.treinoId || ''));
    if (!t) return res.status(404).json({ erro: 'Treinão não encontrado.' });
    t.confirmacoes = t.confirmacoes || [];
    if (d.acao === 'editar') {
      const v = validarTreinao(d);
      if (v.erro) return res.status(400).json({ erro: v.erro });
      Object.assign(t, v.dados);
      promoverEspera(t);
    } else if (d.acao === 'cancelar') {
      t.status = 'cancelado';
    } else if (d.acao === 'reativar') {
      t.status = 'ativo'; promoverEspera(t);
    } else if (d.acao === 'presenca') {
      let atletaId = String(d.atletaId || '');
      if (!atletaId && d.codigo) {
        const codigo = String(d.codigo).trim().replace(/^NPR-CARD:/i, '');
        const ref = codigo ? await A.kv.getJson(A.chaveCartao(codigo)) : null;
        const dono = ref ? await A.atletaPorId(ref.id) : null;
        if (!dono || dono.cardToken !== codigo)
          return res.status(404).json({ ok: false, erro: 'QR/código não reconhecido. Use o QR da carteirinha do atleta.' });
        atletaId = dono.id;
      }
      const conf = t.confirmacoes.find(c => c.atletaId === atletaId);
      if (!conf) return res.status(404).json({ ok: false,
        erro: 'Este atleta não confirmou presença neste treinão. Peça para confirmar na Área do Atleta ou marque pela lista se ele estiver nela.' });
      if (conf.status !== 'confirmado')
        return res.status(409).json({ ok: false, erro: conf.nome + ' está na lista de espera (sem vaga).' });
      if (conf.presencaEm)
        return res.json({ ok: true, jaMarcado: true, nome: conf.nome, presencaEm: conf.presencaEm,
          aviso: '⚠️ Presença de ' + conf.nome + ' já marcada.' });
      conf.presencaEm = new Date().toISOString();
      t.atualizadoEm = new Date().toISOString();
      await salvarDocTreinoes(doc);
      return res.json({ ok: true, jaMarcado: false, nome: conf.nome, presencaEm: conf.presencaEm });
    } else if (d.acao === 'remover-confirmacao') {
      const antes = t.confirmacoes.length;
      t.confirmacoes = t.confirmacoes.filter(c => c.atletaId !== String(d.atletaId || ''));
      if (t.confirmacoes.length === antes) return res.status(404).json({ erro: 'Confirmação não encontrada.' });
      promoverEspera(t);
    } else return res.status(400).json({ erro: 'Ação inválida.' });
    t.atualizadoEm = new Date().toISOString();
    await salvarDocTreinoes(doc);
    return res.json({ ok: true, treinao: { ...t,
      confirmados: confirmadosDe(t).length, espera: esperaDe(t).length,
      presencas: t.confirmacoes.filter(c => c.presencaEm).length } });
  } catch (e) { return res.status(500).json({ erro: String(e && e.message || e) }); }
};

// ---- Percursos da Equipe (rotas favoritas cadastradas pelo ADM) ----
// Documento único no KV (percursos/equipe). Atleta logado lê só os ativos;
// escrita somente com sessão ADM. Começa vazio: nenhum percurso inventado.
const TIPOS_PERCURSO = ['asfalto', 'trilha', 'pista'];
const NIVEIS_PERCURSO = ['todos', 'iniciante', 'intermediario', 'avancado'];
async function docPercursos() {
  const d = await A.kv.getJson('percursos/equipe');
  return { percursos: d && Array.isArray(d.percursos) ? d.percursos : [] };
}
async function salvarDocPercursos(doc) { await A.kv.putJson('percursos/equipe', doc); }
function validarLinkMapa(v) {
  const link = A.texto(v, 500);
  if (!link) return { link: '' };
  let u;
  try { u = new URL(link); } catch (e) { return { erro: 'Link do mapa inválido. Cole o link completo, começando com https://' }; }
  if (u.protocol !== 'https:' && u.protocol !== 'http:')
    return { erro: 'Link do mapa precisa começar com http:// ou https://' };
  if (u.username || u.password)
    return { erro: 'Link do mapa inválido (não pode conter usuário/senha).' };
  return { link: u.href };
}
function validarPercurso(d) {
  const nome = A.texto(d.nome, 100);
  const cidade = A.texto(d.cidade, 80);
  const bairro = A.texto(d.bairro, 80);
  const pontoEncontro = A.texto(d.pontoEncontro, 160);
  if (nome.length < 3) return { erro: 'Informe o nome do percurso.' };
  if (cidade.length < 2) return { erro: 'Informe a cidade do percurso.' };
  if (pontoEncontro.length < 3) return { erro: 'Informe o ponto de encontro.' };
  const distanciaKm = Math.round((+d.distanciaKm) * 100) / 100;
  if (!(distanciaKm >= 0.1 && distanciaKm <= 200))
    return { erro: 'Distância precisa estar entre 0,1 e 200 km.' };
  if (!TIPOS_PERCURSO.includes(d.tipo)) return { erro: 'Tipo de percurso inválido (asfalto, trilha ou pista).' };
  if (!NIVEIS_PERCURSO.includes(d.nivel)) return { erro: 'Nível inválido.' };
  const lm = validarLinkMapa(d.linkMapa);
  if (lm.erro) return lm;
  return { dados: { nome, cidade, bairro, pontoEncontro, distanciaKm,
    tipo: d.tipo, nivel: d.nivel, descricao: A.texto(d.descricao, 500),
    linkMapa: lm.link, ativo: d.ativo !== false } };
}
const ordenarPercursos = lista => lista.slice().sort((a, b) =>
  String(a.cidade).localeCompare(String(b.cidade), 'pt-BR') ||
  String(a.nome).localeCompare(String(b.nome), 'pt-BR') ||
  (+a.distanciaKm || 0) - (+b.distanciaKm || 0));

const percursos = A.comAtleta(async (req, res, db, atleta) => {
  if (req.method !== 'GET') return res.status(405).json({ erro: 'metodo' });
  if (A.temIdInjetado(req, null)) return res.status(403).json({ erro: 'Requisição inválida.' });
  const doc = await docPercursos();
  return res.json({ ok: true,
    percursos: ordenarPercursos(doc.percursos.filter(p => p.ativo !== false)) });
});

const percursos_adm = async (req, res) => {
  try {
    if (!(await autenticado(req))) return res.status(403).json({ erro: 'Acesso restrito ao administrador.' });
    const doc = await docPercursos();
    if (req.method === 'GET')
      return res.json({ ok: true, percursos: ordenarPercursos(doc.percursos) });
    if (req.method !== 'POST') return res.status(405).json({ erro: 'metodo' });
    const d = await A.corpo(req);
    if (d.acao === 'criar') {
      const v = validarPercurso(d);
      if (v.erro) return res.status(400).json({ erro: v.erro });
      if (doc.percursos.length >= 200) return res.status(400).json({ erro: 'Limite de percursos atingido.' });
      const novo = { id: crypto.randomUUID(), ...v.dados,
        criadoEm: new Date().toISOString(), atualizadoEm: new Date().toISOString() };
      doc.percursos.push(novo);
      await salvarDocPercursos(doc);
      return res.status(201).json({ ok: true, percurso: novo });
    }
    const p = doc.percursos.find(x => x.id === String(d.percursoId || ''));
    if (!p) return res.status(404).json({ erro: 'Percurso não encontrado.' });
    if (d.acao === 'editar') {
      const v = validarPercurso(d);
      if (v.erro) return res.status(400).json({ erro: v.erro });
      Object.assign(p, v.dados);
    } else if (d.acao === 'ativar') {
      p.ativo = true;
    } else if (d.acao === 'desativar') {
      p.ativo = false;
    } else if (d.acao === 'remover') {
      doc.percursos = doc.percursos.filter(x => x.id !== p.id);
      await salvarDocPercursos(doc);
      return res.json({ ok: true, removido: p.id });
    } else return res.status(400).json({ erro: 'Ação inválida.' });
    p.atualizadoEm = new Date().toISOString();
    await salvarDocPercursos(doc);
    return res.json({ ok: true, percurso: p });
  } catch (e) { return res.status(500).json({ erro: String(e && e.message || e) }); }
};

// ---- Kudos da Equipe (mural opt-in, sem comentários) ----
// Documento único no KV (mural/equipe). Padrão privado: só entra no mural
// o item que o atleta compartilhar explicitamente. Mostra só nome +
// treino/conquista + data (sem contato, CPF, observação ou localização).
// Kudos: um por atleta por item, pode retirar. Sem comentários livres.
async function docMural() {
  const d = await A.kv.getJson('mural/equipe');
  return { itens: d && Array.isArray(d.itens) ? d.itens : [] };
}
async function salvarDocMural(doc) { await A.kv.putJson('mural/equipe', doc); }
async function removerMuralPorRef(atletaId, tipo, refId) {
  const doc = await docMural();
  const antes = doc.itens.length;
  doc.itens = doc.itens.filter(i => !(i.atletaId === atletaId && i.tipo === tipo && i.refId === refId));
  if (doc.itens.length !== antes) await salvarDocMural(doc);
}
async function limparMuralDoAtleta(atletaId) {
  const doc = await docMural();
  let mudou = false;
  doc.itens = doc.itens.filter(i => { if (i.atletaId === atletaId) { mudou = true; return false; } return true; });
  for (const i of doc.itens) {
    const antes = (i.kudos || []).length;
    i.kudos = (i.kudos || []).filter(k => k.atletaId !== atletaId);
    if (i.kudos.length !== antes) mudou = true;
  }
  if (mudou) await salvarDocMural(doc);
}
async function muralDoAtleta(atletaId) {
  const doc = await docMural();
  return {
    publicados: doc.itens.filter(i => i.atletaId === atletaId)
      .map(i => ({ tipo: i.tipo, titulo: i.titulo, detalhes: i.detalhes, data: i.data,
        publicadoEm: i.publicadoEm, kudos: (i.kudos || []).length })),
    kudosDados: doc.itens.filter(i => (i.kudos || []).some(k => k.atletaId === atletaId)).length
  };
}
function itemMuralPublico(i, atletaId) {
  const kudos = i.kudos || [];
  return {
    id: i.id, nome: i.nome, tipo: i.tipo, titulo: i.titulo,
    detalhes: i.detalhes, data: i.data, publicadoEm: i.publicadoEm,
    eu: i.atletaId === atletaId,
    kudosTotal: kudos.length,
    kudosNomes: kudos.map(k => k.nome),
    meuKudos: kudos.some(k => k.atletaId === atletaId)
  };
}
const listarMural = (doc, atletaId) => doc.itens.slice()
  .sort((a, b) => String(b.publicadoEm).localeCompare(String(a.publicadoEm)))
  .slice(0, 100).map(i => itemMuralPublico(i, atletaId));

const mural = A.comAtleta(async (req, res, db, atleta) => {
  if (A.temIdInjetado(req, null)) return res.status(403).json({ erro: 'Requisição inválida.' });
  const doc = await docMural();
  if (req.method === 'GET') return res.json({ ok: true, itens: listarMural(doc, atleta.id) });
  if (req.method !== 'POST') return res.status(405).json({ erro: 'metodo' });
  const d = await A.corpo(req);
  if (A.temIdInjetado(req, d)) return res.status(403).json({ erro: 'Requisição inválida.' });
  if (!(await limiteEscrita(atleta.id)))
    return res.status(429).json({ erro: 'Muitas alterações. Aguarde um pouco e tente novamente.' });
  const nome = atleta.apelido || atleta.nome;
  if (d.acao === 'publicar-treino') {
    const treinosDoc = await docTreinos(atleta.id);
    const t = treinosDoc.registros.find(r => r.id === String(d.treinoId || ''));
    if (!t) return res.status(404).json({ erro: 'Treino não encontrado.' });
    if (doc.itens.some(i => i.atletaId === atleta.id && i.tipo === 'treino' && i.refId === t.id))
      return res.json({ ok: true, jaPublicado: true, itens: listarMural(doc, atleta.id) });
    const rotulos = { leve: 'Treino leve', intervalado: 'Intervalado', ritmo: 'Treino de ritmo',
      longao: 'Longão', prova: 'Prova' };
    doc.itens.push({ id: crypto.randomUUID(), atletaId: atleta.id, nome, tipo: 'treino',
      refId: t.id, titulo: rotulos[t.tipo] || 'Treino',
      detalhes: { distanciaKm: t.distanciaKm, tempoSeg: t.tempoSeg, tipoTreino: t.tipo },
      data: t.data, publicadoEm: new Date().toISOString(), kudos: [] });
  } else if (d.acao === 'publicar-desafio') {
    const info = await montarDesafio(atleta);
    if (!info.desafio) return res.status(400).json({ erro: 'Nenhum desafio ativo no momento.' });
    if (!info.participo) return res.status(400).json({ erro: 'Entre no desafio antes de compartilhar.' });
    if (!info.completo) return res.status(400).json({ erro: 'Complete o desafio para compartilhar a conquista. 🏅' });
    if (doc.itens.some(i => i.atletaId === atleta.id && i.tipo === 'desafio' && i.refId === info.desafio.id))
      return res.json({ ok: true, jaPublicado: true, itens: listarMural(doc, atleta.id) });
    doc.itens.push({ id: crypto.randomUUID(), atletaId: atleta.id, nome, tipo: 'desafio',
      refId: info.desafio.id, titulo: '🏅 ' + info.desafio.nome,
      detalhes: { meuKm: info.meuKm, metaKm: info.desafio.metaKm, mes: info.desafio.mes },
      data: hojeBR(), publicadoEm: new Date().toISOString(), kudos: [] });
  } else if (d.acao === 'despublicar-treino') {
    const antes = doc.itens.length;
    doc.itens = doc.itens.filter(i => !(i.atletaId === atleta.id && i.tipo === 'treino' && i.refId === String(d.treinoId || '')));
    if (doc.itens.length === antes) return res.status(404).json({ erro: 'Este treino não está no mural.' });
  } else if (d.acao === 'despublicar') {
    const item = doc.itens.find(i => i.id === String(d.itemId || ''));
    if (!item) return res.status(404).json({ erro: 'Item não encontrado no mural.' });
    if (item.atletaId !== atleta.id)
      return res.status(403).json({ erro: 'Você só pode tirar do mural os seus itens.' });
    doc.itens = doc.itens.filter(i => i.id !== item.id);
  } else if (d.acao === 'kudos') {
    const item = doc.itens.find(i => i.id === String(d.itemId || ''));
    if (!item) return res.status(404).json({ erro: 'Item não encontrado no mural.' });
    if (item.atletaId === atleta.id)
      return res.status(400).json({ erro: 'Você não precisa dar kudos no seu próprio item. 👏' });
    item.kudos = item.kudos || [];
    const meu = item.kudos.findIndex(k => k.atletaId === atleta.id);
    if (meu >= 0) item.kudos.splice(meu, 1);
    else {
      if (item.kudos.length >= 1000) return res.status(400).json({ erro: 'Limite de kudos atingido.' });
      item.kudos.push({ atletaId: atleta.id, nome, em: new Date().toISOString() });
    }
  } else return res.status(400).json({ erro: 'Ação inválida.' });
  if (doc.itens.length > 500)
    doc.itens = doc.itens.slice().sort((a, b) =>
      String(b.publicadoEm).localeCompare(String(a.publicadoEm))).slice(0, 500);
  await salvarDocMural(doc);
  return res.json({ ok: true, itens: listarMural(doc, atleta.id) });
});

// ADM: ver o mural e remover item (moderação simples).
const mural_adm = async (req, res) => {
  try {
    if (!(await autenticado(req))) return res.status(403).json({ erro: 'Acesso restrito ao administrador.' });
    const doc = await docMural();
    if (req.method === 'GET') {
      const itens = doc.itens.slice()
        .sort((a, b) => String(b.publicadoEm).localeCompare(String(a.publicadoEm)))
        .map(i => ({ ...itemMuralPublico(i, null), atletaId: i.atletaId }));
      return res.json({ ok: true, itens });
    }
    if (req.method !== 'POST') return res.status(405).json({ erro: 'metodo' });
    const d = await A.corpo(req);
    if (d.acao !== 'remover') return res.status(400).json({ erro: 'Ação inválida.' });
    const antes = doc.itens.length;
    doc.itens = doc.itens.filter(i => i.id !== String(d.itemId || ''));
    if (doc.itens.length === antes) return res.status(404).json({ erro: 'Item não encontrado no mural.' });
    await salvarDocMural(doc);
    return res.json({ ok: true, removido: String(d.itemId || '') });
  } catch (e) { return res.status(500).json({ erro: String(e && e.message || e) }); }
};

// ---- Ranking Anual da Equipe (pontos por prova/desafio/treinão) ----
// Cálculo ao vivo a partir dos dados existentes (api/_ranking.js), sem
// snapshot: recalcular é só reler. Configuração em ranking/config (ADM).
// Aparecer para os outros atletas é opt-in; ADM vê todos. Sem contato/CPF.
async function configRanking() {
  return RANK.normalizarConfig(await A.kv.getJson('ranking/config'));
}
async function entradasRanking(db) {
  const contas = (await A.kv.listar('atleta/')).map(r => r.valor)
    .filter(a => a && a.id && a.ativo !== false);
  const treinosDocs = await A.kv.listar('treinos/');
  const treinosPorAtleta = new Map(treinosDocs.map(item => [
    item.chave.slice('treinos/'.length),
    { registros: item.valor && Array.isArray(item.valor.registros) ? item.valor.registros : [],
      desafio: item.valor && item.valor.desafio ? item.valor.desafio : null,
      desafios: item.valor && item.valor.desafios ? item.valor.desafios : {},
      ranking: item.valor && item.valor.ranking ? item.valor.ranking : { aparecer: false } }
  ]));
  const atual = await desafioAtual();
  const hist = await A.kv.getJson('desafio/historico');
  const desafios = [...(hist && Array.isArray(hist.desafios) ? hist.desafios : []),
    ...(atual ? [atual] : [])];
  // Desafios que só existem na participação do atleta (edição antiga sem
  // arquivo) também entram, com nome/mês/meta gravados na participação.
  const idsDesafios = new Set(desafios.map(d => d.id));
  for (const doc of treinosPorAtleta.values())
    for (const [id, p] of Object.entries(doc.desafios || {}))
      if (p && p.mes && !idsDesafios.has(id)) {
        desafios.push({ id, nome: p.nome || 'Desafio do Mês', mes: p.mes, metaKm: p.metaKm });
        idsDesafios.add(id);
      }
  return {
    atletas: contas.map(a => ({ id: a.id, nome: a.nome, apelido: a.apelido || '',
      numero: a.numero || '',
      aparecer: !!(treinosPorAtleta.get(a.id) || {}).ranking?.aparecer })),
    inscricoesPorAtleta: new Map(contas.map(a => [a.id, A.inscricoesDoAtleta(db, a)])),
    eventosPorId: new Map((db.eventos || []).map(e => [e.id, e])),
    resultados: (await RES.docResultados()).resultados,
    treinoes: (await docTreinoes()).treinoes,
    desafios, treinosPorAtleta
  };
}
const linhaRankingPublica = (l, atletaId) => ({
  posicao: l.posicao, nome: l.nome, pontos: l.pontos,
  detalhes: l.detalhes, eu: l.atletaId === atletaId
});
async function montarRanking(db, atleta, anoPedido) {
  const config = await configRanking();
  const entradas = await entradasRanking(db);
  const ano = RANK.anoDe(anoPedido) || config.anoAtivo;
  const { regras, linhas } = RANK.calcularRanking(entradas, config.regras, ano);
  const minha = linhas.find(l => l.atletaId === atleta.id) || null;
  const doc = await docTreinos(atleta.id);
  const aparecer = doc.ranking.aparecer === true;
  // Posição do atleta entre quem aparece (+ ele mesmo, mesmo fora do mural
  // do ranking): mostra onde ele estaria, sem expor quem não aceitou.
  const visiveis = linhas.filter(l => l.aparecer || l.atletaId === atleta.id);
  let minhaPosicao = null;
  if (minha) {
    const ordenadas = visiveis.slice();
    let pos = 0, anterior = null;
    ordenadas.forEach((l, i) => {
      if (l.pontos !== anterior) { pos = i + 1; anterior = l.pontos; }
      if (l.atletaId === atleta.id) minhaPosicao = pos;
    });
  }
  return {
    ano, anoAtivo: config.anoAtivo, regras,
    anos: RANK.anosDisponiveis(entradas, config.anoAtivo),
    aparecer,
    meu: minha ? { pontos: minha.pontos, detalhes: minha.detalhes,
      pontosDetalhe: minha.pontosDetalhe, posicao: minhaPosicao } : null,
    totalVisiveis: linhas.filter(l => l.aparecer).length,
    ranking: linhas.filter(l => l.aparecer)
      .slice(0, 200).map(l => linhaRankingPublica(l, atleta.id))
  };
}
const ranking = A.comAtleta(async (req, res, db, atleta) => {
  if (A.temIdInjetado(req, null)) return res.status(403).json({ erro: 'Requisição inválida.' });
  if (req.method === 'GET') {
    const ano = new URL(req.url, 'https://x').searchParams.get('ano');
    return res.json({ ok: true, ...(await montarRanking(db, atleta, ano)) });
  }
  if (req.method !== 'POST') return res.status(405).json({ erro: 'metodo' });
  const d = await A.corpo(req);
  if (A.temIdInjetado(req, d)) return res.status(403).json({ erro: 'Requisição inválida.' });
  if (d.acao !== 'aparecer') return res.status(400).json({ erro: 'Ação inválida.' });
  if (!(await limiteEscrita(atleta.id)))
    return res.status(429).json({ erro: 'Muitas alterações. Aguarde um pouco e tente novamente.' });
  const doc = await docTreinos(atleta.id);
  doc.ranking = { aparecer: d.aparecer === true, atualizadoEm: new Date().toISOString() };
  await salvarDocTreinos(atleta.id, doc);
  return res.json({ ok: true, ...(await montarRanking(db, atleta, d.ano)) });
});

// ADM: regras/ano ativo editáveis, ranking completo (todos) e recálculo.
const ranking_adm = async (req, res) => {
  try {
    if (!(await autenticado(req)))
      return res.status(403).json({ erro: 'Acesso restrito ao administrador.' });
    const db = A.garantirColecoes(await A.ler());
    const responder = async anoPedido => {
      const config = await configRanking();
      const entradas = await entradasRanking(db);
      const ano = RANK.anoDe(anoPedido) || config.anoAtivo;
      const { regras, linhas } = RANK.calcularRanking(entradas, config.regras, ano);
      return { ok: true, ano, config, regras,
        anos: RANK.anosDisponiveis(entradas, config.anoAtivo),
        totalAtletas: entradas.atletas.length,
        ranking: linhas.map(l => ({ posicao: l.posicao, nome: l.nome,
          numero: l.numero, pontos: l.pontos, detalhes: l.detalhes,
          pontosDetalhe: l.pontosDetalhe, aparecer: l.aparecer })) };
    };
    if (req.method === 'GET')
      return res.json(await responder(new URL(req.url, 'https://x').searchParams.get('ano')));
    if (req.method !== 'POST') return res.status(405).json({ erro: 'metodo' });
    const d = await A.corpo(req);
    if (d.acao === 'recalcular') return res.json(await responder(d.ano));
    if (d.acao !== 'config') return res.status(400).json({ erro: 'Ação inválida.' });
    const anoAtivo = RANK.anoDe(d.anoAtivo);
    if (!anoAtivo) return res.status(400).json({ erro: 'Ano ativo inválido.' });
    const config = { anoAtivo, regras: RANK.normalizarRegras(d.regras),
      atualizadoEm: new Date().toISOString() };
    await A.kv.putJson('ranking/config', config);
    return res.json(await responder(d.ano || anoAtivo));
  } catch (e) { return res.status(500).json({ erro: String(e && e.message || e) }); }
};

// ---- Strava: conectar (OAuth), importar corridas, desconectar ----
// Tokens ficam só no servidor (KV privado). Sem STRAVA_CLIENT_ID/SECRET na
// Vercel, responde "aguardando ativação" sem quebrar a Área do Atleta.
const strava = A.comAtleta(async (req, res, db, atleta) => {
  if (A.temIdInjetado(req, null)) return res.status(403).json({ erro: 'Requisição inválida.' });
  const doc = await ST.docStrava(atleta.id);
  if (req.method === 'GET') return res.json({ ok: true, strava: ST.statusPublico(doc) });
  if (req.method !== 'POST') return res.status(405).json({ erro: 'metodo' });
  const d = await A.corpo(req);
  if (A.temIdInjetado(req, d)) return res.status(403).json({ erro: 'Requisição inválida.' });
  if (!ST.configurado())
    return res.status(400).json({ erro: 'Conexão com o Strava aguardando ativação pela equipe.' });
  if (d.acao === 'conectar') {
    const estado = await ST.criarEstado(atleta.id);
    return res.json({ ok: true, url: ST.urlAutorizacao(estado) });
  }
  if (d.acao === 'desconectar') {
    await ST.desautorizar(doc);
    await ST.apagarDocStrava(atleta.id);
    return res.json({ ok: true, strava: ST.statusPublico(null) });
  }
  if (d.acao === 'importar') {
    if (!doc || !doc.refreshToken)
      return res.status(400).json({ erro: 'Conecte sua conta do Strava primeiro.' });
    if (!(await limiteEscrita(atleta.id)))
      return res.status(429).json({ erro: 'Muitas alterações. Aguarde um pouco e tente novamente.' });
    try {
      const valido = await ST.accessTokenValido(atleta.id, doc);
      const atividades = await ST.buscarAtividades(valido);
      const treinosDoc = await docTreinos(atleta.id);
      const jaImportados = new Set([
        ...(valido.importadosIds || []),
        ...treinosDoc.registros.filter(r => r.stravaId).map(r => String(r.stravaId))
      ]);
      let importados = 0, ignorados = 0;
      for (const at of atividades) {
        if (jaImportados.has(String(at && at.id))) { ignorados++; continue; }
        const treino = ST.mapearAtividade(at, hojeBR());
        if (!treino) { ignorados++; continue; }
        if (treinosDoc.registros.length >= 1000) break;
        treinosDoc.registros.push(treino);
        jaImportados.add(treino.stravaId);
        importados++;
      }
      if (importados) await salvarDocTreinos(atleta.id, treinosDoc);
      valido.importadosIds = [...jaImportados].slice(-2000);
      valido.ultimaImportacaoEm = new Date().toISOString();
      await ST.salvarDocStrava(atleta.id, valido);
      return res.json({ ok: true, importados, ignorados,
        strava: ST.statusPublico(valido) });
    } catch (e) {
      return res.status(e.status === 429 ? 429 : 502)
        .json({ erro: e.message || 'Falha ao importar do Strava.' });
    }
  }
  return res.status(400).json({ erro: 'Ação inválida.' });
});

// Retorno do OAuth do Strava (redirect do navegador, cookie de sessão Lax).
// Confere estado de uso único + sessão do mesmo atleta antes de guardar token.
const strava_callback = async (req, res) => {
  const voltar = resultado => {
    res.setHeader('Location', '/atleta.html?strava=' + resultado);
    return res.status(302).end();
  };
  try {
    if (!ST.configurado()) return voltar('aguardando');
    const q = new URL(req.url, 'https://x').searchParams;
    if (q.get('error')) return voltar('cancelado');
    const codigo = q.get('code') || '';
    const atletaIdEstado = await ST.consumirEstado(q.get('state') || '');
    const atleta = await A.atletaDaSessao(req);
    if (!codigo || !atletaIdEstado || !atleta || atleta.id !== atletaIdEstado)
      return voltar('erro');
    const escopo = q.get('scope') || '';
    if (escopo && !escopo.split(',').includes('activity:read')) return voltar('sem-permissao');
    const anterior = await ST.docStrava(atleta.id);
    const token = await ST.trocarCodigo(codigo);
    await ST.salvarDocStrava(atleta.id, ST.docDeToken(token, anterior));
    return voltar('conectado');
  } catch (e) { return voltar('erro'); }
};

// ---- Loja da Equipe (camisa/produtos com Pix/cartão via Mercado Pago) ----
// Vitrine pública só com produtos ativos (sem dado pessoal). Compra exige
// atleta logado (identificação mínima = conta). Preço/estoque do servidor;
// pedido só vira "pago" pelo webhook HMAC + API (api/_mp.js) ou polling
// que consulta a API. Começa vazia: o ADM cadastra produtos/preços reais.
const LOJA = require('./_loja');
const loja = async (req, res) => {
  try {
    require('./_seguranca').corsPublico(req, res, 'GET,POST,OPTIONS');
    if (req.method === 'OPTIONS') return res.status(204).end();
    const doc = await LOJA.docLoja();
    const atleta = await A.atletaDaSessao(req).catch(() => null);
    if (req.method === 'GET') {
      return res.json({ ok: true, logado: !!atleta,
        produtos: doc.produtos.filter(p => p.ativo !== false).map(p => LOJA.produtoPublico(doc, p)),
        meusPedidos: atleta ? doc.pedidos.filter(p => p.atletaId === atleta.id)
          .sort((a, b) => String(b.criadoEm).localeCompare(String(a.criadoEm)))
          .map(LOJA.pedidoPublico) : [] });
    }
    if (req.method !== 'POST') return res.status(405).json({ erro: 'metodo' });
    if (!atleta) return res.status(401).json({ erro: 'Faça login na Área do Atleta para comprar na loja da equipe.' });
    const d = await A.corpo(req);
    if (A.temIdInjetado(req, d)) return res.status(403).json({ erro: 'Requisição inválida.' });
    if (d.acao === 'status-pedido' || d.acao === 'cancelar-pedido') {
      const pedido = doc.pedidos.find(p => p.id === String(d.pedidoId || '') && p.atletaId === atleta.id);
      if (!pedido) return res.status(404).json({ erro: 'Pedido não encontrado.' });
      if (d.acao === 'cancelar-pedido') {
        if (pedido.status !== 'aguardando')
          return res.status(409).json({ erro: 'Só dá para cancelar pedido aguardando pagamento. Fale com a equipe.' });
        pedido.status = 'cancelado'; pedido.canceladoEm = new Date().toISOString();
        pedido.motivoCancelamento = 'Cancelado pelo comprador';
        await LOJA.salvarDocLoja(doc);
        return res.json({ ok: true, pedido: LOJA.pedidoPublico(pedido) });
      }
      // Polling: consulta a API do MP e sincroniza (retorno de página nunca confirma).
      if (pedido.status === 'aguardando' && pedido.transacaoId) {
        const mp = require('./_mp');
        const db = await A.ler();
        const reg = (db.pagamentos || []).find(p => p.id === pedido.transacaoId);
        try {
          if (reg && reg.mpOrderId && mp.transparenteConfigurado())
            await mp.sincronizarOrdem(await mp.consultarOrdem(reg.mpOrderId));
          else if (reg && reg.mpPaymentId && mp.configurado())
            await mp.sincronizarPagamento(await mp.consultarPagamento(reg.mpPaymentId));
        } catch (e) { /* mantém último status conhecido */ }
        const doc2 = await LOJA.docLoja();
        const atual = doc2.pedidos.find(p => p.id === pedido.id) || pedido;
        return res.json({ ok: true, pedido: LOJA.pedidoPublico(atual) });
      }
      return res.json({ ok: true, pedido: LOJA.pedidoPublico(pedido) });
    }
    if (d.acao !== 'comprar') return res.status(400).json({ erro: 'Ação inválida.' });
    if (!(await limiteEscrita(atleta.id)))
      return res.status(429).json({ erro: 'Muitas tentativas. Aguarde um pouco e tente novamente.' });
    const mp = require('./_mp');
    if (!mp.configurado())
      return res.status(501).json({ erro: 'Pagamento online ainda não configurado. Fale com a equipe para comprar.' });
    const idem = A.texto(d.idempotencyKey, 80);
    if (idem) {
      const anterior = doc.pedidos.find(p => p.atletaId === atleta.id && p.idempotencyKey === idem);
      if (anterior) return res.json({ ok: true, jaExistia: true, pedido: LOJA.pedidoPublico(anterior) });
    }
    const m = LOJA.montarItens(doc, d.itens);
    if (m.erro) return res.status(400).json({ erro: m.erro });
    if (doc.pedidos.length >= 5000) return res.status(400).json({ erro: 'Limite de pedidos atingido. Fale com a equipe.' });
    const metodo = d.metodo === 'cartao' ? 'cartao' : 'pix';
    const pedido = { id: LOJA.novoId(), atletaId: atleta.id,
      comprador: { nome: atleta.nome, email: atleta.email, telefone: atleta.telefone || '' },
      itens: m.itens, total: m.total, status: 'aguardando',
      metodo: metodo === 'pix' ? 'Pix' : 'Cartão', estoqueBaixado: false,
      idempotencyKey: idem || null, transacaoId: LOJA.novoId(),
      criadoEm: new Date().toISOString(),
      expiraEm: new Date(Date.now() + 24 * 3600 * 1000).toISOString() };
    doc.pedidos.push(pedido);
    await LOJA.salvarDocLoja(doc); // pedido (e reserva de estoque) antes da cobrança
    const db = await A.ler(); db.pagamentos = db.pagamentos || [];
    const descricao = 'Loja Nature\'s Prime Run — ' +
      m.itens.map(i => i.qtd + 'x ' + i.nome + ' (' + i.variacao + ')').join(', ');
    const reg = { id: pedido.transacaoId, tipo: 'loja', pedidoId: pedido.id,
      atleta: atleta.nome, valor: m.total, metodo: pedido.metodo,
      status: 'Pendente', statusMp: 'pending', criadoEm: pedido.criadoEm,
      expiraEm: pedido.expiraEm, descricao: descricao.slice(0, 200) };
    db.pagamentos.push(reg);
    await A.salvar(db); // transação existe ANTES da cobrança (webhook encontra)
    const origem = 'https://' + (req.headers.host || 'natures-prime-run.vercel.app');
    try {
      if (metodo === 'pix' && mp.transparenteConfigurado()) {
        try {
          const ordem = await mp.criarOrdemPix({ valor: m.total, descricao,
            email: atleta.email, nome: atleta.nome, cpf: atleta.cpf, transacaoId: pedido.transacaoId });
          const pag = mp.pagamentoDaOrdem(ordem); const pm = pag.payment_method || {};
          if (!pm.qr_code) throw new Error('Mercado Pago não devolveu o QR Code Pix');
          reg.mpOrderId = String(ordem.id); reg.mpPaymentId = String(pag.id || ordem.id);
          pedido.qrCodeBase64 = pm.qr_code_base64 || null; pedido.pixCopiaCola = pm.qr_code;
          pedido.mpPaymentId = reg.mpPaymentId;
        } catch (ePix) {
          console.error('Pix transparente da loja recusado, usando Checkout Pro Pix:', ePix.message);
          const pref = await mp.criarPreferencia({ valor: m.total, descricao, email: atleta.email,
            transacaoId: pedido.transacaoId, notificationUrl: origem + '/api/mercadopago/webhook',
            somentePix: true, backUrl: origem + '/atleta.html?loja=' + pedido.id });
          reg.mpPreferenceId = String(pref.id);
          pedido.checkoutUrl = pref.init_point || pref.sandbox_init_point || null;
          if (!pedido.checkoutUrl) throw ePix;
        }
      } else {
        const pref = await mp.criarPreferencia({ valor: m.total, descricao, email: atleta.email,
          transacaoId: pedido.transacaoId, notificationUrl: origem + '/api/mercadopago/webhook',
          somentePix: metodo === 'pix', backUrl: origem + '/atleta.html?loja=' + pedido.id });
        reg.mpPreferenceId = String(pref.id);
        pedido.checkoutUrl = pref.init_point || pref.sandbox_init_point || null;
        if (!pedido.checkoutUrl) throw new Error('Mercado Pago não devolveu link de pagamento');
      }
    } catch (e) {
      console.error('Mercado Pago recusou cobrança da loja:', e.message);
      pedido.status = 'cancelado'; pedido.canceladoEm = new Date().toISOString();
      pedido.motivoCancelamento = 'Não foi possível gerar a cobrança';
      reg.status = 'Rejeitado'; reg.erro = String(e.message || e);
      await LOJA.salvarDocLoja(doc); await A.salvar(db);
      return res.status(502).json({ erro: 'Não foi possível gerar a cobrança no Mercado Pago. Tente novamente ou fale com a equipe.' });
    }
    reg.checkoutUrl = pedido.checkoutUrl || null;
    await LOJA.salvarDocLoja(doc); await A.salvar(db);
    return res.status(201).json({ ok: true, pedido: LOJA.pedidoPublico(pedido) });
  } catch (e) { return res.status(500).json({ erro: String(e && e.message || e) }); }
};

const loja_adm = async (req, res) => {
  try {
    if (!(await autenticado(req))) return res.status(403).json({ erro: 'Acesso restrito ao administrador.' });
    const doc = await LOJA.docLoja();
    const resposta = () => ({ ok: true,
      produtos: doc.produtos.map(p => ({ ...LOJA.produtoPublico(doc, p),
        variacoes: (p.variacoes || []).map(v => ({ nome: v.nome, estoque: v.estoque,
          reservado: LOJA.reservado(doc, p.id, v.nome),
          disponivel: LOJA.disponivel(doc, p, v.nome) })) })),
      pedidos: doc.pedidos.slice()
        .sort((a, b) => String(b.criadoEm).localeCompare(String(a.criadoEm))) });
    if (req.method === 'GET') return res.json(resposta());
    if (req.method !== 'POST') return res.status(405).json({ erro: 'metodo' });
    const d = await A.corpo(req);
    if (d.acao === 'produto-criar') {
      const v = LOJA.validarProduto(d);
      if (v.erro) return res.status(400).json({ erro: v.erro });
      if (doc.produtos.length >= 200) return res.status(400).json({ erro: 'Limite de produtos atingido.' });
      const novo = { id: LOJA.novoId(), ...v.dados,
        criadoEm: new Date().toISOString(), atualizadoEm: new Date().toISOString() };
      doc.produtos.push(novo);
      await LOJA.salvarDocLoja(doc);
      return res.status(201).json({ ok: true, produto: novo, ...resposta() });
    }
    if (String(d.acao || '').startsWith('produto-')) {
      const p = doc.produtos.find(x => x.id === String(d.produtoId || ''));
      if (!p) return res.status(404).json({ erro: 'Produto não encontrado.' });
      if (d.acao === 'produto-editar') {
        const v = LOJA.validarProduto(d);
        if (v.erro) return res.status(400).json({ erro: v.erro });
        Object.assign(p, v.dados);
      } else if (d.acao === 'produto-ativar') p.ativo = true;
      else if (d.acao === 'produto-desativar') p.ativo = false;
      else if (d.acao === 'produto-remover') {
        doc.produtos = doc.produtos.filter(x => x.id !== p.id);
        await LOJA.salvarDocLoja(doc);
        return res.json({ ok: true, removido: p.id, ...resposta() });
      } else return res.status(400).json({ erro: 'Ação inválida.' });
      p.atualizadoEm = new Date().toISOString();
      await LOJA.salvarDocLoja(doc);
      return res.json({ ok: true, produto: p, ...resposta() });
    }
    if (d.acao === 'pedido-status') {
      const pedido = doc.pedidos.find(p => p.id === String(d.pedidoId || ''));
      if (!pedido) return res.status(404).json({ erro: 'Pedido não encontrado.' });
      if (d.status === 'entregue') {
        if (pedido.status !== 'pago')
          return res.status(409).json({ erro: 'Só pedido pago pode ser marcado como entregue.' });
        pedido.status = 'entregue'; pedido.entregueEm = new Date().toISOString();
      } else if (d.status === 'cancelado') {
        if (pedido.status !== 'aguardando')
          return res.status(409).json({ erro: 'Só pedido aguardando pagamento pode ser cancelado aqui. Pedido pago: trate o reembolso no Mercado Pago.' });
        pedido.status = 'cancelado'; pedido.canceladoEm = new Date().toISOString();
        pedido.motivoCancelamento = 'Cancelado pela equipe';
      } else return res.status(400).json({ erro: 'Status inválido. "Pago" só muda pela confirmação do Mercado Pago.' });
      pedido.atualizadoEm = new Date().toISOString();
      await LOJA.salvarDocLoja(doc);
      return res.json({ ok: true, pedido, ...resposta() });
    }
    return res.status(400).json({ erro: 'Ação inválida.' });
  } catch (e) { return res.status(500).json({ erro: String(e && e.message || e) }); }
};

// ---- Notificações Web Push (PWA) ----
// Opt-in claro do atleta; inscrição isolada por atleta. Sem chaves VAPID
// na Vercel, responde "aguardando ativação" e NADA é enviado/simulado.
const notificacoes = A.comAtleta(async (req, res, db, atleta) => {
  if (A.temIdInjetado(req, null)) return res.status(403).json({ erro: 'Você só pode gerenciar as próprias notificações.' });
  const doc = await PUSH.docPush(atleta.id);
  if (req.method === 'GET') return res.json({ ok: true, notificacoes: PUSH.statusPublico(doc) });
  if (req.method !== 'POST') return res.status(405).json({ erro: 'metodo' });
  const d = await A.corpo(req);
  if (A.temIdInjetado(req, d)) return res.status(403).json({ erro: 'Você só pode gerenciar as próprias notificações.' });
  if (!(await limiteEscrita(atleta.id)))
    return res.status(429).json({ erro: 'Muitas alterações. Aguarde um pouco e tente novamente.' });
  if (d.acao === 'assinar') {
    if (!PUSH.configurado())
      return res.status(400).json({ erro: 'Notificações aguardando ativação pela equipe.' });
    if (d.consentimento !== true)
      return res.status(400).json({ erro: 'É preciso aceitar receber avisos da equipe.' });
    const v = PUSH.validarInscricao(d);
    if (v.erro) return res.status(400).json({ erro: v.erro });
    const atual = doc && Array.isArray(doc.inscricoes) ? doc : { inscricoes: [] };
    const semEste = atual.inscricoes.filter(i => i.endpoint !== v.inscricao.endpoint);
    const inscricoes = [...semEste, v.inscricao].slice(-PUSH.MAX_INSCRICOES);
    const novo = { inscricoes,
      consentimentoEm: atual.consentimentoEm || new Date().toISOString() };
    await PUSH.salvarDocPush(atleta.id, novo);
    return res.json({ ok: true, notificacoes: PUSH.statusPublico(novo) });
  }
  if (d.acao === 'desassinar') {
    const endpoint = String(d.endpoint || '');
    const atual = doc && Array.isArray(doc.inscricoes) ? doc.inscricoes : [];
    const restantes = endpoint ? atual.filter(i => i.endpoint !== endpoint) : [];
    if (restantes.length) await PUSH.salvarDocPush(atleta.id,
      { inscricoes: restantes, consentimentoEm: doc.consentimentoEm || null });
    else await PUSH.apagarDocPush(atleta.id);
    return res.json({ ok: true,
      notificacoes: PUSH.statusPublico(restantes.length ? { inscricoes: restantes } : null) });
  }
  return res.status(400).json({ erro: 'Ação inválida.' });
});

// ADM: quantos aceitaram + enviar aviso (manual ou modelo) com confirmação
// explícita. Sem VAPID configurado, recusa sem simular envio.
const notificacoes_adm = async (req, res) => {
  try {
    if (!(await autenticado(req))) return res.status(403).json({ erro: 'Acesso restrito ao administrador.' });
    if (req.method === 'GET') return res.json({ ok: true,
      configurado: PUSH.configurado(), modelos: PUSH.MODELOS,
      inscritos: await PUSH.totalInscritos() });
    if (req.method !== 'POST') return res.status(405).json({ erro: 'metodo' });
    const d = await A.corpo(req);
    const montado = d.modelo ? PUSH.payloadModelo(d.modelo, d.dados || {})
      : PUSH.montarPayload(d);
    if (montado.erro) return res.status(400).json({ erro: montado.erro });
    if (d.confirmado !== true)
      return res.json({ ok: true, previa: montado.payload,
        inscritos: await PUSH.totalInscritos(), configurado: PUSH.configurado() });
    if (!PUSH.configurado())
      return res.status(400).json({ erro: 'Notificações aguardando ativação: configure as chaves VAPID na Vercel. Nada foi enviado.' });
    if (!(await limiteEscrita('adm-notificacoes')))
      return res.status(429).json({ erro: 'Muitos envios. Aguarde um pouco.' });
    const resultado = await PUSH.enviarParaTodos(montado.payload);
    return res.json({ ok: true, previa: montado.payload, resultado });
  } catch (e) { return res.status(500).json({ erro: String(e && e.message || e) }); }
};

module.exports = { 'cadastro': cadastro, 'login': login, 'logout': logout, 'me': me, 'perfil': perfil, 'inscricoes': inscricoes, 'pagamentos': pagamentos, 'carteirinha': carteirinha, 'senha': senha, 'validar-carteirinha': validar_carteirinha,
  'solicitar-verificacao': solicitar_verificacao, 'verificar-email': verificar_email,
  'esqueci-senha': esqueci_senha, 'redefinir-senha': redefinir_senha,
  'exportar-dados': exportar_dados, 'excluir-conta': excluir_conta,
  'treinos': treinos, 'desafio': desafio, 'desafio-adm': desafio_adm,
  'treinoes': treinoes, 'treinoes-adm': treinoes_adm,
  'percursos': percursos, 'percursos-adm': percursos_adm,
  'mural': mural, 'mural-adm': mural_adm,
  'ranking': ranking, 'ranking-adm': ranking_adm,
  'loja': loja, 'loja-adm': loja_adm,
  'strava': strava, 'strava-callback': strava_callback,
  'notificacoes': notificacoes, 'notificacoes-adm': notificacoes_adm,
  'resultados': RES.resultados, 'resultados-adm': RES.resultados_adm,
  'crm-adm': CRM.crm_adm };
