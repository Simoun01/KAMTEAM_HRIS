'use strict';
/** An error whose message and status are safe to send to the browser. */
class HttpError extends Error {
  constructor(status, message, details) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.details = details;
  }
}
const badRequest   = (m = 'Invalid request', d)      => new HttpError(400, m, d);
const unauthorized = (m = 'Authentication required') => new HttpError(401, m);
const forbidden    = (m = 'Permission denied')       => new HttpError(403, m);
const notFound     = (m = 'Not found')               => new HttpError(404, m);
const conflict     = (m = 'Conflict')                => new HttpError(409, m);
const tooLarge     = (m = 'Payload too large')       => new HttpError(413, m);
const tooMany      = (m = 'Too many requests')       => new HttpError(429, m);

/**
 * Turns a PostgREST / Postgres error into an HTTP one. Postgres is where the
 * rules live, so its SQLSTATE is the authority on what went wrong.
 */
function fromPostgrest(error, fallbackMessage = 'Request failed') {
  if (!error) return null;
  const code = String(error.code || '');
  const message = String(error.message || fallbackMessage);
  if (code === '42501' || code === 'PGRST301' || /row-level security/i.test(message)) {
    return new HttpError(403, /permission denied for/i.test(message)
      ? message.replace(/^.*?permission denied/i, 'Permission denied')
      : 'Permission denied for this record');
  }
  if (code === '23505') return new HttpError(409, message.replace(/^.*duplicate key[^:]*:?\s*/i, '') || 'Duplicate record');
  if (code === '23503') return new HttpError(409, 'Related record is missing or still in use');
  if (code === '23514' || code === '22023' || code === '22P02' || code === '22007') return new HttpError(400, message);
  if (code === 'P0002' || code === 'PGRST116') return new HttpError(404, message || 'Not found');
  return new HttpError(500, message);
}
module.exports = { HttpError, badRequest, unauthorized, forbidden, notFound, conflict, tooLarge, tooMany, fromPostgrest };
