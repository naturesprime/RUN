// Armazenamento compartilhado (mesmo JSON no Vercel Blob usado por api/dados.js).
// NPR_DADOS_FILE: apenas para testes locais (arquivo JSON), nunca em produção.
//
// Leitura SEM cache de CDN (get useCache:false): ler uma versão velha faria a
// próxima gravação apagar registros recentes (contas de atleta, inscrições).
// Gravação preferencialmente PRIVADA (o JSON tem dados pessoais); se a loja
// Blob não aceitar privado, volta para público como antes.
const fs = require('fs');
const NOME = 'npr-dados.json';
const vazio = () => ({ eventos: [], inscricoes: [], comunicacoes: [], pagamentos: [], atletas: [], sessoesAtleta: [], tentativasLogin: {}, config: { equipe: "Nature's Prime Run", email: '', whatsapp: '' } });

async function lerBlob(access) {
  const { get } = require('@vercel/blob');
  // Token explícito: sem ele o SDK pode resolver outra loja via OIDC.
  const r = await get(NOME, { access, useCache: false, token: process.env.BLOB_READ_WRITE_TOKEN });
  if (!r || r.statusCode !== 200 || !r.stream) return null;
  const texto = await new Response(r.stream).text();
  return JSON.parse(texto);
}

async function ler() {
  if (process.env.NPR_DADOS_FILE) {
    try { return { ...vazio(), ...JSON.parse(fs.readFileSync(process.env.NPR_DADOS_FILE, 'utf8')) }; }
    catch (e) { return vazio(); }
  }
  if (process.env.NPR_BLOB_PRIVATE === '1') {
    try {
      const privado = await lerBlob('private');
      if (privado) return { ...vazio(), ...privado };
    } catch (e) { /* tenta o legado público */ }
  }
  try {
    const publico = await lerBlob('public');
    if (publico) return { ...vazio(), ...publico };
  } catch (e) { console.error('lerBlob publico falhou:', e.message); }
  const { list } = require('@vercel/blob');
  const { blobs } = await list({ prefix: NOME });
  if (!blobs.length) return vazio();
  const sep = blobs[0].url.includes('?') ? '&' : '?';
  const r = await fetch(blobs[0].url + sep + 'v=' + Date.now(), { cache: 'no-store' });
  const d = await r.json();
  return { ...vazio(), ...d };
}

async function salvar(d) {
  if (process.env.NPR_DADOS_FILE) { fs.writeFileSync(process.env.NPR_DADOS_FILE, JSON.stringify(d)); return; }
  const { put, list, del } = require('@vercel/blob');
  const corpo = JSON.stringify(d);
  if (process.env.NPR_BLOB_PRIVATE !== '1') {
    await put(NOME, corpo, { access: 'public', addRandomSuffix: false, contentType: 'application/json', allowOverwrite: true, cacheControlMaxAge: 60 });
    return;
  }
  try {
    await put(NOME, corpo, { access: 'private', addRandomSuffix: false, contentType: 'application/json', allowOverwrite: true });
    // Migração concluída: apaga a cópia pública antiga (dados pessoais).
    try {
      const { blobs } = await list({ prefix: NOME });
      const publicos = blobs.filter(b => b.url.includes('.public.')).map(b => b.url);
      if (publicos.length) await del(publicos);
    } catch (e) { console.error('Nao consegui apagar blob publico antigo:', e.message); }
    return;
  } catch (e) {
    console.error('Blob privado recusado, gravando publico:', e.message);
  }
  await put(NOME, corpo, { access: 'public', addRandomSuffix: false, contentType: 'application/json', allowOverwrite: true, cacheControlMaxAge: 60 });
}
module.exports = { ler, salvar, vazio, NOME };
