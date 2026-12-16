// Login ADM (Fase 0): comparação em tempo constante + limite de tentativas
// por IP (5 falhas -> bloqueio de 15 min), mesmo padrão da Área do Atleta.
const crypto = require('crypto');
const { senha, token } = require('./_auth');
const kv = require('./_kv');
module.exports = async (req, res) => {
  if (req.method !== 'POST') return res.status(405).json({ erro: 'metodo' });
  if (senha().length < 8) return res.status(503).json({ erro: 'Senha ADM ainda não definida. O dono precisa preencher a variável ADM_SENHA nas configurações do projeto na Vercel (mínimo 8 caracteres) e fazer novo deploy.' });
  let b = ''; req.on('data', c => b += c); req.on('end', async () => {
    try {
      let s = ''; try { s = JSON.parse(b).senha || ''; } catch (e) {}
      const ip = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
      const chave = 'tentativa-adm/' + crypto.createHash('sha256').update(ip).digest('hex').slice(0, 32);
      const agora = Date.now();
      const tent = await kv.getJson(chave);
      if (tent && tent.bloqueadoAte > agora)
        return res.status(429).json({ erro: 'Muitas tentativas. Aguarde alguns minutos e tente novamente.' });
      const a = Buffer.from(String(s));
      const esperado = Buffer.from(senha());
      const ok = a.length === esperado.length && crypto.timingSafeEqual(a, esperado);
      if (!ok) {
        const t = tent && tent.ultimaFalha > agora - 15 * 60 * 1000 ? tent : { falhas: 0, bloqueadoAte: 0 };
        t.falhas += 1; t.ultimaFalha = agora;
        if (t.falhas >= 5) { t.bloqueadoAte = agora + 15 * 60 * 1000; t.falhas = 0; }
        await kv.putJson(chave, t);
        return res.status(401).json({ erro: 'Senha incorreta' });
      }
      await kv.delChave(chave);
      res.setHeader('Set-Cookie', 'npr_adm=' + token() + '; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=86400');
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ erro: String(e && e.message || e) }); }
  });
};
