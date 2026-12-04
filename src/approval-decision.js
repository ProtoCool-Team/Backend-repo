// Aprobarea sau respingerea unei cereri de rezervare, într-o tranzacție:
// decizia în approval_decisions, noul status al rezervării și o notificare
// pentru cercetător (tabelul notifications).
const { callerStillAdmin } = require('./current-user');
const { checkUnavailability } = require('./reservation-rules');
const { TIME_ZONE } = require('./unavailability');

const DECISIONS = { APPROVED: 'APPROVED', REJECTED: 'REJECTED' };
const MAX_REASON = 500;

// „8 dec., 10:00” (ora României)
function formatDateTime(date) {
  return new Date(date).toLocaleString('ro-RO', {
    timeZone: TIME_ZONE,
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function notificationText(decision, resourceName, start, reason) {
  const when = formatDateTime(start);
  return decision === DECISIONS.APPROVED ?
    `Rezervarea pentru „${resourceName}” din ${when} a fost aprobată.` :
    `Rezervarea pentru „${resourceName}” din ${when} a fost respinsă: ${reason}`;
}

// Întoarce {status, error} dacă decizia nu se poate lua, altfel {ok: true}.
async function decide(client, { reservationId, adminId, decision, reason }) {
  // Administratorul putea fi retrogradat între timp (KAN-20).
  if (!(await callerStillAdmin(client, adminId))) {
    return { status: 403, error: 'Doar administratorii pot face această operație.' };
  }
  // FOR UPDATE: doi administratori nu pot decide aceeași cerere simultan.
  const { rows } = await client.query(
    `SELECT rv.status, rv.start_time, rv.end_time, rv.researcher_id,
            rv.resource_id, rs.name AS resource_name
     FROM reservations rv
     JOIN resources rs ON rs.resource_id = rv.resource_id
     WHERE rv.reservation_id = $1
     FOR UPDATE OF rv`,
    [reservationId],
  );
  const r = rows[0];
  if (!r) return { status: 404, error: 'Cererea nu a fost găsită' };
  if (r.status !== 'PENDING') {
    return { status: 409, error: 'Cererea a fost deja tratată sau anulată' };
  }
  if (new Date(r.start_time) <= new Date()) {
    return {
      status: 409,
      error: 'Intervalul cererii a început deja; cererea nu mai poate fi aprobată',
    };
  }
  // Resursa poate fi marcată „Defect” după ce s-a făcut cererea (KAN-8).
  if (decision === DECISIONS.APPROVED) {
    const blocked = await checkUnavailability(r.resource_id, r.start_time, r.end_time);
    if (blocked) return { status: 409, error: `${blocked}. Respinge cererea.` };
  }

  await client.query(
    `INSERT INTO approval_decisions
       (reservation_id, administrator_id, decision, reason)
     VALUES ($1, $2, $3, $4)`,
    [reservationId, adminId, decision, reason],
  );
  await client.query(
    'UPDATE reservations SET status = $1 WHERE reservation_id = $2',
    [decision, reservationId],
  );
  await client.query(
    `INSERT INTO notifications (user_id, reservation_id, type, message)
     VALUES ($1, $2, $3, $4)`,
    [r.researcher_id, reservationId, decision,
      notificationText(decision, r.resource_name, r.start_time, reason)],
  );
  return { ok: true };
}

module.exports = { decide, DECISIONS, MAX_REASON };
