// Chave-valor em arquivos Blob individuais (um por registro).
// Contas de atleta, sessões e tentativas NÃO ficam no JSON compartilhado:
// gravar o JSON inteiro a partir de uma leitura velha apagaria registros
// recentes de outras pessoas. Arquivo individual = escrita isolada.
// NPR_DADOS_FILE (testes locais): mapa JSON em arquivo irmão.
// FASE 0 Etapa 3: com NPR_BLOB_PRIVATE=1, tudo exclusivamente na loja
// privada (OIDC), sem token antigo e sem fallback público; a migração
// automática roda antes da primeira operação (api/_migracao.js).
const fs = require('fs');
const blob = require('./_blob');
const { garantirMigracao } = require('./_migracao');
const PREFIXO = 'npr-kv/';

function arquivoLocal() { return process.env.NPR_DADOS_FILE + '.kv.json'; }
function lerLocal() {
  try { return JSON.parse(fs.readFileSync(arquivoLocal(), 'utf8')); } catch (e) { return {}; }
}
function salvarLocal(mapa) { fs.writeFileSync(arquivoLocal(), JSON.stringify(mapa)); }
function modo() { return blob.privadoAtivo() ? 'privado' : 'legado'; }
async function preparar() { if (blob.privadoAtivo()) await garantirMigracao(); }

async function getJson(chave) {
  if (process.env.NPR_DADOS_FILE) {
    const mapa = lerLocal();
    return Object.prototype.hasOwnProperty.call(mapa, chave) ? mapa[chave] : null;
  }
  await preparar();
  return blob.getJsonBlob(PREFIXO + chave + '.json', modo());
}

async function putJson(chave, valor) {
  if (process.env.NPR_DADOS_FILE) {
    const mapa = lerLocal(); mapa[chave] = valor; salvarLocal(mapa); return;
  }
  await preparar();
  await blob.putTexto(PREFIXO + chave + '.json', JSON.stringify(valor), modo());
}

async function delChave(chave) {
  if (process.env.NPR_DADOS_FILE) {
    const mapa = lerLocal(); delete mapa[chave]; salvarLocal(mapa); return;
  }
  await preparar();
  try { await blob.delBlob(PREFIXO + chave + '.json', modo()); } catch (e) { /* já não existe */ }
}

// Lista registros de um prefixo (ex.: 'atleta/'). Escala da equipe: ok.
async function listar(prefixo) {
  if (process.env.NPR_DADOS_FILE) {
    const mapa = lerLocal();
    return Object.keys(mapa).filter(k => k.startsWith(prefixo))
      .map(k => ({ chave: k, valor: mapa[k] }));
  }
  await preparar();
  const blobs = await blob.listarBlobs(PREFIXO + prefixo, modo());
  const saida = [];
  for (const b of blobs) {
    const chave = b.pathname.slice(PREFIXO.length).replace(/\.json$/, '');
    const valor = await blob.getJsonBlob(b.pathname, modo());
    if (valor !== null) saida.push({ chave, valor });
  }
  return saida;
}

// Todos os registros KV (backup completo). Só uso administrativo/cron.
async function listarTudo() { return listar(''); }

module.exports = { getJson, putJson, delChave, listar, listarTudo };
