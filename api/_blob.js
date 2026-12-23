// Acesso ao Vercel Blob com loja explícita por modo (Fase 0, Etapa 3).
// - Privado (NPR_BLOB_PRIVATE=1): loja privada conectada via OIDC
//   (BLOB_STORE_ID). NUNCA passa BLOB_READ_WRITE_TOKEN: um token explícito
//   venceria o OIDC e apontaria para a loja pública antiga (split-brain).
// - Legado (sem a flag): loja pública antiga, token explícito, só para
//   reversão/migração. Nunca usado para gravar com a flag ligada.
function privadoAtivo() { return process.env.NPR_BLOB_PRIVATE === '1'; }

function opcoesPrivado(extra) {
  const o = { ...(extra || {}), access: 'private' };
  if (process.env.BLOB_STORE_ID) o.storeId = process.env.BLOB_STORE_ID;
  return o;
}
function opcoesLegado(extra) {
  return { ...(extra || {}), access: 'public', token: process.env.BLOB_READ_WRITE_TOKEN };
}
function opcoes(modo, extra) {
  return modo === 'privado' ? opcoesPrivado(extra) : opcoesLegado(extra);
}

// Retorna o texto ou null se o arquivo não existe. Erro de acesso/rede
// LANÇA (fail-closed): tratar erro como "vazio" faria a próxima gravação
// apagar registros reais.
async function getTexto(caminho, modo) {
  const { get } = require('@vercel/blob');
  const r = await get(caminho, opcoes(modo, { useCache: false }));
  if (!r || r.statusCode !== 200 || !r.stream) return null;
  return await new Response(r.stream).text();
}
async function getJsonBlob(caminho, modo) {
  const t = await getTexto(caminho, modo);
  return t === null ? null : JSON.parse(t);
}
async function putTexto(caminho, corpo, modo) {
  const { put } = require('@vercel/blob');
  await put(caminho, corpo, opcoes(modo, {
    addRandomSuffix: false, contentType: 'application/json', allowOverwrite: true,
    ...(modo === 'legado' ? { cacheControlMaxAge: 60 } : {})
  }));
}
async function delBlob(caminho, modo) {
  const { del } = require('@vercel/blob');
  await del(caminho, opcoes(modo));
}
// Lista TODOS os blobs do prefixo (com paginação por cursor).
async function listarBlobs(prefixo, modo) {
  const { list } = require('@vercel/blob');
  const saida = [];
  let cursor;
  do {
    const r = await list(opcoes(modo, { prefix: prefixo, limit: 1000, cursor }));
    saida.push(...(r.blobs || []));
    cursor = r.hasMore ? r.cursor : undefined;
  } while (cursor);
  return saida;
}
module.exports = { privadoAtivo, opcoesPrivado, opcoesLegado, getTexto, getJsonBlob, putTexto, delBlob, listarBlobs };
