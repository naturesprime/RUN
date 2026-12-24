// Loja da Equipe: produtos e pedidos em documento único no KV privado
// (loja/equipe), mesmo padrão de treinões/percursos/mural. Começa vazia:
// nenhum produto/preço inventado — o ADM cadastra camisa e preços reais.
// Preço SEMPRE do servidor. Estoque baixa só após pagamento confirmado
// (webhook HMAC + consulta à API, via api/_mp.js); pedido aguardando
// reserva a quantidade até expirar, para não vender além do estoque.
const crypto = require('crypto');
const kv = require('./_kv');
const texto = (v, max) => String(v == null ? '' : v).trim().slice(0, max);
const arred2 = v => Math.round(v * 100) / 100;
const STATUS_PEDIDO = ['aguardando', 'pago', 'entregue', 'cancelado'];

async function docLoja() {
  const d = await kv.getJson('loja/equipe');
  return { produtos: d && Array.isArray(d.produtos) ? d.produtos : [],
    pedidos: d && Array.isArray(d.pedidos) ? d.pedidos : [] };
}
async function salvarDocLoja(doc) { await kv.putJson('loja/equipe', doc); }

function validarFoto(v) {
  const foto = texto(v, 500);
  if (!foto) return { foto: '' };
  let u;
  try { u = new URL(foto); } catch (e) { return { erro: 'Link da foto inválido. Cole o link completo, começando com https://' }; }
  if (u.protocol !== 'https:' && u.protocol !== 'http:')
    return { erro: 'Link da foto precisa começar com http:// ou https://' };
  if (u.username || u.password) return { erro: 'Link da foto inválido (não pode conter usuário/senha).' };
  return { foto: u.href };
}
// Variações: lista de {nome, estoque} — estoque null = sem controle.
// Aceita também formato simples do formulário: "P,M,G" + estoque único.
function validarVariacoes(d) {
  let lista = [];
  if (Array.isArray(d.variacoes)) lista = d.variacoes;
  else if (typeof d.variacoes === 'string' && d.variacoes.trim())
    lista = d.variacoes.split(',').map(n => ({ nome: n, estoque: d.estoque }));
  if (!lista.length) lista = [{ nome: 'Único', estoque: d.estoque }];
  if (lista.length > 30) return { erro: 'Máximo de 30 tamanhos/variações por produto.' };
  const vistos = new Set(); const saida = [];
  for (const v of lista) {
    const nome = texto(v && v.nome, 40);
    if (!nome) return { erro: 'Informe o nome de cada tamanho/variação.' };
    if (vistos.has(nome.toLowerCase())) return { erro: 'Tamanho/variação repetido: ' + nome };
    vistos.add(nome.toLowerCase());
    let estoque = null;
    if (v.estoque !== '' && v.estoque != null) {
      estoque = Math.round(+v.estoque);
      if (!(estoque >= 0 && estoque <= 100000)) return { erro: 'Estoque precisa ser um número de 0 em diante (ou vazio = sem controle).' };
    }
    saida.push({ nome, estoque });
  }
  return { variacoes: saida };
}
function validarProduto(d) {
  const nome = texto(d.nome, 120);
  if (nome.length < 2) return { erro: 'Informe o nome do produto.' };
  const preco = arred2(+String(d.preco == null ? '' : d.preco).replace(',', '.'));
  if (!(preco > 0 && preco <= 100000)) return { erro: 'Informe um preço válido maior que zero.' };
  const f = validarFoto(d.foto); if (f.erro) return f;
  const v = validarVariacoes(d); if (v.erro) return v;
  return { dados: { nome, descricao: texto(d.descricao, 1000), preco,
    foto: f.foto, variacoes: v.variacoes, ativo: d.ativo !== false } };
}
const expirado = (p, agora) => p.status === 'aguardando' && p.expiraEm && new Date(p.expiraEm) <= (agora || new Date());
// Quantidade reservada por pedidos aguardando pagamento (não expirados).
function reservado(doc, produtoId, variacao, agora) {
  let total = 0;
  for (const p of doc.pedidos) {
    if (p.status !== 'aguardando' || expirado(p, agora)) continue;
    for (const i of (p.itens || []))
      if (i.produtoId === produtoId && i.variacao === variacao) total += (+i.qtd || 0);
  }
  return total;
}
function disponivel(doc, produto, variacaoNome, agora) {
  const v = (produto.variacoes || []).find(x => x.nome === variacaoNome);
  if (!v) return null;
  if (v.estoque == null) return null; // sem controle de estoque
  return Math.max(0, v.estoque - reservado(doc, produto.id, variacaoNome, agora));
}
function produtoPublico(doc, p, agora) {
  return { id: p.id, nome: p.nome, descricao: p.descricao || '', preco: p.preco,
    foto: p.foto || '', ativo: p.ativo !== false,
    variacoes: (p.variacoes || []).map(v => ({ nome: v.nome,
      disponivel: disponivel(doc, p, v.nome, agora) })) };
}
// Monta os itens do pedido a partir do carrinho, com preço do servidor.
function montarItens(doc, carrinho, agora) {
  if (!Array.isArray(carrinho) || !carrinho.length) return { erro: 'Carrinho vazio.' };
  if (carrinho.length > 20) return { erro: 'Carrinho com itens demais.' };
  const itens = []; const somas = {};
  for (const c of carrinho) {
    const produto = doc.produtos.find(p => p.id === String(c && c.produtoId || ''));
    if (!produto || produto.ativo === false) return { erro: 'Um produto do carrinho não está mais disponível.' };
    const variacao = texto(c.variacao, 40);
    if (!(produto.variacoes || []).some(v => v.nome === variacao))
      return { erro: 'Escolha o tamanho/variação de ' + produto.nome + '.' };
    const qtd = Math.round(+c.qtd);
    if (!(qtd >= 1 && qtd <= 20)) return { erro: 'Quantidade inválida para ' + produto.nome + '.' };
    const chave = produto.id + '|' + variacao;
    somas[chave] = (somas[chave] || 0) + qtd;
    const disp = disponivel(doc, produto, variacao, agora);
    if (disp != null && somas[chave] > disp)
      return { erro: disp === 0 ? produto.nome + ' (' + variacao + ') está esgotado.'
        : 'Só restam ' + disp + ' un. de ' + produto.nome + ' (' + variacao + ').' };
    const existente = itens.find(i => i.produtoId === produto.id && i.variacao === variacao);
    if (existente) existente.qtd += qtd;
    else itens.push({ produtoId: produto.id, nome: produto.nome, variacao,
      preco: produto.preco, qtd });
  }
  const total = arred2(itens.reduce((t, i) => t + i.preco * i.qtd, 0));
  if (!(total > 0)) return { erro: 'Total inválido.' };
  return { itens, total };
}
function pedidoPublico(p) { // para o próprio comprador (sem contato de terceiros)
  return { id: p.id, itens: p.itens, total: p.total, status: p.status,
    metodo: p.metodo || '', criadoEm: p.criadoEm, expiraEm: p.expiraEm || null,
    pagoEm: p.pagoEm || null, entregueEm: p.entregueEm || null,
    checkoutUrl: p.status === 'aguardando' ? (p.checkoutUrl || null) : null,
    qrCodeBase64: p.status === 'aguardando' ? (p.qrCodeBase64 || null) : null,
    pixCopiaCola: p.status === 'aguardando' ? (p.pixCopiaCola || null) : null };
}
// Aplica o resultado de um pagamento consultado na API do MP ao pedido.
// Chamado só de api/_mp.js (webhook HMAC + API, ou polling que consulta a
// API). Estoque baixa uma única vez, só no "pago".
async function sincronizarPedidoLoja(pedidoId, statusPagamento, info) {
  const doc = await docLoja();
  const pedido = doc.pedidos.find(p => p.id === pedidoId);
  if (!pedido) return { encontrado: false };
  const antes = pedido.status;
  if (statusPagamento === 'Confirmado') {
    if (pedido.status === 'aguardando') {
      pedido.status = 'pago';
      pedido.pagoEm = (info && info.confirmadoEm) || new Date().toISOString();
      if (!pedido.estoqueBaixado) {
        for (const i of (pedido.itens || [])) {
          const produto = doc.produtos.find(p => p.id === i.produtoId);
          const v = produto && (produto.variacoes || []).find(x => x.nome === i.variacao);
          if (v && v.estoque != null) v.estoque = Math.max(0, v.estoque - (+i.qtd || 0));
        }
        pedido.estoqueBaixado = true;
      }
    }
    // pago/entregue/cancelado pelo ADM não voltam atrás por notificação.
  } else if (statusPagamento === 'Rejeitado' || statusPagamento === 'Reembolsado') {
    if (pedido.status === 'aguardando') {
      pedido.status = 'cancelado';
      pedido.canceladoEm = new Date().toISOString();
      pedido.motivoCancelamento = statusPagamento === 'Reembolsado' ? 'Pagamento reembolsado' : 'Pagamento recusado/cancelado';
    }
  }
  pedido.atualizadoEm = new Date().toISOString();
  if (info && info.mpPaymentId) pedido.mpPaymentId = String(info.mpPaymentId);
  if (info && info.metodo) pedido.metodo = info.metodo;
  await salvarDocLoja(doc);
  return { encontrado: true, pedidoId: pedido.id, status: pedido.status, mudou: antes !== pedido.status };
}
module.exports = { docLoja, salvarDocLoja, validarProduto, produtoPublico,
  montarItens, pedidoPublico, sincronizarPedidoLoja, disponivel, reservado,
  expirado, STATUS_PEDIDO, texto, arred2, novoId: () => crypto.randomUUID() };
