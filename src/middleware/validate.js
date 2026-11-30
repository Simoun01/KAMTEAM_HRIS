'use strict';
const { HttpError } = require('../lib/errors');

const format = issues => issues.map(issue => ({
  field: issue.path.join('.') || '(body)',
  message: issue.message
}));

/** Replaces req.body with the parsed value, so a route only sees clean data. */
const validateBody = schema => (req, res, next) => {
  const result = schema.safeParse(req.body ?? {});
  if (!result.success) {
    const fields = format(result.error.issues);
    return next(new HttpError(400, fields.map(f => `${f.field}: ${f.message}`).join('; '), fields));
  }
  req.body = result.data;
  next();
};

const validateQuery = schema => (req, res, next) => {
  const result = schema.safeParse(req.query ?? {});
  if (!result.success) {
    const fields = format(result.error.issues);
    return next(new HttpError(400, fields.map(f => `${f.field}: ${f.message}`).join('; '), fields));
  }
  req.listQuery = result.data;
  next();
};

/** Rejects a path parameter that is not a UUID before it reaches Postgres. */
const requireUuidParam = (name = 'id') => (req, res, next) => {
  const value = String(req.params[name] || '');
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)) {
    return next(new HttpError(400, `${name} must be a record id`));
  }
  next();
};

module.exports = { validateBody, validateQuery, requireUuidParam };
