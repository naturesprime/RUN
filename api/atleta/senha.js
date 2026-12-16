// POST /api/atleta/senha — altera a própria senha (exige a atual) e
// revoga todas as outras sessões, mantendo só a atual (novo cookie).
const A = require('../_atleta');
module.exports = A.comAtleta(async (req, res, db, atleta) => {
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
