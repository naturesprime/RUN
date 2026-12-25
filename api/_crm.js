// CRM Fase 1 — Fundação + Central de Agentes (ADM).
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
  return { tarefas: d && Array.isArray(d.tarefas) ? d.tarefas : [] };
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
  const treinosPorAtleta = {};
  for (const r of treinosR) treinosPorAtleta[r.chave.slice('treinos/'.length)] = r.valor || {};
  return { db, contas, treinosPorAtleta, desafio: desafio || null,
    treinoes: (treinoesDoc && treinoesDoc.treinoes) || [],
    loja, propostas: propostasR.map(r => r.valor).filter(Boolean),
    patrocinadores, resultados: (resultadosDoc && resultadosDoc.resultados) || [], crm };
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
  return { chave: pessoa.chave, nome: pessoa.nome, apelido: pessoa.apelido, temConta: pessoa.temConta,
    numero: pessoa.numero, email: pessoa.email, telefone: pessoa.telefone,
    cidade: pessoa.cidade, estado: pessoa.estado, camiseta: pessoa.camiseta,
    nascimento: pessoa.nascimento,
    cpfMascarado: cpf.length === 11 ? '***.***.***-' + cpf.slice(9) : '',
    resumo: pessoaResumo(pessoa, hoje),
    inscricoes, resultados, treinos, desafio, pedidos, tarefas };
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
      return res.json({ ok: true, hoje, kpis: analise.kpis, fila: analise.fila,
        agentes: analise.agentes, atletas: lista.slice(0, 200), totalAtletas: lista.length,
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
    return res.status(400).json({ erro: 'Ação inválida.' });
  } catch (e) { return res.status(500).json({ erro: String(e && e.message || e) }); }
};

module.exports = { crm_adm, _teste: { montarPessoas, analisar, ficha, chavePessoa, docCrm } };
