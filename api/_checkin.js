// Check-in por QR Code (kit + presença na tenda).
// Cada inscrição confirmada ganha um código único e imprevisível
// (12 caracteres de alfabeto sem ambiguidade, ~60 bits). O QR contém só
// "NPR-CHECKIN:<codigo>" — nenhum dado pessoal. O código sozinho não
// expõe dados nem marca nada: consultar/marcar exige login ADM
// (api/checkin.js). O código fica gravado na inscrição (Blob privado),
// como o token da carteirinha do atleta.
const crypto = require('crypto');
const ALFABETO = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // sem 0/O, 1/I/L
const PREFIXO_QR = 'NPR-CHECKIN:';

function gerarCodigo() {
  const bytes = crypto.randomBytes(12);
  let s = '';
  for (let i = 0; i < 12; i++) s += ALFABETO[bytes[i] % ALFABETO.length];
  return s.slice(0, 4) + '-' + s.slice(4, 8) + '-' + s.slice(8, 12);
}
// Aceita o conteúdo do QR, o código com/sem hífens e letras minúsculas.
function normalizarCodigo(v) {
  let s = String(v || '').trim().toUpperCase();
  if (s.startsWith(PREFIXO_QR)) s = s.slice(PREFIXO_QR.length);
  s = s.replace(/[^A-Z0-9]/g, '');
  if (s.length !== 12) return '';
  return s.slice(0, 4) + '-' + s.slice(4, 8) + '-' + s.slice(8, 12);
}
const confirmada = i => i && i.status !== 'Cancelada' && i.pagamento === 'Confirmado';
// Garante código único na inscrição (só gera para confirmada). Retorna
// true se gerou agora (quem chama decide salvar).
function garantirCodigo(db, insc) {
  if (!confirmada(insc)) return false;
  if (insc.checkinCodigo && normalizarCodigo(insc.checkinCodigo)) return false;
  const usados = new Set((db.inscricoes || []).map(i => i.checkinCodigo).filter(Boolean));
  let codigo = gerarCodigo();
  while (usados.has(codigo)) codigo = gerarCodigo();
  insc.checkinCodigo = codigo;
  return true;
}
function acharPorCodigo(db, codigoBruto) {
  const codigo = normalizarCodigo(codigoBruto);
  if (!codigo) return null;
  return (db.inscricoes || []).find(i => i.checkinCodigo === codigo) || null;
}
async function qrSvg(codigo) {
  try {
    const QRCode = require('qrcode');
    return await QRCode.toString(PREFIXO_QR + codigo, { type: 'svg', margin: 1, width: 220 });
  } catch (e) { return null; }
}
// O que o ADM vê ao ler o QR (sem CPF/telefone/e-mail).
function resumo(db, insc) {
  const ev = (db.eventos || []).find(e => e.id === insc.eventoId) || {};
  return {
    numero: insc.numero, nome: insc.nome, eventoId: insc.eventoId,
    evento: ev.nome || 'Evento removido', dataEvento: ev.data || '',
    distancia: insc.distancia || '', categoria: insc.categoria || '',
    camiseta: insc.camiseta || '', equipe: insc.equipe || '',
    pagamento: insc.pagamento, status: insc.status,
    kitRetiradoEm: insc.kitRetiradoEm || null,
    presencaEm: insc.presencaEm || null
  };
}
// Marca kit/presença. Duplicado não sobrescreve: devolve jaMarcado com a
// data/hora original. tipo: 'kit' | 'presenca'.
function marcar(insc, tipo) {
  const campo = tipo === 'kit' ? 'kitRetiradoEm' : 'presencaEm';
  if (insc[campo]) return { jaMarcado: true, em: insc[campo] };
  insc[campo] = new Date().toISOString();
  return { jaMarcado: false, em: insc[campo] };
}
module.exports = { gerarCodigo, normalizarCodigo, confirmada, garantirCodigo, acharPorCodigo, qrSvg, resumo, marcar, PREFIXO_QR };
