// Backup completo (Fase 0): JSON compartilhado + todos os arquivos KV.
// - GET  (ADM autenticado): baixa o backup completo em JSON.
// - POST (ADM) ou GET do cron da Vercel (Authorization: Bearer CRON_SECRET):
//   grava cópia datada no Blob em backups/ com sufixo aleatório
//   (URL não adivinhável; privada quando NPR_BLOB_PRIVATE=1) e devolve
//   só o manifesto (contagens), nunca dados pessoais.
// Sem CRON_SECRET configurado, o cron não grava nada (estado honesto).
const crypto = require('crypto');
const { ler } = require('./_store');
const kv = require('./_kv');
const { autenticado } = require('./_auth');

async function montarBackup() {
  const dados = await ler();
  const registrosKv = await kv.listarTudo();
  return {
    tipo: 'backup-natures-prime-run',
    versao: 1,
    geradoEm: new Date().toISOString(),
    dados,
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

function cronAutorizado(req) {
  const segredo = process.env.CRON_SECRET || '';
  return segredo.length >= 16 &&
    String(req.headers.authorization || '') === 'Bearer ' + segredo;
}

module.exports = async (req, res) => {
  try {
    const ehAdm = autenticado(req);
    const ehCron = cronAutorizado(req);
    if (req.method === 'GET' && ehAdm && !ehCron) {
      const backup = await montarBackup();
      const nome = 'backup-natures-prime-run-' + backup.geradoEm.slice(0, 10) + '.json';
      res.setHeader('Content-Disposition', 'attachment; filename="' + nome + '"');
      return res.json(backup);
    }
    if ((req.method === 'POST' && ehAdm) || (req.method === 'GET' && ehCron)) {
      const backup = await montarBackup();
      const corpo = JSON.stringify(backup);
      const hash = crypto.createHash('sha256').update(corpo).digest('hex');
      const caminho = 'backups/backup-' + backup.geradoEm.replace(/[:.]/g, '-') + '.json';
      if (process.env.NPR_DADOS_FILE) {
        const fs = require('fs');
        fs.writeFileSync(process.env.NPR_DADOS_FILE + '.backup.json', corpo);
      } else {
        const { put } = require('@vercel/blob');
        const privado = process.env.NPR_BLOB_PRIVATE === '1';
        try {
          await put(caminho, corpo, {
            access: privado ? 'private' : 'public',
            addRandomSuffix: true, contentType: 'application/json'
          });
        } catch (e) {
          if (!privado) throw e;
          await put(caminho, corpo, {
            access: 'public', addRandomSuffix: true, contentType: 'application/json'
          });
        }
      }
      return res.json({ ok: true, geradoEm: backup.geradoEm, sha256: hash, manifesto: backup.manifesto });
    }
    return res.status(401).json({ erro: 'Acesso restrito ao administrador.' });
  } catch (e) { return res.status(500).json({ erro: String(e && e.message || e) }); }
};
module.exports.montarBackup = montarBackup;
