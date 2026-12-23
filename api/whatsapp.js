// Integração preparada com a API oficial do WhatsApp Business (Meta Cloud API).
// Credenciais SOMENTE em variáveis de ambiente do servidor (Vercel):
//   WHATSAPP_TOKEN            - token de acesso permanente
//   WHATSAPP_PHONE_NUMBER_ID  - ID do número remetente aprovado
// Sem essas variáveis, responde 501 e NENHUMA mensagem é enviada ou simulada.
const {autenticado}=require('./_auth');
module.exports=async(req,res)=>{
 try{
  if(req.method!=='POST')return res.status(405).json({erro:'metodo'});
  if(!(await autenticado(req)))return res.status(401).json({erro:'login necessario'});
  const token=process.env.WHATSAPP_TOKEN||'';
  const phoneId=process.env.WHATSAPP_PHONE_NUMBER_ID||'';
  if(!token||!phoneId){
   return res.status(501).json({ok:false,erro:'WhatsApp Business ainda não configurado: faltam WHATSAPP_TOKEN e WHATSAPP_PHONE_NUMBER_ID nas variáveis de ambiente da Vercel (conta comercial verificada e número aprovado pela Meta). Nada foi enviado.'});
  }
  let b='';req.on('data',c=>b+=c);req.on('end',async()=>{
   let d={};try{d=JSON.parse(b)}catch(e){}
   const telefone=String(d.telefone||'').replace(/\D/g,'');
   const texto=String(d.texto||'').trim();
   if(telefone.length<10||!texto)return res.status(400).json({ok:false,erro:'telefone ou texto inválido'});
   try{
    const r=await fetch('https://graph.facebook.com/v21.0/'+phoneId+'/messages',{
     method:'POST',
     headers:{'Authorization':'Bearer '+token,'Content-Type':'application/json'},
     body:JSON.stringify({messaging_product:'whatsapp',to:telefone,type:'text',text:{body:texto}})
    });
    const j=await r.json().catch(()=>({}));
    if(!r.ok)return res.status(502).json({ok:false,erro:'Meta recusou o envio: '+((j.error&&j.error.message)||('HTTP '+r.status))});
    const id=j.messages&&j.messages[0]&&j.messages[0].id;
    return res.json({ok:true,id:id||null});
   }catch(e){return res.status(502).json({ok:false,erro:'Falha de conexão com a Meta: '+(e&&e.message||e)})}
  });
 }catch(e){res.status(500).json({ok:false,erro:String(e&&e.message||e)})}
};
