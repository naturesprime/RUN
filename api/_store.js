// Armazenamento compartilhado (mesmo JSON no Vercel Blob usado por api/dados.js).
// NPR_DADOS_FILE: apenas para testes locais (arquivo JSON), nunca em produção.
const fs = require('fs');
const NOME = 'npr-dados.json';
const vazio = () => ({ eventos: [], inscricoes: [], comunicacoes: [], pagamentos: [], atletas: [], sessoesAtleta: [], tentativasLogin: {}, config: { equipe: "Nature's Prime Run", email: '', whatsapp: '' } });
async function ler() {
  if (process.env.NPR_DADOS_FILE) {
    try { return { ...vazio(), ...JSON.parse(fs.readFileSync(process.env.NPR_DADOS_FILE, 'utf8')) }; }
    catch (e) { return vazio(); }
  }
  const { list } = require('@vercel/blob');
  const { blobs } = await list({ prefix: NOME });
  if (!blobs.length) return vazio();
  const r = await fetch(blobs[0].url);
  const d = await r.json();
  return { ...vazio(), ...d };
}
async function salvar(d) {
  if (process.env.NPR_DADOS_FILE) { fs.writeFileSync(process.env.NPR_DADOS_FILE, JSON.stringify(d)); return; }
  const { put } = require('@vercel/blob');
  await put(NOME, JSON.stringify(d), { access: 'public', addRandomSuffix: false, contentType: 'application/json', allowOverwrite: true });
}
module.exports = { ler, salvar, vazio, NOME };
