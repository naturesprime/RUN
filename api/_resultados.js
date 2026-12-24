// Resultados oficiais importados pelo ADM e ligados ao atleta.
// Documento único privado no KV (resultados/equipe), sem função nova.
// Casamento automático SÓ por nome completo normalizado exato (+ distância
// compatível quando conhecida). Nome parecido/abreviado/ambíguo nunca casa
// sozinho: a prévia mostra candidatos e o ADM escolhe antes de gravar.
const crypto = require('crypto');
const A = require('./_atleta');
const { autenticado } = require('./_auth');

const CHAVE = 'resultados/equipe';
const MAX_LINHAS = 1000;
const MAX_RESULTADOS = 10000;

async function docResultados() {
  const d = await A.kv.getJson(CHAVE);
  return { resultados: d && Array.isArray(d.resultados) ? d.resultados : [] };
}
async function salvarDocResultados(doc) { await A.kv.putJson(CHAVE, doc); }

function normalizarNome(v) {
  return String(v || '').normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().replace(/\s+/g, ' ');
}
function parseTempo(v) {
  if (typeof v === 'number' && v > 0) return Math.round(v * 10) / 10;
  const s = String(v || '').trim().toLowerCase().replace(',', '.');
  if (!s) return 0;
  let m = s.match(/^(?:(\d+)\s*h)?\s*(?:(\d+)\s*min)?\s*(?:(\d+(?:\.\d+)?)\s*s)?$/);
  if (m && (m[1] || m[2] || m[3]))
    return (+(m[1] || 0)) * 3600 + (+(m[2] || 0)) * 60 + (+(m[3] || 0));
  m = s.match(/^(?:(\d+):)?([0-5]?\d):([0-5]\d(?:\.\d+)?)$/);
  if (m) return (+(m[1] || 0)) * 3600 + (+m[2]) * 60 + (+m[3]);
  m = s.match(/^(\d+):([0-5]\d(?:\.\d+)?)$/);
  if (m) return (+m[1]) * 60 + (+m[2]);
  return 0;
}
function fmtTempo(seg) {
  seg = Math.round((+seg || 0) * 10) / 10;
  const h = Math.floor(seg / 3600), m = Math.floor((seg % 3600) / 60);
  const s = seg % 60, ss = Number.isInteger(s) ? String(s).padStart(2, '0')
    : s.toFixed(1).padStart(4, '0');
  return h ? h + ':' + String(m).padStart(2, '0') + ':' + ss
    : m + ':' + ss;
}
function parseDistancia(v) {
  if (typeof v === 'number' && v > 0) return Math.round(v * 1000) / 1000;
  const s = normalizarNome(v);
  if (!s) return 0;
  if (/\bmeia\b|half/.test(s)) return 21.0975;
  if (/\bmaratona\b|marathon/.test(s) && !/meia/.test(s)) return 42.195;
  const m = String(v).replace(',', '.').match(/(\d+(?:\.\d+)?)\s*(km|k|m|metros?)?/i);
  if (!m) return 0;
  let n = parseFloat(m[1]);
  const un = (m[2] || '').toLowerCase();
  if ((un === 'm' || un.startsWith('metro')) && n >= 100) n = n / 1000;
  else if (!un && n >= 1000) n = n / 1000; // 5000 = 5 km
  return Math.round(n * 1000) / 1000;
}
function parsePosicao(v) {
  const n = parseInt(String(v || '').replace(/\D/g, ''), 10);
  return n > 0 && n <= 100000 ? n : null;
}
const distCompativel = (a, b) => !a || !b || Math.abs(a - b) <= Math.max(0.6, b * 0.03);

// Divide uma linha CSV/TSV respeitando aspas simples do CSV comum.
function dividirLinha(linha, delim) {
  const partes = []; let atual = '', aspas = false;
  for (let i = 0; i < linha.length; i++) {
    const c = linha[i];
    if (c === '"') {
      if (aspas && linha[i + 1] === '"') { atual += '"'; i++; }
      else aspas = !aspas;
    } else if (c === delim && !aspas) { partes.push(atual.trim()); atual = ''; }
    else atual += c;
  }
  partes.push(atual.trim());
  return partes;
}
function detectarDelim(linha) {
  if (linha.includes('\t')) return '\t';
  if (linha.includes(';')) return ';';
  if (linha.includes('|')) return '|';
  return ',';
}
const CAMPOS = [
  ['nome', /^(nome|atleta|participante|corredor|nome completo)$/],
  ['tempo', /tempo|resultado|liquido|bruto|finish/],
  ['distanciaKm', /distancia|percurso|^km$|modalidade/],
  ['posicaoGeral', /posicao|classificacao|colocacao|^geral$|^pos$|rank/],
  ['posicaoCategoria', /pos.*categoria|colocacao.*categoria|rank.*categoria/],
  ['categoria', /categoria|faixa|idade/],
  ['numeroPeito', /peito|bib|^numero$|dorsal/]
];
function mapaCabecalho(partes) {
  const mapa = {};
  partes.forEach((p, i) => {
    const n = normalizarNome(p);
    for (const [campo, re] of CAMPOS)
      if (mapa[campo] === undefined && re.test(n)) { mapa[campo] = i; break; }
  });
  return mapa.nome !== undefined && mapa.tempo !== undefined ? mapa : null;
}
function linhaSemCabecalho(partes, padraoDist) {
  const resto = [], numeros = [];
  let tempoSeg = 0, distanciaKm = 0, posicaoGeral = null, viuTempo = false;
  partes.forEach((p, idx) => {
    const t = parseTempo(p);
    if (!tempoSeg && /[:h]|min/.test(p) && t > 0) { tempoSeg = t; viuTempo = true; return; }
    if (!distanciaKm && /\d\s*(km|k)\b/i.test(p)) { distanciaKm = parseDistancia(p); return; }
    if (/^\d{1,6}([.,]\d+)?[ºo.]?$/.test(p.trim())) {
      numeros.push({ v: parseFloat(p.replace(',', '.')), idx, depoisTempo: viuTempo });
      return;
    }
    resto.push(p);
  });
  // Números puros: "Nome; tempo; 5; 12" = distância+posição;
  // "12; Nome; tempo; 5" = posição+distância; um só = posição
  // (ou distância, se igual à padrão informada pelo ADM).
  if (!distanciaKm && numeros.length >= 2) {
    const depois = numeros.filter(n => n.depoisTempo);
    if (depois.length >= 2) {
      distanciaKm = depois[0].v; posicaoGeral = Math.round(depois[1].v);
      numeros.splice(0, numeros.length, ...numeros.filter(n => n !== depois[0] && n !== depois[1]));
    }
  }
  for (const n of numeros) {
    if (!distanciaKm && padraoDist && Math.abs(n.v - padraoDist) < 0.01 && numeros.length > 1)
      distanciaKm = n.v;
    else if (posicaoGeral === null && Number.isInteger(n.v)) posicaoGeral = n.v;
    else if (!distanciaKm && n.v <= 500) distanciaKm = n.v;
    else resto.push(String(n.v));
  }
  resto.sort((a, b) => b.replace(/[^A-Za-zÀ-ÿ]/g, '').length -
    a.replace(/[^A-Za-zÀ-ÿ]/g, '').length);
  return { nome: resto[0] || '', tempoSeg, distanciaKm: distanciaKm || padraoDist || 0,
    posicaoGeral, posicaoCategoria: null, categoria: resto[1] || '', numeroPeito: '' };
}
function parseLista(texto, padraoDist) {
  const linhasBrutas = String(texto || '').split(/\r?\n/).map(l => l.trim()).filter(Boolean)
    .slice(0, MAX_LINHAS + 1);
  if (!linhasBrutas.length) return [];
  const delim = detectarDelim(linhasBrutas[0]);
  let mapa = mapaCabecalho(dividirLinha(linhasBrutas[0], delim));
  const inicio = mapa ? 1 : 0;
  const saida = [];
  for (let i = inicio; i < linhasBrutas.length && saida.length < MAX_LINHAS; i++) {
    const partes = dividirLinha(linhasBrutas[i], delim);
    let l;
    if (mapa) {
      const g = c => mapa[c] !== undefined ? (partes[mapa[c]] || '') : '';
      l = { nome: g('nome'), tempoSeg: parseTempo(g('tempo')),
        distanciaKm: parseDistancia(g('distanciaKm')) || padraoDist || 0,
        posicaoGeral: parsePosicao(g('posicaoGeral')),
        posicaoCategoria: parsePosicao(g('posicaoCategoria')),
        categoria: g('categoria'), numeroPeito: g('numeroPeito') };
    } else l = linhaSemCabecalho(partes, padraoDist);
    l.nome = A.texto(l.nome, 120);
    l.categoria = A.texto(l.categoria, 60);
    l.numeroPeito = A.texto(l.numeroPeito, 20);
    l.tempoSeg = Math.round((+l.tempoSeg || 0) * 10) / 10;
    l.distanciaKm = Math.round((+l.distanciaKm || 0) * 1000) / 1000;
    saida.push(l);
  }
  return saida;
}
function validarProva(d, db) {
  const eventoId = A.texto(d && d.eventoId, 80);
  const evento = eventoId ? (db.eventos || []).find(e => e.id === eventoId) : null;
  if (eventoId && !evento) return { erro: 'Evento não encontrado.' };
  const nome = A.texto(d && d.nome, 140) || (evento ? evento.nome : '');
  const data = A.texto(d && d.data, 10) || (evento ? (evento.data || '') : '');
  const distanciaKm = parseDistancia(d && d.distanciaKm);
  if (nome.length < 3) return { erro: 'Informe o nome da prova (ou escolha um evento).' };
  if (data && !/^\d{4}-\d{2}-\d{2}$/.test(data)) return { erro: 'Data da prova inválida.' };
  if (distanciaKm && !(distanciaKm >= 0.1 && distanciaKm <= 500))
    return { erro: 'Distância padrão inválida.' };
  return { prova: { eventoId: evento ? evento.id : '', nome, data,
    distanciaKm: distanciaKm || 0, fonte: A.texto(d && d.fonte, 160) } };
}
function provaChave(prova) {
  return prova.eventoId ? 'evento:' + prova.eventoId
    : 'prova:' + normalizarNome(prova.nome) + '|' + (prova.data || '');
}

// Candidatos: contas cadastradas + inscrições (do evento, se escolhido).
// Inscrição de quem tem conta representa a pessoa (não duplica candidato).
async function montarCandidatos(db, eventoId) {
  const contas = (await A.kv.listar('atleta/')).map(r => r.valor)
    .filter(a => a && a.id && a.ativo !== false);
  const porId = new Map(contas.map(a => [a.id, a]));
  const porCpfEmail = new Map(contas.map(a =>
    [A.digitos(a.cpf) + '|' + A.emailNorm(a.email), a]));
  const candidatos = [];
  const contasComInscricaoNoEvento = new Set();
  for (const i of (db.inscricoes || [])) {
    if (i.status === 'Cancelada') continue;
    if (eventoId && i.eventoId !== eventoId) continue;
    const conta = (i.atletaId && porId.get(i.atletaId)) ||
      porCpfEmail.get(A.digitos(i.cpf) + '|' + A.emailNorm(i.email)) || null;
    if (conta) contasComInscricaoNoEvento.add(conta.id);
    const ev = (db.eventos || []).find(e => e.id === i.eventoId);
    candidatos.push({
      key: 'inscricao:' + i.id, atletaId: conta ? conta.id : (i.atletaId || null),
      inscricaoId: i.id, nome: i.nome || (conta && conta.nome) || '',
      numero: i.numero || (conta && conta.numero) || '',
      eventoId: i.eventoId || '', eventoNome: ev ? ev.nome : '',
      distanciaKm: parseDistancia(i.distancia), fonte: 'inscrição'
    });
  }
  for (const a of contas) {
    if (eventoId && contasComInscricaoNoEvento.has(a.id)) continue;
    if (!eventoId) {
      // Sem evento: conta representa a pessoa; inscrições dela já entraram
      // acima — mantém só a conta para não duplicar o mesmo nome.
      for (let k = candidatos.length - 1; k >= 0; k--)
        if (candidatos[k].atletaId === a.id) candidatos.splice(k, 1);
    }
    candidatos.push({ key: 'atleta:' + a.id, atletaId: a.id, inscricaoId: null,
      nome: a.nome || '', numero: a.numero || '', eventoId: '', eventoNome: '',
      distanciaKm: 0, fonte: 'conta cadastrada' });
  }
  for (const c of candidatos) c.nomeNorm = normalizarNome(c.nome);
  return candidatos.filter(c => c.nomeNorm);
}
function pontuarSemelhanca(nomeNorm, candNorm) {
  if (!nomeNorm || !candNorm) return 0;
  if (nomeNorm === candNorm) return 100;
  const a = nomeNorm.split(' '), b = candNorm.split(' ');
  let pontos = 0;
  if (a[0] === b[0]) pontos += 35;
  else if (a[0].length >= 3 && b[0].startsWith(a[0])) pontos += 30; // "Cla" ~ Cláudia
  else if (b[0].length >= 3 && a[0].startsWith(b[0])) pontos += 25;
  if (a.length > 1 && b.length > 1 && a[a.length - 1] === b[b.length - 1]) pontos += 35;
  const comuns = a.filter(t => t.length > 2 && b.includes(t)).length;
  pontos += Math.min(30, comuns * 12);
  if (a.every(t => b.includes(t)) || b.every(t => a.includes(t))) pontos += 15;
  // Nome abreviado de um token só ("Cla"): vira candidato ambíguo para o
  // ADM escolher — nunca casamento automático.
  if (a.length === 1 && a[0].length >= 3 && b[0].startsWith(a[0])) pontos += 25;
  return pontos;
}
function candidatoPublico(c) {
  return { key: c.key, nome: c.nome, numero: c.numero || '',
    eventoNome: c.eventoNome || '', distanciaKm: c.distanciaKm || 0, fonte: c.fonte };
}
function identidadeDe(x) {
  return x.atletaId ? 'atleta:' + x.atletaId
    : x.inscricaoId ? 'inscricao:' + x.inscricaoId : '';
}
function analisarLinhas(linhas, prova, candidatos, existentes) {
  const chaveProva = provaChave(prova);
  const vistasNoLote = new Map();
  return linhas.map((l, indice) => {
    const nomeNorm = normalizarNome(l.nome);
    const base = { indice, nome: l.nome, tempoSeg: l.tempoSeg,
      tempo: l.tempoSeg ? fmtTempo(l.tempoSeg) : '',
      distanciaKm: l.distanciaKm || prova.distanciaKm || 0,
      posicaoGeral: l.posicaoGeral || null,
      posicaoCategoria: l.posicaoCategoria || null,
      categoria: l.categoria || '', numeroPeito: l.numeroPeito || '' };
    const erros = [];
    if (nomeNorm.length < 2) erros.push('nome não identificado');
    if (!(l.tempoSeg > 0)) erros.push('tempo não identificado');
    if (!(base.distanciaKm >= 0.1 && base.distanciaKm <= 500))
      erros.push('distância não identificada (informe a distância padrão da prova)');
    if (l.tempoSeg > 0 && base.distanciaKm > 0) {
      const pace = l.tempoSeg / base.distanciaKm;
      if (pace < 90 || pace > 1500) erros.push('tempo/distância fora do plausível — confira');
    }
    if (erros.length) return { ...base, status: 'invalido', erros, candidatos: [] };

    const exatos = candidatos.filter(c => c.nomeNorm === nomeNorm);
    const pessoasExatas = [...new Map(exatos.map(c => [identidadeDe(c), c])).values()];
    let semelhantes = [];
    if (!pessoasExatas.length) {
      semelhantes = candidatos
        .map(c => ({ c, pontos: pontuarSemelhanca(nomeNorm, c.nomeNorm) }))
        .filter(x => x.pontos >= 45)
        .sort((x, y) => y.pontos - x.pontos).slice(0, 8).map(x => x.c);
      // Mesmo nome parecido de várias pessoas = ambíguo de verdade.
      semelhantes = [...new Map(semelhantes.map(c => [identidadeDe(c), c])).values()];
    }
    const sugerido = pessoasExatas.length === 1 ? pessoasExatas[0] : null;
    const listaCandidatos = (pessoasExatas.length ? pessoasExatas : semelhantes)
      .map(candidatoPublico);

    // Duplicado/conflito contra o que já está gravado.
    let duplicado = null, conflito = null;
    for (const r of existentes) {
      if (r.provaChave !== chaveProva) continue;
      if (!distCompativel(r.distanciaKm, base.distanciaKm)) continue;
      const mesmaPessoa = sugerido && identidadeDe(r) &&
        identidadeDe(r) === identidadeDe(sugerido);
      const mesmoNome = r.nomeNorm === nomeNorm;
      if (!mesmaPessoa && !mesmoNome) continue;
      if (Math.abs(r.tempoSeg - l.tempoSeg) < 0.05) duplicado = r;
      else if (mesmaPessoa) conflito = r;
    }
    const chaveLote = nomeNorm + '|' + base.distanciaKm + '|' + l.tempoSeg;
    const duplicadoNoLote = vistasNoLote.has(chaveLote);
    vistasNoLote.set(chaveLote, indice);

    let status, aviso = '';
    if (duplicado || duplicadoNoLote) {
      status = 'duplicado';
      aviso = duplicadoNoLote && !duplicado
        ? 'Linha repetida nesta mesma lista.' : 'Este resultado já está gravado.';
    } else if (conflito) {
      status = 'conflito';
      aviso = 'Já existe resultado desta pessoa nesta prova/distância com tempo ' +
        fmtTempo(conflito.tempoSeg) + '. Escolha substituir ou ignorar.';
    } else if (pessoasExatas.length > 1) {
      status = 'ambiguo';
      aviso = 'Mais de uma pessoa com este nome exato. Escolha quem é — nada é casado sozinho.';
    } else if (sugerido && !distCompativel(sugerido.distanciaKm, base.distanciaKm)) {
      status = 'conflito-distancia';
      aviso = 'Nome exato, mas a inscrição é de ' + sugerido.distanciaKm +
        ' km e o resultado é de ' + base.distanciaKm + ' km. Confirme se é a mesma pessoa.';
    } else if (sugerido) {
      status = 'exato';
      aviso = 'Nome completo exato' + (sugerido.distanciaKm ? ' e distância compatível' : '') + '.';
    } else if (semelhantes.length) {
      status = 'ambiguo';
      aviso = 'Nome parecido/abreviado — NÃO casamos automaticamente. Escolha o atleta certo ou ignore.';
    } else {
      status = 'sem-correspondencia';
      aviso = 'Nenhum atleta inscrito/cadastrado com nome parecido.';
    }
    return { ...base, status, aviso, candidatos: listaCandidatos,
      candidatoSugerido: sugerido ? sugerido.key : null,
      existenteId: (duplicado || conflito) ? (duplicado || conflito).id : null };
  });
}
function resultadoPublico(r) {
  return { id: r.id, prova: r.prova, data: r.data || '', eventoId: r.eventoId || '',
    distanciaKm: r.distanciaKm, tempoSeg: r.tempoSeg, tempo: fmtTempo(r.tempoSeg),
    paceSegKm: r.distanciaKm ? Math.round(r.tempoSeg / r.distanciaKm) : null,
    posicaoGeral: r.posicaoGeral || null, posicaoCategoria: r.posicaoCategoria || null,
    categoria: r.categoria || '', numeroPeito: r.numeroPeito || '',
    fonte: r.fonte || '', oficial: true };
}
function resultadosDoAtleta(doc, atleta, inscricoes) {
  const idsInscricao = new Set((inscricoes || []).map(i => i.id));
  return doc.resultados
    .filter(r => r.atletaId === atleta.id ||
      (r.inscricaoId && idsInscricao.has(r.inscricaoId)))
    .sort((a, b) => String(b.data).localeCompare(String(a.data)))
    .map(resultadoPublico);
}

// Atleta: só os próprios resultados oficiais. Não edita nem apaga.
const resultados = A.comAtleta(async (req, res, db, atleta) => {
  if (req.method !== 'GET') return res.status(405).json({ erro: 'metodo' });
  if (A.temIdInjetado(req, null)) return res.status(403).json({ erro: 'Você só pode ver os próprios resultados.' });
  const doc = await docResultados();
  return res.json({ ok: true,
    resultados: resultadosDoAtleta(doc, atleta, A.inscricoesDoAtleta(db, atleta)) });
});

// ADM: importar (prévia + confirmar), individual, editar/corrigir, remover.
const resultados_adm = async (req, res) => {
  try {
    if (!(await autenticado(req)))
      return res.status(403).json({ erro: 'Acesso restrito ao administrador.' });
    const db = A.garantirColecoes(await A.ler());
    if (req.method === 'GET') {
      const doc = await docResultados();
      const lista = doc.resultados.slice()
        .sort((a, b) => String(b.data).localeCompare(String(a.data)) ||
          String(b.criadoEm).localeCompare(String(a.criadoEm)))
        .map(r => ({ ...resultadoPublico(r), nomeImportado: r.nomeImportado,
          nomeAtleta: r.nomeAtleta || '', vinculado: !!(r.atletaId || r.inscricaoId) }));
      return res.json({ ok: true, resultados: lista });
    }
    if (req.method !== 'POST') return res.status(405).json({ erro: 'metodo' });
    const d0 = await A.corpo(req);
    // corpo() consome o stream: devolve via objeto já lido nas ações abaixo.
    req._corpoLido = d0;
    const acao = String(d0.acao || '');

    if (acao === 'remover') {
      const doc = await docResultados();
      const antes = doc.resultados.length;
      doc.resultados = doc.resultados.filter(r => r.id !== String(d0.resultadoId || ''));
      if (doc.resultados.length === antes)
        return res.status(404).json({ erro: 'Resultado não encontrado.' });
      await salvarDocResultados(doc);
      return res.json({ ok: true, removido: true });
    }
    if (acao === 'editar') {
      const doc = await docResultados();
      const r = doc.resultados.find(x => x.id === String(d0.resultadoId || ''));
      if (!r) return res.status(404).json({ erro: 'Resultado não encontrado.' });
      const tempoSeg = parseTempo(d0.tempoSeg || d0.tempo);
      const distanciaKm = parseDistancia(d0.distanciaKm);
      if (!(tempoSeg > 0)) return res.status(400).json({ erro: 'Tempo inválido.' });
      if (!(distanciaKm >= 0.1 && distanciaKm <= 500))
        return res.status(400).json({ erro: 'Distância inválida.' });
      if (d0.candidatoKey) {
        const candidatos = await montarCandidatos(db, r.eventoId || '');
        const c = candidatos.find(x => x.key === String(d0.candidatoKey));
        if (!c) return res.status(400).json({ erro: 'Atleta escolhido não encontrado.' });
        r.atletaId = c.atletaId; r.inscricaoId = c.inscricaoId; r.nomeAtleta = c.nome;
      }
      r.tempoSeg = Math.round(tempoSeg * 10) / 10;
      r.distanciaKm = distanciaKm;
      r.posicaoGeral = parsePosicao(d0.posicaoGeral);
      r.posicaoCategoria = parsePosicao(d0.posicaoCategoria);
      r.categoria = A.texto(d0.categoria, 60);
      r.atualizadoEm = new Date().toISOString();
      await salvarDocResultados(doc);
      return res.json({ ok: true, resultado: resultadoPublico(r) });
    }
    if (acao !== 'previa' && acao !== 'confirmar')
      return res.status(400).json({ erro: 'Ação inválida.' });

    // Reaproveita o corpo já lido (prepararAnalise lê de novo: troca a fonte).
    const req2 = { ...req, _d: d0 };
    const prep = await prepararAnaliseComCorpo(req2, db);
    if (prep.erro) return res.status(400).json({ erro: prep.erro });
    if (acao === 'previa') {
      const contagem = {};
      for (const l of prep.analise) contagem[l.status] = (contagem[l.status] || 0) + 1;
      return res.json({ ok: true, prova: prep.prova, linhas: prep.analise, contagem });
    }
    // Confirmar: servidor reanalisa e só grava decisão explícita do ADM
    // (linha "exato" pode ir com o sugerido; ambíguo exige escolha manual).
    const decisoes = (d0.decisoes && typeof d0.decisoes === 'object') ? d0.decisoes : {};
    const doc = prep.doc;
    if (doc.resultados.length >= MAX_RESULTADOS)
      return res.status(400).json({ erro: 'Limite de resultados atingido.' });
    let gravados = 0, substituidos = 0, ignorados = 0;
    const naoGravados = [];
    for (const l of prep.analise) {
      const dec = decisoes[l.indice] || decisoes[String(l.indice)] || {};
      const acaoLinha = String(dec.acao || (l.status === 'exato' ? 'gravar' : 'ignorar'));
      if (acaoLinha === 'ignorar' || l.status === 'invalido') { ignorados++; continue; }
      if (l.status === 'duplicado' && acaoLinha !== 'substituir') { ignorados++; continue; }
      let candidato = null;
      if (acaoLinha !== 'gravar-sem-vinculo') {
        const key = String(dec.candidatoKey || l.candidatoSugerido || '');
        candidato = prep.candidatos.find(c => c.key === key) || null;
        if (!candidato) {
          naoGravados.push({ indice: l.indice, nome: l.nome,
            motivo: 'sem atleta escolhido (ambíguo/sem correspondência não casa sozinho)' });
          ignorados++; continue;
        }
      }
      // Duplicado dentro do próprio lote já gravado nesta confirmação.
      const jaExiste = doc.resultados.some(r => r.provaChave === provaChave(prep.prova) &&
        distCompativel(r.distanciaKm, l.distanciaKm) &&
        Math.abs(r.tempoSeg - l.tempoSeg) < 0.05 &&
        ((candidato && identidadeDe(r) === identidadeDe(candidato)) ||
         r.nomeNorm === normalizarNome(l.nome)));
      if (jaExiste && acaoLinha !== 'substituir') { ignorados++; continue; }
      const registro = {
        id: crypto.randomUUID(),
        atletaId: candidato ? candidato.atletaId : null,
        inscricaoId: candidato ? candidato.inscricaoId : null,
        nomeAtleta: candidato ? candidato.nome : '',
        nomeImportado: l.nome, nomeNorm: normalizarNome(l.nome),
        eventoId: prep.prova.eventoId || '', prova: prep.prova.nome,
        provaChave: provaChave(prep.prova), data: prep.prova.data || '',
        distanciaKm: l.distanciaKm, tempoSeg: l.tempoSeg,
        posicaoGeral: l.posicaoGeral, posicaoCategoria: l.posicaoCategoria,
        categoria: l.categoria || '', numeroPeito: l.numeroPeito || '',
        fonte: prep.prova.fonte || 'importado pelo ADM',
        criadoEm: new Date().toISOString(), atualizadoEm: new Date().toISOString()
      };
      if (acaoLinha === 'substituir') {
        const alvoId = String(dec.substituirId || l.existenteId || '');
        const idx = doc.resultados.findIndex(r => r.id === alvoId);
        if (idx < 0) { ignorados++; continue; }
        registro.id = doc.resultados[idx].id;
        registro.criadoEm = doc.resultados[idx].criadoEm;
        doc.resultados[idx] = registro;
        substituidos++;
      } else { doc.resultados.push(registro); gravados++; }
    }
    await salvarDocResultados(doc);
    return res.json({ ok: true, gravados, substituidos, ignorados, naoGravados });
  } catch (e) { return res.status(500).json({ erro: String(e && e.message || e) }); }
};
async function prepararAnaliseComCorpo(req, db) {
  const d = req._d || {};
  const v = validarProva(d.prova || d, db);
  if (v.erro) return { erro: v.erro };
  let linhas;
  if (Array.isArray(d.linhas)) {
    linhas = d.linhas.slice(0, MAX_LINHAS).map(l => ({
      nome: A.texto(l.nome, 120), tempoSeg: parseTempo(l.tempoSeg || l.tempo),
      distanciaKm: parseDistancia(l.distanciaKm) || v.prova.distanciaKm || 0,
      posicaoGeral: parsePosicao(l.posicaoGeral),
      posicaoCategoria: parsePosicao(l.posicaoCategoria),
      categoria: A.texto(l.categoria, 60), numeroPeito: A.texto(l.numeroPeito, 20)
    }));
  } else linhas = parseLista(d.texto, v.prova.distanciaKm);
  if (!linhas.length)
    return { erro: 'Nenhuma linha de resultado encontrada. Cole a lista ou envie um arquivo CSV/TXT.' };
  const candidatos = await montarCandidatos(db, v.prova.eventoId);
  const doc = await docResultados();
  const analise = analisarLinhas(linhas, v.prova, candidatos, doc.resultados);
  return { prova: v.prova, linhas, candidatos, doc, analise };
}

// LGPD: ao excluir a conta, desvincula e anonimiza resultados dela.
async function anonimizarResultadosDoAtleta(atletaId, inscricaoIds) {
  const doc = await docResultados();
  let mudou = false;
  for (const r of doc.resultados) {
    if (r.atletaId === atletaId || (r.inscricaoId && inscricaoIds.has(r.inscricaoId))) {
      r.atletaId = null; r.inscricaoId = null; r.nomeAtleta = '';
      r.nomeImportado = 'Atleta excluído'; r.nomeNorm = 'atleta excluido';
      mudou = true;
    }
  }
  if (mudou) await salvarDocResultados(doc);
}

module.exports = { resultados, resultados_adm, docResultados, resultadosDoAtleta,
  anonimizarResultadosDoAtleta,
  _teste: { normalizarNome, parseTempo, parseDistancia, parseLista,
    analisarLinhas, pontuarSemelhanca, fmtTempo } };
