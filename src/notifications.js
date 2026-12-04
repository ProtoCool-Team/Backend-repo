// Notificările din aplicație (tabelul notifications): un singur loc care le
// scrie și care formează textele, ca toate să arate la fel.
const { TIME_ZONE } = require('./unavailability');

// Aceleași valori ca în constrângerea CHECK de pe notifications.type.
const NOTIFICATION_TYPES = {
  NEW_REQUEST: 'NEW_REQUEST',
  APPROVED: 'APPROVED',
  REJECTED: 'REJECTED',
  CANCELLED: 'CANCELLED',
  REMINDER: 'REMINDER',
};

// notifications.message este varchar(500).
const MAX_MESSAGE = 500;

function fitMessage(text) {
  const value = String(text).trim();
  return value.length > MAX_MESSAGE ?
    `${value.slice(0, MAX_MESSAGE - 1)}…` :
    value;
}

// „8 dec., 10:00” (ora României)
const DATE_TIME = new Intl.DateTimeFormat('ro-RO', {
  timeZone: TIME_ZONE,
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
});
const formatDateTime = (date) => DATE_TIME.format(new Date(date));

// Salvează o notificare. db poate fi pool-ul sau clientul unei tranzacții,
// ca notificarea să se anuleze împreună cu operația care a produs-o.
// Fără destinatar (ex. resursă fără responsabil) nu se trimite nimic.
async function notify(db, { userId, reservationId = null, type, message }) {
  if (!userId) return;
  // clock_timestamp(), nu NOW(): NOW() e ora începutului tranzacției, iar
  // o tranzacție care a așteptat un lock ar primi o oră mai veche decât
  // notificări salvate între timp (ordinea listei și up_to la read-all).
  await db.query(
    `INSERT INTO notifications (user_id, reservation_id, type, message, sent_at)
     VALUES ($1, $2, $3, $4, clock_timestamp())`,
    [userId, reservationId, type, fitMessage(message)],
  );
}

const messages = {
  // Pentru administratorul responsabil de resursă.
  newRequest: ({ researcherName, resourceName, start }) =>
    `Cerere nouă de la ${researcherName} pentru „${resourceName}” ` +
    `din ${formatDateTime(start)}.`,

  // Pentru administratorul responsabil: cercetătorul și-a anulat rezervarea.
  cancelledByResearcher: ({ researcherName, resourceName, start }) =>
    `${researcherName} a anulat rezervarea pentru „${resourceName}” ` +
    `din ${formatDateTime(start)}.`,

  // Pentru cercetător: resursa a fost marcată „În revizie” / „Defect”.
  cancelledByUnavailability: ({ resourceName, start, note }) =>
    `Rezervarea pentru „${resourceName}” din ${formatDateTime(start)} ` +
    `a fost anulată: resursa este indisponibilă în acea perioadă (${note}).`,
};

module.exports = { NOTIFICATION_TYPES, notify, messages };
