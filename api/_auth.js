// Autenticação ADM (Fase 0): sessões aleatórias no servidor (KV), com
// expiração de 12h e revogação no logout/troca de senha. O token antigo
// determinístico não é mais aceito. Senha: hash scrypt no KV quando o dono
// troca pelo painel; senão, variável ADM_SENHA da Vercel.
const crypto=require('crypto');
const kv=require('./_kv');
const DURACAO_MS=12*3600*1000;
function senhaEnv(){const v=process.env.ADM_SENHA||'';return v==='TROCAR-ESTA-SENHA'?'':v}
function hashSenha(s){const salt=crypto.randomBytes(16).toString('hex');
  return salt+':'+crypto.scryptSync(String(s),salt,64).toString('hex');}
function conferirHash(s,guardado){try{const [salt,h]=String(guardado).split(':');
  const calc=crypto.scryptSync(String(s),salt,64);
  return calc.length===Buffer.from(h,'hex').length&&crypto.timingSafeEqual(calc,Buffer.from(h,'hex'));}catch(e){return false}}
async function senhaConfigurada(){const reg=await kv.getJson('adm/senha');
  return !!((reg&&reg.hash)||senhaEnv().length>=8);}
// Diagnóstico sem segredo: 'personalizada' (hash no KV) ou 'variavel'
// (ADM_SENHA da Vercel). Nunca expõe hash nem senha.
async function fonteSenha(){const reg=await kv.getJson('adm/senha');
  return reg&&reg.hash?{fonte:'personalizada',trocadaEm:reg.trocadaEm||null}:{fonte:'variavel',trocadaEm:null};}
function conferirEnv(s){
  const esp=Buffer.from(senhaEnv());const a=Buffer.from(String(s||''));
  return esp.length>=8&&a.length===esp.length&&crypto.timingSafeEqual(a,esp);
}
// Recuperação de acesso (dono travado fora do painel): só ativa se ELE
// criar ADM_RECUPERAR_SENHA=1 na Vercel e fizer novo deploy. Nesse modo a
// senha válida é a ADM_SENHA que ele mesmo definir na Vercel; ao entrar,
// o hash antigo é apagado e ele troca a senha pelo painel e remove a
// variável de recuperação. Sem a variável, nada muda.
function recuperacaoAtiva(){return process.env.ADM_RECUPERAR_SENHA==='1'&&senhaEnv().length>=8;}
async function conferirSenha(s){
  if(recuperacaoAtiva())return conferirEnv(s);
  const reg=await kv.getJson('adm/senha');
  if(reg&&reg.hash)return conferirHash(s,reg.hash);
  return conferirEnv(s);
}
async function concluirRecuperacao(){
  if(!recuperacaoAtiva())return false;
  await kv.delChave('adm/senha');
  await revogarTodasSessoes();
  return true;
}
async function trocarSenha(nova){
  const reg={hash:hashSenha(nova),trocadaEm:new Date().toISOString()};
  await kv.putJson('adm/senha',reg);
  const lido=await kv.getJson('adm/senha');
  if(!lido||!conferirHash(nova,lido.hash))throw new Error('falha ao gravar nova senha');
  await revogarTodasSessoes();
}
function tokenDoCookie(req){const c=req.headers.cookie||'';
  const p=c.split(';').map(x=>x.trim()).find(x=>x.startsWith('npr_adm='));
  return p?p.slice('npr_adm='.length):'';}
function chaveSessao(t){return 'adm-sessao/'+crypto.createHash('sha256').update(String(t)).digest('hex');}
async function criarSessao(){const t=crypto.randomBytes(32).toString('base64url');
  await kv.putJson(chaveSessao(t),{criadaEm:Date.now(),expiraEm:Date.now()+DURACAO_MS});return t;}
async function autenticado(req){const t=tokenDoCookie(req);if(!t||t.length<20)return false;
  try{const s=await kv.getJson(chaveSessao(t));
    if(!s||s.expiraEm<=Date.now()){if(s)await kv.delChave(chaveSessao(t));return false;}
    return true;}catch(e){return false;}}
async function revogarSessao(req){const t=tokenDoCookie(req);if(t)await kv.delChave(chaveSessao(t));}
async function revogarTodasSessoes(){const lista=await kv.listar('adm-sessao/');
  for(const r of lista)await kv.delChave(r.chave);}
function cookieSessao(t){return 'npr_adm='+t+'; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age='+(DURACAO_MS/1000);}
function cookieLimpo(){return 'npr_adm=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0';}
module.exports={autenticado,conferirSenha,senhaConfigurada,fonteSenha,recuperacaoAtiva,concluirRecuperacao,trocarSenha,criarSessao,revogarSessao,cookieSessao,cookieLimpo};
