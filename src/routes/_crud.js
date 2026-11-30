'use strict';
/**
 * One REST shape for every HR module.
 *
 * Reads and writes go through req.auth.db, the client carrying the signed-in
 * user's JWT, so row level security applies to each one. The permission
 * middleware in front is there to return a clear 403 instead of an empty
 * list; it is not the thing keeping data safe.
 */
const express = require('express');
// Row changes are recorded by the database triggers in migration 0003, so
// nothing here writes a second audit entry for the same change.
const { requireAuth, requirePermission } = require('../middleware/auth');
const { validateBody, validateQuery, requireUuidParam } = require('../middleware/validate');
const { asyncRoute, unwrap } = require('../lib/http');
const { HttpError, fromPostgrest } = require('../lib/errors');
const schemas = require('../lib/schemas');
const { writeLimiter } = require('../middleware/security');

const EMPLOYEE_EMBED = 'employee:employees!{fk}(id, employee_no, first_name, last_name, department, position, employee_category)';

/**
 * @param {object} options
 * @param {string} options.table      Postgres table
 * @param {string} options.module     permission-matrix module name
 * @param {object} options.schema     zod schema for create
 * @param {object} [options.updateSchema]
 * @param {string[]} [options.searchColumns]
 * @param {string} [options.order]    default sort column
 * @param {boolean} [options.embedEmployee]
 * @param {string} [options.employeeFk]
 * @param {string[]} [options.filters] query filters mapped straight to columns
 */
function crudRouter(options) {
  const {
    table, module, schema, updateSchema = schema.partial ? schema.partial() : schema,
    searchColumns = [], order = 'created_at', embedEmployee = false,
    employeeFk = `${table}_employee_id_fkey`, filters = []
  } = options;

  const router = express.Router();
  // Constrained so a sibling path such as /export/csv is never read as an id.
  const ID = '/:id([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})';
  const select = embedEmployee ? `*, ${EMPLOYEE_EMBED.replace('{fk}', employeeFk)}` : '*';

  router.use(requireAuth);

  // ------------------------------- list -------------------------------
  router.get('/', requirePermission(module, 'read'), validateQuery(schemas.listQuery), asyncRoute(async (req, res) => {
    const q = req.listQuery;
    let query = req.auth.db.from(table).select(select, { count: 'exact' });

    if (q.include_archived !== 'true' && options.hasArchive !== false) query = query.is('archived_at', null);
    if (q.search && searchColumns.length) {
      const term = q.search.replace(/[%,()]/g, ' ').trim();
      if (term) query = query.or(searchColumns.map(c => `${c}.ilike.%${term}%`).join(','));
    }
    for (const column of filters) {
      const value = q[column];
      if (value !== undefined && value !== '') query = query.eq(column, value);
    }
    if (q.from && options.dateColumn) query = query.gte(options.dateColumn, q.from);
    if (q.to && options.dateColumn) query = query.lte(options.dateColumn, q.to);

    const sortColumn = q.order && /^[a-z_]+$/.test(q.order) ? q.order : order;
    query = query
      .order(sortColumn, { ascending: q.direction === 'asc', nullsFirst: false })
      .range(q.offset || 0, (q.offset || 0) + (q.limit || 200) - 1);

    const { data, error, count } = await query;
    if (error) throw fromPostgrest(error, `Could not list ${module}`);
    res.json({ data, count, limit: q.limit || 200, offset: q.offset || 0 });
  }));

  // -------------------------------- one -------------------------------
  router.get(ID, requirePermission(module, 'read'), requireUuidParam(), asyncRoute(async (req, res) => {
    const row = unwrap(
      await req.auth.db.from(table).select(select).eq('id', req.params.id).maybeSingle(),
      `Could not load this ${module} record`
    );
    if (!row) throw new HttpError(404, 'Record not found, or you may not view it');
    res.json({ data: row });
  }));

  // ------------------------------ create ------------------------------
  router.post('/', writeLimiter, requirePermission(module, 'write'), validateBody(schema), asyncRoute(async (req, res) => {
    const row = unwrap(
      await req.auth.db.from(table).insert(req.body).select(select).single(),
      `Could not create this ${module} record`
    );
    res.status(201).json({ data: row });
  }));

  // ------------------------------ update ------------------------------
  router.put(ID, writeLimiter, requirePermission(module, 'write'), requireUuidParam(), validateBody(updateSchema), asyncRoute(async (req, res) => {
    if (!Object.keys(req.body).length) throw new HttpError(400, 'Nothing to update');
    const row = unwrap(
      await req.auth.db.from(table).update(req.body).eq('id', req.params.id).select(select).maybeSingle(),
      `Could not update this ${module} record`
    );
    if (!row) throw new HttpError(404, 'Record not found, or you may not change it');
    res.json({ data: row });
  }));

  // ------------------- archive / restore / delete ---------------------
  // Archiving is reversible and is the normal "delete" in the user interface;
  // permanent deletion needs the delete privilege for the module.
  router.post(`${ID}/archive`, writeLimiter, requirePermission(module, 'write'), requireUuidParam(),
    validateBody(schemas.archiveAction), asyncRoute(async (req, res) => {
      const data = unwrap(
        await req.auth.db.rpc('set_archived', { p_module: module, p_id: req.params.id, p_archived: req.body.archived }),
        'Could not archive this record'
      );
      res.json({ data });
    }));

  router.delete(ID, writeLimiter, requirePermission(module, 'delete'), requireUuidParam(), asyncRoute(async (req, res) => {
    const data = unwrap(
      await req.auth.db.rpc('purge_record', { p_module: module, p_id: req.params.id }),
      'Could not delete this record'
    );
    res.json({ data });
  }));

  return router;
}

module.exports = { crudRouter, EMPLOYEE_EMBED };
