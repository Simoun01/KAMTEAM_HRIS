'use strict';
/**
 * The change feed behind live screens.
 *
 * Every row change in every module already lands in audit_logs, tagged with
 * the same module name the API and the permission matrix use, so nothing new
 * has to be written to know what moved. A page asks "what has changed since
 * this point?" every few seconds and refetches only the modules it is
 * showing. That is why no screen needs a manual refresh.
 *
 * Why polling rather than a socket: the API runs as a Vercel function with a
 * fifteen-second ceiling, so it cannot hold a connection open, and the
 * browser deliberately holds no Supabase credentials, so it cannot open one
 * to Supabase either. A small, cheap question asked on a timer is the honest
 * shape for this deployment, and the page cannot tell the difference.
 *
 * The cursor is the identity column of the two log tables, not a timestamp:
 * ids are monotonic, so nothing is missed or repeated when two changes share
 * a clock tick or when the server's clock moves.
 */
const express = require('express');
const { adminClient } = require('../lib/supabase');
const { asyncRoute, unwrap } = require('../lib/http');
const { requireAuth } = require('../middleware/auth');
const { maybeCloseDuePayroll } = require('../lib/autorun');

const router = express.Router();

/** How many audit rows one poll will look at. Past this, the client is told
 *  everything it can see has changed, which is correct and still cheap. */
const SCAN_LIMIT = 500;

/** Cursors are opaque to the browser: it stores the string and hands it back. */
const formatCursor = (audit, security) => `a${audit}.s${security}`;

function parseCursor(raw) {
  const match = /^a(\d+)\.s(\d+)$/.exec(String(raw || ''));
  if (!match) return null;
  return { audit: Number(match[1]), security: Number(match[2]) };
}

/** The newest id in each log, which is where a page with no cursor starts. */
async function latest(admin) {
  const [audit, security] = await Promise.all([
    admin.from('audit_logs').select('id').order('id', { ascending: false }).limit(1).maybeSingle(),
    admin.from('security_events').select('id').order('id', { ascending: false }).limit(1).maybeSingle()
  ]);
  return {
    audit: unwrap(audit, 'Could not read the change feed')?.id || 0,
    security: unwrap(security, 'Could not read the change feed')?.id || 0
  };
}

/**
 * GET /api/changes            -> a cursor to start from, nothing changed
 * GET /api/changes?cursor=... -> what changed since, and a new cursor
 *
 * The answer names only modules the caller may read, so it tells nobody
 * anything the next request would not have told them anyway.
 */
router.get('/changes', requireAuth, asyncRoute(async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const admin = adminClient();
  const since = parseCursor(req.query.cursor);

  // The heartbeat that keeps the screens live is also what lets payroll
  // close itself off: see src/lib/autorun.js. Almost every poll skips this
  // without a query, and a poll that cannot run it is still a good poll, so
  // the answer below never waits on it and never fails because of it.
  maybeCloseDuePayroll();

  if (!since) {
    const now = await latest(admin);
    return res.json({ data: { cursor: formatCursor(now.audit, now.security), modules: {}, start: true } });
  }

  const [auditRows, securityRows] = await Promise.all([
    admin.from('audit_logs').select('id, module')
      .gt('id', since.audit).order('id', { ascending: false }).limit(SCAN_LIMIT),
    admin.from('security_events').select('id')
      .gt('id', since.security).order('id', { ascending: false }).limit(1)
  ]);
  const audit = unwrap(auditRows, 'Could not read the change feed') || [];
  const security = unwrap(securityRows, 'Could not read the change feed') || [];

  const counts = new Map();
  for (const row of audit) {
    if (!row.module) continue;
    counts.set(row.module, (counts.get(row.module) || 0) + 1);
  }
  // The audit screen lists these very rows, so any of them is a change to it.
  if (audit.length) counts.set('audit', audit.length);
  if (security.length) counts.set('security', 1);

  // A module the caller may not read is left out entirely rather than
  // reported as zero: an empty answer and a hidden one look the same.
  const modules = {};
  await Promise.all([...counts].map(async ([module, count]) => {
    if (await req.auth.can(module, 'read')) modules[module] = count;
  }));

  res.json({
    data: {
      cursor: formatCursor(
        audit.length ? Math.max(since.audit, audit[0].id) : since.audit,
        security.length ? Math.max(since.security, security[0].id) : since.security
      ),
      modules,
      // The scan hit its ceiling, so the counts are a floor, not a total.
      truncated: audit.length >= SCAN_LIMIT
    }
  });
}));

module.exports = router;
// Exported for the tests: the cursor is the one piece of this with an
// invariant worth pinning down, and it needs no database to check.
module.exports.formatCursor = formatCursor;
module.exports.parseCursor = parseCursor;
module.exports.SCAN_LIMIT = SCAN_LIMIT;
