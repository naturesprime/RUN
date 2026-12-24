// Check-in por QR Code — somente ADM logado.
// POST {acao:'consultar', codigo}        -> dados da inscrição (sem CPF)
// POST {acao:'marcar', codigo, tipo}     -> tipo 'kit' | 'presenca';
//      duplicado devolve jaMarcado:true com a data/hora original.
// GET  ?eventoId=<id>                    -> lista + contadores do evento
// O QR sozinho não expõe dados nem marca nada: tudo exige sessão ADM.
const { ler, salvar } = require('./_store');
const seg = require('./_seguranca');
const { autenticado } = require('./_auth');
const C = require('./_checkin');

// Rate-limit básico em memória (por instância): 60 consultas/min por IP.
const JANELA_MS = 60 * 1000, LIMITE = 60;
const acessos = new Map();
function limitado(req) {
  const ip = String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || 'sem-ip').split(',')[0].trim();
  const agora = Date.now();
  const lista = (acessos.get(ip) || []).filter(t => agora - t < JANELA_MS);
  lista.push(agora);
  acessos.set(ip, lista);
  if (acessos.size > 500) acessos.clear();
  return lista.length > LIMITE;
}
const corpo = req => new Promise(r => {
  let b = '';
  req.on('data', c => { b += c; if (b.length > 20000) req.destroy(); });
  req.on('end', () => { try { r(JSON.parse(b)); } catch (e) { r({}); } });
  req.on('error', () => r({}));
});

module.exports = async (req, res) => {
  seg.headers(res);
  try {
    if (!(await autenticado(req)))
      return res.status(401).json({ erro: 'login necessario' });
    if (limitado(req))
      return res.status(429).json({ erro: 'Muitas consultas seguidas. Aguarde um minuto.' });

    if (req.method === 'GET') {
      const eventoId = new URL(req.url, 'https://x').searchParams.get('eventoId') || '';
      const db = await ler();
      // Inscrições confirmadas antigas (antes do QR) ganham código aqui,
      // para a lista do ADM já mostrar quem tem QR válido.
      let gerou = false;
      for (const i of db.inscricoes || [])
        if ((!eventoId || i.eventoId === eventoId) && C.garantirCodigo(db, i)) gerou = true;
      if (gerou) await salvar(db);
      const lista = (db.inscricoes || [])
        .filter(i => i.status !== 'Cancelada' && (!eventoId || i.eventoId === eventoId))
        .sort((a, b) => (a.numero || 0) - (b.numero || 0))
        .map(i => C.resumo(db, i));
      const confirmadas = lista.filter(i => i.pagamento === 'Confirmado');
      return res.json({
        ok: true, lista,
        contadores: {
          total: lista.length,
          confirmadas: confirmadas.length,
          kitsRetirados: confirmadas.filter(i => i.kitRetiradoEm).length,
          presencas: confirmadas.filter(i => i.presencaEm).length
        }
      });
    }

    if (req.method === 'POST') {
      const d = await corpo(req);
      const db = await ler();
      const insc = C.acharPorCodigo(db, d.codigo);
      if (!insc)
        return res.status(404).json({ ok: false, erro: 'Código não reconhecido. Confira o QR ou digite o código do atleta.' });
      if (insc.status === 'Cancelada')
        return res.status(409).json({ ok: false, erro: 'Inscrição cancelada.', inscricao: C.resumo(db, insc) });
      if (insc.pagamento !== 'Confirmado')
        return res.status(409).json({ ok: false, erro: 'Pagamento ainda não confirmado para esta inscrição.', inscricao: C.resumo(db, insc) });
      if (d.acao === 'consultar')
        return res.json({ ok: true, inscricao: C.resumo(db, insc) });
      if (d.acao === 'marcar') {
        if (d.tipo !== 'kit' && d.tipo !== 'presenca')
          return res.status(400).json({ erro: 'Tipo inválido: use kit ou presenca.' });
        const r = C.marcar(insc, d.tipo);
        if (!r.jaMarcado) await salvar(db);
        return res.json({
          ok: true, jaMarcado: r.jaMarcado, tipo: d.tipo, em: r.em,
          aviso: r.jaMarcado
            ? (d.tipo === 'kit' ? '⚠️ Kit já retirado em ' : '⚠️ Presença já marcada em ') +
              new Date(r.em).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' }) + '.'
            : null,
          inscricao: C.resumo(db, insc)
        });
      }
      return res.status(400).json({ erro: 'Ação inválida.' });
    }

    return res.status(405).json({ erro: 'metodo' });
  } catch (e) { return seg.erroInterno(res, e); }
};
