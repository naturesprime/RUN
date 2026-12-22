// Ajustes pontuais pedidos pelo dono para o evento que ele criou
// (São Silvestre do Cerrado), aplicados na leitura sem apagar nada; no
// próximo salvamento do painel ADM ficam gravados nos dados.
//
// 1) Retirada de kits oficial (Instagram @corridasaosilvestredocerrado,
//    22/12/2026): 29/12/2026, 11h às 21h, Loja Tennis Place, Shopping
//    Cerrado, Goiânia/GO; 1 kg de alimento não perecível ou R$ 10,00.
// 2) Distâncias da prova: 7 km e 15 km. O evento foi salvo com 5 km/10 km
//    porque o formulário do ADM não tinha as opções 7/15 km; corrige só
//    esse estado errado exato, sem brigar com edição futura do dono.
const RETIRADA_SILVESTRE = 'RETIRADA DE KITS\nTerça-feira, 29/12/2026, das 11h às 21h, na Loja Tennis Place, Shopping Cerrado, Goiânia/GO.\nLevar 1 kg de alimento não perecível ou R$ 10,00. Não serão aceitos: sal, açúcar, óleo, fubá, farinha de trigo, massa de tapioca e massa de cuscuz.';
function ajustarEvento(e) {
  if (!e || !/SAO SILVESTRE DO CERRADO/i.test(e.nome || '')) return e;
  if (!String(e.descricao || '').includes('Tennis Place')) {
    e.descricao = (e.descricao ? String(e.descricao).trim() + '\n\n' : '') + RETIRADA_SILVESTRE;
  }
  if (!e.kits || /^a definir$/i.test(String(e.kits).trim())) {
    e.kits = 'Retirada: 29/12/2026, 11h às 21h, Loja Tennis Place (Shopping Cerrado, Goiânia/GO). Levar 1 kg de alimento não perecível ou R$ 10,00.';
  }
  const d = (e.distancias || []).map(x => String(x).trim().toLowerCase());
  if (d.length === 2 && d.includes('5 km') && d.includes('10 km')) {
    e.distancias = ['7 km', '15 km'];
  }
  return e;
}
function ajustarEventos(eventos) {
  for (const e of eventos || []) ajustarEvento(e);
  return eventos;
}
module.exports = { ajustarEvento, ajustarEventos };
