'use strict';
/**
 * Waiting-room board data (FR-05) for the public /display page and the product page.
 * A TV in the waiting area opens it without signing in, so it returns only what a waiting-room
 * screen shows: token numbers, room / counter and doctor names, queue sizes and estimated waits.
 * Never patient names or other personal data.
 */
const time = require('../utils/time');
const { notFound } = require('../utils/errors');
const { models, sess } = require('../db');
const fb = require('./featureBuilder');
const scheduleService = require('./scheduleService');
const queueService = require('./queueService');
const predictionService = require('./predictionService');

const { Branch, ServicePoint, Token, Department } = models;

const TYPE_ORDER = { OPD: 0, LAB: 1, PHARMACY: 2 };

/** Branch fields shown on public screens (lobby board, product page). */
function publicBranch(b) {
  const lat = Number(b.latitude);
  const lng = Number(b.longitude);
  return {
    id: b._id,
    name: b.name,
    address: b.address || null,
    latitude: Number.isFinite(lat) ? lat : null,
    longitude: Number.isFinite(lng) ? lng : null,
  };
}

/** Public board data: the requested branch, or the first active branch. */
async function displayBoard(db, requestedBranchId = null, now = time.clock.now()) {
  const activeBranches = await Branch.find({ status: 'ACTIVE' }, { name: 1, address: 1, latitude: 1, longitude: 1 }).sort({ _id: 1 }).session(sess(db)).lean();
  if (!activeBranches.length) throw notFound('No active branch');
  const branch = requestedBranchId ? activeBranches.find((b) => b._id === requestedBranchId) : activeBranches[0];
  if (!branch) throw notFound('Branch not found');
  const branchId = branch._id;
  const date = time.formatDate(now);
  const points = (await ServicePoint.find({ branch_id: branchId, is_active: true }).session(sess(db)).lean())
    .sort((a, b) => TYPE_ORDER[a.type] - TYPE_ORDER[b.type] || a.name.localeCompare(b.name, undefined, { numeric: true }));
  const tokens = await Token.find({ service_point_id: { $in: points.map((p) => p._id) }, token_date: date, status: { $in: ['WAITING', 'CALLED', 'IN_SERVICE'] } })
    .sort({ priority_level: -1, issued_at: 1, _id: 1 })
    .session(sess(db))
    .lean();
  const doctors = await scheduleService.doctorsToday(db, now);
  // Random Forest wait for a patient joining each doctor's queue now (Eq. 4.1 baseline as fallback).
  const accepting = doctors.filter((d) => d.branch_id === branchId && d.acceptingNow);
  const predictions = await predictionService.predictHypothetical(db, accepting, { now });

  const servicePoints = [];
  for (const sp of points) {
    const here = tokens.filter((t) => t.service_point_id === sp._id);
    const serving = here.filter((t) => t.status !== 'WAITING').sort((a, b) => new Date(b.called_at) - new Date(a.called_at))[0] || null;
    const waiting = here.filter((t) => t.status === 'WAITING');
    const doctor = sp.type === 'OPD' ? doctors.find((d) => d.session.servicePointId === sp._id) : null;
    const estimate = doctor && doctor.acceptingNow ? predictions.get(doctor.doctor_id) : null;
    servicePoints.push({
      id: sp._id,
      name: sp.name,
      type: sp.type,
      departmentName: doctor ? doctor.department_name : null,
      doctorName: doctor ? doctor.full_name : null,
      nowServing: serving
        ? { displayNumber: fb.displayNumber(serving.queue_type, serving.token_number), status: serving.status, calledAt: time.toApi(serving.called_at) }
        : null,
      next: waiting.slice(0, 3).map((t) => ({
        displayNumber: fb.displayNumber(t.queue_type, t.token_number),
        priorityLevel: t.priority_level,
        fromAppointment: Boolean(t.appointment_id),
      })),
      waiting: waiting.length,
      // OPD rooms: predicted wait for a new patient (null for counters / doctors not accepting).
      estimatedWaitMinutes: estimate ? Math.round(estimate.minutes) : null,
      estimateModelVersion: estimate ? estimate.modelVersion : null,
    });
  }

  const departments = [];
  const depts = await Department.find({ branch_id: branchId, is_active: true }).session(sess(db)).lean();
  for (const d of depts) {
    const c = await queueService.departmentCongestion(db, d._id, now);
    const waits = accepting.filter((x) => x.department_id === d._id).map((x) => predictions.get(x.doctor_id)?.minutes).filter((m) => m !== undefined);
    departments.push({
      departmentId: d._id,
      name: d.name,
      specialty: d.specialty,
      waiting: c.waiting,
      estimatedWaitMinutes: waits.length ? Math.round(Math.min(...waits)) : null,
      congestionLevel: c.level,
    });
  }

  return {
    branch: publicBranch(branch),
    branches: activeBranches.map(publicBranch),
    generatedAt: time.toApi(now),
    servicePoints,
    departments,
  };
}

module.exports = { displayBoard };
