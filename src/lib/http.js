'use strict';
const { HttpError, fromPostgrest } = require('./errors');

/** Wraps an async route so a rejected promise reaches the error handler. */
const asyncRoute = handler => (req, res, next) =>
  Promise.resolve(handler(req, res, next)).catch(next);

/** Unwraps a supabase-js result, raising a mapped HttpError on failure. */
function unwrap(result, fallbackMessage) {
  if (result.error) throw fromPostgrest(result.error, fallbackMessage);
  return result.data;
}

function clientIp(req) {
  const value = req.ip || req.socket?.remoteAddress || '';
  // Express gives ::ffff:127.0.0.1 for IPv4 over IPv6 sockets; inet casts
  // in Postgres are happier without the prefix.
  return value.startsWith('::ffff:') ? value.slice(7) : value;
}
const userAgent = req => String(req.headers['user-agent'] || '').slice(0, 400);

module.exports = { asyncRoute, unwrap, clientIp, userAgent, HttpError };
