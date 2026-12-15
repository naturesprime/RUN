const {put,list}=require('@vercel/blob');
const {autenticado}=require('./_auth');
const NOME='npr-dados.json';
async function ler(){
 const {blobs}=await list({prefix:NOME});
 if(!blobs.length)return {eventos:[],inscricoes:[],config:{equipe:"Nature's Prime Run",email:'',whatsapp:''}};
 const r=await fetch(blobs[0].url);return r.json();
}
module.exports=async(req,res)=>{
 try{
  if(req.method==='GET'){
   const d=await ler();
   if(autenticado(req))return res.json(d);
   const pub=(d.eventos||[]).filter(e=>['Publicado','Inscrições abertas','Esgotado','Inscrições encerradas'].includes(e.status));
   return res.json({eventos:pub,publico:true});
  }
  if(req.method==='PUT'){
   if(!autenticado(req))return res.status(401).json({erro:'login necessario'});
   let b='';req.on('data',c=>b+=c);req.on('end',async()=>{
    try{JSON.parse(b)}catch(e){return res.status(400).json({erro:'json invalido'})}
    await put(NOME,b,{access:'public',addRandomSuffix:false,contentType:'application/json',allowOverwrite:true});
    res.json({ok:true});
   });return;
  }
  res.status(405).json({erro:'metodo'});
 }catch(e){res.status(500).json({erro:String(e&&e.message||e)})}
};
