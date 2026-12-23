// Backup completo (Fase 0): JSON compartilhado + todos os arquivos KV.
// - GET (ADM): baixa o backup completo. POST (ADM): grava cópia datada
//   SOMENTE privada no Blob (sem fallback público; se a loja atual não
//   aceitar privado, responde erro honesto e nada é gravado).
// - POST ?acao=restaurar (ADM): restaura backup completo validado, com
//   backup automático do estado atual antes (download no navegador é feito
//   pelo painel; aqui gravamos snapshot privado quando possível) e
//   conferência de contagens ao final. É o mecanismo de migração para a
//   loja privada: baixar completo -> criar loja privada -> envs -> restaurar.
// - GET cron (Bearer CRON_SECRET >=16): grava cópia privada; sem secret, 401.
const crypto = require('crypto');
const { ler, salvar } = require('./_store');
const kv = require('./_kv');
const { autenticado } = require('./_auth');
const seg = require('./_seguranca');

async function montarBackup() {
  const dados = await ler();
  const registrosKv = await kv.listarTudo();
  return {
    tipo: 'backup-natures-prime-run', versao: 1,
    geradoEm: new Date().toISOString(), dados,
    kv: Object.fromEntries(registrosKv.map(r => [r.chave, r.valor])),
    manifesto: {
      eventos: (dados.eventos || []).length,
      inscricoes: (dados.inscricoes || []).length,
      pagamentos: (dados.pagamentos || []).length,
      comunicacoes: (dados.comunicacoes || []).length,
      auditoria: (dados.auditoria || []).length,
      registrosKv: registrosKv.length
    }
  };
}
function validarBackup(b) {
  if (!b || b.tipo !== 'backup-natures-prime-run') return 'Arquivo não é um backup completo do Nature\'s Prime Run.';
  if (!b.dados || typeof b.dados !== 'object') return 'Backup sem dados.';
  for (const k of ['eventos','inscricoes','pagamentos','comunicacoes'])
    if (!Array.isArray(b.dados[k])) return 'Backup inválido: campo ' + k + ' ausente.';
  if (!b.kv || typeof b.kv !== 'object' || Array.isArray(b.kv)) return 'Backup sem registros de conta (kv).';
  return null;
}
async function gravarCopiaPrivada(backup) {
  const corpo = JSON.stringify(backup);
  const hash = crypto.createHash('sha256').update(corpo).digest('hex');
  const caminho = 'backups/backup-' + backup.geradoEm.replace(/[:.]/g, '-') + '.json';
  if (process.env.NPR_DADOS_FILE) {
    require('fs').writeFileSync(process.env.NPR_DADOS_FILE + '.backup.json', corpo);
  } else {
    const { put } = require('@vercel/blob');
    const { opcoesPrivado } = require('./_blob');
    await put(caminho, corpo, opcoesPrivado({ addRandomSuffix: true, contentType: 'application/json' }));
  }
  return hash;
}
function cronAutorizado(req) {
  const s = process.env.CRON_SECRET || '';
  const recebido = String(req.headers.authorization || '');
  return s.length >= 16 && recebido.length === ('Bearer ' + s).length &&
    crypto.timingSafeEqual(Buffer.from(recebido), Buffer.from('Bearer ' + s));
}
function corpo(req, limite) {
  return new Promise(resolve => { let b = '';
    req.on('data', c => { b += c; if (b.length > limite) req.destroy(); });
    req.on('end', () => { try { resolve(JSON.parse(b || '{}')); } catch (e) { resolve(null); } });
    req.on('error', () => resolve(null)); });
}
module.exports = async (req, res) => {
  seg.headers(res);
  try {
    const ehAdm = await autenticado(req);
    const ehCron = cronAutorizado(req);
    const acao = new URL(req.url, 'https://x').searchParams.get('acao');
    if (req.method === 'GET' && ehAdm && !ehCron) {
      const backup = await montarBackup();
      res.setHeader('Content-Disposition', 'attachment; filename="backup-completo-natures-prime-run-' + backup.geradoEm.slice(0,10) + '.json"');
      return res.json(backup);
    }
    if (req.method === 'POST' && ehAdm && acao === 'restaurar') {
      const b = await corpo(req, 30 * 1024 * 1024);
      const erro = validarBackup(b);
      if (erro) return res.status(400).json({ erro });
      if (b.confirmacao !== 'RESTAURAR')
        return res.status(400).json({ erro: 'Confirmação administrativa ausente.' });
      // Backup automático do estado atual antes de restaurar.
      let snapshot = 'download-no-painel';
      try { await gravarCopiaPrivada(await montarBackup()); snapshot = 'privado-no-servidor'; }
      catch (e) { /* loja ainda pública: painel já baixou o estado atual */ }
      const chaves = Object.keys(b.kv);
      for (const chave of chaves) await kv.putJson(chave, b.kv[chave]);
      await salvar(b.dados);
      const depois = await montarBackup();
      const ok = depois.manifesto.inscricoes >= (b.manifesto ? b.manifesto.inscricoes : 0) &&
                 depois.manifesto.registrosKv >= chaves.length;
      return res.json({ ok, snapshotAnterior: snapshot,
        manifestoRestaurado: b.manifesto || null, manifestoAtual: depois.manifesto });
    }
    if ((req.method === 'POST' && ehAdm) || (req.method === 'GET' && ehCron)) {
      const backup = await montarBackup();
      try {
        const hash = await gravarCopiaPrivada(backup);
        return res.json({ ok: true, geradoEm: backup.geradoEm, sha256: hash, manifesto: backup.manifesto });
      } catch (e) {
        return res.status(503).json({ erro: 'Backup no servidor exige loja Blob privada (Fase 0). Use “Baixar backup completo” e conclua a migração para loja privada.', manifesto: backup.manifesto });
      }
    }
    return res.status(401).json({ erro: 'Acesso restrito ao administrador.' });
  } catch (e) { return seg.erroInterno(res, e); }
};
module.exports.montarBackup = montarBackup;
module.exports.validarBackup = validarBackup;
