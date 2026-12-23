// Armazenamento compartilhado (mesmo JSON no Vercel Blob usado por api/dados.js).
// NPR_DADOS_FILE: apenas para testes locais (arquivo JSON), nunca em produção.
//
// Leitura SEM cache de CDN (get useCache:false): ler uma versão velha faria a
// próxima gravação apagar registros recentes (contas de atleta, inscrições).
// FASE 0: com NPR_BLOB_PRIVATE=1 a gravação é SOMENTE privada (falha
// fechado, sem fallback público). Sem a flag, mantém o legado público para
// não interromper inscrições/pagamentos antes da migração do dono — a
// ativação exige loja privada + restauração do backup completo (ver
// api/backup.js). Nunca ativar a flag sem migrar os dados antes.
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
  // Somente privado: se recusar, lança erro (nunca grava dado pessoal público).
  await put(NOME, corpo, { access: 'private', addRandomSuffix: false, contentType: 'application/json', allowOverwrite: true });
  try {
    const { blobs } = await list({ prefix: NOME });
    const publicos = blobs.filter(b => b.url.includes('.public.')).map(b => b.url);
    if (publicos.length) await del(publicos);
  } catch (e) { console.error('Nao consegui apagar blob publico antigo:', e.message); }
}
function modoArmazenamento(){return process.env.NPR_BLOB_PRIVATE==='1'?'privado':'legado-publico';}
module.exports = { ler, salvar, vazio, NOME, modoArmazenamento };
