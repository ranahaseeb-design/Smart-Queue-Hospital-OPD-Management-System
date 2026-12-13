'use strict';
/** Appointments (FR-10): free slots of a doctor, book, reschedule, cancel and check in. */
const { createRouter } = require('../utils/errors');
const { getDb } = require('../db');
const v = require('../utils/validate');
const { requireRole } = require('../middleware/auth');
const time = require('../utils/time');
const appointmentService = require('../services/appointmentService');

const router = createRouter();

router.get('/doctors/:id/slots', async (req, res) => {
  const date = v.date(req.query.date, 'date') || time.today();
  res.json(await appointmentService.listSlots(getDb(), v.id(req.params.id), date));
});

router.get('/appointments', requireRole('PATIENT'), async (req, res) => {
  res.json(await appointmentService.listForPatient(getDb(), req.user.user_id));
});

router.post('/appointments', requireRole('PATIENT'), async (req, res) => {
  const body = req.body || {};
  const doctorId = v.int(body.doctorId, 'doctorId', { required: true, min: 1 });
  const slot = v.dateTime(body.slotStart, 'slotStart', { required: true });
  res.status(201).json(await appointmentService.book(getDb(), req.user, doctorId, slot));
});

router.put('/appointments/:id', requireRole('PATIENT'), async (req, res) => {
  const slot = v.dateTime((req.body || {}).slotStart, 'slotStart', { required: true });
  res.json(await appointmentService.reschedule(getDb(), req.user, v.id(req.params.id), slot));
});

router.delete('/appointments/:id', requireRole('PATIENT'), async (req, res) => {
  res.json(await appointmentService.cancel(getDb(), req.user, v.id(req.params.id)));
});

router.post('/appointments/:id/check-in', requireRole('PATIENT'), async (req, res) => {
  res.status(201).json(await appointmentService.checkIn(getDb(), req.user, v.id(req.params.id)));
});

module.exports = router;
