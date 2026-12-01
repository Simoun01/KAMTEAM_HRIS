'use strict';
/**
 * The scheduled jobs the host's cron calls.
 *
 * Vercel runs the entries in vercel.json's "crons" as plain GET requests to
 * this application, carrying CRON_SECRET as a bearer token. There is no
 * session behind them, so each route checks that token and nothing else is
 * allowed in: the work is done by a database function the service role may
 * call and a signed-in user may not.
 *
 * Every job here must be safe to run twice. A scheduler retries, a deploy
 * can overlap a run, and a missed day is caught up the next day — so
 * "already done" has to be an ordinary answer rather than a duplicate.
 */
const crypto = require('crypto');
const express = require('express');
const config = require('../config/env');
const { adminClient } = require('../lib/supabase');
const { asyncRoute, unwrap } = require('../lib/http');
const { HttpError } = require('../lib/errors');
const { recordSecurityEvent } = require('../lib/audit');

const router = express.Router();

/** Constant-time compare, so a wrong token cannot be found a byte at a time. */
function tokenMatches(presented, expected) {
  const a = Buffer.from(String(presented || ''));
  const b = Buffer.from(String(expected || ''));
  if (!a.length || a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

async function requireScheduler(req, res, next) {
  try {
    // No secret configured means the scheduler is not set up, and a job that
    // writes payroll is not something to leave open in the meantime.
    if (!config.cronSecret) {
      throw new HttpError(503, 'Scheduled jobs are not configured on this deployment.');
    }
    const header = req.get('authorization') || '';
    const presented = header.startsWith('Bearer ') ? header.slice(7) : '';
    if (!tokenMatches(presented, config.cronSecret)) {
      await recordSecurityEvent(req, 'scheduled_job_refused', {
        severity: 'high', actorEmail: 'scheduler', detail: { path: req.originalUrl }
      });
      throw new HttpError(401, 'Not the scheduler.');
    }
    next();
  } catch (error) { next(error); }
}

/**
 * Closes off a finished payroll period.
 *
 * Called once a day; the database decides whether anything is due, because
 * only it knows the cadence, when the last period ended and whether the
 * rows already exist. Most days it answers "not due yet" and writes nothing.
 */
router.get('/payroll', requireScheduler, asyncRoute(async (req, res) => {
  const data = unwrap(
    await adminClient().rpc('run_scheduled_payroll', {}),
    'The scheduled payroll run failed'
  );
  if (data?.ran) {
    await recordSecurityEvent(req, 'scheduled_payroll_generated', {
      severity: 'info', actorEmail: 'scheduler', detail: data
    });
  }
  res.set('Cache-Control', 'no-store');
  res.json({ data });
}));

module.exports = router;
module.exports.tokenMatches = tokenMatches;
