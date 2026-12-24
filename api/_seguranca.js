// Headers de segurança/cache e CORS restrito (Fase 0).
const ORIGENS=['https://naturesprime.github.io','https://natures-prime-run.vercel.app'];
function headers(res){
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Referrer-Policy','strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy','camera=(self), microphone=(), geolocation=()');
  res.setHeader('Content-Security-Policy',"frame-ancestors 'self'; object-src 'none'; base-uri 'self'");
  res.setHeader('Cache-Control','private, no-store');
}
function corsPublico(req,res,metodos){
  const o=String(req.headers.origin||'');
  if(ORIGENS.includes(o)){res.setHeader('Access-Control-Allow-Origin',o);res.setHeader('Vary','Origin');}
  res.setHeader('Access-Control-Allow-Methods',metodos||'GET,POST,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers','Content-Type');
}
function erroInterno(res,e){console.error(e&&e.message||e);return res.status(500).json({erro:'Erro interno. Tente novamente.'});}
module.exports={headers,corsPublico,erroInterno,ORIGENS};
