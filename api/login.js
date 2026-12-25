// Login/logout/troca de senha ADM (Fase 0). Bloqueio 5 falhas -> 15 min.
const crypto=require('crypto');
const auth=require('./_auth');
const kv=require('./_kv');
const seg=require('./_seguranca');
const email=require('./_email');
function corpo(req){return new Promise(resolve=>{let b='';
  req.on('data',c=>{b+=c;if(b.length>20000)req.destroy();});
  req.on('end',()=>{try{resolve(JSON.parse(b||'{}'))}catch(e){resolve({})}});
  req.on('error',()=>resolve({}));});}

// --- Recuperação de senha ADM (botão "Esqueci minha senha") ---
// Visitante NUNCA redefine direto: só com token enviado ao e-mail do dono
// (se Resend + ADM_EMAIL configurados) ou com código de recuperação gerado
// pelo dono logado. Sem isso, a tela mostra o passo a passo da Vercel.
function hashSegredo(v){return crypto.createHash('sha256').update(String(v)).digest('hex');}
function iguaisHash(a,b){const x=Buffer.from(String(a||''));const y=Buffer.from(String(b||''));
  return x.length===y.length&&x.length>0&&crypto.timingSafeEqual(x,y);}
function ipDe(req){return String(req.headers['x-forwarded-for']||'').split(',')[0].trim()||'sem-ip';}
function chaveTent(prefixo,req){return prefixo+'/'+hashSegredo(ipDe(req)).slice(0,32);}
async function bloqueado(chave){const t=await kv.getJson(chave);return !!(t&&t.bloqueadoAte>Date.now());}
async function registrarFalha(chave){const agora=Date.now();const tent=await kv.getJson(chave);
  const t=tent&&tent.ultimaFalha>agora-15*60*1000?tent:{falhas:0,bloqueadoAte:0};
  t.falhas+=1;t.ultimaFalha=agora;
  if(t.falhas>=5){t.bloqueadoAte=agora+15*60*1000;t.falhas=0;}
  await kv.putJson(chave,t);}
function emailAdmConfigurado(){return email.configurado()&&/@/.test(String(process.env.ADM_EMAIL||''));}
function normalizarCodigo(c){return String(c||'').toUpperCase().replace(/[^A-Z0-9]/g,'');}
module.exports=async(req,res)=>{
  seg.headers(res);
  if(req.method!=='POST')return res.status(405).json({erro:'metodo'});
  try{
    const d=await corpo(req);
    if(d.acao==='logout'){await auth.revogarSessao(req);
      res.setHeader('Set-Cookie',auth.cookieLimpo());return res.json({ok:true});}
    if(d.acao==='trocar-senha'){
      if(!(await auth.autenticado(req)))return res.status(401).json({erro:'login necessario'});
      const nova=String(d.novaSenha||'');
      if(nova.length<10)return res.status(400).json({erro:'A nova senha precisa ter pelo menos 10 caracteres.'});
      if(!(await auth.conferirSenha(String(d.senhaAtual||''))))
        return res.status(403).json({erro:'Senha atual incorreta.'});
      await auth.trocarSenha(nova); // revoga todas as sessões
      const t=await auth.criarSessao();
      res.setHeader('Set-Cookie',auth.cookieSessao(t));
      return res.json({ok:true,mensagem:'Senha alterada. Outras sessões foram encerradas.'});
    }

    if(d.acao==='gerar-codigo-recuperacao'){
      if(!(await auth.autenticado(req)))return res.status(401).json({erro:'login necessario'});
      const alfabeto='ABCDEFGHJKLMNPQRSTUVWXYZ23456789';let bruto='';
      for(let i=0;i<12;i++)bruto+=alfabeto[crypto.randomInt(alfabeto.length)];
      const codigo='NPR-'+bruto.slice(0,4)+'-'+bruto.slice(4,8)+'-'+bruto.slice(8,12);
      await kv.putJson('adm/codigo-recuperacao',{hash:hashSegredo(normalizarCodigo(codigo)),criadoEm:new Date().toISOString()});
      return res.json({ok:true,codigo,mensagem:'Guarde este código fora do site. Ele é mostrado uma única vez e o anterior deixou de valer.'});
    }
    if(d.acao==='codigo-recuperacao-status'){
      if(!(await auth.autenticado(req)))return res.status(401).json({erro:'login necessario'});
      const reg=await kv.getJson('adm/codigo-recuperacao');
      return res.json({ok:true,existe:!!(reg&&reg.hash),criadoEm:reg?reg.criadoEm||null:null,
        emailConfigurado:emailAdmConfigurado()});
    }
    if(d.acao==='esqueci-senha'){
      const chave=chaveTent('esqueci-adm',req);const agora=Date.now();
      const tent=await kv.getJson(chave);
      const t=tent&&tent.inicio>agora-3600*1000?tent:{inicio:agora,pedidos:0};
      if(t.pedidos>=3)return res.status(429).json({erro:'Muitos pedidos. Aguarde uma hora e tente novamente.'});
      t.pedidos+=1;await kv.putJson(chave,t);
      if(!emailAdmConfigurado())
        return res.json({ok:true,emailConfigurado:false,
          mensagem:'E-mail de recuperação ainda não configurado. Use o código de recuperação ou o passo a passo da Vercel.'});
      const token=crypto.randomBytes(32).toString('base64url');
      await kv.putJson('adm/recuperacao-email',{hash:hashSegredo(token),expiraEm:agora+30*60*1000});
      const base=String(process.env.SITE_URL||'https://natures-prime-run.vercel.app').replace(/\/$/,'');
      const r=await email.enviar({para:process.env.ADM_EMAIL,
        assunto:'Nature\'s Prime Run — redefinir senha ADM',
        texto:'Você pediu para redefinir a senha do painel ADM.\n\nAbra o link abaixo em até 30 minutos (uso único):\n'+base+'/admin.html?recuperar='+token+'\n\nSe não foi você, ignore este e-mail: nada muda.'});
      if(!r.enviado)await kv.delChave('adm/recuperacao-email');
      return res.json({ok:true,emailConfigurado:true,
        mensagem:'Se o e-mail do dono estiver configurado, o link de redefinição foi enviado. Confira a caixa de entrada e o spam.'});
    }
    if(d.acao==='redefinir-senha'){
      const nova=String(d.novaSenha||'');
      if(nova.length<10)return res.status(400).json({erro:'A nova senha precisa ter pelo menos 10 caracteres.'});
      const chave=chaveTent('redefinir-adm',req);
      if(await bloqueado(chave))
        return res.status(429).json({erro:'Muitas tentativas. Aguarde alguns minutos e tente novamente.'});
      let valido=false;
      if(d.token){
        const reg=await kv.getJson('adm/recuperacao-email');
        valido=!!(reg&&reg.expiraEm>Date.now()&&iguaisHash(hashSegredo(String(d.token)),reg.hash));
        if(reg&&reg.expiraEm<=Date.now())await kv.delChave('adm/recuperacao-email');
      }else if(d.codigo){
        const reg=await kv.getJson('adm/codigo-recuperacao');
        valido=!!(reg&&iguaisHash(hashSegredo(normalizarCodigo(d.codigo)),reg.hash));
      }
      if(!valido){await registrarFalha(chave);
        return res.status(401).json({erro:'Código ou link inválido ou expirado.'});}
      await kv.delChave('adm/recuperacao-email');
      await kv.delChave('adm/codigo-recuperacao');
      await kv.delChave(chave);
      await auth.trocarSenha(nova); // revoga todas as sessões
      return res.json({ok:true,mensagem:'Senha redefinida. Entre com a nova senha e gere um novo código de recuperação em Configurações → Segurança.'});
    }
    if(!(await auth.senhaConfigurada()))
      return res.status(503).json({erro:'Senha ADM ainda não definida. O dono precisa preencher ADM_SENHA na Vercel (mínimo 8 caracteres) e fazer novo deploy.'});
    const ip=String(req.headers['x-forwarded-for']||'').split(',')[0].trim();
    const chave='tentativa-adm/'+crypto.createHash('sha256').update(ip).digest('hex').slice(0,32);
    const agora=Date.now();const tent=await kv.getJson(chave);
    if(tent&&tent.bloqueadoAte>agora)
      return res.status(429).json({erro:'Muitas tentativas. Aguarde alguns minutos e tente novamente.'});
    if(!(await auth.conferirSenha(String(d.senha||'')))){
      const t=tent&&tent.ultimaFalha>agora-15*60*1000?tent:{falhas:0,bloqueadoAte:0};
      t.falhas+=1;t.ultimaFalha=agora;
      if(t.falhas>=5){t.bloqueadoAte=agora+15*60*1000;t.falhas=0;}
      await kv.putJson(chave,t);
      return res.status(401).json({erro:'Senha incorreta'});
    }
    await kv.delChave(chave);
    const recuperado=await auth.concluirRecuperacao();
    const t=await auth.criarSessao();
    if(recuperado){res.setHeader('Set-Cookie',auth.cookieSessao(t));
      return res.json({ok:true,recuperado:true,mensagem:'Acesso recuperado. Troque a senha em Configurações e remova ADM_RECUPERAR_SENHA da Vercel.'});}
    res.setHeader('Set-Cookie',auth.cookieSessao(t));
    return res.json({ok:true});
  }catch(e){return seg.erroInterno(res,e);}
};
