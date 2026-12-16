// POST /api/atleta/cadastro — cria a conta do atleta e já inicia a sessão.
// CPF e e-mail únicos entre contas de atleta. Senha só como hash scrypt.
const crypto = require('crypto');
const A = require('../_atleta');
module.exports = async (req, res) => {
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
    res.setHeader('Set-Cookie', A.cookieSessao(token));
    return res.status(201).json({ ok: true, atleta: A.perfilPublico(atleta) });
  } catch (e) { return res.status(500).json({ erro: String(e && e.message || e) }); }
};
