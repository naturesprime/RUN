// CRM Fases 1-4 — Fundação, Agentes, Funil/Segmentos/Metas,
// Campanhas/Previsão/Rotinas/Relatório e Inteligência/Decisão (ADM).
// Agentes internos por REGRAS sobre dados reais já existentes: nenhum LLM,
// nenhum custo de API, nenhuma métrica inventada. Arquitetura pronta para
// plugar LLM depois: se um dia NPR_LLM_API_KEY existir na Vercel, a camada
// de insights pode ser enriquecida — hoje ela NÃO é lida nem usada.
// Sem função serverless nova: rota 'crm-adm' em api/atleta/[acao].js.
// Follow-ups/anotações do ADM em documento privado KV 'crm/equipe'.
const crypto = require('crypto');
const A = require('./_atleta');
const { autenticado } = require('./_auth');
const LOJA = require('./_loja');
const PAT = require('./_patrocinador');
const RES = require('./_resultados');

const CHAVE = 'crm/equipe';
const texto = (v, max) => String(v == null ? '' : v).trim().slice(0, max);
const digitos = v => String(v || '').replace(/\D/g, '');
const norm = v => String(v || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
const hojeBR = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());
const diasEntre = (a, b) => Math.round((new Date(b + 'T12:00:00') - new Date(a + 'T12:00:00')) / 86400000);
const dataDe = v => String(v || '').slice(0, 10);

async function docCrm() {
  const d = await A.kv.getJson(CHAVE);
  return { tarefas: d && Array.isArray(d.tarefas) ? d.tarefas : [],
    funil: d && d.funil && typeof d.funil === 'object' ? d.funil : {},
    automacoes: d && d.automacoes && typeof d.automacoes === 'object'
      ? { decisoes: d.automacoes.decisoes || {}, historico: Array.isArray(d.automacoes.historico) ? d.automacoes.historico : [] }
      : { decisoes: {}, historico: [] },
    metas: d && d.metas && typeof d.metas === 'object' ? d.metas : {},
    campanhas: d && Array.isArray(d.campanhas) ? d.campanhas : [],
    rotinas: d && d.rotinas && typeof d.rotinas === 'object'
      ? { itens: d.rotinas.itens || {}, historico: Array.isArray(d.rotinas.historico) ? d.rotinas.historico : [] }
      : { itens: {}, historico: [] },
    funilAtletas: d && d.funilAtletas && typeof d.funilAtletas === 'object' ? d.funilAtletas : {},
    custosEventos: d && d.custosEventos && typeof d.custosEventos === 'object' ? d.custosEventos : {} };
}
async function salvarDocCrm(doc) { await A.kv.putJson(CHAVE, doc); }

// ---------- Pessoas (contas + inscrições, sem duplicar) ----------
function chavePessoa(conta, insc) {
  if (conta && conta.id) return 'conta:' + conta.id;
  const cpf = digitos(insc && insc.cpf);
  if (cpf) return 'cpf:' + crypto.createHash('sha256').update(cpf).digest('hex').slice(0, 16);
  const email = A.emailNorm(insc && insc.email);
  if (email) return 'email:' + crypto.createHash('sha256').update(email).digest('hex').slice(0, 16);
  return 'nome:' + norm(insc && insc.nome);
}
function montarPessoas(db, contas) {
  const pessoas = new Map();
  const porCpf = new Map(), porEmail = new Map();
  for (const c of contas) {
    if (!c || !c.id || c.ativo === false) continue;
    const p = { chave: chavePessoa(c), contaId: c.id, nome: c.nome || '', apelido: c.apelido || '',
      email: c.email || '', telefone: c.telefone || '', cidade: c.cidade || '', estado: c.estado || '',
      camiseta: c.camiseta || '', nascimento: c.nascimento || '', numero: c.numero || '',
      cpf: digitos(c.cpf), temConta: true, criadoEm: c.criadoEm || null, inscricoes: [] };
    pessoas.set(p.chave, p);
    if (p.cpf) porCpf.set(p.cpf, p);
    if (p.email) porEmail.set(A.emailNorm(p.email), p);
  }
  for (const i of (db.inscricoes || [])) {
    let p = (i.atletaId && pessoas.get('conta:' + i.atletaId)) ||
      porCpf.get(digitos(i.cpf)) || porEmail.get(A.emailNorm(i.email));
    if (!p) {
      const chave = chavePessoa(null, i);
      p = pessoas.get(chave);
      if (!p) {
        p = { chave, contaId: null, nome: i.nome || '', apelido: '', email: i.email || '',
          telefone: i.telefone || '', cidade: i.cidade || '', estado: '', camiseta: i.camiseta || '',
          nascimento: i.nascimento || '', numero: '', cpf: digitos(i.cpf),
          temConta: false, criadoEm: i.criadoEm || null, inscricoes: [] };
        pessoas.set(chave, p);
        if (p.cpf) porCpf.set(p.cpf, p);
        if (p.email) porEmail.set(A.emailNorm(p.email), p);
      }
    }
    p.inscricoes.push(i);
    if (!p.telefone && i.telefone) p.telefone = i.telefone;
    if (!p.email && i.email) p.email = i.email;
    if (!p.camiseta && i.camiseta) p.camiseta = i.camiseta;
  }
  return [...pessoas.values()];
}
const ultimaAtividade = p => {
  const datas = p.inscricoes.map(i => dataDe(i.criadoEm)).filter(Boolean).sort();
  return datas.length ? datas[datas.length - 1] : dataDe(p.criadoEm);
};
function pessoaResumo(p, hoje) {
  const ativas = p.inscricoes.filter(i => i.status !== 'Cancelada');
  return { chave: p.chave, nome: p.nome, apelido: p.apelido, temConta: p.temConta,
    numero: p.numero, cidade: p.cidade, camiseta: p.camiseta,
    inscricoes: ativas.length,
    confirmadas: ativas.filter(i => i.pagamento === 'Confirmado').length,
    pendentes: ativas.filter(i => i.pagamento !== 'Confirmado').length,
    ultimaAtividade: ultimaAtividade(p) || null,
    diasSemAtividade: ultimaAtividade(p) ? diasEntre(ultimaAtividade(p), hoje) : null };
}

// ---------- Carga única dos dados reais ----------
async function carregar() {
  const db = A.garantirColecoes(await A.ler());
  const [contasR, treinosR, desafio, treinoesDoc, loja, propostasR, patrocinadores, resultadosDoc, crm] =
    await Promise.all([
      A.kv.listar('atleta/'), A.kv.listar('treinos/'),
      A.kv.getJson('desafio/atual'), A.kv.getJson('treinoes/equipe'),
      LOJA.docLoja(), A.kv.listar('proposta/'), PAT.listarTodos(),
      RES.docResultados(), docCrm()
    ]);
  const contas = contasR.map(r => r.valor).filter(Boolean);
  const cliquesPatrocinadores = {};
  await Promise.all((patrocinadores || []).map(async pat => {
    try { cliquesPatrocinadores[pat.id] = await PAT.cliquesDe(pat.id); }
    catch (e) { cliquesPatrocinadores[pat.id] = { total: 0, porMes: {} }; }
  }));
  const treinosPorAtleta = {};
  for (const r of treinosR) treinosPorAtleta[r.chave.slice('treinos/'.length)] = r.valor || {};
  return { db, contas, treinosPorAtleta, desafio: desafio || null,
    treinoes: (treinoesDoc && treinoesDoc.treinoes) || [],
    loja, propostas: propostasR.map(r => r.valor).filter(Boolean),
    patrocinadores, cliquesPatrocinadores, resultados: (resultadosDoc && resultadosDoc.resultados) || [], crm };
}

// ---------- KPIs + fila de atenção + agentes ----------
function analisar(d, hoje) {
  const { db } = d;
  const pessoas = montarPessoas(db, d.contas);
  const ins = (db.inscricoes || []).filter(i => i.status !== 'Cancelada');
  const conf = ins.filter(i => i.pagamento === 'Confirmado');
  const pend = ins.filter(i => i.pagamento !== 'Confirmado');
  const eventos = db.eventos || [];
  const publicados = eventos.filter(e => e.status !== 'Rascunho' && e.status !== 'Cancelado');
  const proximos = eventos.filter(e => dataDe(e.data) >= hoje && e.status !== 'Cancelado')
    .sort((a, b) => String(a.data).localeCompare(String(b.data)));
  const pedidos = d.loja.pedidos || [];
  const propostasNovas = d.propostas.filter(p => p.status === 'nova');
  const propostasParadas = d.propostas.filter(p =>
    ['nova', 'lida'].includes(p.status) && dataDe(p.criadoEm) && diasEntre(dataDe(p.criadoEm), hoje) >= 3);
  const vencimentos = d.patrocinadores.filter(p => p.ativo)
    .map(p => ({ empresa: p.empresa, pv: PAT.proximoVencimento(p) }))
    .filter(x => x.pv && x.pv.situacao !== 'em-dia');
  const estoqueBaixo = [];
  for (const prod of (d.loja.produtos || [])) {
    if (prod.ativo === false) continue;
    for (const v of (prod.variacoes || [])) {
      const disp = LOJA.disponivel(d.loja, prod, v.nome);
      if (disp != null && disp <= 3) estoqueBaixo.push({ produto: prod.nome, variacao: v.nome, disponivel: disp });
    }
  }
  const tarefasAbertas = d.crm.tarefas.filter(t => !t.concluida);
  const tarefasVencidas = tarefasAbertas.filter(t => t.data && t.data < hoje);
  const treinoesFuturos = d.treinoes.filter(t => dataDe(t.dataHora || t.data) >= hoje && t.status !== 'cancelado');

  const kpis = {
    atletas: pessoas.length,
    contas: pessoas.filter(p => p.temConta).length,
    inscricoesConfirmadas: conf.length,
    inscricoesPendentes: pend.length,
    valorPendente: Math.round(pend.reduce((s, i) => s + (+i.valor || 0), 0) * 100) / 100,
    valorConfirmado: Math.round(conf.reduce((s, i) => s + (+i.valor || 0), 0) * 100) / 100,
    eventosPublicados: publicados.length,
    eventosProximos: proximos.length,
    patrocinadores: (db.patrocinadores || []).length,
    propostasNovas: propostasNovas.length,
    pedidosLoja: pedidos.filter(p => p.status !== 'cancelado').length,
    pedidosAguardando: pedidos.filter(p => p.status === 'aguardando').length,
    desafioAtivo: d.desafio && d.desafio.ativo !== false ? d.desafio.nome : null,
    treinoesFuturos: treinoesFuturos.length,
    tarefasAbertas: tarefasAbertas.length
  };

  const fila = [];
  const addFila = (prioridade, titulo, detalhe, tela) => fila.push({ prioridade, titulo, detalhe, tela });
  if (tarefasVencidas.length) addFila('alta', tarefasVencidas.length + ' follow-up(s) vencido(s)',
    'Tarefas de atletas com data passada: ' + tarefasVencidas.slice(0, 3).map(t => t.atletaNome).join(', '), 'crm');
  if (pend.length) addFila('alta', pend.length + ' inscrição(ões) aguardando pagamento',
    'Total pendente de R$ ' + kpis.valorPendente.toFixed(2).replace('.', ','), 'inscricoes');
  if (propostasNovas.length) addFila('alta', propostasNovas.length + ' proposta(s) de patrocínio nova(s)',
    'Chegaram pelo “Quero patrocinar” e ainda não foram lidas', 'patrocinadores');
  for (const v of vencimentos) addFila(v.pv.situacao === 'vencida' ? 'alta' : 'media',
    'Mensalidade ' + (v.pv.situacao === 'vencida' ? 'vencida' : 'vencendo') + ': ' + v.empresa,
    'Vencimento em ' + v.pv.vencimento.split('-').reverse().join('/'), 'patrocinadores');
  if (kpis.pedidosAguardando) addFila('media', kpis.pedidosAguardando + ' pedido(s) da loja aguardando pagamento', '', 'loja');
  for (const e of estoqueBaixo.slice(0, 5)) addFila('media', 'Estoque baixo: ' + e.produto + ' (' + e.variacao + ')',
    'Restam ' + e.disponivel + ' un. disponíveis', 'loja');
  if (proximos.length) {
    const e = proximos[0];
    addFila('media', 'Próxima prova: ' + e.nome,
      e.data.split('-').reverse().join('/') + ' · ' + ins.filter(i => i.eventoId === e.id).length + ' inscritos', 'eventos');
  }
  if (!d.desafio || d.desafio.ativo === false)
    addFila('baixa', 'Nenhum desafio do mês ativo', 'Atletas sem meta coletiva no momento', 'desafio');
  if (!treinoesFuturos.length)
    addFila('baixa', 'Nenhum treinão futuro marcado', 'Crie o próximo encontro da equipe', 'treinoes');
  if (!(d.loja.produtos || []).some(p => p.ativo !== false))
    addFila('baixa', 'Loja sem produto ativo', 'Cadastre a camisa/produto para começar a vender', 'loja');

  // ----- Agentes (regras sobre dados reais) -----
  const agentes = [];
  // 1) Retenção
  const sumidos = pessoas.filter(p => {
    const u = ultimaAtividade(p);
    return u && diasEntre(u, hoje) >= 60;
  }).sort((a, b) => ultimaAtividade(a).localeCompare(ultimaAtividade(b)));
  agentes.push({ id: 'retencao', nome: 'Agente de Retenção', icone: '🧲',
    funcao: 'Encontra atleta sumindo antes de ele sair da equipe',
    insights: sumidos.length ? [{
      titulo: sumidos.length + ' atleta(s) sem inscrição há 60+ dias',
      detalhe: 'Mais antigos: ' + sumidos.slice(0, 5).map(p => p.nome + ' (' + diasEntre(ultimaAtividade(p), hoje) + ' dias)').join(', '),
      tela: 'crm',
      textoPronto: 'Oi, ' + (sumidos[0].apelido || String(sumidos[0].nome).split(' ')[0]) + '! Sentimos sua falta na Nature\'s Prime Run 🏃 Bora voltar? Tem prova e treinão chegando — te mando os detalhes?'
    }] : [{ titulo: 'Ninguém sumido há 60+ dias', detalhe: 'Base ativa dentro da janela de 60 dias.', tela: 'crm' }] });
  // 2) Comercial / Patrocínio
  const insightsComercial = [];
  if (propostasParadas.length) insightsComercial.push({
    titulo: propostasParadas.length + ' proposta(s) parada(s) há 3+ dias',
    detalhe: propostasParadas.slice(0, 5).map(p => (p.empresa || p.nome) + ' (' + diasEntre(dataDe(p.criadoEm), hoje) + ' dias)').join(', '),
    tela: 'patrocinadores',
    textoPronto: 'Olá! Sou da Nature\'s Prime Run, equipe de corrida com 900+ atletas no grupo. Vi seu interesse em patrocinar e quero te apresentar a proposta completa. Podemos conversar hoje?' });
  for (const v of vencimentos) insightsComercial.push({
    titulo: 'Cobrar mensalidade: ' + v.empresa,
    detalhe: (v.pv.situacao === 'vencida' ? 'Venceu em ' : 'Vence em ') + v.pv.vencimento.split('-').reverse().join('/'),
    tela: 'patrocinadores',
    textoPronto: 'Olá, equipe ' + v.empresa + '! Passando para lembrar da mensalidade do patrocínio Nature\'s Prime Run. Qualquer dúvida sobre benefícios entregues, é só chamar. Obrigado pela parceria! 💚' });
  if (!insightsComercial.length) insightsComercial.push({
    titulo: 'Nenhuma proposta parada nem mensalidade vencendo',
    detalhe: d.propostas.length ? 'Funil comercial em dia.' : 'Nenhuma proposta recebida ainda — divulgue o “Quero patrocinar”.',
    tela: 'patrocinadores' });
  agentes.push({ id: 'comercial', nome: 'Agente Comercial', icone: '🤝',
    funcao: 'Cuida de propostas e mensalidades de patrocínio', insights: insightsComercial });
  // 3) Eventos
  const insightsEventos = [];
  for (const e of proximos.slice(0, 3)) {
    const dias = diasEntre(hoje, dataDe(e.data));
    const inscritos = ins.filter(i => i.eventoId === e.id);
    const pendEv = inscritos.filter(i => i.pagamento !== 'Confirmado').length;
    const faltas = [];
    if (!e.kits) faltas.push('info de retirada de kit');
    if (!e.local && !e.cidade) faltas.push('local');
    if (pendEv) faltas.push(pendEv + ' pagamento(s) pendente(s)');
    insightsEventos.push({
      titulo: e.nome + ' em ' + dias + ' dia(s)',
      detalhe: inscritos.length + ' inscritos' + (faltas.length ? ' · falta: ' + faltas.join(', ') : ' · checklist ok'),
      tela: 'eventos',
      textoPronto: '🏁 ' + e.nome + ' chegando! ' + e.data.split('-').reverse().join('/') +
        (e.horario ? ' às ' + e.horario : '') + (e.cidade || e.local ? ' · ' + (e.cidade || e.local) : '') +
        '. Concentração da equipe na tenda. Bora, Nature\'s Prime Run! 💚' });
  }
  if (!insightsEventos.length) insightsEventos.push({
    titulo: 'Nenhuma prova futura cadastrada', detalhe: 'Cadastre o próximo evento para o agente acompanhar.', tela: 'eventos' });
  agentes.push({ id: 'eventos', nome: 'Agente de Eventos', icone: '🏁',
    funcao: 'Vigia prova próxima, kit e pendências', insights: insightsEventos });
  // 4) Financeiro
  const insightsFin = [];
  if (pend.length) insightsFin.push({
    titulo: 'R$ ' + kpis.valorPendente.toFixed(2).replace('.', ',') + ' aguardando pagamento',
    detalhe: pend.length + ' inscrição(ões) pendente(s) · confirmado: R$ ' + kpis.valorConfirmado.toFixed(2).replace('.', ','),
    tela: 'financeiro',
    textoPronto: 'Oi! Sua inscrição na Nature\'s Prime Run está aguardando pagamento. Dá pra pagar no Pix de qualquer banco, sem precisar de conta no Mercado Pago. Qualquer dúvida, chama aqui! 🏃' });
  if (kpis.pedidosAguardando) insightsFin.push({
    titulo: kpis.pedidosAguardando + ' pedido(s) da loja aguardando',
    detalhe: 'Confira se algum já pagou e não confirmou.', tela: 'loja' });
  if (!insightsFin.length) insightsFin.push({
    titulo: 'Nada pendente no financeiro', detalhe: 'Inscrições e pedidos em dia.', tela: 'financeiro' });
  agentes.push({ id: 'financeiro', nome: 'Agente Financeiro', icone: '💰',
    funcao: 'Acompanha pendentes e confirmados', insights: insightsFin });
  // 5) Conteúdo
  const insightsConteudo = [];
  if (d.desafio && d.desafio.ativo !== false) insightsConteudo.push({
    titulo: 'Post do desafio: ' + d.desafio.nome,
    detalhe: 'Meta de ' + d.desafio.metaKm + ' km no mês. Poste o ranking parcial para puxar quem está atrás.',
    tela: 'desafio',
    textoPronto: '🏆 Desafio do Mês valendo: ' + d.desafio.nome + ' — meta de ' + d.desafio.metaKm +
      ' km! Registre seus treinos na Área do Atleta e acompanhe o ranking. Quem completa ganha medalha virtual! 💚 @naturesprime_run' });
  if (treinoesFuturos.length) {
    const t = treinoesFuturos.slice().sort((a, b) => String(a.dataHora || a.data).localeCompare(String(b.dataHora || b.data)))[0];
    insightsConteudo.push({ titulo: 'Convite do treinão: ' + (t.titulo || 'Treinão da Equipe'),
      detalhe: dataDe(t.dataHora || t.data).split('-').reverse().join('/') + (t.local ? ' · ' + t.local : ''),
      tela: 'treinoes',
      textoPronto: '👥 Treinão da Equipe chegando! Confirme presença na Área do Atleta e bora correr junto. Nature\'s Prime Run 💚' });
  }
  const aniversariantes = pessoas.filter(p => {
    const n = dataDe(p.nascimento);
    return n && n.slice(5) === hoje.slice(5);
  });
  if (aniversariantes.length) insightsConteudo.push({
    titulo: 'Aniversário hoje: ' + aniversariantes.map(p => p.nome).join(', '),
    detalhe: 'Card de parabéns costuma render bem no story/status.',
    tela: 'crm',
    textoPronto: '🎂 Feliz aniversário, ' + aniversariantes[0].nome + '! Que seu novo ano venha com saúde, força e muitos quilômetros de conquistas. A família Nature\'s Prime Run celebra com você! 🏃💚' });
  if (!insightsConteudo.length) insightsConteudo.push({
    titulo: 'Sem pauta automática hoje',
    detalhe: 'Crie um desafio ou treinão e o agente monta o texto do post.', tela: 'desafio' });
  agentes.push({ id: 'conteudo', nome: 'Agente de Conteúdo', icone: '📣',
    funcao: 'Sugere post a partir de desafio, treinão e aniversário', insights: insightsConteudo });
  // 6) Operação / Loja
  const insightsOp = [];
  if (estoqueBaixo.length) insightsOp.push({
    titulo: estoqueBaixo.length + ' item(ns) com estoque baixo',
    detalhe: estoqueBaixo.slice(0, 5).map(e => e.produto + ' ' + e.variacao + ': ' + e.disponivel).join(' · '),
    tela: 'loja' });
  const semConta = pessoas.filter(p => !p.temConta).length;
  if (semConta) insightsOp.push({
    titulo: semConta + ' atleta(s) sem conta na Área do Atleta',
    detalhe: 'Eles não veem QR, desafio nem ranking. Convide a criar conta com o mesmo e-mail da inscrição.',
    tela: 'crm',
    textoPronto: 'Oi! Crie sua conta gratuita na Área do Atleta da Nature\'s Prime Run com o mesmo e-mail da sua inscrição: lá você vê seu QR de check-in, treinos, desafio do mês e ranking. 🏃💚' });
  if (!insightsOp.length) insightsOp.push({
    titulo: 'Operação em dia', detalhe: 'Estoque e contas sem alerta.', tela: 'loja' });
  agentes.push({ id: 'operacao', nome: 'Agente de Operação', icone: '🧭',
    funcao: 'Estoque, contas e bastidores da equipe', insights: insightsOp });

  return { kpis, fila, agentes, pessoas };
}

// ---------- Ficha 360° ----------
function ficha(d, pessoa, hoje) {
  const eventosPorId = {};
  for (const e of (d.db.eventos || [])) eventosPorId[e.id] = e;
  const inscricoes = pessoa.inscricoes.slice()
    .sort((a, b) => String(b.criadoEm).localeCompare(String(a.criadoEm)))
    .map(i => ({ numero: i.numero, evento: (eventosPorId[i.eventoId] || {}).nome || 'Evento removido',
      dataEvento: (eventosPorId[i.eventoId] || {}).data || '', distancia: i.distancia || '',
      camiseta: i.camiseta || '', valor: i.valor, status: i.status, pagamento: i.pagamento,
      kitRetiradoEm: i.kitRetiradoEm || null, presencaEm: i.presencaEm || null, criadoEm: i.criadoEm || null }));
  const idsInsc = new Set(pessoa.inscricoes.map(i => i.id));
  const resultados = d.resultados
    .filter(r => (pessoa.contaId && r.atletaId === pessoa.contaId) || idsInsc.has(r.inscricaoId))
    .map(r => ({ prova: r.prova || '', data: r.data || '',
      distancia: r.distanciaKm || '', tempoSeg: r.tempoSeg || null,
      posicao: r.posicaoGeral || null, categoria: r.categoria || '' }));
  let treinos = null, desafio = null;
  if (pessoa.contaId) {
    const doc = d.treinosPorAtleta[pessoa.contaId] || {};
    const registros = Array.isArray(doc.registros) ? doc.registros : [];
    treinos = { total: registros.length,
      kmTotal: Math.round(registros.reduce((s, r) => s + (+r.distanciaKm || +r.km || 0), 0) * 10) / 10,
      ultimo: registros.length ? registros.slice().sort((a, b) => String(b.data).localeCompare(String(a.data)))[0].data : null,
      rankingAparecer: !!(doc.ranking && doc.ranking.aparecer) };
    if (d.desafio && doc.desafio && doc.desafio.desafioId === d.desafio.id)
      desafio = { nome: d.desafio.nome, participa: !!doc.desafio.participa, metaKm: d.desafio.metaKm };
  }
  const pedidos = (d.loja.pedidos || [])
    .filter(p => pessoa.contaId && p.atletaId === pessoa.contaId)
    .map(p => ({ total: p.total, status: p.status, criadoEm: p.criadoEm,
      itens: (p.itens || []).map(i => i.nome + ' ' + i.variacao + ' x' + i.qtd) }));
  const tarefas = d.crm.tarefas.filter(t => t.atletaChave === pessoa.chave)
    .sort((a, b) => String(a.data || '9999').localeCompare(String(b.data || '9999')));
  const cpf = pessoa.cpf || '';
  const saude = scorePessoa(d, pessoa, hoje);
  return { saude, chave: pessoa.chave, nome: pessoa.nome, apelido: pessoa.apelido, temConta: pessoa.temConta,
    numero: pessoa.numero, email: pessoa.email, telefone: pessoa.telefone,
    cidade: pessoa.cidade, estado: pessoa.estado, camiseta: pessoa.camiseta,
    nascimento: pessoa.nascimento,
    cpfMascarado: cpf.length === 11 ? '***.***.***-' + cpf.slice(9) : '',
    resumo: pessoaResumo(pessoa, hoje),
    inscricoes, resultados, treinos, desafio, pedidos, tarefas };
}


// ---------- Fase 2: funil, segmentos, automações, metas ----------
const ETAPAS_FUNIL = [
  { id: 'recebida', titulo: '📥 Proposta recebida' },
  { id: 'contato', titulo: '📞 Contato feito' },
  { id: 'negociacao', titulo: '🤝 Negociação' },
  { id: 'fechado', titulo: '✅ Fechado' },
  { id: 'perdido', titulo: '❌ Perdido' }
];
const brlTxt = v => 'R$ ' + Number(v || 0).toFixed(2).replace('.', ',');
const waLink = (telefone, textoMsg) => {
  let dgt = digitos(telefone);
  if (dgt.length === 10 || dgt.length === 11) dgt = '55' + dgt;
  return dgt.length >= 12 ? 'https://wa.me/' + dgt + '?text=' + encodeURIComponent(textoMsg) : null;
};

function montarFunil(d, hoje) {
  const salvo = d.crm.funil || {};
  const cards = [];
  const idsPropostasComPat = new Set(d.patrocinadores.map(p => p.propostaId).filter(Boolean));
  for (const p of d.propostas) {
    if (!p || !p.id) continue;
    const f = salvo[p.id] || {};
    const etapaPadrao = idsPropostasComPat.has(p.id) || p.status === 'paga' ? 'fechado'
      : p.status === 'aceita-aguardando-pagamento' ? 'negociacao'
      : p.status === 'contatada' ? 'contato' : 'recebida';
    const atualizado = dataDe(f.atualizadoEm || p.atualizadoEm || p.criadoEm);
    cards.push({ id: p.id, origem: 'proposta', empresa: p.empresa || p.nome || 'Empresa',
      contato: p.nome || '', whatsapp: p.whatsapp || '', email: p.email || '',
      statusOriginal: p.status || 'nova',
      etapa: ETAPAS_FUNIL.some(e => e.id === f.etapa) ? f.etapa : etapaPadrao,
      valorMensal: f.valorMensal != null ? +f.valorMensal : (+p.valorPrimeiraMensalidade || 400),
      proximoPasso: f.proximoPasso || '', proximaData: f.proximaData || '',
      criadoEm: p.criadoEm || null,
      diasParado: atualizado ? Math.max(0, diasEntre(atualizado, hoje)) : null });
  }
  for (const p of d.patrocinadores) {
    if (!p || !p.id || (p.propostaId && d.propostas.some(x => x.id === p.propostaId))) continue;
    const id = 'pat:' + p.id;
    const f = salvo[id] || {};
    const atualizado = dataDe(f.atualizadoEm || p.atualizadoEm || p.criadoEm);
    cards.push({ id, origem: 'patrocinador', empresa: p.empresa || p.nome || 'Patrocinador',
      contato: p.nome || '', whatsapp: p.whatsapp || '', email: p.email || '',
      statusOriginal: p.ativo === false ? 'inativo' : 'patrocinador ativo',
      etapa: ETAPAS_FUNIL.some(e => e.id === f.etapa) ? f.etapa : (p.ativo === false ? 'perdido' : 'fechado'),
      valorMensal: f.valorMensal != null ? +f.valorMensal : (+(p.contrato && p.contrato.valorMensal) || 400),
      proximoPasso: f.proximoPasso || '', proximaData: f.proximaData || '',
      criadoEm: p.criadoEm || null,
      diasParado: atualizado ? Math.max(0, diasEntre(atualizado, hoje)) : null });
  }
  const colunas = ETAPAS_FUNIL.map(e => {
    const itens = cards.filter(c => c.etapa === e.id)
      .sort((a, b) => (b.diasParado || 0) - (a.diasParado || 0));
    return { ...e, total: itens.length,
      potencialMensal: Math.round(itens.reduce((s, c) => s + (+c.valorMensal || 0), 0) * 100) / 100,
      cards: itens };
  });
  return { colunas, totalCards: cards.length,
    potencialAberto: Math.round(cards.filter(c => !['fechado', 'perdido'].includes(c.etapa))
      .reduce((s, c) => s + (+c.valorMensal || 0), 0) * 100) / 100,
    receitaFechadaMensal: Math.round(cards.filter(c => c.etapa === 'fechado')
      .reduce((s, c) => s + (+c.valorMensal || 0), 0) * 100) / 100 };
}

function montarSegmentos(d, pessoas, hoje) {
  const eventosPorId = {};
  for (const e of (d.db.eventos || [])) eventosPorId[e.id] = e;
  const compradores = new Set((d.loja.pedidos || [])
    .filter(p => ['pago', 'entregue'].includes(p.status)).map(p => p.atletaId).filter(Boolean));
  const desafioTreinao = new Set();
  if (d.desafio) for (const [atletaId, doc] of Object.entries(d.treinosPorAtleta))
    if (doc && doc.desafio && doc.desafio.desafioId === d.desafio.id && doc.desafio.participa) desafioTreinao.add(atletaId);
  for (const t of d.treinoes) for (const c of (t.confirmacoes || []))
    if (c.atletaId && (c.status === 'confirmado' || c.presencaEm)) desafioTreinao.add(c.atletaId);
  const defs = [
    { id: 'ativos', titulo: '🟢 Ativos recentes', descricao: 'Inscrição/atividade nos últimos 60 dias',
      teste: p => { const u = ultimaAtividade(p); return u && diasEntre(u, hoje) < 60; },
      texto: 'Fala, equipe! 🏃 Quem tá ativo não para: confira as próximas provas e o treinão da Nature\'s Prime Run na Área do Atleta. Bora manter o ritmo! 💚' },
    { id: 'sumidos', titulo: '🧲 Sumidos 60+ dias', descricao: 'Sem inscrição há 60 dias ou mais — reativação',
      teste: p => { const u = ultimaAtividade(p); return u && diasEntre(u, hoje) >= 60; },
      texto: 'Oi! Sentimos sua falta na Nature\'s Prime Run 🏃 Bora voltar? Tem prova e treinão chegando — te mando os detalhes e o cupom da equipe?' },
    { id: 'prova-proxima', titulo: '🏁 Inscritos em prova próxima', descricao: 'Inscrição em evento futuro da equipe',
      teste: p => p.inscricoes.some(i => i.status !== 'Cancelada' && eventosPorId[i.eventoId] &&
        dataDe(eventosPorId[i.eventoId].data) >= hoje),
      texto: '🏁 Reta final, equipe! Confira kit, horário e ponto de encontro da próxima prova. Concentração na tenda da Nature\'s Prime Run. Qualquer dúvida, chama aqui! 💚' },
    { id: 'sem-conta', titulo: '📱 Sem conta na Área do Atleta', descricao: 'Já se inscreveu, mas não criou conta',
      teste: p => !p.temConta,
      texto: 'Oi! Crie sua conta gratuita na Área do Atleta da Nature\'s Prime Run com o mesmo e-mail da inscrição: lá você vê QR de check-in, treinos, desafio do mês e ranking. 🏃💚' },
    { id: 'aniversariantes', titulo: '🎂 Aniversariantes do mês', descricao: 'Aniversário neste mês',
      teste: p => dataDe(p.nascimento).slice(5, 7) === hoje.slice(5, 7) && !!dataDe(p.nascimento),
      texto: '🎂 Mês de aniversário na equipe! Parabéns a todos os aniversariantes da Nature\'s Prime Run — saúde, força e muitos quilômetros de conquistas! 🏃💚' },
    { id: 'compradores', titulo: '🛍️ Compradores da loja', descricao: 'Pedido pago/entregue na Loja da Equipe',
      teste: p => p.contaId && compradores.has(p.contaId),
      texto: 'Obrigado por vestir a Nature\'s Prime Run! 💚 Novidades da loja da equipe chegando — quem já comprou fica sabendo primeiro.' },
    { id: 'desafio-treinao', titulo: '🏆 Desafio / treinão', descricao: 'Participa do desafio atual ou confirmou treinão',
      teste: p => p.contaId && desafioTreinao.has(p.contaId),
      texto: '🏆 Bora, time do desafio e do treinão! Registrem os treinos na Área do Atleta e confirmem presença no próximo encontro. Nature\'s Prime Run 💚' }
  ];
  return defs.map(def => {
    const lista = pessoas.filter(def.teste)
      .sort((a, b) => String(a.nome).localeCompare(String(b.nome), 'pt-BR'));
    return { id: def.id, titulo: def.titulo, descricao: def.descricao, total: lista.length,
      textoPronto: def.texto,
      atletas: lista.slice(0, 50).map(p => ({ chave: p.chave, nome: p.nome, cidade: p.cidade || '',
        temConta: p.temConta, ultimaAtividade: ultimaAtividade(p) || null })) };
  });
}

function montarAutomacoes(d, pessoas, hoje) {
  const eventosPorId = {};
  for (const e of (d.db.eventos || [])) eventosPorId[e.id] = e;
  const sugestoes = [];
  const ins = (d.db.inscricoes || []).filter(i => i.status !== 'Cancelada');
  for (const i of ins.filter(x => x.pagamento !== 'Confirmado').slice(0, 50)) {
    const ev = eventosPorId[i.eventoId] || {};
    const textoMsg = 'Oi, ' + String(i.nome || '').split(' ')[0] + '! Sua inscrição' +
      (ev.nome ? ' na ' + ev.nome : '') + ' pela Nature\'s Prime Run está aguardando pagamento (' +
      brlTxt(i.valor) + '). Dá pra pagar no Pix de qualquer banco, sem conta no Mercado Pago. Qualquer dúvida, chama aqui! 🏃';
    sugestoes.push({ id: 'pag-' + i.id, tipo: 'pagamento', icone: '💰',
      titulo: 'Lembrete de pagamento: ' + i.nome,
      detalhe: (ev.nome || 'Evento') + ' · ' + brlTxt(i.valor) + ' pendente',
      textoPronto: textoMsg, telefone: i.telefone || '', tela: 'inscricoes' });
  }
  for (const i of ins.filter(x => x.pagamento === 'Confirmado' && !x.kitRetiradoEm)) {
    const ev = eventosPorId[i.eventoId];
    if (!ev || !dataDe(ev.data)) continue;
    const dias = diasEntre(hoje, dataDe(ev.data));
    if (dias < 0 || dias > 14) continue;
    const textoMsg = 'Oi, ' + String(i.nome || '').split(' ')[0] + '! 🏁 ' + ev.nome + ' é dia ' +
      dataDe(ev.data).split('-').reverse().join('/') + '. Não esqueça documento e seu QR da Área do Atleta para retirar o kit' +
      (ev.kits ? ' (' + ev.kits + ')' : '') + '. Concentração na tenda da Nature\'s Prime Run! 💚';
    sugestoes.push({ id: 'kit-' + i.id, tipo: 'kit', icone: '🎽',
      titulo: 'Lembrete de kit: ' + i.nome,
      detalhe: ev.nome + ' em ' + dias + ' dia(s)',
      textoPronto: textoMsg, telefone: i.telefone || '', tela: 'checkin' });
    if (sugestoes.filter(s => s.tipo === 'kit').length >= 50) break;
  }
  for (const p of d.propostas) {
    const f = (d.crm.funil || {})[p.id] || {};
    if (['fechado', 'perdido'].includes(f.etapa)) continue;
    const ref = dataDe(f.atualizadoEm || p.atualizadoEm || p.criadoEm);
    if (!ref || diasEntre(ref, hoje) < 3) continue;
    const textoMsg = 'Olá, ' + String(p.nome || '').split(' ')[0] + '! Sou da Nature\'s Prime Run, equipe com 900+ atletas no grupo. ' +
      'Quero te apresentar a proposta de patrocínio completa (logo na camisa oficial e divulgação). Podemos conversar hoje?';
    sugestoes.push({ id: 'prop-' + p.id, tipo: 'proposta', icone: '🤝',
      titulo: 'Proposta parada: ' + (p.empresa || p.nome),
      detalhe: diasEntre(ref, hoje) + ' dia(s) sem avanço no funil',
      textoPronto: textoMsg, telefone: p.whatsapp || '', tela: 'funil' });
  }
  for (const t of d.crm.tarefas.filter(x => !x.concluida && x.data && x.data < hoje).slice(0, 50)) {
    const pessoa = pessoas.find(p => p.chave === t.atletaChave);
    const textoMsg = 'Oi, ' + String(t.atletaNome || '').split(' ')[0] + '! Passando da Nature\'s Prime Run 🏃 ' + t.titulo;
    sugestoes.push({ id: 'follow-' + t.id, tipo: 'followup', icone: '📌',
      titulo: 'Follow-up vencido: ' + t.atletaNome,
      detalhe: t.titulo + ' · venceu em ' + t.data.split('-').reverse().join('/'),
      textoPronto: textoMsg, telefone: pessoa ? pessoa.telefone : '', tela: 'crm' });
  }
  const decisoes = (d.crm.automacoes && d.crm.automacoes.decisoes) || {};
  const fila = sugestoes.filter(s => {
    const dec = decisoes[s.id];
    if (!dec) return true;
    if (dec.status === 'aprovada') return false;
    if (dec.status === 'descartada' && dec.em &&
      (Date.now() - new Date(dec.em).getTime()) < 7 * 86400000) return false;
    return true;
  }).map(s => ({ ...s, wa: waLink(s.telefone, s.textoPronto) }));
  return { fila,
    historico: ((d.crm.automacoes && d.crm.automacoes.historico) || []).slice(-30).reverse(),
    aviso: 'Nada é enviado automaticamente: aprovar só gera o texto/link pronto para VOCÊ enviar. WhatsApp automático (Cloud API) segue sem ativação.' };
}

function montarMetas(d, pessoas, hoje) {
  const mes = hoje.slice(0, 7);
  const metasSalvas = (d.crm.metas && d.crm.metas.mes === mes) ? d.crm.metas : {};
  const noMes = v => String(v || '').slice(0, 7) === mes;
  let receitaPat = 0;
  const propostasVinculadas = new Set();
  for (const p of d.patrocinadores) {
    if (p.propostaId) propostasVinculadas.add(p.propostaId);
    for (const pg of PAT.pagamentosDoPatrocinador(p, d.db))
      if (pg.status === 'pago' && (noMes(pg.pagoEm) || pg.referencia === mes)) receitaPat += +pg.valor || 0;
  }
  for (const r of (d.db.pagamentos || []))
    if (r.tipo === 'patrocinio' && r.status === 'Confirmado' && !propostasVinculadas.has(r.propostaId) &&
      (noMes(r.confirmadoEm) || noMes(r.criadoEm))) receitaPat += +r.valor || 0;
  const atuais = {
    receitaPatrocinio: Math.round(receitaPat * 100) / 100,
    inscricoes: (d.db.inscricoes || []).filter(i => i.status !== 'Cancelada' && noMes(i.criadoEm)).length,
    novosAtletas: pessoas.filter(p => noMes(p.criadoEm)).length,
    vendasLoja: Math.round((d.loja.pedidos || [])
      .filter(p => ['pago', 'entregue'].includes(p.status) && (noMes(p.pagoEm) || noMes(p.criadoEm)))
      .reduce((s, p) => s + (+p.total || 0), 0) * 100) / 100,
    presencasTreinao: d.treinoes.reduce((s, t) =>
      s + (t.confirmacoes || []).filter(c => c.presencaEm && noMes(c.presencaEm)).length, 0)
  };
  const defs = [
    ['receitaPatrocinio', '🤝 Receita de patrocínio', 'R$'],
    ['inscricoes', '✎ Inscrições no mês', ''],
    ['novosAtletas', '♟ Novos atletas', ''],
    ['vendasLoja', '🛍️ Vendas da loja', 'R$'],
    ['presencasTreinao', '👥 Presenças em treinão', '']
  ];
  return { mes, itens: defs.map(([id, titulo, unidade]) => {
    const meta = metasSalvas[id] != null ? +metasSalvas[id] : null;
    const atual = atuais[id];
    return { id, titulo, unidade, meta, atual,
      percentual: meta && meta > 0 ? Math.min(100, Math.round(atual / meta * 100)) : null };
  }) };
}

function fase2(d, analise, hoje) {
  return { funil: montarFunil(d, hoje),
    segmentos: montarSegmentos(d, analise.pessoas, hoje),
    automacoes: montarAutomacoes(d, analise.pessoas, hoje),
    metas: montarMetas(d, analise.pessoas, hoje) };
}

// ---------- Fase 3: campanhas, funil de atletas, previsão, rotinas, relatório ----------
const SEGMENTOS_IDS = ['ativos', 'sumidos', 'prova-proxima', 'sem-conta', 'aniversariantes', 'compradores', 'desafio-treinao', 'grupo-geral'];
const STATUS_CAMPANHA = ['rascunho', 'pronta', 'enviada'];
const arred = v => Math.round((+v || 0) * 100) / 100;
const somarDias = (data, dias) => {
  const d = new Date(data + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + dias);
  return d.toISOString().slice(0, 10);
};
function semanaIso(hoje) {
  const d = new Date(hoje + 'T12:00:00Z');
  const dia = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - dia + 3);
  const ano = d.getUTCFullYear();
  const primeira = new Date(Date.UTC(ano, 0, 4, 12));
  const semana = 1 + Math.round(((d - primeira) / 86400000 - 3 + ((primeira.getUTCDay() + 6) % 7)) / 7);
  return ano + '-W' + String(semana).padStart(2, '0');
}

function montarCampanhas(d, segmentos) {
  const totalPorSegmento = {};
  for (const s of (segmentos || [])) totalPorSegmento[s.id] = s.total;
  const lista = (d.crm.campanhas || []).slice()
    .sort((a, b) => String(b.criadoEm).localeCompare(String(a.criadoEm)))
    .map(c => ({ ...c, totalSegmentoAgora: totalPorSegmento[c.segmentoId] != null ? totalPorSegmento[c.segmentoId] : null }));
  return { lista,
    resumo: { total: lista.length,
      rascunhos: lista.filter(c => c.status === 'rascunho').length,
      prontas: lista.filter(c => c.status === 'pronta').length,
      enviadas: lista.filter(c => c.status === 'enviada').length,
      respostas: lista.reduce((s, c) => s + (+c.respostas || 0), 0),
      inscricoesGeradas: lista.reduce((s, c) => s + (+c.inscricoesGeradas || 0), 0) },
    aviso: 'Campanha aqui é registro e texto pronto: o sistema NÃO envia nada. Você envia no grupo/status/WhatsApp e depois marca como enviada e anota o resultado.' };
}

function participacaoPessoa(d, p) {
  const ativas = p.inscricoes.filter(i => i.status !== 'Cancelada');
  const confirmadas = ativas.filter(i => i.pagamento === 'Confirmado').length;
  const presencasProva = ativas.filter(i => i.presencaEm).length;
  let presencasTreinao = 0;
  if (p.contaId) for (const t of d.treinoes)
    presencasTreinao += (t.confirmacoes || []).filter(c => c.atletaId === p.contaId && c.presencaEm).length;
  const doc = p.contaId ? (d.treinosPorAtleta[p.contaId] || {}) : {};
  const treinos = Array.isArray(doc.registros) ? doc.registros.length : 0;
  const desafio = !!(d.desafio && doc.desafio && doc.desafio.desafioId === d.desafio.id && doc.desafio.participa);
  const idsInsc = new Set(p.inscricoes.map(i => i.id));
  const resultados = d.resultados.filter(r =>
    (p.contaId && r.atletaId === p.contaId) || idsInsc.has(r.inscricaoId)).length;
  const pontos = confirmadas * 2 + (presencasProva + presencasTreinao) * 2 + resultados * 2 +
    (desafio ? 3 : 0) + (treinos >= 8 ? 2 : treinos >= 4 ? 1 : 0);
  return { ativas: ativas.length, confirmadas, presencas: presencasProva + presencasTreinao,
    treinos, desafio, resultados, pontos };
}

function montarFunilAtletas(d, pessoas) {
  const minimo = Math.max(4, Math.min(50,
    +(d.crm.funilAtletas && d.crm.funilAtletas.embaixadorMinPontos) || 10));
  const defs = [
    { id: 'lead', titulo: '🌱 Lead / sem conta', acao: 'Convidar a criar conta na Área do Atleta e mandar a próxima prova com cupom da equipe.' },
    { id: 'cadastrado', titulo: '📱 Cadastrado', acao: 'Chamar para a primeira inscrição e para o treinão gratuito.' },
    { id: 'inscrito', titulo: '🏁 Inscrito', acao: 'Garantir pagamento/kit e convidar para desafio e treinão para virar recorrente.' },
    { id: 'recorrente', titulo: '🔁 Recorrente', acao: 'Reconhecer publicamente, oferecer camisa da loja e próxima prova com antecedência.' },
    { id: 'embaixador', titulo: '⭐ Embaixador', acao: 'Pedir depoimento/indicação, destacar no story e convidar a puxar novos atletas.' }
  ];
  const classificadas = pessoas.map(p => {
    const part = participacaoPessoa(d, p);
    let etapa = 'lead';
    if (p.temConta) etapa = 'cadastrado';
    if (part.ativas >= 1) etapa = 'inscrito';
    if (part.ativas >= 2 || part.presencas >= 2) etapa = 'recorrente';
    if (part.pontos >= minimo && part.confirmadas >= 2) etapa = 'embaixador';
    return { chave: p.chave, nome: p.nome, cidade: p.cidade || '', temConta: p.temConta,
      etapa, ...part };
  });
  const ordem = defs.map(x => x.id);
  const total = classificadas.length;
  const etapas = defs.map((def, idx) => {
    const lista = classificadas.filter(p => p.etapa === def.id)
      .sort((a, b) => b.pontos - a.pontos || String(a.nome).localeCompare(String(b.nome), 'pt-BR'));
    const alcancaram = classificadas.filter(p => ordem.indexOf(p.etapa) >= idx).length;
    const alcancaramProxima = idx < defs.length - 1
      ? classificadas.filter(p => ordem.indexOf(p.etapa) >= idx + 1).length : null;
    return { ...def, total: lista.length,
      percentualBase: total ? Math.round(lista.length / total * 100) : 0,
      alcancaram,
      conversaoProxima: alcancaramProxima != null && alcancaram
        ? Math.round(alcancaramProxima / alcancaram * 100) : null,
      atletas: lista.slice(0, 50) };
  });
  return { etapas, total, embaixadorMinPontos: minimo,
    criterio: 'Embaixador: ' + minimo + '+ pontos de participação E 2+ inscrições confirmadas. Pontos: inscrição confirmada 2, presença (prova/treinão) 2, resultado oficial 2, desafio atual 3, 4+ treinos registrados 1 (8+ treinos: 2). Recorrente: 2+ inscrições ou 2+ presenças. Cada atleta conta só na etapa mais alta.' };
}

function receitaConfirmadaEntre(d, inicio, fim) {
  const dentro = v => { const x = dataDe(v); return x && x >= inicio && x <= fim; };
  let inscricoes = 0, loja = 0, patrocinio = 0;
  for (const i of (d.db.inscricoes || []))
    if (i.status !== 'Cancelada' && i.pagamento === 'Confirmado' &&
      dentro(i.pagamentoConfirmadoEm || i.confirmadoEm || i.criadoEm)) inscricoes += +i.valor || 0;
  for (const p of (d.loja.pedidos || []))
    if (['pago', 'entregue'].includes(p.status) && dentro(p.pagoEm || p.criadoEm)) loja += +p.total || 0;
  const vinculadas = new Set();
  for (const p of d.patrocinadores) {
    if (p.propostaId) vinculadas.add(p.propostaId);
    for (const pg of PAT.pagamentosDoPatrocinador(p, d.db))
      if (pg.status === 'pago' && dentro(pg.pagoEm || (pg.referencia ? pg.referencia + '-01' : '')))
        patrocinio += +pg.valor || 0;
  }
  for (const r of (d.db.pagamentos || []))
    if (r.tipo === 'patrocinio' && r.status === 'Confirmado' && !vinculadas.has(r.propostaId) &&
      dentro(r.confirmadoEm || r.criadoEm)) patrocinio += +r.valor || 0;
  return { inscricoes: arred(inscricoes), loja: arred(loja), patrocinio: arred(patrocinio),
    total: arred(inscricoes + loja + patrocinio) };
}

function montarPrevisao(d, funil, hoje) {
  const mes = hoje.slice(0, 7);
  const confirmado = receitaConfirmadaEntre(d, mes + '-01', hoje);
  const vencendo = d.patrocinadores.filter(p => p.ativo)
    .map(p => ({ empresa: p.empresa, pv: PAT.proximoVencimento(p) }))
    .filter(x => x.pv && x.pv.referencia <= mes);
  const valorVencendo = arred(vencendo.reduce((s, x) => s + (+x.pv.valor || 0), 0));
  const pesos = { recebida: 0.10, contato: 0.25, negociacao: 0.50 };
  const cardsAbertos = funil.colunas.filter(c => pesos[c.id] != null)
    .flatMap(c => c.cards.map(card => ({ ...card, peso: pesos[c.id] })));
  const propostasBruto = arred(cardsAbertos.reduce((s, c) => s + (+c.valorMensal || 0), 0));
  const propostasPonderado = arred(cardsAbertos.reduce((s, c) => s + (+c.valorMensal || 0) * c.peso, 0));
  const pendentes = (d.db.inscricoes || []).filter(i => i.status !== 'Cancelada' && i.pagamento !== 'Confirmado');
  const inscPendBruto = arred(pendentes.reduce((s, i) => s + (+i.valor || 0), 0));
  const pedidosAguardando = (d.loja.pedidos || []).filter(p => p.status === 'aguardando');
  const lojaBruto = arred(pedidosAguardando.reduce((s, p) => s + (+p.total || 0), 0));
  const componentes = [
    { id: 'confirmado', titulo: '✅ Já confirmado no mês', bruto: confirmado.total, ponderado: confirmado.total,
      detalhe: 'Inscrições ' + brlTxt(confirmado.inscricoes) + ' · patrocínio ' + brlTxt(confirmado.patrocinio) + ' · loja ' + brlTxt(confirmado.loja) },
    { id: 'mensalidades', titulo: '🤝 Mensalidades vencendo/vencidas', bruto: valorVencendo, ponderado: arred(valorVencendo * 0.8),
      detalhe: vencendo.length ? vencendo.map(x => x.empresa + ' (' + x.pv.situacao + ')').join(', ') : 'Nenhuma mensalidade em aberto neste mês.' },
    { id: 'propostas', titulo: '📥 Propostas em aberto (ponderadas)', bruto: propostasBruto, ponderado: propostasPonderado,
      detalhe: cardsAbertos.length + ' proposta(s) · pesos: recebida 10%, contato 25%, negociação 50% da mensalidade.' },
    { id: 'inscricoes-pendentes', titulo: '🏁 Inscrições aguardando pagamento', bruto: inscPendBruto, ponderado: arred(inscPendBruto * 0.5),
      detalhe: pendentes.length + ' inscrição(ões) · peso de 50% no cenário provável.' },
    { id: 'loja-aguardando', titulo: '🛍️ Pedidos da loja aguardando', bruto: lojaBruto, ponderado: arred(lojaBruto * 0.7),
      detalhe: pedidosAguardando.length + ' pedido(s) · peso de 70% no cenário provável.' }
  ];
  return { mes, confirmado, componentes,
    cenarioConfirmado: confirmado.total,
    cenarioProvavel: arred(componentes.reduce((s, c) => s + c.ponderado, 0)),
    cenarioOtimista: arred(componentes.reduce((s, c) => s + c.bruto, 0)),
    premissas: [
      'Confirmado = dinheiro já confirmado neste mês (inscrições, patrocínio e loja), sem duplicar proposta vinculada.',
      'Provável pondera o que está em aberto: mensalidade 80%, proposta 10–50% conforme a etapa do funil, inscrição pendente 50%, pedido aguardando 70%.',
      'Otimista soma tudo em aberto pelo valor cheio — teto, não promessa. Proposta fechada pode só começar a pagar no mês seguinte.',
      'Nenhum número aqui é garantia: é projeção para decidir cobrança e divulgação, não para gastar antes de receber.'
    ] };
}

function montarRotinas(d, analise, hoje) {
  const semana = semanaIso(hoje);
  const mes = hoje.slice(0, 7);
  const pessoas = analise.pessoas;
  const sumidos = pessoas.filter(p => {
    const u = ultimaAtividade(p);
    return u && diasEntre(u, hoje) >= 60;
  }).length;
  const propostasParadas = d.propostas.filter(p => {
    const f = (d.crm.funil || {})[p.id] || {};
    if (['fechado', 'perdido'].includes(f.etapa)) return false;
    const ref = dataDe(f.atualizadoEm || p.atualizadoEm || p.criadoEm);
    return ref && diasEntre(ref, hoje) >= 3;
  }).length;
  const produtosAtivos = (d.loja.produtos || []).filter(p => p.ativo !== false).length;
  const metasDefinidas = d.crm.metas && d.crm.metas.mes === mes &&
    ['receitaPatrocinio', 'inscricoes', 'novosAtletas', 'vendasLoja', 'presencasTreinao']
      .some(k => d.crm.metas[k] != null);
  const geradas = [];
  const add = (chave, periodo, frequencia, titulo, detalhe, tela) =>
    geradas.push({ id: chave + ':' + periodo, chave, periodo, frequencia, titulo, detalhe, tela });
  if (propostasParadas) add('cobrar-proposta', semana, 'semanal',
    '🤝 Cobrar ' + propostasParadas + ' proposta(s) parada(s)',
    'Abra o funil/automações, aprove o texto e envie você mesmo.', 'funil');
  if (sumidos) add('chamar-sumidos', semana, 'semanal',
    '🧲 Chamar atletas sumidos (' + sumidos + ' há 60+ dias)',
    'Use o segmento Sumidos com texto pronto ou crie uma campanha de reativação.', 'segmentos');
  if (d.desafio && d.desafio.ativo !== false) add('postar-desafio', semana, 'semanal',
    '🏆 Postar o andamento do desafio: ' + d.desafio.nome,
    'Ranking parcial no story/status puxa quem está atrás da meta.', 'desafio');
  else add('criar-desafio', mes, 'mensal', '🏆 Criar o desafio do mês',
    'Sem desafio ativo, atleta perde a meta coletiva.', 'desafio');
  if (produtosAtivos) add('conferir-estoque', semana, 'semanal',
    '🛍️ Conferir estoque da loja', 'Produto ativo sem estoque é venda perdida.', 'loja');
  add('revisar-automacoes', semana, 'semanal', '⚡ Revisar automações dos agentes',
    'Aprove ou descarte as ações sugeridas da semana.', 'automacoes');
  add('relatorio-semanal', semana, 'semanal', '📊 Ler o relatório semanal',
    'Compare com a semana anterior e escolha 1 foco para a próxima.', 'relatorio');
  if (!metasDefinidas) add('definir-metas', mes, 'mensal', '🎯 Definir as metas do mês',
    'Sem meta, o termômetro do dashboard fica vazio.', 'metas');
  add('campanha-segmento', mes, 'mensal', '📣 Fazer 1 campanha por segmento',
    'Escolha um segmento, envie você mesmo e registre o resultado na campanha.', 'campanhas');
  const estado = (d.crm.rotinas && d.crm.rotinas.itens) || {};
  const abertas = [], adiadas = [], concluidas = [];
  for (const r of geradas) {
    const e = estado[r.id] || {};
    const item = { ...r, status: e.status || 'aberta', em: e.em || null, adiadoAte: e.adiadoAte || null };
    if (e.status === 'concluida') concluidas.push(item);
    else if (e.status === 'adiada' && e.adiadoAte && e.adiadoAte > hoje) adiadas.push(item);
    else abertas.push(item);
  }
  return { semana, mes, abertas, adiadas, concluidas,
    historico: ((d.crm.rotinas && d.crm.rotinas.historico) || []).slice(-30).reverse(),
    aviso: 'Rotina concluída não reaparece no mesmo período (semana/mês). Adiar empurra 3 dias. Nada é executado ou enviado pelo sistema.' };
}

function montarRelatorioSemanal(d, pessoas, analise, hoje) {
  const iniAtual = somarDias(hoje, -6), fimAnterior = somarDias(hoje, -7), iniAnterior = somarDias(hoje, -13);
  const dentro = (v, ini, fim) => { const x = dataDe(v); return x && x >= ini && x <= fim; };
  const metricas = (ini, fim) => {
    const receita = receitaConfirmadaEntre(d, ini, fim);
    return {
      novosAtletas: pessoas.filter(p => dentro(p.criadoEm, ini, fim)).length,
      inscricoes: (d.db.inscricoes || []).filter(i => i.status !== 'Cancelada' && dentro(i.criadoEm, ini, fim)).length,
      receitaConfirmada: receita.total,
      presencas: (d.db.inscricoes || []).filter(i => dentro(i.presencaEm, ini, fim)).length +
        d.treinoes.reduce((s, t) => s + (t.confirmacoes || []).filter(c => dentro(c.presencaEm, ini, fim)).length, 0),
      pedidosLoja: (d.loja.pedidos || []).filter(p => p.status !== 'cancelado' && dentro(p.criadoEm, ini, fim)).length,
      propostas: d.propostas.filter(p => dentro(p.criadoEm, ini, fim)).length
    };
  };
  const atual = metricas(iniAtual, hoje);
  const anterior = metricas(iniAnterior, fimAnterior);
  const defs = [
    ['novosAtletas', '♟ Novos atletas', ''],
    ['inscricoes', '✎ Inscrições', ''],
    ['receitaConfirmada', '💰 Receita confirmada', 'R$'],
    ['presencas', '👥 Presenças (prova + treinão)', ''],
    ['pedidosLoja', '🛍️ Pedidos da loja', ''],
    ['propostas', '🤝 Propostas de patrocínio', '']
  ];
  const itens = defs.map(([id, titulo, unidade]) => ({
    id, titulo, unidade, atual: atual[id], anterior: anterior[id],
    variacao: anterior[id] ? Math.round((atual[id] - anterior[id]) / anterior[id] * 100)
      : (atual[id] ? 100 : 0)
  }));
  const fmt = (v, unidade) => unidade === 'R$' ? brlTxt(v) : String(v);
  const alertas = analise.fila.slice(0, 5);
  const textoPronto = '📊 Nature\'s Prime Run — resumo da semana (' +
    iniAtual.split('-').reverse().join('/') + ' a ' + hoje.split('-').reverse().join('/') + ')\n' +
    itens.map(i => '• ' + i.titulo.replace(/^\S+\s/, '') + ': ' + fmt(i.atual, i.unidade) +
      ' (semana anterior: ' + fmt(i.anterior, i.unidade) + ')').join('\n') +
    (alertas.length ? '\n⚠️ Foco da próxima semana: ' + alertas[0].titulo : '\n✅ Sem alerta crítico na fila de atenção.') +
    '\n💚 @naturesprime_run';
  return { periodoAtual: { inicio: iniAtual, fim: hoje },
    periodoAnterior: { inicio: iniAnterior, fim: fimAnterior },
    itens, alertas, textoPronto };
}

function fase3(d, analise, f2, hoje) {
  return { campanhas: montarCampanhas(d, f2.segmentos),
    funilAtletas: montarFunilAtletas(d, analise.pessoas),
    previsao: montarPrevisao(d, f2.funil, hoje),
    rotinas: montarRotinas(d, analise, hoje),
    relatorio: montarRelatorioSemanal(d, analise.pessoas, analise, hoje) };
}


// ---------- Fase 4: inteligência e decisão ----------
function ultimaAtividadeCompleta(d, p) {
  const datas = [];
  for (const i of p.inscricoes) {
    if (dataDe(i.criadoEm)) datas.push(dataDe(i.criadoEm));
    if (dataDe(i.presencaEm)) datas.push(dataDe(i.presencaEm));
    if (dataDe(i.kitRetiradoEm)) datas.push(dataDe(i.kitRetiradoEm));
  }
  if (dataDe(p.criadoEm)) datas.push(dataDe(p.criadoEm));
  if (p.contaId) {
    const doc = d.treinosPorAtleta[p.contaId] || {};
    for (const r of (Array.isArray(doc.registros) ? doc.registros : []))
      if (dataDe(r.data)) datas.push(dataDe(r.data));
    for (const ped of (d.loja.pedidos || []))
      if (ped.atletaId === p.contaId && ped.status !== 'cancelado' && dataDe(ped.pagoEm || ped.criadoEm))
        datas.push(dataDe(ped.pagoEm || ped.criadoEm));
    for (const t of d.treinoes) for (const c of (t.confirmacoes || []))
      if (c.atletaId === p.contaId && dataDe(c.presencaEm)) datas.push(dataDe(c.presencaEm));
  }
  datas.sort();
  return datas.length ? datas[datas.length - 1] : '';
}

function scorePessoa(d, p, hoje) {
  const part = participacaoPessoa(d, p);
  const ultima = ultimaAtividadeCompleta(d, p);
  const dias = ultima ? Math.max(0, diasEntre(ultima, hoje)) : null;
  const compras = p.contaId ? (d.loja.pedidos || [])
    .filter(x => x.atletaId === p.contaId && ['pago', 'entregue'].includes(x.status)).length : 0;
  const recencia = dias == null ? 0 : dias <= 30 ? 30 : dias <= 60 ? 24 : dias <= 90 ? 16 : dias <= 180 ? 8 : 0;
  const componentes = [
    { id: 'recencia', titulo: 'Recência da última atividade', pontos: recencia, maximo: 30,
      detalhe: dias == null ? 'sem atividade datada' : dias + ' dia(s) desde a última atividade' },
    { id: 'inscricoes', titulo: 'Inscrições confirmadas', pontos: Math.min(20, part.confirmadas * 5), maximo: 20,
      detalhe: part.confirmadas + ' confirmada(s) · 5 pts cada, teto 20' },
    { id: 'presencas', titulo: 'Presenças (prova + treinão)', pontos: Math.min(15, part.presencas * 5), maximo: 15,
      detalhe: part.presencas + ' presença(s) · 5 pts cada, teto 15' },
    { id: 'treinos', titulo: 'Treinos registrados', pontos: part.treinos >= 12 ? 15 : part.treinos >= 8 ? 12 : part.treinos >= 4 ? 8 : part.treinos >= 1 ? 4 : 0, maximo: 15,
      detalhe: part.treinos + ' treino(s) no Meus Treinos' },
    { id: 'desafio', titulo: 'Desafio do mês atual', pontos: part.desafio ? 10 : 0, maximo: 10,
      detalhe: part.desafio ? 'participando' : 'não participa do desafio atual' },
    { id: 'compras', titulo: 'Compras na loja', pontos: compras >= 2 ? 10 : compras === 1 ? 6 : 0, maximo: 10,
      detalhe: compras + ' pedido(s) pago(s)/entregue(s)' }
  ];
  const score = componentes.reduce((s, c) => s + c.pontos, 0);
  const risco = score >= 70 ? 'baixo' : score >= 40 ? 'medio' : 'alto';
  const primeiroNome = String(p.apelido || p.nome || '').split(' ')[0];
  const acao = risco === 'alto'
    ? 'Chamar hoje com convite concreto (treinão/prova) e criar follow-up com data.'
    : risco === 'medio'
      ? 'Reativar nesta semana: desafio, treinão ou próxima prova.'
      : 'Manter e reconhecer: convidar a indicar um amigo e virar embaixador.';
  return { score, risco, componentes, ultimaAtividade: ultima || null,
    diasSemAtividade: dias, compras, acaoSugerida: acao,
    textoPronto: risco === 'baixo'
      ? 'Oi, ' + primeiroNome + '! Você é presença forte na Nature\'s Prime Run 💚 Bora indicar um amigo pra correr com a gente na próxima?'
      : 'Oi, ' + primeiroNome + '! Sentimos sua falta na Nature\'s Prime Run 🏃 Bora voltar no próximo treinão/prova? Te mando os detalhes e te ajudo a retomar no seu ritmo.' };
}

function montarSaudeAtletas(d, pessoas, hoje) {
  const lista = pessoas.map(p => {
    const s = scorePessoa(d, p, hoje);
    return { chave: p.chave, nome: p.nome, cidade: p.cidade || '', temConta: p.temConta,
      score: s.score, risco: s.risco, diasSemAtividade: s.diasSemAtividade,
      ultimaAtividade: s.ultimaAtividade, acaoSugerida: s.acaoSugerida, textoPronto: s.textoPronto };
  });
  const emRisco = lista.filter(x => x.risco === 'alto')
    .sort((a, b) => a.score - b.score || (b.diasSemAtividade || 0) - (a.diasSemAtividade || 0));
  return { criterios: 'Score 0–100 só para o ADM (nunca público): recência 30 + inscrições confirmadas 20 + presenças 15 + treinos 15 + desafio atual 10 + compras 10. Risco: 70+ baixo, 40–69 médio, abaixo de 40 alto. Score baixo pode ser só falta de dado registrado — confira a ficha antes de concluir abandono.',
    resumo: { total: lista.length,
      baixo: lista.filter(x => x.risco === 'baixo').length,
      medio: lista.filter(x => x.risco === 'medio').length,
      alto: emRisco.length,
      scoreMedio: lista.length ? Math.round(lista.reduce((s, x) => s + x.score, 0) / lista.length) : 0 },
    maiorRisco: emRisco.slice(0, 20),
    maisSaudaveis: lista.slice().sort((a, b) => b.score - a.score).slice(0, 10) };
}

function montarRoiPatrocinadores(d, pessoas, hoje) {
  const mes = hoje.slice(0, 7);
  const lista = (d.patrocinadores || []).map(p => {
    const contrato = p.contrato || {};
    const pagamentos = PAT.pagamentosDoPatrocinador(p, d.db);
    const pagos = pagamentos.filter(x => x.status === 'pago');
    const investimento = arred(pagos.reduce((s, x) => s + (+x.valor || 0), 0));
    const mesesPagos = new Set(pagos.map(x => x.referencia || String(x.pagoEm || '').slice(0, 7)).filter(Boolean)).size;
    const beneficios = Array.isArray(contrato.beneficios) ? contrato.beneficios : [];
    const entregues = beneficios.filter(b => b.status === 'entregue');
    const entreguesNoMes = entregues.filter(b => String(b.entregueEm || '').slice(0, 7) === mes).length;
    const cliques = (d.cliquesPatrocinadores && d.cliquesPatrocinadores[p.id]) || { total: 0, porMes: {} };
    const pv = PAT.proximoVencimento(p, hoje + 'T12:00:00Z');
    const fim = dataDe(contrato.periodoFim);
    const diasParaFim = fim ? diasEntre(hoje, fim) : null;
    const renovacaoProxima = diasParaFim != null && diasParaFim >= 0 && diasParaFim <= 30;
    const periodoEncerrado = diasParaFim != null && diasParaFim < 0;
    const saude = p.ativo === false ? 'inativo'
      : pv && pv.situacao === 'vencida' ? 'atrasado'
      : periodoEncerrado ? 'renovação vencida'
      : renovacaoProxima ? 'renovação próxima'
      : pv && pv.situacao === 'vencendo' ? 'vencendo'
      : (!contrato.valorMensal || !contrato.periodoInicio) ? 'sem contrato completo' : 'em dia';
    return { id: p.id, empresa: p.empresa || p.nome || 'Patrocinador', contato: p.nome || '',
      ativo: p.ativo !== false, saude, investimentoRegistrado: investimento,
      mesesPagos, valorMensal: +contrato.valorMensal || 0,
      periodoInicio: contrato.periodoInicio || '', periodoFim: fim,
      diasParaFim, renovacaoProxima, periodoEncerrado,
      proximoVencimento: pv,
      beneficiosEntregues: entregues.length, beneficiosTotal: beneficios.length,
      beneficiosEntreguesNoMes: entreguesNoMes,
      beneficiosPendentes: beneficios.filter(b => b.status !== 'entregue').map(b => b.titulo),
      cliquesTotal: cliques.total || 0,
      cliquesNoMes: (cliques.porMes && cliques.porMes[mes]) || 0,
      custoPorClique: investimento > 0 && cliques.total > 0 ? arred(investimento / cliques.total) : null,
      baseAtletasAtual: pessoas.length,
      inscricoesConfirmadasBase: (d.db.inscricoes || [])
        .filter(i => i.status !== 'Cancelada' && i.pagamento === 'Confirmado').length,
      alerta: periodoEncerrado ? 'Período encerrado há ' + Math.abs(diasParaFim) + ' dia(s): renovar ou encerrar formalmente.'
        : renovacaoProxima ? 'Renovação em ' + diasParaFim + ' dia(s): apresentar entregas e fechar a renovação agora.'
        : pv && pv.situacao === 'vencida' ? 'Mensalidade vencida: cobrar com o resumo de entregas.'
        : entreguesNoMes === 0 && p.ativo !== false ? 'Nenhum benefício marcado como entregue neste mês.'
        : 'Relação sem alerta crítico.' };
  }).sort((a, b) => {
    const peso = x => x.saude === 'atrasado' || x.saude === 'renovação vencida' ? 0
      : x.renovacaoProxima ? 1 : x.saude === 'vencendo' ? 2 : 3;
    return peso(a) - peso(b) || String(a.empresa).localeCompare(String(b.empresa), 'pt-BR');
  });
  return { lista,
    resumo: { total: lista.length, ativos: lista.filter(x => x.ativo).length,
      investimentoRegistrado: arred(lista.reduce((s, x) => s + x.investimentoRegistrado, 0)),
      renovacoesProximas: lista.filter(x => x.renovacaoProxima || x.periodoEncerrado).length,
      atrasados: lista.filter(x => x.saude === 'atrasado').length },
    aviso: 'ROI aqui é leitura honesta de investimento registrado vs entregas/cliques — não é retorno financeiro do patrocinador. “Base atual” não significa que todos viram a marca; alcance real de Instagram/grupo não é medido pela plataforma.' };
}

function montarRentabilidadeEventos(d, hoje) {
  const custos = (d.crm && d.crm.custosEventos) || {};
  const lista = (d.db.eventos || []).filter(e => e.status !== 'Cancelado').map(e => {
    const ins = (d.db.inscricoes || []).filter(i => i.eventoId === e.id && i.status !== 'Cancelada');
    const conf = ins.filter(i => i.pagamento === 'Confirmado');
    const pend = ins.filter(i => i.pagamento !== 'Confirmado');
    const receita = arred(conf.reduce((s, i) => s + (+i.valor || 0), 0));
    const pendente = arred(pend.reduce((s, i) => s + (+i.valor || 0), 0));
    const custoSalvo = custos[e.id] || null;
    const custo = custoSalvo && custoSalvo.valor != null ? arred(custoSalvo.valor) : null;
    const ticketMedio = conf.length ? arred(receita / conf.length)
      : (+e.valor || +e.preco || null);
    const breakEven = custo != null && ticketMedio > 0 ? Math.ceil(custo / ticketMedio) : null;
    return { id: e.id, nome: e.nome, data: dataDe(e.data), status: e.status || '',
      cidade: e.cidade || '', inscricoes: ins.length, confirmadas: conf.length, pendentes: pend.length,
      receitaConfirmada: receita, valorPendente: pendente,
      custo, custoNota: custoSalvo ? (custoSalvo.nota || '') : '',
      custoAtualizadoEm: custoSalvo ? (custoSalvo.atualizadoEm || null) : null,
      resultadoEstimado: custo != null ? arred(receita - custo) : null,
      resultadoSePendentesPagarem: custo != null ? arred(receita + pendente - custo) : null,
      ticketMedio: ticketMedio ? arred(ticketMedio) : null,
      breakEvenInscricoes: breakEven,
      faltamParaBreakEven: breakEven != null ? Math.max(0, breakEven - conf.length) : null };
  }).sort((a, b) => {
    const fa = a.data >= hoje ? 0 : 1, fb = b.data >= hoje ? 0 : 1;
    return fa - fb || String(a.data).localeCompare(String(b.data));
  });
  return { lista: lista.slice(0, 60), totalEventos: lista.length,
    aviso: 'Custo é lançado pelo ADM só no CRM e não altera o evento público. Sem custo lançado, resultado fica vazio — nada é estimado por chute. Ponto de equilíbrio usa o ticket médio confirmado (ou valor do evento, se ainda não houver confirmado).' };
}

function montarOportunidades(d, analise, f2, f3, saude, roi, hoje) {
  const pessoas = analise.pessoas;
  const embaixadores = (f3.funilAtletas.etapas.find(e => e.id === 'embaixador') || {}).atletas || [];
  const sumidosCompraram = pessoas.filter(p => {
    const u = ultimaAtividadeCompleta(d, p);
    const comprou = p.contaId && (d.loja.pedidos || [])
      .some(x => x.atletaId === p.contaId && ['pago', 'entregue'].includes(x.status));
    return comprou && u && diasEntre(u, hoje) >= 60;
  });
  const semConta = pessoas.filter(p => !p.temConta && p.inscricoes.some(i => i.status !== 'Cancelada'));
  const patSemBeneficioMes = roi.lista.filter(x => x.ativo && x.beneficiosEntreguesNoMes === 0);
  const campanhasRecentes = new Set((d.crm.campanhas || [])
    .filter(c => c.status === 'enviada' && dataDe(c.dataEnvio || c.criadoEm) &&
      diasEntre(dataDe(c.dataEnvio || c.criadoEm), hoje) <= 30)
    .map(c => c.segmentoId));
  const segmentoSemCampanha = f2.segmentos.filter(s => s.total >= 10 && !campanhasRecentes.has(s.id))
    .sort((a, b) => b.total - a.total)[0] || null;
  const itens = [
    { id: 'embaixadores', icone: '⭐', titulo: 'Embaixadores para ativar', total: embaixadores.length,
      detalhe: embaixadores.length ? embaixadores.slice(0, 5).map(a => a.nome).join(', ') : 'Ninguém atingiu o critério ainda.',
      proximoPasso: 'Pedir depoimento/indicação e destacar 1 embaixador por semana no story.',
      tela: 'funil-atletas',
      textoPronto: 'Você é referência na Nature\'s Prime Run 💚 Topa indicar um amigo pra próxima prova/treinão e aparecer no nosso destaque de embaixadores?' },
    { id: 'sumidos-compraram', icone: '🛍️', titulo: 'Sumidos que já compraram na loja', total: sumidosCompraram.length,
      detalhe: sumidosCompraram.length ? sumidosCompraram.slice(0, 5).map(p => p.nome).join(', ') : 'Nenhum comprador sumido há 60+ dias.',
      proximoPasso: 'Reativação personalizada: já vestiu a camisa, convite direto para treinão/prova.',
      tela: 'segmentos',
      textoPronto: 'Oi! Você já veste a Nature\'s Prime Run 💚 Sentimos sua falta nos treinos/provas. Bora voltar no próximo encontro? Te mando os detalhes.' },
    { id: 'inscritos-sem-conta', icone: '📱', titulo: 'Inscritos sem conta na Área do Atleta', total: semConta.length,
      detalhe: 'Sem conta eles não veem QR, desafio, ranking nem retrospectiva.',
      proximoPasso: 'Campanha do segmento Sem conta com passo a passo de cadastro pelo mesmo e-mail.',
      tela: 'segmentos',
      textoPronto: 'Oi! Crie sua conta gratuita na Área do Atleta da Nature\'s Prime Run com o mesmo e-mail da inscrição: QR de check-in, treinos, desafio e ranking num lugar só. 🏃💚' },
    { id: 'patrocinador-sem-entrega', icone: '🤝', titulo: 'Patrocinador sem benefício entregue no mês', total: patSemBeneficioMes.length,
      detalhe: patSemBeneficioMes.length ? patSemBeneficioMes.map(x => x.empresa).join(', ') : 'Todos os ativos têm entrega marcada neste mês.',
      proximoPasso: 'Entregar e marcar 1 benefício visível por patrocinador antes da próxima cobrança.',
      tela: 'roi-patrocinador',
      textoPronto: 'Olá! Passando para mostrar as entregas deste mês da parceria com a Nature\'s Prime Run e alinhar a próxima divulgação da sua marca. 💚' },
    { id: 'segmento-sem-campanha', icone: '📣',
      titulo: segmentoSemCampanha ? 'Segmento grande sem campanha recente: ' + segmentoSemCampanha.titulo : 'Segmentos com campanha recente',
      total: segmentoSemCampanha ? segmentoSemCampanha.total : 0,
      detalhe: segmentoSemCampanha ? segmentoSemCampanha.total + ' atleta(s) e nenhuma campanha enviada para esse segmento nos últimos 30 dias.' : 'Nenhum segmento com 10+ atletas está sem campanha nos últimos 30 dias.',
      proximoPasso: segmentoSemCampanha ? 'Criar campanha para esse segmento hoje e registrar o envio manual.' : 'Manter o ritmo mensal de campanhas.',
      tela: 'campanhas',
      textoPronto: segmentoSemCampanha ? segmentoSemCampanha.textoPronto : '' },
    { id: 'atletas-em-risco', icone: '🧲', titulo: 'Atletas em risco alto de abandono', total: saude.resumo.alto,
      detalhe: saude.maiorRisco.length ? 'Prioridade: ' + saude.maiorRisco.slice(0, 5).map(x => x.nome + ' (score ' + x.score + ')').join(', ') : 'Ninguém em risco alto pelo score atual.',
      proximoPasso: 'Chamar os 5 primeiros da lista com convite concreto e criar follow-up.',
      tela: 'saude-atletas',
      textoPronto: saude.maiorRisco.length ? saude.maiorRisco[0].textoPronto : '' }
  ];
  return { itens: itens.sort((a, b) => b.total - a.total),
    aviso: 'Oportunidade é cruzamento de dados reais já registrados. Total zero também é informação: significa que aquele cruzamento não existe hoje.' };
}

function montarBriefingHoje(d, analise, f2, f3, saude, roi, rentabilidade, oportunidades, hoje) {
  const decisoes = [];
  const add = (impacto, categoria, titulo, detalhe, tela, textoPronto) =>
    decisoes.push({ impacto, categoria, titulo, detalhe, tela, textoPronto: textoPronto || '' });
  const k = analise.kpis;
  if (k.valorPendente > 0) add(90 + Math.min(9, k.valorPendente / 500), '💰 Dinheiro parado',
    'Cobrar ' + brlTxt(k.valorPendente) + ' em inscrições pendentes',
    k.inscricoesPendentes + ' inscrição(ões) aguardando pagamento.', 'automacoes',
    'Oi! Sua inscrição na Nature\'s Prime Run está aguardando pagamento. Dá pra pagar no Pix de qualquer banco, sem conta no Mercado Pago. Qualquer dúvida, chama aqui! 🏃');
  for (const x of roi.lista.filter(y => y.saude === 'atrasado' || y.periodoEncerrado).slice(0, 3))
    add(96, '🤝 Patrocinador', 'Resolver ' + x.empresa + ': ' + x.saude, x.alerta, 'roi-patrocinador',
      'Olá, equipe ' + x.empresa + '! Quero alinhar a parceria com a Nature\'s Prime Run e te mostrar as entregas realizadas. Podemos conversar hoje?');
  for (const x of roi.lista.filter(y => y.renovacaoProxima).slice(0, 3))
    add(88, '🤝 Renovação', 'Renovar ' + x.empresa + ' em ' + x.diasParaFim + ' dia(s)', x.alerta, 'roi-patrocinador',
      'Olá, equipe ' + x.empresa + '! Sua parceria com a Nature\'s Prime Run está chegando à renovação. Quero te apresentar as entregas e a proposta do próximo período. 💚');
  const propostaParada = f2.funil.colunas.filter(c => ['recebida', 'contato', 'negociacao'].includes(c.id))
    .flatMap(c => c.cards).filter(c => (c.diasParado || 0) >= 3)
    .sort((a, b) => (b.diasParado || 0) - (a.diasParado || 0))[0];
  if (propostaParada) add(84, '🤝 Comercial',
    'Destravar proposta parada: ' + propostaParada.empresa,
    propostaParada.diasParado + ' dia(s) parado · potencial de ' + brlTxt(propostaParada.valorMensal) + '/mês.', 'funil',
    'Olá! Sou da Nature\'s Prime Run, equipe com 900+ atletas no grupo. Quero te apresentar a proposta de patrocínio completa. Podemos conversar hoje?');
  const proximaProva = rentabilidade.lista.find(e => e.data >= hoje);
  if (proximaProva) {
    const dias = diasEntre(hoje, proximaProva.data);
    if (dias <= 21) add(dias <= 7 ? 94 : 78, '🏁 Prova próxima',
      proximaProva.nome + ' em ' + dias + ' dia(s)',
      proximaProva.confirmadas + ' confirmada(s), ' + proximaProva.pendentes + ' pendente(s)' +
        (proximaProva.custo == null ? ' · custo do evento ainda não lançado no CRM.' :
          ' · resultado estimado ' + brlTxt(proximaProva.resultadoEstimado) + '.'),
      'rentabilidade-eventos',
      '🏁 ' + proximaProva.nome + ' chegando! Confira kit, horário e concentração na tenda da Nature\'s Prime Run. 💚');
  }
  if (saude.resumo.alto > 0) add(76, '🧲 Retenção',
    'Chamar atletas em risco alto (' + saude.resumo.alto + ')',
    'Comece por ' + saude.maiorRisco.slice(0, 3).map(x => x.nome).join(', ') + '.', 'saude-atletas',
    saude.maiorRisco[0] ? saude.maiorRisco[0].textoPronto : '');
  const tarefaVencida = d.crm.tarefas.filter(t => !t.concluida && t.data && t.data < hoje)
    .sort((a, b) => String(a.data).localeCompare(String(b.data)))[0];
  if (tarefaVencida) add(86, '📌 Tarefa vencida',
    'Follow-up vencido: ' + (tarefaVencida.atletaNome || 'atleta'),
    tarefaVencida.titulo + ' · venceu em ' + tarefaVencida.data.split('-').reverse().join('/'), 'crm',
    'Oi, ' + String(tarefaVencida.atletaNome || '').split(' ')[0] + '! Passando da Nature\'s Prime Run 🏃 ' + tarefaVencida.titulo);
  const rotina = f3.rotinas.abertas[0];
  if (rotina) add(68, '🗓️ Rotina dos agentes', rotina.titulo, rotina.detalhe, rotina.tela, '');
  const oportunidade = oportunidades.itens.find(x => x.total > 0);
  if (oportunidade) add(64, '🗺️ Oportunidade', oportunidade.titulo + ' (' + oportunidade.total + ')',
    oportunidade.proximoPasso, oportunidade.tela, oportunidade.textoPronto);
  if (k.pedidosAguardando > 0) add(72, '🛍️ Loja',
    k.pedidosAguardando + ' pedido(s) aguardando pagamento',
    'Confira confirmação e cobre quem ainda não pagou.', 'loja', '');
  decisoes.sort((a, b) => b.impacto - a.impacto);
  const top = decisoes.slice(0, 5).map((x, i) => ({ ordem: i + 1, ...x }));
  return { data: hoje, decisoes: top,
    aviso: top.length
      ? 'Top 5 por impacto estimado (dinheiro, prazo e risco). Você decide e executa — nada é enviado automaticamente.'
      : 'Nenhuma decisão crítica hoje pelos dados registrados. Use o dia para criar desafio/treinão, cadastrar produto ou fechar patrocínio.' };
}

function fase4(d, analise, f2, f3, hoje) {
  const saude = montarSaudeAtletas(d, analise.pessoas, hoje);
  const roi = montarRoiPatrocinadores(d, analise.pessoas, hoje);
  const rentabilidade = montarRentabilidadeEventos(d, hoje);
  const oportunidades = montarOportunidades(d, analise, f2, f3, saude, roi, hoje);
  const briefing = montarBriefingHoje(d, analise, f2, f3, saude, roi, rentabilidade, oportunidades, hoje);
  return { saude, briefing, roi, rentabilidade, oportunidades };
}

// ---------- Handler ADM ----------
const crm_adm = async (req, res) => {
  try {
    if (!(await autenticado(req))) return res.status(403).json({ erro: 'Acesso restrito ao administrador.' });
    const hoje = hojeBR();
    if (req.method === 'GET') {
      const q = new URL(req.url, 'https://x').searchParams;
      const d = await carregar();
      const analise = analisar(d, hoje);
      const busca = norm(q.get('busca') || '');
      const chave = q.get('atleta') || '';
      let lista = analise.pessoas.map(p => pessoaResumo(p, hoje));
      if (busca) lista = lista.filter(p => norm(p.nome + ' ' + p.apelido + ' ' + p.cidade).includes(busca));
      lista.sort((a, b) => String(b.ultimaAtividade || '').localeCompare(String(a.ultimaAtividade || '')));
      let fichaAtleta = null;
      if (chave) {
        const pessoa = analise.pessoas.find(p => p.chave === chave);
        if (pessoa) fichaAtleta = ficha(d, pessoa, hoje);
      }
      const f2 = fase2(d, analise, hoje);
      return res.json({ ok: true, hoje, kpis: analise.kpis, fila: analise.fila,
        agentes: analise.agentes, fase2: f2, fase3: (() => { const f3 = fase3(d, analise, f2, hoje); return f3; })(),
        fase4: (() => { const f3 = fase3(d, analise, f2, hoje); return fase4(d, analise, f2, f3, hoje); })(),
        atletas: lista.slice(0, 200), totalAtletas: lista.length,
        ficha: fichaAtleta,
        tarefas: d.crm.tarefas.filter(t => !t.concluida)
          .sort((a, b) => String(a.data || '9999').localeCompare(String(b.data || '9999'))).slice(0, 50),
        llm: { configurado: !!process.env.NPR_LLM_API_KEY,
          nota: 'Agentes por regras sobre dados reais, custo R$ 0. LLM só entra se você configurar NPR_LLM_API_KEY na Vercel (pode gerar custo) — nada é chamado sem isso.' } });
    }
    if (req.method !== 'POST') return res.status(405).json({ erro: 'metodo' });
    const corpo = await A.corpo(req);
    const doc = await docCrm();
    const acao = texto(corpo.acao, 40);
    if (acao === 'tarefa-criar') {
      const titulo = texto(corpo.titulo, 200);
      const atletaChave = texto(corpo.atletaChave, 120);
      const atletaNome = texto(corpo.atletaNome, 120);
      if (!titulo || !atletaChave) return res.status(400).json({ erro: 'Informe a tarefa e o atleta.' });
      const data = /^\d{4}-\d{2}-\d{2}$/.test(corpo.data || '') ? corpo.data : '';
      const tarefa = { id: 'crm-' + Date.now().toString(36) + '-' + crypto.randomBytes(4).toString('hex'),
        atletaChave, atletaNome, titulo, nota: texto(corpo.nota, 1000), data,
        concluida: false, criadoEm: new Date().toISOString(), concluidaEm: null };
      doc.tarefas.push(tarefa);
      if (doc.tarefas.length > 2000) doc.tarefas = doc.tarefas.slice(-2000);
      await salvarDocCrm(doc);
      return res.json({ ok: true, tarefa });
    }
    if (acao === 'tarefa-concluir' || acao === 'tarefa-remover') {
      const id = texto(corpo.id, 80);
      const idx = doc.tarefas.findIndex(t => t.id === id);
      if (idx < 0) return res.status(404).json({ erro: 'Tarefa não encontrada.' });
      if (acao === 'tarefa-remover') doc.tarefas.splice(idx, 1);
      else { doc.tarefas[idx].concluida = corpo.concluida !== false;
        doc.tarefas[idx].concluidaEm = doc.tarefas[idx].concluida ? new Date().toISOString() : null; }
      await salvarDocCrm(doc);
      return res.json({ ok: true });
    }

    if (acao === 'funil-mover' || acao === 'funil-editar') {
      const cardId = texto(corpo.cardId, 120);
      const etapa = texto(corpo.etapa, 30);
      if (!cardId || !ETAPAS_FUNIL.some(e => e.id === etapa))
        return res.status(400).json({ erro: 'Card ou etapa inválida.' });
      const d = await carregar();
      const existe = d.propostas.some(p => p.id === cardId) ||
        d.patrocinadores.some(p => 'pat:' + p.id === cardId);
      if (!existe) return res.status(404).json({ erro: 'Card não encontrado no funil.' });
      const atual = doc.funil[cardId] || {};
      doc.funil[cardId] = { ...atual, etapa,
        valorMensal: corpo.valorMensal != null && corpo.valorMensal !== ''
          ? Math.max(0, Math.min(100000, +corpo.valorMensal || 0)) : atual.valorMensal,
        proximoPasso: corpo.proximoPasso != null ? texto(corpo.proximoPasso, 300) : (atual.proximoPasso || ''),
        proximaData: /^\d{4}-\d{2}-\d{2}$/.test(corpo.proximaData || '') ? corpo.proximaData
          : (corpo.proximaData === '' ? '' : (atual.proximaData || '')),
        atualizadoEm: new Date().toISOString() };
      await salvarDocCrm(doc);
      return res.json({ ok: true, card: { id: cardId, ...doc.funil[cardId] } });
    }
    if (acao === 'automacao-decidir') {
      const id = texto(corpo.id, 160);
      const decisao = texto(corpo.decisao, 20);
      if (!/^[a-z]+-[A-Za-z0-9:_-]+$/.test(id) || !['aprovada', 'descartada'].includes(decisao))
        return res.status(400).json({ erro: 'Decisão inválida.' });
      const titulo = texto(corpo.titulo, 200);
      const textoPronto = texto(corpo.textoPronto, 2000);
      const telefone = texto(corpo.telefone, 30);
      doc.automacoes.decisoes[id] = { status: decisao, em: new Date().toISOString() };
      doc.automacoes.historico.push({ id, decisao, titulo,
        em: new Date().toISOString(), enviadoAutomaticamente: false });
      if (doc.automacoes.historico.length > 200)
        doc.automacoes.historico = doc.automacoes.historico.slice(-200);
      await salvarDocCrm(doc);
      return res.json({ ok: true, decisao,
        textoPronto: decisao === 'aprovada' ? textoPronto : '',
        wa: decisao === 'aprovada' ? waLink(telefone, textoPronto) : null,
        aviso: 'Nada foi enviado. Use o texto/link pronto para enviar você mesmo.' });
    }
    if (acao === 'metas-salvar') {
      const mes = /^\d{4}-\d{2}$/.test(corpo.mes || '') ? corpo.mes : hoje.slice(0, 7);
      const num = v => v == null || v === '' ? null : Math.max(0, Math.min(1000000, +v || 0));
      doc.metas = { mes,
        receitaPatrocinio: num(corpo.receitaPatrocinio),
        inscricoes: num(corpo.inscricoes),
        novosAtletas: num(corpo.novosAtletas),
        vendasLoja: num(corpo.vendasLoja),
        presencasTreinao: num(corpo.presencasTreinao),
        atualizadoEm: new Date().toISOString() };
      await salvarDocCrm(doc);
      return res.json({ ok: true, metas: doc.metas });
    }
    if (acao === 'campanha-criar') {
      const segmentoId = texto(corpo.segmentoId, 40);
      const objetivo = texto(corpo.objetivo, 300);
      const textoCampanha = texto(corpo.texto, 2000);
      const status = STATUS_CAMPANHA.includes(corpo.status) ? corpo.status : 'rascunho';
      if (!SEGMENTOS_IDS.includes(segmentoId) || !objetivo || !textoCampanha)
        return res.status(400).json({ erro: 'Informe segmento, objetivo e texto da campanha.' });
      const campanha = { id: 'camp-' + Date.now().toString(36) + '-' + crypto.randomBytes(4).toString('hex'),
        segmentoId, segmentoTitulo: texto(corpo.segmentoTitulo, 120) || segmentoId,
        objetivo, texto: textoCampanha, status,
        dataEnvio: status === 'enviada' ? hoje : '',
        respostas: 0, inscricoesGeradas: 0, resultadoNota: '',
        criadoEm: new Date().toISOString(), atualizadoEm: new Date().toISOString() };
      doc.campanhas.push(campanha);
      if (doc.campanhas.length > 500) doc.campanhas = doc.campanhas.slice(-500);
      await salvarDocCrm(doc);
      return res.json({ ok: true, campanha,
        aviso: 'Campanha registrada. Nada foi enviado pelo sistema.' });
    }
    if (acao === 'campanha-atualizar' || acao === 'campanha-remover') {
      const id = texto(corpo.id, 80);
      const idx = doc.campanhas.findIndex(c => c.id === id);
      if (idx < 0) return res.status(404).json({ erro: 'Campanha não encontrada.' });
      if (acao === 'campanha-remover') {
        doc.campanhas.splice(idx, 1);
        await salvarDocCrm(doc);
        return res.json({ ok: true });
      }
      const c = doc.campanhas[idx];
      if (STATUS_CAMPANHA.includes(corpo.status)) c.status = corpo.status;
      if (corpo.objetivo != null) c.objetivo = texto(corpo.objetivo, 300) || c.objetivo;
      if (corpo.texto != null) c.texto = texto(corpo.texto, 2000) || c.texto;
      c.dataEnvio = /^\d{4}-\d{2}-\d{2}$/.test(corpo.dataEnvio || '') ? corpo.dataEnvio
        : (c.status === 'enviada' && !c.dataEnvio ? hoje : (c.dataEnvio || ''));
      const num = (v, atual) => v == null || v === '' ? atual : Math.max(0, Math.min(100000, Math.round(+v || 0)));
      c.respostas = num(corpo.respostas, c.respostas || 0);
      c.inscricoesGeradas = num(corpo.inscricoesGeradas, c.inscricoesGeradas || 0);
      if (corpo.resultadoNota != null) c.resultadoNota = texto(corpo.resultadoNota, 1000);
      c.atualizadoEm = new Date().toISOString();
      await salvarDocCrm(doc);
      return res.json({ ok: true, campanha: c,
        aviso: c.status === 'enviada'
          ? 'Marcada como enviada por você. O sistema não enviou nada.' : 'Campanha atualizada.' });
    }
    if (acao === 'rotina-decidir') {
      const id = texto(corpo.id, 120);
      const decisao = texto(corpo.decisao, 20);
      if (!/^[a-z-]+:\d{4}-(W\d{2}|\d{2})$/.test(id) ||
        !['concluida', 'adiada', 'reaberta'].includes(decisao))
        return res.status(400).json({ erro: 'Rotina ou decisão inválida.' });
      const titulo = texto(corpo.titulo, 200);
      if (decisao === 'reaberta') delete doc.rotinas.itens[id];
      else doc.rotinas.itens[id] = { status: decisao, em: new Date().toISOString(),
        adiadoAte: decisao === 'adiada' ? somarDias(hoje, 3) : null };
      doc.rotinas.historico.push({ id, titulo, decisao, em: new Date().toISOString() });
      if (doc.rotinas.historico.length > 200)
        doc.rotinas.historico = doc.rotinas.historico.slice(-200);
      await salvarDocCrm(doc);
      return res.json({ ok: true, decisao,
        adiadoAte: decisao === 'adiada' ? somarDias(hoje, 3) : null });
    }
    if (acao === 'funil-atletas-config') {
      const minimo = Math.max(4, Math.min(50, Math.round(+corpo.embaixadorMinPontos || 10)));
      doc.funilAtletas = { embaixadorMinPontos: minimo, atualizadoEm: new Date().toISOString() };
      await salvarDocCrm(doc);
      return res.json({ ok: true, embaixadorMinPontos: minimo });
    }
    if (acao === 'evento-custo-salvar' || acao === 'evento-custo-remover') {
      const eventoId = texto(corpo.eventoId, 120);
      if (!eventoId) return res.status(400).json({ erro: 'Informe o evento.' });
      const d = await carregar();
      if (!(d.db.eventos || []).some(e => e.id === eventoId))
        return res.status(404).json({ erro: 'Evento não encontrado.' });
      if (acao === 'evento-custo-remover') {
        delete doc.custosEventos[eventoId];
        await salvarDocCrm(doc);
        return res.json({ ok: true, removido: true });
      }
      const valor = corpo.valor == null || corpo.valor === '' ? null
        : Math.max(0, Math.min(1000000, Math.round((+String(corpo.valor).replace(',', '.') || 0) * 100) / 100));
      if (valor == null) return res.status(400).json({ erro: 'Informe o custo total do evento.' });
      doc.custosEventos[eventoId] = { valor, nota: texto(corpo.nota, 500),
        atualizadoEm: new Date().toISOString() };
      await salvarDocCrm(doc);
      return res.json({ ok: true, custo: doc.custosEventos[eventoId],
        aviso: 'Custo salvo só no CRM. O evento público não foi alterado.' });
    }
    return res.status(400).json({ erro: 'Ação inválida.' });
  } catch (e) { return res.status(500).json({ erro: String(e && e.message || e) }); }
};

module.exports = { crm_adm, _teste: { montarPessoas, analisar, ficha, chavePessoa, docCrm, fase2, montarFunil, montarSegmentos, montarAutomacoes, montarMetas, waLink, ETAPAS_FUNIL, fase3, montarCampanhas, montarFunilAtletas, montarPrevisao, montarRotinas, montarRelatorioSemanal, receitaConfirmadaEntre, semanaIso, somarDias, fase4, scorePessoa, montarSaudeAtletas, montarBriefingHoje, montarRoiPatrocinadores, montarRentabilidadeEventos, montarOportunidades, ultimaAtividadeCompleta } };
