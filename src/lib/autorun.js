'use strict';
/**
 * Background work driven by ordinary traffic, rather than by a scheduler.
 *
 * Every HR tab asks /api/changes what has moved every few seconds, to keep
 * the screens live. That heartbeat is what drives payroll generation: when a
 * period has finished, the next poll from anybody closes it off, and the rows
 * appear on the screen of whoever is looking.
 *
 * Two guards keep it free. This process will not ask more than once every few
 * minutes, so almost every poll skips it without a single query; and the
 * database keeps its own marker and an advisory lock, which is what actually
 * decides, because a serverless deployment has many processes and none of
 * them can see the others' timers.
 *
 * Nothing here ever fails a request. A poll that cannot run the check is
 * still a perfectly good poll, and the next one will try again.
 */
const { adminClient } = require('./supabase');

/** How long this process waits before asking the database again. */
const ASK_EVERY_MS = 60 * 1000;

/** How long the database waits before actually looking at payroll. */
const CHECK_EVERY_MINUTES = 10;

let nextAsk = 0;
let inFlight = null;

async function ask() {
  const { data, error } = await adminClient()
    .rpc('payroll_autorun', { p_interval_minutes: CHECK_EVERY_MINUTES });
  if (error) throw new Error(error.message);
  if (data?.generated) {
    console.info('[autorun] payroll generated:', JSON.stringify(data.cadences || data));
  }
  return data;
}

/**
 * Lets payroll close itself off, if it is due. Returns straight away on the
 * calls in between, and never throws.
 */
function maybeCloseDuePayroll() {
  const now = Date.now();
  if (now < nextAsk) return Promise.resolve(null);
  nextAsk = now + ASK_EVERY_MS;

  // One call at a time within this process, so a burst of polls arriving
  // together produces one question rather than a dozen.
  if (inFlight) return inFlight;
  inFlight = ask()
    .catch(error => {
      // Worth knowing about, never worth failing a request over.
      console.error('[autorun] payroll check failed:', error.message);
      return null;
    })
    .finally(() => { inFlight = null; });
  return inFlight;
}

module.exports = { maybeCloseDuePayroll, ASK_EVERY_MS, CHECK_EVERY_MINUTES };
