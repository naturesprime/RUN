// Propostas de patrocínio enviadas pelo formulário público "Quero patrocinar".
// POST é público (site/GitHub Pages -> Vercel, com CORS); leitura e gestão
// são só do ADM logado. Cada proposta é um arquivo KV individual
// (api/_kv.js): nunca entra no JSON compartilhado, então um salvamento do
// painel não apaga proposta recém-chegada, e contato de terceiro nunca
// aparece em resposta pública.
const crypto = require('crypto');
const kv = require('./_kv');
const { autenticado } = require('./_auth');

const STATUS = ['nova', 'lida', 'contatada'];
// Proposta padrão da equipe (definida pelo dono): R$ 400/mês, mar-dez/2027,
// logo na camisa oficial. Na aceitação cobra-se só a 1ª mensalidade.
const VALOR_MENSALIDADE = 400;
const CLAUSULA_ATRASO = 'Multa de 2% sobre a mensalidade em atraso + juros de 1% ao mês, pro rata die.';
const TERMOS_VERSAO = '2026-12-21';
const ID_OK = /^[a-z0-9-]{8,64}$/;

const seg = require('./_seguranca');
function cors(req, res) { seg.corsPublico(req, res, 'GET,POST,PATCH,DELETE,OPTIONS'); }
function lerCorpo(req) {
  return new Promise(resolve => {
    if (req.body && typeof req.body === 'object') return resolve(req.body);
    let b = '';
    req.on('data', c => { b += c; if (b.length > 20000) req.destroy(); });
    req.on('end', () => { try { resolve(JSON.parse(b || '{}')); } catch (e) { resolve(null); } });
    req.on('error', () => resolve(null));
  });
}
const texto = (v, max) => String(v == null ? '' : v).trim().slice(0, max);
const pat = require('./_patrocinador');

module.exports = async (req, res) => {
  seg.headers(res); cors(req, res);
  try {
    if (req.method === 'OPTIONS') return res.status(204).end();
    const acao = new URL(req.url, 'https://x').searchParams.get('acao') || '';
    if (acao) return await rotasPatrocinador(req, res, acao);

    if (req.method === 'POST') {
      const b = await lerCorpo(req);
      if (!b) return res.status(400).json({ erro: 'Dados inválidos. Confira o formulário e tente de novo.' });
      if (texto(b.site, 50)) return res.json({ ok: true }); // honeypot anti-spam
      const nome = texto(b.nome, 120);
      const empresa = texto(b.empresa, 160);
      const whatsapp = texto(b.whatsapp, 30);
      const digitos = whatsapp.replace(/\D/g, '');
      const email = texto(b.email, 160);
      const mensagem = texto(b.mensagem, 2000);
      if (nome.length < 2) return res.status(400).json({ erro: 'Informe seu nome.' });
      if (empresa.length < 2) return res.status(400).json({ erro: 'Informe o nome da empresa.' });
      if (digitos.length < 10 || digitos.length > 15)
        return res.status(400).json({ erro: 'Informe um WhatsApp válido com DDD.' });
      if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
        return res.status(400).json({ erro: 'E-mail inválido. Confira ou deixe em branco.' });
      if (mensagem.length < 5) return res.status(400).json({ erro: 'Conte um pouco da sua proposta.' });
      if (b.consentimento !== true)
        return res.status(400).json({ erro: 'É preciso autorizar o contato para enviar.' });

      // Limite simples por IP: 5 propostas por hora.
      const ip = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
      const chaveRate = 'proposta-rate/' + crypto.createHash('sha256').update(ip).digest('hex').slice(0, 32);
      const agora = Date.now();
      const rate = await kv.getJson(chaveRate);
      const janela = rate && rate.inicio > agora - 60 * 60 * 1000 ? rate : { inicio: agora, total: 0 };
      if (janela.total >= 5)
        return res.status(429).json({ erro: 'Muitas propostas enviadas. Aguarde um pouco e tente de novo.' });
      janela.total += 1;
      await kv.putJson(chaveRate, janela);

      const aceitar = b.aceitarProposta === true;
      if (aceitar && !email)
        return res.status(400).json({ erro: 'Para aceitar e pagar, informe também seu e-mail (o Mercado Pago pede).' });
      // Idempotência do aceite: clique duplo não gera duas cobranças.
      const idem = texto(b.idempotencyKey, 80);
      if (aceitar && idem) {
        const anterior = await kv.getJson('proposta-idem/' + crypto.createHash('sha256').update(idem).digest('hex').slice(0, 32));
        if (anterior && anterior.id) {
          const existente = await kv.getJson('proposta/' + anterior.id);
          if (existente && existente.checkoutUrl)
            return res.json({ ok: true, id: existente.id, checkoutUrl: existente.checkoutUrl, valor: VALOR_MENSALIDADE, jaExistia: true });
        }
      }
      const id = Date.now().toString(36) + '-' + crypto.randomBytes(8).toString('hex');
      const proposta = {
        id, nome, empresa, whatsapp, email, mensagem,
        status: aceitar ? 'aceita-aguardando-pagamento' : 'nova',
        criadoEm: new Date().toISOString(),
        consentimentoEm: new Date().toISOString(),
        termosVersao: TERMOS_VERSAO,
        clausulaAtraso: CLAUSULA_ATRASO,
      };
      if (!aceitar) {
        await kv.putJson('proposta/' + id, proposta);
        return res.status(201).json({ ok: true, id });
      }
      // Aceite da proposta padrão: cobrança única da 1ª mensalidade (R$ 400)
      // via Checkout Pro. Sem recorrência automática; demais mensalidades
      // são combinadas com a equipe. Confirmação só pelo webhook + API.
      const mp = require('./_mp');
      if (!mp.configurado()) {
        proposta.status = 'nova';
        await kv.putJson('proposta/' + id, proposta);
        return res.status(501).json({ ok: false, id, erro: 'Sua proposta foi registrada, mas o pagamento online ainda não está configurado. A equipe entra em contato pelo WhatsApp.' });
      }
      proposta.aceiteEm = new Date().toISOString();
      proposta.valorPrimeiraMensalidade = VALOR_MENSALIDADE;
      proposta.periodo = 'março a dezembro de 2027';
      await kv.putJson('proposta/' + id, proposta);
      if (idem) await kv.putJson('proposta-idem/' + crypto.createHash('sha256').update(idem).digest('hex').slice(0, 32), { id });
      const { ler, salvar } = require('./_store');
      const db = await ler(); db.pagamentos = db.pagamentos || [];
      const transacaoId = 'patrocinio-' + id;
      const reg = { id: transacaoId, tipo: 'patrocinio', propostaId: id, atleta: empresa,
        valor: VALOR_MENSALIDADE, metodo: 'Mercado Pago', status: 'Pendente', statusMp: 'pending',
        criadoEm: proposta.criadoEm, descricao: 'Patrocínio Nature\'s Prime Run — 1ª mensalidade' };
      db.pagamentos.push(reg);
      await salvar(db); // transação existe ANTES da cobrança (webhook encontra)
      const origem = 'https://' + (req.headers.host || 'natures-prime-run.vercel.app');
      try {
        const pref = await mp.criarPreferencia({
          valor: VALOR_MENSALIDADE,
          descricao: "Patrocínio Nature's Prime Run — 1ª mensalidade (proposta mar-dez/2027)",
          email, transacaoId,
          notificationUrl: origem + '/api/mercadopago/webhook',
          backUrl: origem + '/?patrocinio=' + id + '#patrocinadores',
        });
        proposta.checkoutUrl = pref.init_point || pref.sandbox_init_point || null;
        proposta.mpPreferenceId = String(pref.id);
        proposta.transacaoId = transacaoId;
        if (!proposta.checkoutUrl) throw new Error('Mercado Pago não devolveu link de pagamento');
        reg.mpPreferenceId = proposta.mpPreferenceId; reg.checkoutUrl = proposta.checkoutUrl;
        await kv.putJson('proposta/' + id, proposta);
        const db2 = await ler(); db2.pagamentos = db2.pagamentos || [];
        const reg2 = db2.pagamentos.find(x => x.id === transacaoId);
        if (reg2) { reg2.mpPreferenceId = reg.mpPreferenceId; reg2.checkoutUrl = reg.checkoutUrl; await salvar(db2); }
        return res.status(201).json({ ok: true, id, checkoutUrl: proposta.checkoutUrl, valor: VALOR_MENSALIDADE });
      } catch (e) {
        console.error('Mercado Pago recusou cobrança de patrocínio:', e.message);
        proposta.status = 'nova'; proposta.erroPagamento = String(e.message || e);
        await kv.putJson('proposta/' + id, proposta);
        return res.status(502).json({ ok: false, id, erro: 'Sua proposta foi registrada, mas não foi possível gerar a cobrança agora. A equipe entra em contato pelo WhatsApp.' });
      }
    }

    // Daqui pra baixo: só ADM logado.
    if (!(await autenticado(req))) return res.status(401).json({ erro: 'login necessario' });

    if (req.method === 'GET') {
      const itens = (await kv.listar('proposta/')).map(r => r.valor)
        .filter(p => p && p.id)
        .sort((a, b) => String(b.criadoEm).localeCompare(String(a.criadoEm)));
      return res.json({ propostas: itens });
    }
    if (req.method === 'PATCH') {
      const b = await lerCorpo(req);
      if (!b || !ID_OK.test(String(b.id || '')) || !STATUS.includes(b.status))
        return res.status(400).json({ erro: 'Dados inválidos.' });
      const atual = await kv.getJson('proposta/' + b.id);
      if (!atual) return res.status(404).json({ erro: 'Proposta não encontrada.' });
      atual.status = b.status;
      atual.atualizadoEm = new Date().toISOString();
      await kv.putJson('proposta/' + b.id, atual);
      return res.json({ ok: true, proposta: atual });
    }
    if (req.method === 'DELETE') {
      const b = await lerCorpo(req);
      const id = String((b && b.id) || '');
      if (!ID_OK.test(id)) return res.status(400).json({ erro: 'Dados inválidos.' });
      await kv.delChave('proposta/' + id);
      return res.json({ ok: true });
    }
    return res.status(405).json({ erro: 'metodo' });
  } catch (e) {
    return res.status(500).json({ erro: 'Não foi possível concluir agora. Tente novamente em instantes.' });
  }
};

// ---- Área do Patrocinador (?acao=...), sem função serverless nova ----
// Login/sessão próprios (api/_patrocinador.js). ADM gerencia acessos,
// contrato, benefícios e mensalidades; patrocinador vê só o dele.
async function rotasPatrocinador(req, res, acao) {
  const { ler } = require('./_store');
  if (acao === 'clique' && req.method === 'POST') {
    const b = await lerCorpo(req);
    const id = texto(b && b.id, 64);
    if (!pat.ID_OK.test(id)) return res.status(400).json({ erro: 'Dados inválidos.' });
    const ip = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
    const chaveRate = 'patrocinador-clique-rate/' + crypto.createHash('sha256').update(ip + '|' + id).digest('hex').slice(0, 32);
    const agora = Date.now();
    const rate = await kv.getJson(chaveRate);
    const janela = rate && rate.inicio > agora - 3600000 ? rate : { inicio: agora, total: 0 };
    if (janela.total >= 20) return res.json({ ok: true }); // excesso: ignora sem erro
    janela.total += 1; await kv.putJson(chaveRate, janela);
    const cliques = await pat.registrarClique(id);
    if (!cliques) return res.status(404).json({ erro: 'Patrocinador não encontrado.' });
    return res.json({ ok: true });
  }
  if (acao === 'login' && req.method === 'POST') {
    const b = await lerCorpo(req);
    const email = pat.emailNorm(b && b.email);
    const senha = String((b && b.senha) || '');
    if (!email || !senha) return res.status(400).json({ erro: 'Informe e-mail e senha.' });
    const tent = await kv.getJson(pat.chaveTentativas(email));
    if (tent && tent.bloqueadoAte > Date.now())
      return res.status(429).json({ erro: 'Muitas tentativas. Aguarde 15 minutos e tente de novo.' });
    const p = await pat.porEmail(email);
    const ok = p && p.ativo !== false && p.senhaHash && pat.conferirSenha(senha, p.senhaHash);
    if (!ok) {
      const t = tent && tent.ultima > Date.now() - pat.BLOQUEIO_MS ? tent : { total: 0 };
      t.total = (t.total || 0) + 1; t.ultima = Date.now();
      if (t.total >= pat.MAX_TENTATIVAS) { t.bloqueadoAte = Date.now() + pat.BLOQUEIO_MS; t.total = 0; }
      await kv.putJson(pat.chaveTentativas(email), t);
      return res.status(401).json({ erro: 'E-mail ou senha incorretos.' });
    }
    await kv.delChave(pat.chaveTentativas(email));
    p.ultimoLoginEm = new Date().toISOString();
    await pat.salvar(p);
    const token = await pat.criarSessao(p.id);
    res.setHeader('Set-Cookie', pat.cookieSessao(token));
    return res.json({ ok: true, trocarSenha: !!p.trocarSenha });
  }
  if (acao === 'logout' && req.method === 'POST') {
    await pat.revogarSessao(req);
    res.setHeader('Set-Cookie', pat.cookieLimpo());
    return res.json({ ok: true });
  }
  if (acao === 'eu' && req.method === 'GET') {
    const p = await pat.daSessao(req);
    if (!p) return res.status(401).json({ erro: 'Sessão inválida ou expirada. Faça login novamente.' });
    const db = await ler();
    return res.json({ patrocinador: pat.visao(p, db, await pat.cliquesDe(p.id)),
      equipe: await pat.numerosEquipe(db) });
  }
  if (acao === 'trocar-senha' && req.method === 'POST') {
    const p = await pat.daSessao(req);
    if (!p) return res.status(401).json({ erro: 'Sessão inválida ou expirada. Faça login novamente.' });
    const b = await lerCorpo(req);
    if (!pat.conferirSenha(String((b && b.senhaAtual) || ''), p.senhaHash))
      return res.status(401).json({ erro: 'Senha atual incorreta.' });
    const nova = String((b && b.senhaNova) || '');
    if (nova.length < 8) return res.status(400).json({ erro: 'A nova senha precisa de pelo menos 8 caracteres.' });
    p.senhaHash = pat.hashSenha(nova); p.trocarSenha = false;
    await pat.salvar(p);
    await pat.revogarSessoes(p.id, pat.tokenDoCookie(req));
    return res.json({ ok: true });
  }

  // Daqui pra baixo: só ADM logado. Patrocinador/atleta não entram.
  if (!acao.startsWith('adm-')) return res.status(404).json({ erro: 'Ação não encontrada.' });
  if (!(await autenticado(req))) return res.status(403).json({ erro: 'Acesso restrito ao ADM.' });
  const db = await ler();

  if (acao === 'adm-lista' && req.method === 'GET') {
    const todos = await pat.listarTodos();
    const lista = [];
    for (const p of todos) lista.push(pat.visao(p, db, await pat.cliquesDe(p.id)));
    return res.json({ patrocinadores: lista, equipe: await pat.numerosEquipe(db) });
  }
  if (acao === 'adm-criar' && req.method === 'POST') {
    const b = await lerCorpo(req);
    if (!b) return res.status(400).json({ erro: 'Dados inválidos.' });
    const nome = texto(b.nome, 120), empresa = texto(b.empresa, 160) || nome;
    const email = pat.emailNorm(b.email);
    if (nome.length < 2) return res.status(400).json({ erro: 'Informe o nome do contato.' });
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ erro: 'Informe um e-mail válido para o acesso.' });
    if (await pat.porEmail(email)) return res.status(409).json({ erro: 'Já existe acesso com esse e-mail.' });
    const senhaDigitada = String(b.senha || '');
    if (senhaDigitada && senhaDigitada.length < 8)
      return res.status(400).json({ erro: 'Senha inicial com pelo menos 8 caracteres, ou deixe em branco para gerar.' });
    const temporaria = senhaDigitada ? null : pat.senhaTemporaria();
    const contrato = pat.contratoPadrao();
    if (+b.valorMensal > 0) contrato.valorMensal = Math.round(+b.valorMensal * 100) / 100;
    if (/^\d{4}-\d{2}-\d{2}$/.test(String(b.periodoInicio || ''))) contrato.periodoInicio = b.periodoInicio;
    if (/^\d{4}-\d{2}-\d{2}$/.test(String(b.periodoFim || ''))) contrato.periodoFim = b.periodoFim;
    if (+b.diaVencimento >= 1 && +b.diaVencimento <= 31) contrato.diaVencimento = +b.diaVencimento;
    const p = {
      id: pat.novoId('pat-'), nome, empresa, email,
      instagram: texto(b.instagram, 60), link: texto(b.link, 300),
      descricao: texto(b.descricao, 300),
      siteId: pat.ID_OK.test(String(b.siteId || '')) ? String(b.siteId) : '',
      propostaId: pat.ID_OK.test(String(b.propostaId || '')) ? String(b.propostaId) : '',
      ativo: true, senhaHash: pat.hashSenha(senhaDigitada || temporaria),
      trocarSenha: !senhaDigitada, contrato, pagamentos: [],
      criadoEm: new Date().toISOString(), ultimoLoginEm: null
    };
    await pat.salvar(p);
    // Senha temporária aparece só nesta resposta, uma vez, no painel ADM.
    return res.status(201).json({ ok: true, patrocinador: pat.visao(p, db, null), senhaTemporaria: temporaria });
  }
  if (acao === 'adm-atualizar' && req.method === 'PATCH') {
    const b = await lerCorpo(req);
    if (!b || !pat.ID_OK.test(String(b.id || ''))) return res.status(400).json({ erro: 'Dados inválidos.' });
    const p = await pat.porId(b.id);
    if (!p) return res.status(404).json({ erro: 'Patrocinador não encontrado.' });
    p.contrato = p.contrato || pat.contratoPadrao();
    p.contrato.beneficios = p.contrato.beneficios || [];
    p.pagamentos = p.pagamentos || [];
    let senhaTemporaria = null;
    const op = String(b.operacao || '');
    if (op === 'dados') {
      if (texto(b.nome, 120).length >= 2) p.nome = texto(b.nome, 120);
      if (texto(b.empresa, 160)) p.empresa = texto(b.empresa, 160);
      p.instagram = texto(b.instagram, 60); p.link = texto(b.link, 300);
      p.descricao = texto(b.descricao, 300);
      if (pat.ID_OK.test(String(b.siteId || '')) || b.siteId === '') p.siteId = String(b.siteId || '');
      if (pat.ID_OK.test(String(b.propostaId || '')) || b.propostaId === '') p.propostaId = String(b.propostaId || '');
      if (typeof b.ativo === 'boolean') { p.ativo = b.ativo; if (!b.ativo) await pat.revogarSessoes(p.id); }
    } else if (op === 'contrato') {
      if (+b.valorMensal > 0) p.contrato.valorMensal = Math.round(+b.valorMensal * 100) / 100;
      if (/^\d{4}-\d{2}-\d{2}$/.test(String(b.periodoInicio || '')) || b.periodoInicio === '') p.contrato.periodoInicio = String(b.periodoInicio || '');
      if (/^\d{4}-\d{2}-\d{2}$/.test(String(b.periodoFim || '')) || b.periodoFim === '') p.contrato.periodoFim = String(b.periodoFim || '');
      if (+b.diaVencimento >= 1 && +b.diaVencimento <= 31) p.contrato.diaVencimento = +b.diaVencimento;
    } else if (op === 'beneficio-adicionar') {
      const titulo = texto(b.titulo, 200);
      if (titulo.length < 3) return res.status(400).json({ erro: 'Descreva o benefício.' });
      p.contrato.beneficios.push({ id: pat.novoId('ben-'), titulo, status: 'pendente', entregueEm: null, nota: texto(b.nota, 300) });
    } else if (op === 'beneficio-marcar') {
      const ben = p.contrato.beneficios.find(x => x.id === b.beneficioId);
      if (!ben) return res.status(404).json({ erro: 'Benefício não encontrado.' });
      ben.status = b.entregue ? 'entregue' : 'pendente';
      ben.entregueEm = b.entregue ? new Date().toISOString() : null;
      if (b.nota !== undefined) ben.nota = texto(b.nota, 300);
    } else if (op === 'beneficio-remover') {
      p.contrato.beneficios = p.contrato.beneficios.filter(x => x.id !== b.beneficioId);
    } else if (op === 'pagamento-registrar') {
      const referencia = /^\d{4}-\d{2}$/.test(String(b.referencia || '')) ? b.referencia : new Date().toISOString().slice(0, 7);
      const valor = +b.valor > 0 ? Math.round(+b.valor * 100) / 100 : p.contrato.valorMensal;
      p.pagamentos.push({ id: pat.novoId('pg-'), referencia, valor,
        status: b.pago === false ? 'pendente' : 'pago',
        pagoEm: b.pago === false ? null : new Date().toISOString(),
        criadoEm: new Date().toISOString(),
        descricao: texto(b.descricao, 200) || ('Mensalidade ' + referencia),
        origem: texto(b.origem, 60) || 'Registro da equipe' });
    } else if (op === 'pagamento-marcar') {
      const pg = p.pagamentos.find(x => x.id === b.pagamentoId);
      if (!pg) return res.status(404).json({ erro: 'Pagamento não encontrado.' });
      pg.status = b.pago ? 'pago' : 'pendente';
      pg.pagoEm = b.pago ? new Date().toISOString() : null;
    } else if (op === 'pagamento-remover') {
      p.pagamentos = p.pagamentos.filter(x => x.id !== b.pagamentoId);
    } else if (op === 'resetar-senha') {
      senhaTemporaria = pat.senhaTemporaria();
      p.senhaHash = pat.hashSenha(senhaTemporaria); p.trocarSenha = true;
      await pat.revogarSessoes(p.id);
    } else {
      return res.status(400).json({ erro: 'Operação inválida.' });
    }
    await pat.salvar(p);
    return res.json({ ok: true, patrocinador: pat.visao(p, db, await pat.cliquesDe(p.id)), senhaTemporaria });
  }
  if (acao === 'adm-remover' && req.method === 'DELETE') {
    const b = await lerCorpo(req);
    const p = b && await pat.porId(String(b.id || ''));
    if (!p) return res.status(404).json({ erro: 'Patrocinador não encontrado.' });
    await pat.remover(p);
    return res.json({ ok: true });
  }
  return res.status(405).json({ erro: 'metodo' });
}
