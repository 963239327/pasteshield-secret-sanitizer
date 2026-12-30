'use strict';

// scripts/marketplace-report.mjs (#162): the daily table, and failing loudly instead of printing zeros.

var test = require('node:test');
var assert = require('node:assert/strict');

function load() { return import('../scripts/marketplace-report.mjs'); }

function stat(day, views, installs, uninstalls) {
  return { statisticDate: day + 'T00:00:00Z', counts: { webPageViews: views, installCount: installs, uninstallCount: uninstalls } };
}

test('sums a day\'s versions, skips days outside the range and marks days without a record', async function () {
  var report = await load();
  var table = report.dailyTable({ dailyStats: [stat('2026-12-15', 3, 1, 0), stat('2026-12-15', 2, 0, 1), stat('2026-12-17', 0, 0, 0), stat('2026-12-01', 9, 9, 9)] },
    '2026-12-15', '2026-12-17');
  assert.deepEqual(table.split('\n').slice(2), ['| 2026-12-15 | 5 | 1 | 1 |', '| 2026-12-16 | — | — | — |', '| 2026-12-17 | 0 | 0 | 0 |', '| **Total** | 5 | 1 | 1 |']);
});

test('a changed format or a missing series is an error', async function () {
  var report = await load();
  assert.throws(function () { report.dailyTable({}, '2026-12-15', '2026-12-15'); }, /format changed/);
  assert.throws(function () { report.dailyTable({ dailyStats: [{ statisticDate: '2026-12-15', counts: { webPageViews: 1 } }] }, '2026-12-15', '2026-12-15'); },
    /installCount, uninstallCount/);
});

test('a signed-out session, an account without access or a refused request is an error', async function () {
  var report = await load();
  function page(url, answer, text) {
    return { goto: async function (hub) { this.at = url || hub; }, waitForTimeout: async function () {}, url: function () { return this.at; }, evaluate: async function (fn, arg) { return arg ? answer : text || 'Reports'; } };
  }
  await assert.rejects(report.readStats(page('https://login.live.com/oauth'), 3), /Signed out.*login\.live\.com/);
  await assert.rejects(report.readStats(page('', null, 'Azure DevOps\n401 - Uh-oh, you do not have access.\nYour account'), 3), /cannot open the craftleaf-studio publisher hub \(401 - Uh-oh/);
  await assert.rejects(report.readStats(page('', { status: 401, type: 'application/json', body: '{}' }), 3), /answered 401/);
  await assert.rejects(report.readStats(page('', { status: 200, type: 'text/html', body: '<html>' }), 3), /text\/html/);
  assert.deepEqual(await report.readStats(page('', { status: 200, type: 'application/json; charset=utf-8', body: '{"dailyStats":[]}' }), 3), { dailyStats: [] });
});
