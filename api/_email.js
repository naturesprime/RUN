// E-mail transacional (Fase 0) — provedor gratuito Resend via API HTTP.
// NÃO envia nada sem credenciais: só ativa com RESEND_API_KEY + EMAIL_FROM
// nas variáveis de ambiente da Vercel (configuração manual do dono, R$ 0 no
// plano gratuito). Sem isso, retorna estado honesto {enviado:false}.
function configurado() {
  return !!(process.env.RESEND_API_KEY && process.env.EMAIL_FROM);
}
async function enviar({ para, assunto, texto }) {
  if (!configurado())
    return { enviado: false, motivo: 'E-mail ainda não configurado (falta RESEND_API_KEY/EMAIL_FROM na Vercel).' };
  try {
    const r = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + process.env.RESEND_API_KEY,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ from: process.env.EMAIL_FROM, to: [para], subject: assunto, text: texto })
    });
    if (!r.ok) return { enviado: false, motivo: 'Provedor recusou o envio (HTTP ' + r.status + ').' };
    return { enviado: true };
  } catch (e) {
    return { enviado: false, motivo: 'Falha de rede ao enviar e-mail.' };
  }
}
module.exports = { configurado, enviar };
