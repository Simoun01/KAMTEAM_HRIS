'use strict';
/**
 * Vercel serverless entry for everything under /api.
 *
 * A catch-all dynamic route rather than a rewrite: Vercel passes the original
 * request URL to it, so Express matches `/api/employees` as `/api/employees`
 * and there is no second routing table to keep in step with `src/server.js`.
 *
 * The pages and their assets are not served from here. `vite build` writes
 * them to dist/, which Vercel serves from its CDN, so a stylesheet never
 * costs a function invocation.
 */
const { app } = require('../src/server');

module.exports = app;
