'use strict';
/**
 * Vercel serverless entry point for the whole API.
 *
 * Vercel runs this file as a function rather than starting a server, so the
 * Express app is what gets handed back. `src/server.js` only calls `listen()`
 * when it is the process entry point, which it is for `npm start` and is not
 * here.
 *
 * Why one function and a rewrite, rather than `api/[...path].js`:
 * outside Next.js, Vercel's file-system routing treats a catch-all API file
 * as ONE path segment. `/api/health` reached it; `/api/auth/login` did not,
 * and fell through to Vercel's own 404 ("The page could not be found")
 * without this code ever running. The rewrite in `vercel.json` sends every
 * `/api/...` path here instead, however deep it is.
 *
 * The rewrite carries the original path in `__vpath` so the URL can be put
 * back the way the browser sent it, because Express has to match the real
 * path — `/api/auth/login`, not `/api`. It is idempotent: if the platform
 * already preserved the path, rebuilding it from `__vpath` produces the same
 * URL, so this is safe in both local and deployed runs.
 *
 * The pages and their assets are NOT served from here. `vite build` writes
 * them to dist/, which Vercel serves from its CDN, so a stylesheet never
 * costs a function invocation.
 */
const { app } = require('../src/server');

/** Rebuilds the request URL the browser asked for, and drops the marker. */
function restorePath(requestUrl) {
  const url = new URL(requestUrl || '/api', 'http://vercel.internal');
  const carried = url.searchParams.get('__vpath');
  if (carried === null) return requestUrl;

  url.searchParams.delete('__vpath');
  const query = url.searchParams.toString();
  const path = carried ? `/api/${carried}` : '/api';
  return query ? `${path}?${query}` : path;
}

module.exports = (req, res) => {
  req.url = restorePath(req.url);
  return app(req, res);
};

// The app itself, for tests and for anything that wants to mount it directly.
module.exports.app = app;
module.exports.restorePath = restorePath;
