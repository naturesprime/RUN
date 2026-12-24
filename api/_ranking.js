// Ranking Anual da Equipe — cálculo a partir de dados já existentes,
// sem inventar: resultados oficiais importados, desafio mensal completado,
// presença marcada em treinão e inscrição de prova confirmada (paga).
// Documento de configuração no KV (ranking/config), editável só pelo ADM.
// Aparecer no ranking dos atletas é opt-in (padrão: não aparece); o ADM
// vê todos. Ranking mostra só nome + pontos (+ contagens), sem contato.
const REGRAS_PADRAO = {
  resultadoOficial: 50,   // por resultado oficial no ano
  bonusPodio: 30,         // bônus se pódio geral ou de categoria (top 3)
  desafioCompleto: 100,   // por desafio mensal completado no ano
  presencaTreinao: 20,    // por presença marcada em treinão no ano
  provaConfirmada: 30     // por inscrição de prova confirmada (paga) no ano
};
const anoAtualBR = () => +new Intl.DateTimeFormat('en-CA',
  { timeZone: 'America/Sao_Paulo', year: 'numeric' }).format(new Date());
const anoDe = data => {
  const a = parseInt(String(data || '').slice(0, 4), 10);
  return a >= 2020 && a <= 2100 ? a : null;
};
function normalizarRegras(d) {
  const regras = {};
  for (const k of Object.keys(REGRAS_PADRAO)) {
    const v = d && d[k] !== undefined && d[k] !== '' ? Math.round(+d[k]) : REGRAS_PADRAO[k];
    regras[k] = Number.isFinite(v) ? Math.min(1000, Math.max(0, v)) : REGRAS_PADRAO[k];
  }
  return regras;
}
function normalizarConfig(d) {
  const ano = anoDe(d && d.anoAtivo);
  return { anoAtivo: ano || anoAtualBR(), regras: normalizarRegras(d && d.regras),
    atualizadoEm: (d && d.atualizadoEm) || null };
}

// entradas: {
//   atletas: [{id, nome, apelido, numero, aparecer}],
//   inscricoesPorAtleta: Map atletaId -> [inscrições já vinculadas à conta],
//   eventosPorId: Map id -> evento (com .data),
//   resultados: [resultados oficiais gravados],
//   treinoes: [treinões com confirmacoes],
//   desafios: [{id, nome, mes, metaKm}] (atual + histórico arquivado),
//   treinosPorAtleta: Map atletaId -> doc de treinos (registros + participações)
// }
function calcularRanking(entradas, regrasBrutas, anoBruto) {
  const regras = normalizarRegras(regrasBrutas);
  const ano = anoDe(anoBruto) || anoAtualBR();
  const atletas = (entradas.atletas || []).filter(a => a && a.id);
  const porAtleta = new Map(atletas.map(a => [a.id, {
    atletaId: a.id, nome: a.apelido || a.nome || 'Atleta', numero: a.numero || '',
    aparecer: a.aparecer === true, pontos: 0,
    detalhes: { resultados: 0, podios: 0, desafios: 0, treinoes: 0, provas: 0 },
    pontosDetalhe: { resultados: 0, bonusPodio: 0, desafios: 0, treinoes: 0, provas: 0 }
  }]));
  const somar = (id, campo, detalhe, pontos) => {
    const linha = porAtleta.get(id);
    if (!linha) return;
    linha.detalhes[detalhe] += 1;
    linha.pontosDetalhe[campo] += pontos;
    linha.pontos += pontos;
  };

  // Inscrição de prova confirmada (paga, não cancelada) no ano do evento.
  const inscricaoParaAtleta = new Map();
  for (const a of atletas) {
    const lista = (entradas.inscricoesPorAtleta.get(a.id) || []);
    for (const i of lista) {
      inscricaoParaAtleta.set(i.id, a.id);
      if (i.status === 'Cancelada' || i.pagamento !== 'Confirmado') continue;
      const ev = entradas.eventosPorId.get(i.eventoId);
      if (anoDe(ev && ev.data) !== ano) continue;
      somar(a.id, 'provas', 'provas', regras.provaConfirmada);
    }
  }

  // Resultado oficial ligado à conta (direto ou pela inscrição dela).
  for (const r of entradas.resultados || []) {
    if (anoDe(r.data) !== ano) continue;
    const atletaId = porAtleta.has(r.atletaId) ? r.atletaId
      : inscricaoParaAtleta.get(r.inscricaoId);
    if (!atletaId || !porAtleta.has(atletaId)) continue;
    somar(atletaId, 'resultados', 'resultados', regras.resultadoOficial);
    const podio = (r.posicaoGeral && r.posicaoGeral <= 3) ||
      (r.posicaoCategoria && r.posicaoCategoria <= 3);
    if (podio) somar(atletaId, 'bonusPodio', 'podios', regras.bonusPodio);
  }

  // Presença marcada em treinão da equipe no ano.
  for (const t of entradas.treinoes || []) {
    if (anoDe(t.dataHora) !== ano) continue;
    for (const c of t.confirmacoes || [])
      if (c.presencaEm) somar(c.atletaId, 'treinoes', 'treinoes', regras.presencaTreinao);
  }

  // Desafio mensal completado: participação registrada + km do mês >= meta.
  // Participações antigas (doc.desafio) e histórico (doc.desafios) contam;
  // cada desafio conta uma vez por atleta.
  const desafiosPorId = new Map((entradas.desafios || [])
    .filter(d => d && d.id && anoDe(d.mes) === ano).map(d => [d.id, d]));
  for (const a of atletas) {
    const doc = entradas.treinosPorAtleta.get(a.id) || {};
    const participacoes = new Map();
    if (doc.desafios && typeof doc.desafios === 'object')
      for (const [id, p] of Object.entries(doc.desafios))
        if (p && p.participa) participacoes.set(id, p);
    if (doc.desafio && doc.desafio.participa && doc.desafio.desafioId &&
        !participacoes.has(doc.desafio.desafioId))
      participacoes.set(doc.desafio.desafioId, doc.desafio);
    for (const [desafioId, p] of participacoes) {
      const desafio = desafiosPorId.get(desafioId);
      const mes = (desafio && desafio.mes) || p.mes || '';
      if (anoDe(mes) !== ano) continue;
      const metaKm = +(desafio && desafio.metaKm) || +p.metaKm || 0;
      if (!(metaKm > 0)) continue;
      const km = (doc.registros || [])
        .filter(r => String(r.data || '').slice(0, 7) === mes)
        .reduce((t, r) => t + (+r.distanciaKm || 0), 0);
      if (km + 1e-9 >= metaKm)
        somar(a.id, 'desafios', 'desafios', regras.desafioCompleto);
    }
  }

  const linhas = [...porAtleta.values()]
    .filter(l => l.pontos > 0)
    .sort((a, b) => b.pontos - a.pontos ||
      b.detalhes.resultados - a.detalhes.resultados ||
      b.detalhes.desafios - a.detalhes.desafios ||
      b.detalhes.treinoes - a.detalhes.treinoes ||
      b.detalhes.provas - a.detalhes.provas ||
      a.nome.localeCompare(b.nome, 'pt-BR'));
  // Posição compartilhada em empate de pontos (1, 1, 3…).
  let posicao = 0, pontosAnterior = null;
  linhas.forEach((l, i) => {
    if (l.pontos !== pontosAnterior) { posicao = i + 1; pontosAnterior = l.pontos; }
    l.posicao = posicao;
  });
  return { ano, regras, linhas };
}

// Anos que têm algum dado pontuável (para o seletor), + ano ativo/atual.
function anosDisponiveis(entradas, anoAtivo) {
  const anos = new Set([anoAtualBR()]);
  if (anoDe(anoAtivo)) anos.add(anoDe(anoAtivo));
  for (const r of entradas.resultados || []) if (anoDe(r.data)) anos.add(anoDe(r.data));
  for (const t of entradas.treinoes || []) if (anoDe(t.dataHora)) anos.add(anoDe(t.dataHora));
  for (const d of entradas.desafios || []) if (anoDe(d.mes)) anos.add(anoDe(d.mes));
  for (const ev of entradas.eventosPorId.values()) if (anoDe(ev && ev.data)) anos.add(anoDe(ev.data));
  return [...anos].sort((a, b) => b - a);
}

module.exports = { REGRAS_PADRAO, anoAtualBR, anoDe, normalizarRegras,
  normalizarConfig, calcularRanking, anosDisponiveis };
