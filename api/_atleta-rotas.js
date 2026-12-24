// Rotas da Área do Atleta (handlers). Um único arquivo de função
// (api/atleta/[acao].js) para respeitar o limite de funções do plano.
const crypto = require('crypto');
const A = require('./_atleta');
const { autenticado } = require('./_auth');
const emailSvc = require('./_email');
const C = require('./_checkin');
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
  const lista = (await comCheckin(db, A.inscricoesDoAtleta(db, atleta)))
    .filter(i => historico ? (i.dataEvento && i.dataEvento < hoje) : true)
    .sort((a, b) => String(b.dataEvento).localeCompare(String(a.dataEvento)));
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
  await A.kv.delChave('atleta/' + atleta.id);
  db.auditoria = db.auditoria || [];
  db.auditoria.push({ tipo: 'exclusao-conta-atleta', atletaNumero: atleta.numero,
    em: new Date().toISOString() });
  await A.salvar(db);
  res.setHeader('Set-Cookie', A.cookieLimpo());
  return res.json({ ok: true });
});

module.exports = { 'cadastro': cadastro, 'login': login, 'logout': logout, 'me': me, 'perfil': perfil, 'inscricoes': inscricoes, 'pagamentos': pagamentos, 'carteirinha': carteirinha, 'senha': senha, 'validar-carteirinha': validar_carteirinha,
  'solicitar-verificacao': solicitar_verificacao, 'verificar-email': verificar_email,
  'esqueci-senha': esqueci_senha, 'redefinir-senha': redefinir_senha,
  'exportar-dados': exportar_dados, 'excluir-conta': excluir_conta };
