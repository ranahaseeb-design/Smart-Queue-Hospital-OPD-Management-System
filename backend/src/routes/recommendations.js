'use strict';
/**
 * GET /recommendations?specialty=&lat=&lng=  Branch recommendation (FR-08, FR-09).
 * The patient's location is used in memory only to compute distances and is never stored (SR-18).
 */
const { createRouter, badRequest } = require('../utils/errors');
const { getDb } = require('../db');
const v = require('../utils/validate');
const recommendationService = require('../services/recommendationService');

const router = createRouter();

router.get('/recommendations', async (req, res) => {
  const specialty = v.str(req.query.specialty, 'specialty', { required: true, max: 80 });
  const lat = v.num(req.query.lat, 'lat', { min: -90, max: 90 });
  const lng = v.num(req.query.lng, 'lng', { min: -180, max: 180 });
  if ((lat === null) !== (lng === null)) throw badRequest('Provide both lat and lng, or neither');
  const excludeDoctorId = v.int(req.query.excludeDoctorId, 'excludeDoctorId', { min: 1 });
  res.json(await recommendationService.recommend(getDb(), { specialty, lat, lng, excludeDoctorId, user: req.user }));
});

module.exports = router;
