'use strict';
/**
 * Vercel serverless entry point.
 *
 * Vercel runs this file as a function rather than starting a server, so it
 * exports the Express app itself. `src/server.js` only calls `listen()` when
 * it is the process entry point, which it is for `npm start` and is not here.
 *
 * `vercel.json` rewrites every path to this function, so the same app serves
 * the pages, the static files and the API in both places — one codebase, no
 * second routing table to keep in step.
 */
const { app } = require('../src/server');

module.exports = app;
