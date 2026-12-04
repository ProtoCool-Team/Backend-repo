// Aprobarea rezervărilor (doar administratori).
//   GET  /api/v1/approvals?scope=mine|all – cererile în așteptare
//   GET  /api/v1/approvals/recent         – ultimele decizii luate
//   POST /api/v1/approvals/{id}/approve   – aprobă cererea
//   POST /api/v1/approvals/{id}/reject    – respinge, cu {"reason": "..."}
//
// Implicit (scope=mine) administratorul vede cererile pentru resursele al
// căror responsabil este; cu scope=all le vede pe toate.
const express = require('express');
const pool = require('./db');
const { adminOnly, UUID_RE } = require('./current-user');
const { withTransaction } = require('./transaction');
const { decide, DECISIONS, MAX_REASON } = require('./approval-decision');

const router = express.Router();
router.use(...adminOnly);

const RECENT_LIMIT = 20;

// Datele afișate pentru fiecare cerere: rezervarea, cercetătorul, resursa.
const REQUEST_FIELDS = `rv.reservation_id, rv.start_time, rv.end_time,
  rv.purpose, rv.status, rv.created_at,
  u.full_name AS researcher_name, u.email AS researcher_email,
  rs.resource_id, rs.name AS resource_name, rs.type AS resource_type,
  rs.responsible_admin_id, l.building, l.room`;

const REQUEST_JOINS = `FROM reservations rv
  JOIN users u ON u.user_id = rv.researcher_id
  JOIN resources rs ON rs.resource_id = rv.resource_id
  LEFT JOIN locations l ON l.location_id = rs.location_id`;

router.get('/', async (req, res) => {
  const scope = req.query.scope || 'mine';
  if (!['mine', 'all'].includes(scope)) {
    return res.status(400).json({ error: 'scope trebuie să fie mine sau all' });
  }
  const { rows } = await pool.query(
    `SELECT ${REQUEST_FIELDS} ${REQUEST_JOINS}
     WHERE rv.status = 'PENDING' AND rv.start_time > NOW()
       AND ($1::uuid IS NULL OR rs.responsible_admin_id = $1)
     ORDER BY rv.start_time`,
    [scope === 'mine' ? req.userId : null],
  );
  res.json(rows);
});

router.get('/recent', async (req, res) => {
  const { rows } = await pool.query(
    `SELECT ${REQUEST_FIELDS}, ad.decision, ad.reason, ad.decided_at,
       adm.full_name AS administrator_name
     ${REQUEST_JOINS}
     JOIN approval_decisions ad ON ad.reservation_id = rv.reservation_id
     JOIN users adm ON adm.user_id = ad.administrator_id
     ORDER BY ad.decided_at DESC
     LIMIT $1`,
    [RECENT_LIMIT],
  );
  res.json(rows);
});

// Rulează decizia și răspunde cu cererea actualizată sau cu eroarea.
async function respond(req, res, decision, reason) {
  const { id } = req.params;
  if (!UUID_RE.test(id)) {
    return res.status(400).json({ error: 'id invalid (trebuie să fie un UUID)' });
  }
  const result = await withTransaction((client) => decide(client, {
    reservationId: id,
    adminId: req.userId,
    decision,
    reason,
  }));
  if (result.error) {
    return res.status(result.status).json({ error: result.error });
  }
  const { rows } = await pool.query(
    `SELECT ${REQUEST_FIELDS} ${REQUEST_JOINS} WHERE rv.reservation_id = $1`,
    [id],
  );
  res.json(rows[0]);
}

router.post('/:id/approve', (req, res) =>
  respond(req, res, DECISIONS.APPROVED, null));

router.post('/:id/reject', (req, res) => {
  const reason = String(req.body?.reason || '').trim();
  if (reason.length < 3) {
    return res.status(400).json({
      error: 'Scrie motivul respingerii (cel puțin 3 caractere).',
    });
  }
  if (reason.length > MAX_REASON) {
    return res.status(400).json({
      error: `Motivul poate avea cel mult ${MAX_REASON} de caractere.`,
    });
  }
  return respond(req, res, DECISIONS.REJECTED, reason);
});

module.exports = router;
