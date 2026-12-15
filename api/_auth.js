const crypto=require('crypto');
function senha(){const v=process.env.ADM_SENHA||'';return v==='TROCAR-ESTA-SENHA'?'':v}
function token(){return crypto.createHmac('sha256',senha()).update('npr-adm').digest('hex')}
function autenticado(req){const c=req.headers.cookie||'';return senha().length>=8&&c.split(';').some(p=>p.trim()==='npr_adm='+token())}
module.exports={senha,token,autenticado};
