// KAN-8: administrarea perioadelor de indisponibilitate ale unei resurse.
// Montat la /api/v1/resources/:id/unavailability.
const express = require('express');
const pool = require('./db');
const {
  currentUser,
  adminOnly,
  callerStillAdmin,
  UUID_RE,
} = require('./current-user');
const { withTransaction } = require('./transaction');
const { BLOCKING } = require('./overlap');
const {
  UNAVAILABILITY_TYPES,
  TIME_ZONE,
  TODAY_SQL,
  PERIOD_COLUMNS,
  TYPE_LABELS,
  encodeReason,
  toPeriod,
} = require('./unavailability');
const { notify, messages, NOTIFICATION_TYPES } = require('./notifications');

const router = express.Router({ mergeParams: true });

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const DETAILS_MAX = 200;

// Rezultatele tranzacțiilor au forma { status, body } (fără body = 204).
const FORBIDDEN = {
  status: 403,
  body: { error: 'Doar administratorii pot face această operație.' },
};
const RESOURCE_NOT_FOUND = { status: 404, body: { error: 'Resursa nu a fost găsită' } };

function send(res, { status, body }) {
  return body ? res.status(status).json(body) : res.status(status).end();
}

function isValidDateString(value) {
  if (typeof value !== 'string' || !DATE_RE.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  const d = new Date(Date.UTC(year, month - 1, day));
  return (
    d.getUTCFullYear() === year &&
    d.getUTCMonth() === month - 1 &&
    d.getUTCDate() === day
  );
}

// Rezervările care nu s-au încheiat încă și se suprapun cu zilele
// [startDate, endDate] (ora României).
// will_cancel: se anulează cererile în așteptare (PENDING, chiar dacă
// intervalul lor a început: nu mai pot fi aprobate) și rezervările aprobate
// care n-au început. Cele aprobate aflate în desfășurare sunt doar raportate.
// lock = true le blochează (FOR UPDATE), ca să fie anulate în tranzacție.
async function overlappingReservations(
  db, resourceId, startDate, endDate, lock = false,
) {
  const { rows } = await db.query(
    `SELECT rv.reservation_id, rv.researcher_id, rv.start_time, rv.end_time,
       rv.status, u.full_name AS researcher_name,
       (rv.status = 'PENDING' OR
         (rv.status = 'APPROVED' AND rv.start_time > now())) AS will_cancel
     FROM reservations rv
     JOIN users u ON u.user_id = rv.researcher_id
     WHERE rv.resource_id = $1
       AND rv.status = ANY($4::text[])
       AND rv.end_time > now()
       AND tstzrange(rv.start_time, rv.end_time, '[)') && tstzrange(
         ($2::date)::timestamp AT TIME ZONE $5,
         (($3::date) + 1)::timestamp AT TIME ZONE $5,
         '[)'
       )
     ORDER BY rv.start_time
     ${lock ? 'FOR UPDATE OF rv' : ''}`,
    [resourceId, startDate, endDate, BLOCKING, TIME_ZONE],
  );
  return rows;
}

function splitAffected(rows) {
  return {
    cancellable: rows.filter((r) => r.will_cancel),
    ongoing: rows.filter((r) => !r.will_cancel),
  };
}

// Ce vede administratorul despre o rezervare afectată.
function toAffected(r) {
  return {
    reservation_id: r.reservation_id,
    researcher_name: r.researcher_name,
    start_time: r.start_time,
    end_time: r.end_time,
    status: r.status,
  };
}

// :id vine din montarea părintelui (mergeParams), așa că router.param('id')
// nu se declanșează aici; îl verificăm pe fiecare rută, după autentificare.
function validateResourceId(req, res, next) {
  if (!UUID_RE.test(req.params.id)) {
    return res.status(400).json({ error: 'id invalid (trebuie să fie un UUID)' });
  }
  next();
}

router.param('periodId', (req, res, next, periodId) => {
  if (!UUID_RE.test(periodId)) {
    return res.status(400).json({ error: 'periodId invalid (trebuie să fie un UUID)' });
  }
  next();
});

// start_date / end_date (YYYY-MM-DD), din corp sau din query.
function validateDates(start_date, end_date) {
  const errors = [];
  const startValid = isValidDateString(start_date);
  const endValid = isValidDateString(end_date);
  if (!startValid) {
    errors.push('start_date trebuie să fie o dată validă (YYYY-MM-DD)');
  }
  if (!endValid) {
    errors.push('end_date trebuie să fie o dată validă (YYYY-MM-DD)');
  }
  if (startValid && endValid && end_date < start_date) {
    errors.push('Data de sfârșit nu poate fi înainte de data de început');
  }
  return errors;
}

function validatePeriodBody(body = {}) {
  const errors = [];
  const { type, start_date, end_date, details } = body;

  if (!UNAVAILABILITY_TYPES.includes(type)) {
    errors.push('type trebuie să fie IN_REVIEW sau DEFECT');
  }
  errors.push(...validateDates(start_date, end_date));

  if (details !== undefined && details !== null) {
    if (typeof details !== 'string') {
      errors.push('details trebuie să fie text');
    } else if (details.trim().length > DETAILS_MAX) {
      errors.push(`details poate avea cel mult ${DETAILS_MAX} de caractere`);
    }
  }

  return errors;
}

// Perioadele curente și viitoare ale unei resurse.
router.get('/', currentUser, validateResourceId, async (req, res) => {
  const { id } = req.params;
  const { rows } = await pool.query(
    `SELECT ${PERIOD_COLUMNS}
     FROM unavailability_periods
     WHERE resource_id = $1
       AND end_date >= ${TODAY_SQL}
     ORDER BY start_date`,
    [id],
  );
  // O listă goală poate însemna și o resursă inexistentă.
  if (!rows.length) {
    const exists = await pool.query(
      'SELECT 1 FROM resources WHERE resource_id = $1',
      [id],
    );
    if (!exists.rowCount) return send(res, RESOURCE_NOT_FOUND);
  }
  res.json(rows.map(toPeriod));
});

// Previzualizare înainte de salvare (doar administratori): ce rezervări
// s-ar anula și care sunt deja în desfășurare.
//   GET /affected?start_date=YYYY-MM-DD&end_date=YYYY-MM-DD
router.get('/affected', ...adminOnly, validateResourceId, async (req, res) => {
  const { start_date, end_date } = req.query;
  const errors = validateDates(start_date, end_date);
  if (errors.length) return res.status(400).json({ errors });

  const exists = await pool.query(
    'SELECT 1 FROM resources WHERE resource_id = $1',
    [req.params.id],
  );
  if (!exists.rowCount) return send(res, RESOURCE_NOT_FOUND);

  const rows = await overlappingReservations(
    pool, req.params.id, start_date, end_date,
  );
  const { cancellable, ongoing } = splitAffected(rows);
  res.json({
    to_cancel: cancellable.map(toAffected),
    ongoing: ongoing.map(toAffected),
  });
});

// Adaugă o perioadă de indisponibilitate (doar administratori).
// Rezervările viitoare din perioadă se anulează, iar cercetătorii primesc
// o notificare CANCELLED, totul în aceeași tranzacție.
router.post('/', ...adminOnly, validateResourceId, async (req, res) => {
  const body = req.body || {};
  const errors = validatePeriodBody(body);
  if (errors.length) return res.status(400).json({ errors });

  const { id } = req.params;
  const { type, start_date, end_date, details } = body;

  const result = await withTransaction(async (client) => {
    if (!(await callerStillAdmin(client, req.userId))) return FORBIDDEN;

    // FOR UPDATE serializează adăugările simultane pentru aceeași resursă.
    const { rows: [resource] } = await client.query(
      `SELECT name, ($2::date < ${TODAY_SQL}) AS in_past
       FROM resources WHERE resource_id = $1 FOR UPDATE`,
      [id, start_date],
    );
    if (!resource) return RESOURCE_NOT_FOUND;
    if (resource.in_past) {
      return { status: 400, body: { errors: ['Perioada nu poate începe în trecut'] } };
    }

    const { rows: [other] } = await client.query(
      `SELECT
         to_char(start_date, 'YYYY-MM-DD') AS start_date,
         to_char(end_date, 'YYYY-MM-DD') AS end_date
       FROM unavailability_periods
       WHERE resource_id = $1
         AND start_date <= $3::date
         AND end_date >= $2::date
       ORDER BY start_date
       LIMIT 1`,
      [id, start_date, end_date],
    );
    if (other) {
      return {
        status: 409,
        body: {
          error: `Se suprapune cu o altă perioadă de indisponibilitate (${other.start_date} – ${other.end_date})`,
        },
      };
    }

    const { rows: [inserted] } = await client.query(
      `INSERT INTO unavailability_periods (resource_id, start_date, end_date, reason)
       VALUES ($1, $2::date, $3::date, $4)
       RETURNING ${PERIOD_COLUMNS}`,
      [id, start_date, end_date, encodeReason(type, details)],
    );

    // Rezervările din perioadă: cele viitoare se anulează și cercetătorii
    // sunt anunțați; cele deja începute sunt doar raportate.
    const affected = await overlappingReservations(
      client, id, start_date, end_date, true,
    );
    const { cancellable, ongoing } = splitAffected(affected);
    if (cancellable.length) {
      await client.query(
        `UPDATE reservations SET status = 'CANCELLED'
         WHERE reservation_id = ANY($1::uuid[])`,
        [cancellable.map((r) => r.reservation_id)],
      );
    }
    const label = TYPE_LABELS[type];
    const note = details?.trim() ? `${label}: ${details.trim()}` : label;
    for (const r of cancellable) {
      await notify(client, {
        userId: r.researcher_id,
        reservationId: r.reservation_id,
        type: NOTIFICATION_TYPES.CANCELLED,
        message: messages.cancelledByUnavailability({
          resourceName: resource.name,
          start: r.start_time,
          note,
        }),
      });
    }

    return {
      status: 201,
      body: {
        period: toPeriod(inserted),
        cancelled_reservations: cancellable.map((r) => ({
          ...toAffected(r),
          status: 'CANCELLED',
        })),
        ongoing_reservations: ongoing.map(toAffected),
      },
    };
  });

  send(res, result);
});

// Șterge o perioadă viitoare sau încheie mai devreme una aflată în desfășurare.
router.delete('/:periodId', ...adminOnly, validateResourceId, async (req, res) => {
  const { id, periodId } = req.params;

  const result = await withTransaction(async (client) => {
    if (!(await callerStillAdmin(client, req.userId))) return FORBIDDEN;

    const { rows: [period] } = await client.query(
      `SELECT
         (start_date >= ${TODAY_SQL}) AS is_future_or_today,
         (end_date < ${TODAY_SQL}) AS is_ended
       FROM unavailability_periods
       WHERE period_id = $1 AND resource_id = $2
       FOR UPDATE`,
      [periodId, id],
    );
    if (!period) {
      const resource = await client.query(
        'SELECT 1 FROM resources WHERE resource_id = $1',
        [id],
      );
      if (!resource.rowCount) return RESOURCE_NOT_FOUND;
      return { status: 404, body: { error: 'Perioada nu a fost găsită' } };
    }

    if (period.is_future_or_today) {
      await client.query(
        'DELETE FROM unavailability_periods WHERE period_id = $1',
        [periodId],
      );
      return { status: 204 };
    }
    if (period.is_ended) {
      return { status: 409, body: { error: 'Perioada s-a încheiat deja' } };
    }

    const { rows: [updated] } = await client.query(
      `UPDATE unavailability_periods
       SET end_date = (${TODAY_SQL} - 1)
       WHERE period_id = $1
       RETURNING ${PERIOD_COLUMNS}`,
      [periodId],
    );
    return { status: 200, body: toPeriod(updated) };
  });

  send(res, result);
});

module.exports = router;
