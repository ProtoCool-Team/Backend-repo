// Crearea și prelungirea rezervărilor utilizatorului curent.
//   POST  /api/v1/me/reservations             – rezervare nouă
//   PATCH /api/v1/me/reservations/{id}/extend – prelungește o rezervare
// Fiecare cerere trece prin regulile KAN-16 și verificarea KAN-15.
const express = require('express');
const pool = require('./db');
const { currentUser, UUID_RE } = require('./current-user');
const { OVERLAP_MESSAGE, isFree } = require('./overlap');
const { parseInterval, checkRules } = require('./reservation-rules');
const { findOne } = require('./my-reservations.routes');
const { withTransaction } = require('./transaction');
const { notify, messages, NOTIFICATION_TYPES } = require('./notifications');

const router = express.Router();
router.use(currentUser);

const MAX_PURPOSE = 500;
// Doar rezervările încă active se pot prelungi.
const EXTENDABLE = ['PENDING', 'APPROVED', 'ACTIVE'];

// Resursa, blocată FOR SHARE până la sfârșitul tranzacției: o perioadă de
// indisponibilitate salvată chiar acum (POST .../unavailability blochează
// resursa cu FOR UPDATE) e așteptată, ca rezervarea să nu intre în ea.
async function lockResource(client, id) {
  const { rows } = await client.query(
    'SELECT * FROM resources WHERE resource_id = $1 FOR SHARE',
    [id],
  );
  return rows[0];
}

// CREATE – rezervare nouă. Statusul depinde de resursă: PENDING dacă
// necesită aprobare, altfel APPROVED direct.
router.post('/', async (req, res) => {
  const { resource_id: resourceId } = req.body;
  const purpose = (req.body.purpose || '').trim();
  if (!UUID_RE.test(resourceId || '')) {
    return res.status(400).json({ error: 'resource_id lipsește sau e invalid' });
  }
  if (purpose.length > MAX_PURPOSE) {
    return res.status(400).json({
      error: `Scopul poate avea cel mult ${MAX_PURPOSE} de caractere`,
    });
  }
  const interval = parseInterval(req.body);
  if (interval.error) return res.status(400).json({ error: interval.error });
  const { start, end } = interval;

  // Regulile, salvarea și notificarea pentru responsabil, în aceeași
  // tranzacție.
  const result = await withTransaction(async (client) => {
    const resource = await lockResource(client, resourceId);
    if (!resource) return { status: 404, error: 'Resursa nu a fost găsită' };
    const ruleError = await checkRules(resource, start, end, client);
    if (ruleError) return { status: 422, error: ruleError };
    if (!(await isFree(resourceId, start, end, client))) {
      return { status: 409, error: OVERLAP_MESSAGE };
    }

    const status = resource.requires_approval ? 'PENDING' : 'APPROVED';
    const { rows } = await client.query(
      `INSERT INTO reservations
         (resource_id, researcher_id, start_time, end_time, purpose, status)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING reservation_id`,
      [resourceId, req.userId, start, end, purpose, status],
    );
    const id = rows[0].reservation_id;
    // O cerere care așteaptă aprobare îl anunță pe administratorul resursei.
    if (status === 'PENDING') {
      await notify(client, {
        userId: resource.responsible_admin_id,
        reservationId: id,
        type: NOTIFICATION_TYPES.NEW_REQUEST,
        message: messages.newRequest({
          researcherName: req.userName,
          resourceName: resource.name,
          start,
        }),
      });
    }
    return { id };
  });
  if (result.error) {
    return res.status(result.status).json({ error: result.error });
  }
  res.status(201).json(await findOne(req.userId, result.id));
});

// PRELUNGIRE – mută ora de sfârșit mai târziu, cu aceleași reguli.
router.patch('/:id/extend', async (req, res) => {
  const { id } = req.params;
  if (!UUID_RE.test(id)) {
    return res.status(400).json({ error: 'id invalid (trebuie să fie un UUID)' });
  }
  const current = await findOne(req.userId, id);
  if (!current) {
    return res.status(404).json({ error: 'Rezervarea nu a fost găsită' });
  }
  const newEnd = new Date(req.body.end_time);
  if (!req.body.end_time || Number.isNaN(newEnd.getTime())) {
    return res.status(400).json({ error: 'end_time lipsește sau nu e o dată validă' });
  }
  const oldEnd = new Date(current.end_time);
  if (!EXTENDABLE.includes(current.status) || oldEnd <= new Date()) {
    return res.status(409).json({
      error: 'Doar rezervările active sau viitoare se pot prelungi',
    });
  }
  if (newEnd <= oldEnd) {
    return res.status(400).json({
      error: 'Noua oră de sfârșit trebuie să fie după cea actuală',
    });
  }

  // Regulile se aplică pe toată rezervarea (ex. durata maximă), dar
  // începutul ei poate fi deja în trecut, așa că verificăm de la „acum”.
  const result = await withTransaction(async (client) => {
    const resource = await lockResource(client, current.resource_id);
    const checkFrom = new Date(Math.max(new Date(current.start_time), Date.now() + 1));
    const ruleError = await checkRules(
      { ...resource, max_consecutive_hours: null },
      checkFrom,
      newEnd,
      client,
    ) || maxHoursError(resource, new Date(current.start_time), newEnd);
    if (ruleError) return { status: 422, error: ruleError };
    // Verificăm doar bucata nouă: [sfârșitul vechi, sfârșitul nou).
    if (!(await isFree(current.resource_id, oldEnd, newEnd, client))) {
      return { status: 409, error: OVERLAP_MESSAGE };
    }
    // Doar dacă rezervarea n-a fost între timp anulată sau prelungită.
    // ±1 ms: în JS ora are milisecunde, în baza de date microsecunde.
    const { rowCount } = await client.query(
      `UPDATE reservations SET end_time = $1
       WHERE reservation_id = $2
         AND end_time > $3::timestamptz - interval '1 millisecond'
         AND end_time < $3::timestamptz + interval '1 millisecond'
         AND status = ANY($4::text[])`,
      [newEnd, id, oldEnd, EXTENDABLE],
    );
    if (!rowCount) {
      return { status: 409, error: 'Rezervarea s-a modificat între timp. Reîncarcă pagina.' };
    }
    return {};
  });
  if (result.error) return res.status(result.status).json({ error: result.error });
  res.json(await findOne(req.userId, id));
});

// Durata totală după prelungire nu trebuie să depășească limita resursei.
function maxHoursError(resource, start, end) {
  const max = resource.max_consecutive_hours;
  if (max && (end - start) / 3600000 > max) {
    return `Rezervarea poate dura cel mult ${max} ore consecutive`;
  }
  return null;
}

module.exports = router;
