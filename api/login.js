// Login/logout/troca de senha ADM (Fase 0). Bloqueio 5 falhas -> 15 min.
const crypto=require('crypto');
const auth=require('./_auth');
const kv=require('./_kv');
const seg=require('./_seguranca');
function corpo(req){return new Promise(resolve=>{let b='';
  req.on('data',c=>{b+=c;if(b.length>20000)req.destroy();});
  req.on('end',()=>{try{resolve(JSON.parse(b||'{}'))}catch(e){resolve({})}});
  req.on('error',()=>resolve({}));});}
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
