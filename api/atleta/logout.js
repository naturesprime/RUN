// POST /api/atleta/logout — revoga a sessão no servidor e limpa o cookie.
const A = require('../_atleta');
module.exports = async (req, res) => {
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
