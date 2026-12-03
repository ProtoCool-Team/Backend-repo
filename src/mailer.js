// Trimiterea emailurilor (pentru „Ai uitat parola?”).
//
// Dacă în .env este SMTP_HOST, emailul pleacă pe bune prin serverul SMTP
// (ex. serverul universității, Gmail cu parolă de aplicație, Mailtrap).
// Fără SMTP_HOST (local, la dezvoltare), emailul nu se trimite: conținutul
// lui apare în terminalul backend-ului, ca să putem testa fluxul.
const nodemailer = require('nodemailer');

let transport;

function smtpTransport() {
  if (!process.env.SMTP_HOST) return null;
  if (!transport) {
    const port = Number(process.env.SMTP_PORT) || 587;
    transport = nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port,
      secure: port === 465,
      auth: process.env.SMTP_USER ?
        { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } :
        undefined,
    });
  }
  return transport;
}

async function sendMail({ to, subject, text }) {
  const smtp = smtpTransport();
  if (!smtp) {
    console.log(
      `\n--- Email (netrimis: SMTP_HOST lipsește din .env) ---\n` +
      `Către: ${to}\nSubiect: ${subject}\n\n${text}\n` +
      '--------------------------------------------------\n',
    );
    return;
  }
  await smtp.sendMail({
    from: process.env.MAIL_FROM || process.env.SMTP_USER,
    to,
    subject,
    text,
  });
}

module.exports = { sendMail };
