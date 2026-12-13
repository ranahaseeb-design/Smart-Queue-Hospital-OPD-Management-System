'use strict';
/**
 * Notification Service (FR-11). Every notification is stored as an IN_APP row and pushed to the
 * user's socket room; the web app shows it in the notification list and, when the patient has
 * allowed it, as a browser notification. E-mail is sent as well when SMTP_HOST is configured
 * and the user has an e-mail address. Each channel's outcome is stored (status SENT / FAILED).
 */
const config = require('../config');
const time = require('../utils/time');
const realtime = require('./realtime');
const { models, sess, insertOne } = require('../db');

const { Notification, User } = models;

let mailTransport = null;

function getMailTransport() {
  if (!config.smtp.host) return null;
  if (mailTransport) return mailTransport;
  const nodemailer = require('nodemailer');
  mailTransport = nodemailer.createTransport({
    host: config.smtp.host,
    port: config.smtp.port,
    secure: config.smtp.secure,
    auth: config.smtp.user ? { user: config.smtp.user, pass: config.smtp.pass } : undefined,
  });
  return mailTransport;
}

/** Send one e-mail. Returns false when e-mail is not configured. */
async function sendEmail(to, subject, text) {
  const transport = getMailTransport();
  if (!transport || !to) return false;
  await transport.sendMail({ from: config.smtp.from, to, subject, text });
  return true;
}

/** Store one notification row; returns its id. */
async function logChannel(db, userId, tokenId, channel, message, status) {
  return insertOne(db, Notification, {
    user_id: userId,
    token_id: tokenId || null,
    channel,
    message,
    sent_at: time.nowDb(),
    status,
    is_read: false,
  });
}

/**
 * Notify a user: always in-app (stored + pushed live), plus e-mail when asked for and configured.
 * @param {{ tokenId?: number|null, message: string, email?: boolean, subject?: string }} opts
 */
async function notify(db, userId, { tokenId = null, message, email = false, subject = 'Smart OPD notification' }) {
  const text = String(message).slice(0, 255);
  const id = await logChannel(db, userId, tokenId, 'IN_APP', text, 'SENT');
  realtime.emitNotification(userId, { id, message: text, tokenId: tokenId || null });

  // E-mail runs in the background so it never slows down the API.
  if (email && config.smtp.host) {
    setImmediate(() => {
      sendEmailNotification(db, userId, tokenId, text, subject).catch((err) =>
        console.warn(`[notifications] e-mail failed: ${err.message}`)
      );
    });
  }
  return id;
}

async function sendEmailNotification(db, userId, tokenId, text, subject) {
  const user = await User.findById(userId, { email: 1 }).session(sess(db)).lean();
  if (!user || !user.email) return;
  try {
    await sendEmail(user.email, subject, text);
    await logChannel(db, userId, tokenId, 'EMAIL', text, 'SENT');
  } catch (err) {
    await logChannel(db, userId, tokenId, 'EMAIL', text, 'FAILED');
  }
}

/** Has an IN_APP notification starting with `prefix` already been sent for this token? */
async function alreadySent(db, tokenId, prefix) {
  const escaped = String(prefix).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const row = await Notification.exists({
    token_id: tokenId,
    channel: 'IN_APP',
    message: { $regex: `^${escaped}`, $options: 'i' }, // SQL LIKE 'prefix%' (case-insensitive)
  }).session(sess(db));
  return Boolean(row);
}

async function listForUser(db, userId, limit = 100) {
  const rows = await Notification.find({ user_id: userId, channel: 'IN_APP' })
    .sort({ _id: -1 })
    .limit(Number(limit) | 0)
    .session(sess(db))
    .lean();
  return rows.map((r) => ({
    id: r._id,
    tokenId: r.token_id,
    channel: r.channel,
    message: r.message,
    sentAt: time.toApi(r.sent_at),
    isRead: Boolean(r.is_read),
  }));
}

async function markAllRead(db, userId) {
  await Notification.updateMany({ user_id: userId, is_read: false }, { $set: { is_read: true } }, { session: sess(db) });
}

module.exports = { notify, sendEmail, alreadySent, listForUser, markAllRead };
