// POST /api/atleta/login — e-mail + senha, com limite de tentativas.
// Erro genérico (não revela se o e-mail existe). Sessão em cookie HttpOnly.
const A = require('../_atleta');
module.exports = async (req, res) => {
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
