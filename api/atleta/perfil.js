// PUT /api/atleta/perfil — altera só campos autorizados do próprio cadastro.
// CPF e e-mail são imutáveis pelo atleta. Nome, RG e nascimento (sensíveis)
// exigem a senha atual. ID de outro atleta no corpo/query é recusado.
const A = require('../_atleta');
const LIVRES = ['apelido', 'equipe', 'cidade', 'estado', 'telefone', 'sexo', 'camiseta'];
const SENSIVEIS = ['nome', 'rg', 'nascimento'];
module.exports = A.comAtleta(async (req, res, db, atleta) => {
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
