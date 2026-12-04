// Resetarea parolei („Ai uitat parola?”).
//   POST /api/v1/auth/forgot-password  {email}           – trimite linkul
//   POST /api/v1/auth/reset-password   {token, password} – parola nouă
//
// Linkul are un token aleatoriu, valabil RESET_MINUTES minute și o singură
// dată. În baza de date păstrăm doar hash-ul lui (password_reset_tokens).
const crypto = require('crypto');
const express = require('express');
const bcrypt = require('bcryptjs');
const pool = require('./db');
const { sendMail } = require('./mailer');
const { passwordError } = require('./password-rules');
const { withTransaction } = require('./transaction');

const router = express.Router();

const RESET_MINUTES = 30;
// Nu trimitem mai mult de un link pe minut pentru același cont.
const RESEND_SECONDS = 60;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
// Același răspuns indiferent dacă emailul există (nu ghicim conturi).
const SENT_MESSAGE = 'Dacă există un cont cu acest email, vei primi în ' +
  'câteva minute un link pentru a-ți seta o parolă nouă.';
const INVALID_LINK = 'Linkul de resetare nu mai este valid. ' +
  'Cere unul nou din „Ai uitat parola?”.';

const hashToken = (token) =>
  crypto.createHash('sha256').update(token).digest('hex');

function resetLink(token) {
  const base = (process.env.FRONTEND_URL || 'http://localhost:5173')
    .replace(/\/$/, '');
  return `${base}/#reset-password?token=${token}`;
}

function resetEmail(user, link) {
  return {
    to: user.email,
    subject: 'RRM – resetarea parolei',
    text: `Bună, ${user.full_name}!\n\n` +
      'Am primit o cerere de resetare a parolei pentru contul tău RRM.\n' +
      `Deschide linkul de mai jos în ${RESET_MINUTES} de minute:\n\n` +
      `${link}\n\n` +
      'Dacă nu tu ai cerut resetarea, ignoră acest email; parola rămâne ' +
      'aceeași.',
  };
}

// Creează un token nou pentru utilizator (dacă nu a cerut unul de curând)
// și întoarce token-ul în clar, doar pentru link; null = prea devreme.
async function createResetToken(userId) {
  const recent = await pool.query(
    `SELECT 1 FROM password_reset_tokens
     WHERE user_id = $1 AND created_at > NOW() - make_interval(secs => $2)`,
    [userId, RESEND_SECONDS],
  );
  if (recent.rowCount) return null;

  const token = crypto.randomBytes(32).toString('hex');
  // Un singur link valabil: cele vechi, nefolosite, se șterg.
  await pool.query(
    'DELETE FROM password_reset_tokens WHERE user_id = $1 AND used_at IS NULL',
    [userId],
  );
  await pool.query(
    `INSERT INTO password_reset_tokens (user_id, token_hash, expires_at)
     VALUES ($1, $2, NOW() + make_interval(mins => $3))`,
    [userId, hashToken(token), RESET_MINUTES],
  );
  return token;
}

router.post('/forgot-password', async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  if (!EMAIL_RE.test(email)) {
    return res.status(400).json({ error: 'Adresa de email nu este validă.' });
  }
  const { rows } = await pool.query(
    'SELECT user_id, full_name, email FROM users WHERE LOWER(email) = $1',
    [email],
  );
  const user = rows[0];
  if (user) {
    const token = await createResetToken(user.user_id);
    if (token) {
      try {
        await sendMail(resetEmail(user, resetLink(token)));
      } catch (err) {
        // Nu spunem utilizatorului dacă emailul există; doar notăm eroarea.
        console.error('Nu am putut trimite emailul de resetare:', err.message);
      }
    }
  }
  res.json({ message: SENT_MESSAGE });
});

router.post('/reset-password', async (req, res) => {
  const token = String(req.body.token || '');
  if (!/^[0-9a-f]{64}$/.test(token)) {
    return res.status(400).json({ error: INVALID_LINK });
  }
  const error = passwordError(req.body.password);
  if (error) {
    return res.status(400).json({ error, errors: { password: error } });
  }
  const hash = await bcrypt.hash(req.body.password, 10);

  const changed = await withTransaction(async (client) => {
    // FOR UPDATE: două cereri cu același link nu pot reuși amândouă.
    const { rows } = await client.query(
      `SELECT token_id, user_id FROM password_reset_tokens
       WHERE token_hash = $1 AND used_at IS NULL AND expires_at > NOW()
       FOR UPDATE`,
      [hashToken(token)],
    );
    if (!rows.length) return false;
    const { token_id: tokenId, user_id: userId } = rows[0];
    await client.query(
      'UPDATE users SET password_hash = $1 WHERE user_id = $2',
      [hash, userId],
    );
    await client.query(
      'UPDATE password_reset_tokens SET used_at = NOW() WHERE token_id = $1',
      [tokenId],
    );
    return true;
  });

  if (!changed) return res.status(400).json({ error: INVALID_LINK });
  res.json({ message: 'Parola a fost schimbată. Te poți autentifica.' });
});

module.exports = router;
