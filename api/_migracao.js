// Migração automática loja pública antiga -> loja privada (Fase 0, Etapa 3).
// Roda no servidor, na primeira leitura/gravação após o deploy com
// NPR_BLOB_PRIVATE=1, nesta ordem segura:
//   1. lê TODOS os dados da loja antiga (token explícito, somente leitura);
//   2. grava backup completo na loja PRIVADA e confere (hash + contagens)
//      ANTES de copiar qualquer registro vivo;
//   3. copia KV (sem sobrescrever chave que já exista na privada) e o JSON
//      principal (só se ainda não existir na privada);
//   4. confere contagens na privada e só então grava o marcador.
// A loja antiga NUNCA é apagada nem alterada aqui. Se qualquer passo falhar,
// lança erro (fail-closed) e tenta de novo na próxima requisição — nenhum
// dado é servido de loja errada nem gravado em público.
const crypto = require('crypto');
const blob = require('./_blob');

const NOME_DADOS = 'npr-dados.json';
const PREFIXO_KV = 'npr-kv/';
const MARCADOR = 'npr-kv/_migracao/privado-v1.json';

let promessa = null;

function manifestoDe(dados, qtdKv) {
  const d = dados || {};
  return {
    eventos: (d.eventos || []).length,
    inscricoes: (d.inscricoes || []).length,
    pagamentos: (d.pagamentos || []).length,
    comunicacoes: (d.comunicacoes || []).length,
    auditoria: (d.auditoria || []).length,
    registrosKv: qtdKv
  };
}

async function executar() {
  const marcador = await blob.getJsonBlob(MARCADOR, 'privado');
  if (marcador) return marcador;

  // 1) Leitura completa da loja antiga (somente leitura).
  const dadosLegado = await blob.getJsonBlob(NOME_DADOS, 'legado');
  const blobsKv = await blob.listarBlobs(PREFIXO_KV, 'legado');
  const kvLegado = {};
  for (const b of blobsKv) {
    const chave = b.pathname.slice(PREFIXO_KV.length).replace(/\.json$/, '');
    const valor = await blob.getJsonBlob(b.pathname, 'legado');
    if (valor !== null) kvLegado[chave] = valor;
  }
  const manifesto = manifestoDe(dadosLegado, Object.keys(kvLegado).length);

  // 2) Backup completo na loja privada, conferido antes de copiar.
  const backup = {
    tipo: 'backup-natures-prime-run', versao: 1,
    geradoEm: new Date().toISOString(),
    origem: 'pre-migracao-loja-privada',
    dados: dadosLegado || {}, kv: kvLegado, manifesto
  };
  const corpo = JSON.stringify(backup);
  const hash = crypto.createHash('sha256').update(corpo).digest('hex');
  const caminhoBackup = 'backups/pre-migracao-' + backup.geradoEm.replace(/[:.]/g, '-') + '.json';
  await blob.putTexto(caminhoBackup, corpo, 'privado');
  const relido = await blob.getTexto(caminhoBackup, 'privado');
  if (!relido || crypto.createHash('sha256').update(relido).digest('hex') !== hash)
    throw new Error('Backup pré-migração não conferiu na loja privada; migração abortada.');

  // 3) Cópia sem sobrescrever o que já existir na privada.
  const existentes = new Set(
    (await blob.listarBlobs(PREFIXO_KV, 'privado')).map(b => b.pathname));
  let kvCopiados = 0, kvJaExistiam = 0;
  for (const chave of Object.keys(kvLegado)) {
    const caminho = PREFIXO_KV + chave + '.json';
    if (existentes.has(caminho)) { kvJaExistiam++; continue; }
    await blob.putTexto(caminho, JSON.stringify(kvLegado[chave]), 'privado');
    kvCopiados++;
  }
  let dadosCopiados = false;
  const dadosPrivado = await blob.getJsonBlob(NOME_DADOS, 'privado');
  if (!dadosPrivado && dadosLegado) {
    await blob.putTexto(NOME_DADOS, JSON.stringify(dadosLegado), 'privado');
    dadosCopiados = true;
  }

  // 4) Conferência de contagens na privada antes do marcador.
  const conferido = await blob.getJsonBlob(NOME_DADOS, 'privado');
  const manifestoPrivado = manifestoDe(conferido,
    (await blob.listarBlobs(PREFIXO_KV, 'privado')).length);
  if (dadosLegado && !conferido)
    throw new Error('JSON principal não apareceu na loja privada; migração não concluída.');
  if (manifestoPrivado.registrosKv < manifesto.registrosKv)
    throw new Error('Contagem KV na loja privada menor que a antiga; migração não concluída.');
  if (dadosCopiados && (manifestoPrivado.eventos !== manifesto.eventos ||
      manifestoPrivado.inscricoes !== manifesto.inscricoes))
    throw new Error('Contagens do JSON migrado não batem; migração não concluída.');

  const registro = {
    migradoEm: new Date().toISOString(), backup: caminhoBackup, sha256: hash,
    manifestoLegado: manifesto, manifestoPrivado,
    kvCopiados, kvJaExistiam, dadosCopiados
  };
  await blob.putTexto(MARCADOR, JSON.stringify(registro), 'privado');
  // Leitura de volta do marcador = prova de gravação+leitura no privado.
  const prova = await blob.getJsonBlob(MARCADOR, 'privado');
  if (!prova || prova.sha256 !== hash)
    throw new Error('Marcador de migração não conferiu na loja privada.');
  return registro;
}

async function garantirMigracao() {
  if (!blob.privadoAtivo() || process.env.NPR_DADOS_FILE) return null;
  if (!promessa) {
    promessa = executar().catch(e => { promessa = null; throw e; });
  }
  return promessa;
}
module.exports = { garantirMigracao, MARCADOR };
