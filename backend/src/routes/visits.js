'use strict';
/**
 * Visits: history (FR-19), feedback (FR-20) and linked LAB / PHARMACY tokens issued by staff
 * after a consultation (FR-04).
 */
const { createRouter } = require('../utils/errors');
const { getDb } = require('../db');
const v = require('../utils/validate');
const { requireRole } = require('../middleware/auth');
const visitService = require('../services/visitService');
const queueService = require('../services/queueService');

const router = createRouter();

router.get('/visits', requireRole('PATIENT'), async (req, res) => {
  res.json(await visitService.listVisits(getDb(), req.user.user_id));
});

router.post('/visits/:id/feedback', requireRole('PATIENT'), async (req, res) => {
  const body = req.body || {};
  const rating = v.int(body.rating, 'rating', { required: true, min: 1, max: 5 });
  const comment = v.str(body.comment, 'comment', { max: 1000 });
  res.status(201).json(await visitService.giveFeedback(getDb(), req.user, v.id(req.params.id), { rating, comment }));
});

router.post('/visits/:id/linked-tokens', requireRole('STAFF'), async (req, res) => {
  const body = req.body || {};
  const type = v.oneOf(body.type, 'type', ['LAB', 'PHARMACY'], { required: true });
  const servicePointId = v.int(body.servicePointId, 'servicePointId', { min: 1 });
  res.status(201).json(await queueService.issueLinkedToken(getDb(), req.user, v.id(req.params.id), { type, servicePointId }));
});

module.exports = router;
