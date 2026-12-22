const { ler, salvar } = require('./_store');
const { autenticado } = require('./_auth');
// Informação oficial de retirada de kits da São Silvestre do Cerrado
// (Instagram @corridasaosilvestredocerrado, 22/12/2026), pedida pelo dono
// para o evento que ele criou. Acrescentada na leitura (pública e ADM) sem
// apagar nada; no próximo salvamento do painel ela fica gravada nos dados.
const RETIRADA_SILVESTRE = 'RETIRADA DE KITS\nTerça-feira, 29/12/2026, das 11h às 21h, na Loja Tennis Place, Shopping Cerrado, Goiânia/GO.\nLevar 1 kg de alimento não perecível ou R$ 10,00. Não serão aceitos: sal, açúcar, óleo, fubá, farinha de trigo, massa de tapioca e massa de cuscuz.';
function completarRetirada(eventos) {
  for (const e of eventos || []) {
    if (!/SAO SILVESTRE DO CERRADO/i.test(e.nome || '')) continue;
    if (!String(e.descricao || '').includes('Tennis Place')) {
      e.descricao = (e.descricao ? String(e.descricao).trim() + '\n\n' : '') + RETIRADA_SILVESTRE;
    }
    if (!e.kits || /^a definir$/i.test(String(e.kits).trim())) {
      e.kits = 'Retirada: 29/12/2026, 11h às 21h, Loja Tennis Place (Shopping Cerrado, Goiânia/GO). Levar 1 kg de alimento não perecível ou R$ 10,00.';
    }
  }
  return eventos;
}
module.exports = async (req, res) => {
  try {
    if (req.method === 'GET') {
      const d = await ler();
      completarRetirada(d.eventos);
      if (autenticado(req)) {
        // Nunca expor hashes de senha/sessões dos atletas, nem para o ADM.
        const copia = { ...d };
        const kv = require('./_kv');
        copia.atletas = (await kv.listar('atleta/')).map(r => {
          const { senhaHash, cardToken, foto, ...resto } = r.valor; return resto;
        });
        delete copia.sessoesAtleta;
        delete copia.tentativasLogin;
        return res.json(copia);
      }
      const pub = (d.eventos || []).filter(e => ['Publicado', 'Inscrições abertas', 'Esgotado', 'Inscrições encerradas'].includes(e.status));
      res.setHeader('Access-Control-Allow-Origin', '*'); // leitura pública p/ GitHub Pages
      return res.json({ eventos: pub, publico: true });
    }
    if (req.method === 'PUT') {
      if (!autenticado(req)) return res.status(401).json({ erro: 'login necessario' });
      let b = ''; req.on('data', c => b += c); req.on('end', async () => {
        let novo; try { novo = JSON.parse(b); } catch (e) { return res.status(400).json({ erro: 'json invalido' }); }
        // Preserva pagamentos/inscrições do servidor que o painel ainda não viu
        // (ex.: inscrição paga via Mercado Pago enquanto o ADM estava aberto).
        const atual = await ler();
        const idsNovo = new Set((novo.inscricoes || []).map(i => i.id));
        const extras = (atual.inscricoes || []).filter(i => !idsNovo.has(i.id));
        novo.inscricoes = [...(novo.inscricoes || []), ...extras];
        const pagNovo = new Map((novo.pagamentos || []).map(p => [p.id, p]));
        for (const p of (atual.pagamentos || [])) if (!pagNovo.has(p.id)) pagNovo.set(p.id, p);
        novo.pagamentos = [...pagNovo.values()];
        // Contas de atleta vivem em arquivos próprios (api/_kv.js) e nunca
        // são gravadas pelo painel ADM.
        delete novo.atletas;
        delete novo.sessoesAtleta;
        delete novo.tentativasLogin;
        await salvar(novo);
        res.json({ ok: true });
      }); return;
    }
    res.status(405).json({ erro: 'metodo' });
  } catch (e) { res.status(500).json({ erro: String(e && e.message || e) }); }
};
