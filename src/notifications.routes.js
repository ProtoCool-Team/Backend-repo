// Notificările utilizatorului curent (clopoțelul din bara de sus și
// panoul din „Rezervările mele”).
//   GET  /api/v1/me/notifications?unread=true&limit=20 – ultimele notificări
//   GET  /api/v1/me/notifications/unread-count         – { count }
//   POST /api/v1/me/notifications/read-all             – le marchează pe toate
//        (cu { up_to: id }: doar pe cele până la ea inclusiv)
//   POST /api/v1/me/notifications/{id}/read            – marchează una
const express = require('express');
const pool = require('./db');
const { currentUser, UUID_RE } = require('./current-user');

const router = express.Router();
router.use(currentUser);

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 50;

const COLUMNS = `notification_id, reservation_id, type, message,
  sent_at, read_at`;

router.get('/', async (req, res) => {
  const { unread = 'false', limit = String(DEFAULT_LIMIT) } = req.query;
  const errors = [];
  if (!['true', 'false'].includes(unread)) {
    errors.push('unread trebuie să fie true sau false');
  }
  const max = Number(limit);
  if (!Number.isInteger(max) || max < 1 || max > MAX_LIMIT) {
    errors.push(`limit trebuie să fie un număr între 1 și ${MAX_LIMIT}`);
  }
  if (errors.length) return res.status(400).json({ errors });

  const { rows } = await pool.query(
    `SELECT ${COLUMNS} FROM notifications
     WHERE user_id = $1 AND ($2::boolean = false OR read_at IS NULL)
     ORDER BY sent_at DESC, notification_id DESC
     LIMIT $3`,
    [req.userId, unread === 'true', max],
  );
  res.json(rows);
});

router.get('/unread-count', async (req, res) => {
  const { rows } = await pool.query(
    `SELECT COUNT(*)::int AS count FROM notifications
     WHERE user_id = $1 AND read_at IS NULL`,
    [req.userId],
  );
  res.json(rows[0]);
});

// up_to = cea mai nouă notificare afișată. Una sosită după ultima
// reîncărcare rămâne necitită, pentru că utilizatorul n-a văzut-o.
router.post('/read-all', async (req, res) => {
  const upTo = req.body?.up_to ?? null;
  if (upTo !== null && !UUID_RE.test(upTo)) {
    return res.status(400).json({ error: 'up_to invalid (trebuie să fie un UUID)' });
  }
  const { rows: [r] } = await pool.query(
    `WITH anchor AS (
       SELECT sent_at, notification_id FROM notifications
       WHERE notification_id = $2 AND user_id = $1
     ), marked AS (
       UPDATE notifications SET read_at = NOW()
       WHERE user_id = $1 AND read_at IS NULL
         AND ($2::uuid IS NULL OR
           (sent_at, notification_id) <= (SELECT sent_at, notification_id FROM anchor))
       RETURNING 1
     )
     SELECT (SELECT COUNT(*) FROM anchor)::int AS found,
       (SELECT COUNT(*) FROM marked)::int AS updated`,
    [req.userId, upTo],
  );
  if (upTo && !r.found) {
    return res.status(404).json({ error: 'Notificarea nu a fost găsită' });
  }
  res.json({ updated: r.updated });
});

router.post('/:id/read', async (req, res) => {
  const { id } = req.params;
  if (!UUID_RE.test(id)) {
    return res.status(400).json({ error: 'id invalid (trebuie să fie un UUID)' });
  }
  // COALESCE: o notificare deja citită își păstrează ora citirii.
  const { rows } = await pool.query(
    `UPDATE notifications SET read_at = COALESCE(read_at, NOW())
     WHERE notification_id = $1 AND user_id = $2
     RETURNING ${COLUMNS}`,
    [id, req.userId],
  );
  if (!rows.length) {
    return res.status(404).json({ error: 'Notificarea nu a fost găsită' });
  }
  res.json(rows[0]);
});

module.exports = router;
