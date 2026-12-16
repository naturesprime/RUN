// Rotas da Área do Atleta (handlers). Um único arquivo de função
// (api/atleta/[acao].js) para respeitar o limite de funções do plano.
const crypto = require('crypto');
const A = require('./_atleta');
const { autenticado } = require('./_auth');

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
    const db = A.garantirColecoes(await A.ler());
    if (db.atletas.some(a => a.email === email))
      return res.status(409).json({ erro: 'Já existe uma conta com este e-mail. Faça login.' });
    if (db.atletas.some(a => a.cpf === cpf))
      return res.status(409).json({ erro: 'Já existe uma conta com este CPF. Faça login.' });
    const numero = 'NPR-' + String(db.atletas.reduce((m, a) =>
      Math.max(m, parseInt(String(a.numero || '').replace(/\D/g, ''), 10) || 0), 0) + 1).padStart(6, '0');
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
      ativo: true, criadoEm: new Date().toISOString()
    };
    db.atletas.push(atleta);
    const token = A.criarSessao(db, atleta.id);
    await A.salvar(db);
    // Confirma a gravação: se uma escrita concorrente tiver sobrescrito,
    // relê, reinsere conta+sessão e salva de novo (sem apagar o resto).
    const conf = A.garantirColecoes(await A.ler());
    if (!conf.atletas.some(a => a.id === atleta.id)) {
      conf.atletas.push(atleta);
      conf.sessoesAtleta.push(db.sessoesAtleta[db.sessoesAtleta.length - 1]);
      await A.salvar(conf);
    }
    res.setHeader('Set-Cookie', A.cookieSessao(token));
    return res.status(201).json({ ok: true, atleta: A.perfilPublico(atleta) });
  } catch (e) { return res.status(500).json({ erro: String(e && e.message || e) }); }
};

const login = async (req, res) => {
  try {
    if (req.method !== 'POST') return res.status(405).json({ erro: 'metodo' });
    const d = await A.corpo(req);
    const email = A.emailNorm(d.email);
    const senha = String(d.senha || '');
    const ip = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
    const chave = A.hashToken(email + '|' + ip).slice(0, 32);
    const db = A.garantirColecoes(await A.ler());
    const agora = Date.now();
    const tent = db.tentativasLogin[chave];
    if (tent && tent.bloqueadoAte > agora)
      return res.status(429).json({ erro: 'Muitas tentativas. Aguarde alguns minutos e tente novamente.' });
    const atleta = db.atletas.find(a => a.email === email && a.ativo !== false);
    const ok = atleta && A.conferirSenha(senha, atleta.senhaHash);
    if (!ok) {
      const t = tent && tent.ultimaFalha > agora - A.BLOQUEIO_MS ? tent : { falhas: 0, bloqueadoAte: 0 };
      t.falhas += 1;
      t.ultimaFalha = agora;
      if (t.falhas >= A.MAX_TENTATIVAS) { t.bloqueadoAte = agora + A.BLOQUEIO_MS; t.falhas = 0; }
      db.tentativasLogin[chave] = t;
      await A.salvar(db);
      return res.status(401).json({ erro: 'E-mail ou senha incorretos.' });
    }
    delete db.tentativasLogin[chave];
    const token = A.criarSessao(db, atleta.id);
    await A.salvar(db);
    res.setHeader('Set-Cookie', A.cookieSessao(token));
    return res.json({ ok: true, atleta: A.perfilPublico(atleta) });
  } catch (e) { return res.status(500).json({ erro: String(e && e.message || e) }); }
};

const logout = async (req, res) => {
  try {
    if (req.method !== 'POST') return res.status(405).json({ erro: 'metodo' });
    const token = A.tokenDoCookie(req);
    if (token) {
      const db = A.garantirColecoes(await A.ler());
      const antes = db.sessoesAtleta.length;
      db.sessoesAtleta = db.sessoesAtleta.filter(s => s.tokenHash !== A.hashToken(token));
      if (db.sessoesAtleta.length !== antes) await A.salvar(db);
    }
    res.setHeader('Set-Cookie', A.cookieLimpo());
    return res.json({ ok: true });
  } catch (e) { return res.status(500).json({ erro: String(e && e.message || e) }); }
};

const me = A.comAtleta(async (req, res, db, atleta) => {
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
  await A.salvar(db);
  return res.json({ ok: true, atleta: A.perfilPublico(atleta) });
});

const inscricoes = A.comAtleta(async (req, res, db, atleta) => {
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
        comprovante: p.status === 'Confirmado' && p.mpPaymentId ? 'Mercado Pago nº ' + p.mpPaymentId : null,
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
    atleta.cardToken = crypto.randomBytes(24).toString('base64url');
    await A.salvar(db);
  } else if (req.method !== 'GET') return res.status(405).json({ erro: 'metodo' });
  if (!atleta.cardToken) { atleta.cardToken = crypto.randomBytes(24).toString('base64url'); await A.salvar(db); }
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
  db.sessoesAtleta = db.sessoesAtleta.filter(s => s.atletaId !== atleta.id);
  const token = A.criarSessao(db, atleta.id);
  await A.salvar(db);
  res.setHeader('Set-Cookie', A.cookieSessao(token));
  return res.json({ ok: true });
});

const validar_carteirinha = async (req, res) => {
  try {
    if (req.method !== 'POST') return res.status(405).json({ erro: 'metodo' });
    if (!autenticado(req)) return res.status(403).json({ erro: 'Acesso restrito ao administrador.' });
    const d = await A.corpo(req);
    const codigo = String(d.codigo || '').trim().replace(/^NPR-CARD:/, '');
    if (!codigo) return res.status(400).json({ erro: 'Código não informado.' });
    const db = A.garantirColecoes(await A.ler());
    const atleta = db.atletas.find(a => a.cardToken && a.cardToken === codigo && a.ativo !== false);
    if (!atleta) return res.status(404).json({ ok: false, erro: 'Carteirinha não reconhecida.' });
    return res.json({
      ok: true, valida: true,
      atleta: { nome: atleta.nome, numero: atleta.numero, equipe: atleta.equipe || '',
        cidade: atleta.cidade || '', estado: atleta.estado || '' }
    });
  } catch (e) { return res.status(500).json({ erro: String(e && e.message || e) }); }
};

module.exports = { 'cadastro': cadastro, 'login': login, 'logout': logout, 'me': me, 'perfil': perfil, 'inscricoes': inscricoes, 'pagamentos': pagamentos, 'carteirinha': carteirinha, 'senha': senha, 'validar-carteirinha': validar_carteirinha };
