// Chave-valor em arquivos Blob individuais (um por registro).
// Contas de atleta, sessões e tentativas NÃO ficam no JSON compartilhado:
// gravar o JSON inteiro a partir de uma leitura velha apagaria registros
// recentes de outras pessoas. Arquivo individual = escrita isolada.
// NPR_DADOS_FILE (testes locais): mapa JSON em arquivo irmão.
const fs = require('fs');
const PREFIXO = 'npr-kv/';

function arquivoLocal() { return process.env.NPR_DADOS_FILE + '.kv.json'; }
function lerLocal() {
  try { return JSON.parse(fs.readFileSync(arquivoLocal(), 'utf8')); } catch (e) { return {}; }
}
function salvarLocal(mapa) { fs.writeFileSync(arquivoLocal(), JSON.stringify(mapa)); }

async function getJson(chave) {
  if (process.env.NPR_DADOS_FILE) {
    const mapa = lerLocal();
    return Object.prototype.hasOwnProperty.call(mapa, chave) ? mapa[chave] : null;
  }
  const { get } = require('@vercel/blob');
  const acessos = process.env.NPR_BLOB_PRIVATE === '1' ? ['private', 'public'] : ['public'];
  for (const access of acessos) {
    try {
      const r = await get(PREFIXO + chave + '.json',
        { access, useCache: false, token: process.env.BLOB_READ_WRITE_TOKEN });
      if (r && r.statusCode === 200 && r.stream)
        return JSON.parse(await new Response(r.stream).text());
    } catch (e) { /* tenta o próximo acesso */ }
  }
  return null;
}

async function putJson(chave, valor) {
  if (process.env.NPR_DADOS_FILE) {
    const mapa = lerLocal(); mapa[chave] = valor; salvarLocal(mapa); return;
  }
  const { put } = require('@vercel/blob');
  if (process.env.NPR_BLOB_PRIVATE === '1') {
    try {
      await put(PREFIXO + chave + '.json', JSON.stringify(valor),
        { access: 'private', addRandomSuffix: false, contentType: 'application/json',
          allowOverwrite: true });
      return;
    } catch (e) { console.error('KV privado recusado, gravando publico:', e.message); }
  }
  await put(PREFIXO + chave + '.json', JSON.stringify(valor),
    { access: 'public', addRandomSuffix: false, contentType: 'application/json',
      allowOverwrite: true, cacheControlMaxAge: 60 });
}

async function delChave(chave) {
  if (process.env.NPR_DADOS_FILE) {
    const mapa = lerLocal(); delete mapa[chave]; salvarLocal(mapa); return;
  }
  const { del } = require('@vercel/blob');
  try { await del(PREFIXO + chave + '.json'); } catch (e) { /* já não existe */ }
}

// Lista registros de um prefixo (ex.: 'atleta/'). Escala da equipe: ok.
async function listar(prefixo) {
  if (process.env.NPR_DADOS_FILE) {
    const mapa = lerLocal();
    return Object.keys(mapa).filter(k => k.startsWith(prefixo))
      .map(k => ({ chave: k, valor: mapa[k] }));
  }
  const { list } = require('@vercel/blob');
  const { blobs } = await list({ prefix: PREFIXO + prefixo });
  const saida = [];
  for (const b of blobs) {
    const chave = b.pathname.slice(PREFIXO.length).replace(/\.json$/, '');
    const valor = await getJson(chave);
    if (valor !== null) saida.push({ chave, valor });
  }
  return saida;
}

// Todos os registros KV (backup completo). Só uso administrativo/cron.
async function listarTudo() {
  if (process.env.NPR_DADOS_FILE) {
    const mapa = lerLocal();
    return Object.keys(mapa).map(k => ({ chave: k, valor: mapa[k] }));
  }
  const { list } = require('@vercel/blob');
  const { blobs } = await list({ prefix: PREFIXO });
  const saida = [];
  for (const b of blobs) {
    const chave = b.pathname.slice(PREFIXO.length).replace(/\.json$/, '');
    const valor = await getJson(chave);
    if (valor !== null) saida.push({ chave, valor });
  }
  return saida;
}

module.exports = { getJson, putJson, delChave, listar, listarTudo };
