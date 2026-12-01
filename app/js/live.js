import { api } from './api.js';

/**
 * Live screens: one poller for the whole page, shared by every screen.
 *
 * A screen says which module it is showing and what to do when that module
 * moves; this asks the server what has changed since it last asked, and calls
 * only the screens that care. Nothing here fetches records itself — the
 * screen reloads its own data, exactly as it does when you press a button —
 * so there is one way for a list to be built, not two.
 *
 * Three things keep it cheap:
 *   - a hidden tab asks nothing at all, and asks immediately on returning;
 *   - an idle tab slows from seconds to half a minute, and speeds up again
 *     the moment the keyboard or pointer is touched;
 *   - a failed request backs off instead of hammering a server that is down.
 *
 * It is deliberately not a socket: the API runs as a Vercel function with a
 * fifteen-second ceiling and cannot hold a connection open. See
 * src/routes/changes.js.
 */

const ACTIVE_MS = 6000;        // asking while someone is working
const IDLE_MS = 30000;         // ... and once they have stopped
const IDLE_AFTER_MS = 120000;  // what counts as having stopped
const MAX_BACKOFF_MS = 120000;

const watchers = new Map();    // module -> Set<handler>
let cursor = null;
let timer = null;
let polling = false;
let failures = 0;
let lastActivity = Date.now();
let started = false;

const idle = () => Date.now() - lastActivity > IDLE_AFTER_MS;

function delay() {
  if (failures) return Math.min(ACTIVE_MS * 2 ** failures, MAX_BACKOFF_MS);
  return idle() ? IDLE_MS : ACTIVE_MS;
}

function schedule(ms = delay()) {
  clearTimeout(timer);
  if (!started || document.hidden) return;
  timer = setTimeout(poll, ms);
}

async function poll() {
  if (polling || document.hidden || !started) return;
  polling = true;
  try {
    const { data } = await api.get('/api/changes', cursor ? { cursor } : {});
    cursor = data.cursor;
    failures = 0;
    if (!data.start) announce(data.modules || {});
  } catch {
    // A lost session is handled by api.js, which sends the page to sign in.
    // Anything else is a hiccup: wait longer and try again.
    failures = Math.min(failures + 1, 5);
  } finally {
    polling = false;
    schedule();
  }
}

function announce(modules) {
  for (const [module, count] of Object.entries(modules)) {
    for (const handler of watchers.get(module) || []) {
      try { handler(count); } catch (error) { console.error('[live]', module, error); }
    }
  }
}

/**
 * Calls `handler` when `module` changes. Returns a function that stops it.
 * Several screens may watch the same module; each gets its own handler.
 */
export function watch(module, handler) {
  if (!module) return () => {};
  if (!watchers.has(module)) watchers.set(module, new Set());
  watchers.get(module).add(handler);
  return () => {
    watchers.get(module)?.delete(handler);
    if (!watchers.get(module)?.size) watchers.delete(module);
  };
}

/** Drops every watcher. The router calls this before it draws a new screen. */
export function releaseWatchers() {
  watchers.clear();
}

/** Whether anything is already watching a module. */
export const isWatched = module => Boolean(watchers.get(module)?.size);

/**
 * Redraws a whole screen when any of `modules` changes.
 *
 * Screens built on resourceScreen refresh their table in place and do not
 * need this; it is for the ones that draw themselves. Several changes
 * arriving together still produce one redraw, a redraw waits until the
 * person is not mid-edit, and a screen they have navigated away from is
 * never redrawn.
 */
export function redrawOn(modules, container, rerender, { settle = 600 } = {}) {
  let queued = false;
  const run = () => {
    if (queued) return;
    queued = true;
    setTimeout(async () => {
      queued = false;
      if (!container.isConnected) return;
      if (busy()) { run(); return; }
      try { await rerender(); } catch (error) { console.error('[live] redraw failed', error); }
    }, settle);
  };
  for (const module of modules) if (module) watch(module, run);
}

/** Asks now rather than on the next tick — after saving, or on coming back. */
export function pollNow() {
  if (!started) return;
  failures = 0;
  clearTimeout(timer);
  poll();
}

/**
 * Starts the poller. The first answer only establishes where 'now' is, so a
 * page that has just loaded its data is not told to load it again.
 */
export function startLive() {
  if (started) return;
  started = true;

  const touched = () => { lastActivity = Date.now(); };
  for (const event of ['pointerdown', 'keydown', 'wheel']) {
    window.addEventListener(event, touched, { passive: true });
  }

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      clearTimeout(timer);
    } else {
      // Away for a while, so whatever is on screen is the stalest it will be.
      touched();
      pollNow();
    }
  });

  poll();
}

/** True when a reload now would interrupt something the person is doing. */
export function busy() {
  if (document.querySelector('.modal-backdrop')) return true;
  const active = document.activeElement;
  if (!active) return false;
  return ['INPUT', 'SELECT', 'TEXTAREA'].includes(active.tagName);
}
