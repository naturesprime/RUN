const {senha,token}=require('./_auth');
module.exports=(req,res)=>{
 if(req.method!=='POST')return res.status(405).json({erro:'metodo'});
 if(senha().length<8)return res.status(503).json({erro:'Senha ADM ainda não definida. O dono precisa preencher a variável ADM_SENHA nas configurações do projeto na Vercel (mínimo 8 caracteres) e fazer novo deploy.'});
 let b='';req.on('data',c=>b+=c);req.on('end',()=>{
  let s='';try{s=JSON.parse(b).senha||''}catch(e){}
  if(s!==senha())return res.status(401).json({erro:'Senha incorreta'});
  res.setHeader('Set-Cookie','npr_adm='+token()+'; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=86400');
  res.json({ok:true});
 });
};
