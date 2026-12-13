'use strict';
/**
 * GET /api/display?branchId=  Public waiting-room board (FR-05). Mounted before authentication
 * in app.js so a lobby TV can open it without signing in. Token numbers only, no patient data.
 */
const { createRouter } = require('../utils/errors');
const v = require('../utils/validate');
const { getDb } = require('../db');
const displayService = require('../services/displayService');

const router = createRouter();

router.get('/display', async (req, res) => {
  const branchId = v.int(req.query.branchId, 'branchId', { min: 1 });
  res.json(await displayService.displayBoard(getDb(), branchId));
});

module.exports = router;
