// Armazenamento compartilhado (JSON principal no Vercel Blob).
// NPR_DADOS_FILE: apenas para testes locais (arquivo JSON), nunca em produção.
// Leitura SEM cache de CDN (useCache:false): ler uma versão velha faria a
// próxima gravação apagar registros recentes.
// FASE 0 Etapa 3: com NPR_BLOB_PRIVATE=1, leitura E gravação são
// EXCLUSIVAMENTE na loja privada (OIDC/BLOB_STORE_ID), sem token antigo e
// sem fallback público (fail-closed). Na primeira operação, a migração
// automática (api/_migracao.js) copia os dados da loja antiga com backup
// conferido antes. Sem a flag, comportamento legado público (reversão).
const fs = require('fs');
const blob = require('./_blob');
const { garantirMigracao } = require('./_migracao');
const NOME = 'npr-dados.json';
const vazio = () => ({ eventos: [], inscricoes: [], comunicacoes: [], pagamentos: [], atletas: [], sessoesAtleta: [], tentativasLogin: {}, config: { equipe: "Nature's Prime Run", email: '', whatsapp: '' } });

async function ler() {
  if (process.env.NPR_DADOS_FILE) {
    try { return { ...vazio(), ...JSON.parse(fs.readFileSync(process.env.NPR_DADOS_FILE, 'utf8')) }; }
    catch (e) { return vazio(); }
  }
  if (blob.privadoAtivo()) {
    await garantirMigracao();
    const privado = await blob.getJsonBlob(NOME, 'privado');
    return { ...vazio(), ...(privado || {}) };
  }
  const publico = await blob.getJsonBlob(NOME, 'legado');
  if (publico) return { ...vazio(), ...publico };
  const blobs = await blob.listarBlobs(NOME, 'legado');
  if (!blobs.length) return vazio();
  const sep = blobs[0].url.includes('?') ? '&' : '?';
  const r = await fetch(blobs[0].url + sep + 'v=' + Date.now(), { cache: 'no-store' });
  const d = await r.json();
  return { ...vazio(), ...d };
}

async function salvar(d) {
  if (process.env.NPR_DADOS_FILE) { fs.writeFileSync(process.env.NPR_DADOS_FILE, JSON.stringify(d)); return; }
  if (blob.privadoAtivo()) {
    await garantirMigracao();
    // Somente privado: se recusar, lança erro (nunca grava dado pessoal
    // público) e NUNCA apaga a loja antiga (decisão posterior do dono).
    await blob.putTexto(NOME, JSON.stringify(d), 'privado');
    return;
  }
  await blob.putTexto(NOME, JSON.stringify(d), 'legado');
}
function modoArmazenamento() { return blob.privadoAtivo() ? 'privado' : 'legado-publico'; }
module.exports = { ler, salvar, vazio, NOME, modoArmazenamento };
