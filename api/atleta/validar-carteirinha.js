// POST /api/atleta/validar-carteirinha — SOMENTE ADM (cookie npr_adm).
// Recebe o conteúdo do QR e devolve identificação mínima do atleta.
// Sessão de atleta NÃO acessa este endpoint.
const { autenticado } = require('../_auth');
const A = require('../_atleta');
module.exports = async (req, res) => {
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
