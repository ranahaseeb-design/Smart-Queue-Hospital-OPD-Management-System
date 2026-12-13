'use strict';
/**
 * Waiting-room board (GET /display, FR-05) and the forecast / model status banner
 * (GET /admin/forecast-status, FR-17 / FR-22).
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { createContext } = require('./helpers');

let ctx;
let admin;
let doctorToken;
let room;

before(async () => {
  ctx = await createContext('display');
  admin = await ctx.login('admin');
  doctorToken = await ctx.login('doctor1');
  room = (await ctx.api.get('/staff/service-points', doctorToken)).body.find((s) => s.type === 'OPD');
  // A few patients in Room 1 so the board has a "next" list.
  const load = await ctx.api.post('/demo/load-queue', doctorToken, { doctorId: room.doctorId, count: 4 });
  assert.equal(load.status, 201, JSON.stringify(load.body));
});
after(async () => {
  await ctx.close();
});

test('waiting-room board: token numbers per room and counter, no patient names, branch-scoped', async () => {
  const board = await ctx.api.get('/display', null);
  assert.equal(board.status, 200, JSON.stringify(board.body));
  assert.equal(board.body.branch.name, 'Model Town');
  const types = board.body.servicePoints.map((s) => s.type);
  assert.deepEqual(types, [...types].sort((a, b) => ['OPD', 'LAB', 'PHARMACY'].indexOf(a) - ['OPD', 'LAB', 'PHARMACY'].indexOf(b)));
  const opd = board.body.servicePoints.find((s) => s.id === room.id);
  assert.ok(opd.doctorName && opd.next.length <= 3 && opd.waiting >= opd.next.length);
  assert.ok(board.body.departments.length > 0);
  // No patient data: only these fields exist on the board (doctor names are public room labels).
  const allowed = {
    servicePoint: ['id', 'name', 'type', 'departmentName', 'doctorName', 'nowServing', 'next', 'waiting', 'estimatedWaitMinutes', 'estimateModelVersion'],
    serving: ['displayNumber', 'status', 'calledAt'],
    next: ['displayNumber', 'priorityLevel', 'fromAppointment'],
  };
  for (const sp of board.body.servicePoints) {
    assert.deepEqual(Object.keys(sp).sort(), [...allowed.servicePoint].sort());
    if (sp.nowServing) assert.deepEqual(Object.keys(sp.nowServing).sort(), [...allowed.serving].sort());
    for (const n of sp.next) assert.deepEqual(Object.keys(n).sort(), [...allowed.next].sort());
  }
  assert.doesNotMatch(JSON.stringify(board.body), /patient|phone|email/i);

  // Public: a TV opens it without signing in; any active branch can be chosen.
  const anon = await ctx.api.get('/display', null);
  assert.equal(anon.status, 200);
  assert.equal(anon.body.branch.name, 'Model Town');
  assert.equal(anon.body.branches.length, 3);
  // Address and coordinates for the product page's branch cards and directions links.
  assert.ok(anon.body.branches.every((b) => b.address && Number.isFinite(b.latitude) && Number.isFinite(b.longitude)));
  assert.ok(anon.body.departments.every((d) => typeof d.specialty === 'string'));
  const gulberg = anon.body.branches.find((b) => b.name === 'Gulberg');
  const other = await ctx.api.get(`/display?branchId=${gulberg.id}`, null);
  assert.equal(other.status, 200);
  assert.equal(other.body.branch.name, 'Gulberg');
  assert.equal((await ctx.api.get('/display?branchId=999', null)).status, 404);
});

test('forecast status reports the engine of the current forecasts and the AI availability', async () => {
  assert.equal((await ctx.api.post('/admin/forecasts/run', admin, {})).status, 200);
  const res = await ctx.api.get('/admin/forecast-status', admin);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.aiAvailable, false); // AI service is down in tests
  assert.ok(res.body.forecast && ['ai', 'baseline'].includes(res.body.forecast.source));
  assert.equal(res.body.forecast.engine, 'Seasonal baseline (fallback: AI service unavailable)');
  assert.equal(res.body.forecast.isRandomForest, false);
  assert.equal(res.body.waitModel, null);
});
