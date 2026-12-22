const { ler, salvar } = require('./_store');
const { autenticado } = require('./_auth');
const { ajustarEventos } = require('./_evento-ajustes');
module.exports = async (req, res) => {
  try {
    if (req.method === 'GET') {
      const d = await ler();
      ajustarEventos(d.eventos);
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
