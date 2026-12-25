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
  return { tarefas: d && Array.isArray(d.tarefas) ? d.tarefas : [],
    funil: d && d.funil && typeof d.funil === 'object' ? d.funil : {},
    automacoes: d && d.automacoes && typeof d.automacoes === 'object'
      ? { decisoes: d.automacoes.decisoes || {}, historico: Array.isArray(d.automacoes.historico) ? d.automacoes.historico : [] }
      : { decisoes: {}, historico: [] },
    metas: d && d.metas && typeof d.metas === 'object' ? d.metas : {} };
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
        agentes: analise.agentes, fase2: fase2(d, analise, hoje), atletas: lista.slice(0, 200), totalAtletas: lista.length,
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
    return res.status(400).json({ erro: 'Ação inválida.' });
  } catch (e) { return res.status(500).json({ erro: String(e && e.message || e) }); }
};

module.exports = { crm_adm, _teste: { montarPessoas, analisar, ficha, chavePessoa, docCrm, fase2, montarFunil, montarSegmentos, montarAutomacoes, montarMetas, waLink, ETAPAS_FUNIL } };
