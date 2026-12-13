'use strict';
/**
 * Visit history (FR-19) and patient feedback (FR-20).
 * A visit is one patient's attendance at a branch on one day; it groups the OPD token and any
 * linked LAB / PHARMACY tokens. Feedback is allowed once per visit, after a completed consultation.
 */
const time = require('../utils/time');
const { badRequest, conflict, forbidden, notFound, isUniqueViolation } = require('../utils/errors');
const { models, sess, byIds, insertOne } = require('../db');
const fb = require('./featureBuilder');
const scheduleService = require('./scheduleService');

const { Visit, Branch, Token, ServicePoint, Feedback } = models;

/** The patient's visits, newest first, with their tokens and feedback. */
async function listVisits(db, patientId) {
  const visitDocs = await Visit.find({ patient_id: patientId })
    .sort({ visit_date: -1, _id: -1 })
    .limit(200)
    .session(sess(db))
    .lean();
  const branchNames = await byIds(db, Branch, visitDocs.map((x) => x.branch_id), { name: 1 });
  const visits = visitDocs
    .filter((x) => branchNames.has(x.branch_id))
    .map((x) => ({ ...x, visit_id: x._id, branch_name: branchNames.get(x.branch_id).name }));
  const out = [];
  for (const visit of visits) {
    const tokenDocs = await Token.find({ visit_id: visit.visit_id }).sort({ issued_at: 1, _id: 1 }).session(sess(db)).lean();
    const sps = await byIds(db, ServicePoint, tokenDocs.map((t) => t.service_point_id), { name: 1 });
    const doctors = await scheduleService.getDoctors(db, tokenDocs.map((t) => t.doctor_id).filter(Boolean));
    const tokens = tokenDocs
      .filter((t) => sps.has(t.service_point_id))
      .map((t) => ({
        ...t,
        token_id: t._id,
        doctor_name: t.doctor_id && doctors.has(t.doctor_id) ? doctors.get(t.doctor_id).full_name : null,
        sp_name: sps.get(t.service_point_id).name,
      }));
    const feedback = await Feedback.findOne({ visit_id: visit.visit_id }, { rating: 1, comment: 1 }).session(sess(db)).lean();
    const hasCompleted = tokens.some((t) => t.status === 'COMPLETED');
    out.push({
      id: visit.visit_id,
      visitDate: time.toApiDate(visit.visit_date),
      status: visit.status,
      branch: { id: visit.branch_id, name: visit.branch_name },
      tokens: tokens.map((t) => ({
        id: t.token_id,
        displayNumber: fb.displayNumber(t.queue_type, t.token_number),
        queueType: t.queue_type,
        status: t.status,
        issuedAt: time.toApi(t.issued_at),
        calledAt: time.toApi(t.called_at),
        completedAt: time.toApi(t.completed_at),
        doctorName: t.doctor_name || null,
        servicePointName: t.sp_name,
      })),
      feedback: feedback ? { rating: Number(feedback.rating), comment: feedback.comment } : null,
      canGiveFeedback: hasCompleted && !feedback,
    });
  }
  return out;
}

/** Store the rating (1-5) and comment of a completed visit. */
async function giveFeedback(db, user, visitId, { rating, comment }) {
  const visit = await Visit.findById(visitId, { patient_id: 1 }).session(sess(db)).lean();
  if (!visit) throw notFound('Visit not found');
  if (visit.patient_id !== user.user_id) throw forbidden('This is not your visit');
  const completed = await Token.exists({ visit_id: visitId, status: 'COMPLETED' }).session(sess(db));
  if (!completed) throw badRequest('Feedback can only be given after a completed consultation');
  const existing = await Feedback.exists({ visit_id: visitId }).session(sess(db));
  if (existing) throw conflict('Feedback has already been given for this visit');
  try {
    // The unique index uq_feedback_visit settles a simultaneous second submission (-> 409).
    const insertId = await insertOne(db, Feedback, { visit_id: visitId, rating, comment, created_at: time.nowDb() });
    return { id: insertId, rating, comment };
  } catch (err) {
    if (isUniqueViolation(err)) throw conflict('Feedback has already been given for this visit');
    throw err;
  }
}

module.exports = { listVisits, giveFeedback };
