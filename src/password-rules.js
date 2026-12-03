// Regula pentru parole, folosită la „Creează cont” și la „Parolă nouă”.
const MIN_PASSWORD = 8;

// Întoarce mesajul de eroare sau null dacă parola e acceptată.
function passwordError(password) {
  const value = String(password || '');
  if (value.length < MIN_PASSWORD ||
      !/[A-Za-z]/.test(value) || !/[0-9]/.test(value)) {
    return `Parola trebuie să aibă cel puțin ${MIN_PASSWORD} ` +
      'caractere, cu litere și cifre.';
  }
  return null;
}

module.exports = { passwordError, MIN_PASSWORD };
