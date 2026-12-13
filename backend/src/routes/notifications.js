'use strict';
/** In-app notifications of the signed-in user (FR-11). */
const { createRouter } = require('../utils/errors');
const { getDb } = require('../db');
const notificationService = require('../services/notificationService');

const router = createRouter();

router.get('/notifications', async (req, res) => {
  res.json(await notificationService.listForUser(getDb(), req.user.user_id));
});

router.post('/notifications/read-all', async (req, res) => {
  await notificationService.markAllRead(getDb(), req.user.user_id);
  res.json({ ok: true });
});

module.exports = router;
