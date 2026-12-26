const { ler, salvar, modoArmazenamento } = require('./_store');
const seg = require('./_seguranca');
const emailSvc = require('./_email');
const { autenticado, fonteSenha } = require('./_auth');
const { ajustarEventos } = require('./_evento-ajustes');
module.exports = async (req, res) => {
  seg.headers(res);
  try {
    if (req.method === 'GET') {
      const d = await ler();
      ajustarEventos(d.eventos);
      if (await autenticado(req)) {
        // Nunca expor hashes de senha/sessões dos atletas, nem para o ADM.
        const copia = { ...d };
        const kv = require('./_kv');
        copia.atletas = (await kv.listar('atleta/')).map(r => {
          const { senhaHash, cardToken, foto, ...resto } = r.valor; return resto;
        });
        delete copia.sessoesAtleta;
        delete copia.tentativasLogin;
        const migracao = await kv.getJson('_migracao/privado-v1').catch(() => null);
        copia._seguranca = { armazenamento: modoArmazenamento(),
          senhaAdm: await fonteSenha().catch(() => null),
          emailConfigurado: emailSvc.configurado(),
          cronConfigurado: (process.env.CRON_SECRET || '').length >= 16,
          migracao: migracao ? { migradoEm: migracao.migradoEm,
            manifestoLegado: migracao.manifestoLegado,
            manifestoPrivado: migracao.manifestoPrivado,
            kvCopiados: migracao.kvCopiados } : null };
        return res.json(copia);
      }
      const pub = (d.eventos || []).filter(e => ['Publicado', 'Inscrições abertas', 'Esgotado', 'Inscrições encerradas'].includes(e.status));
      seg.corsPublico(req, res, 'GET,OPTIONS'); res.setHeader('Cache-Control','public, max-age=60');
      const waDig = String((d.config && d.config.whatsapp) || '').replace(/\D/g, '');
      const whatsappEquipe = waDig.length >= 12 ? waDig
        : waDig.length >= 10 ? '55' + waDig : '55629915424777';
      return res.json({ eventos: pub, publico: true, whatsappEquipe });
    }
    if (req.method === 'PUT') {
      if (!(await autenticado(req))) return res.status(401).json({ erro: 'login necessario' });
      let b = ''; req.on('data', c => b += c); req.on('end', async () => {
        let novo; try { novo = JSON.parse(b); } catch (e) { return res.status(400).json({ erro: 'json invalido' }); }
        if (!novo || typeof novo !== 'object' || ['eventos','inscricoes','pagamentos','comunicacoes'].some(k => novo[k] !== undefined && !Array.isArray(novo[k])))
          return res.status(400).json({ erro: 'dados invalidos: formato nao reconhecido, nada foi salvo' });
        if (novo.tipo === 'backup-natures-prime-run')
          return res.status(400).json({ erro: 'Este e o backup completo: use Restaurar backup completo em Configuracoes.' });
        // Preserva pagamentos/inscrições do servidor que o painel ainda não viu
        // (ex.: inscrição paga via Mercado Pago enquanto o ADM estava aberto).
        const atual = await ler();
        // Check-in (código/kit/presença) é gravado pelo servidor na leitura
        // do QR: painel aberto antes disso não pode apagar essas marcações.
        const atualPorId = new Map((atual.inscricoes || []).map(i => [i.id, i]));
        for (const i of novo.inscricoes || []) {
          const a = atualPorId.get(i.id); if (!a) continue;
          if (a.checkinCodigo && !i.checkinCodigo) i.checkinCodigo = a.checkinCodigo;
          if (a.kitRetiradoEm && !i.kitRetiradoEm) i.kitRetiradoEm = a.kitRetiradoEm;
          if (a.presencaEm && !i.presencaEm) i.presencaEm = a.presencaEm;
        }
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
  } catch (e) { return seg.erroInterno(res, e); }
};
