'use strict';
/**
 * The HR modules. Each one is the standard REST shape from _crud.js plus
 * whatever that module needs on top: a CSV export for employees, the leave
 * decision, payslip release, document upload, the compensation rules.
 */
const express = require('express');
const { z } = require('zod');
const { crudRouter } = require('./_crud');
const schemas = require('../lib/schemas');
const { requireAuth, requirePermission, requireRole } = require('../middleware/auth');
const { validateBody, requireUuidParam } = require('../middleware/validate');
const { writeLimiter } = require('../middleware/security');
const { asyncRoute, unwrap } = require('../lib/http');
const { HttpError } = require('../lib/errors');
const { recordAudit } = require('../lib/audit');
const { toCsv } = require('../lib/csv');
const { adminClient } = require('../lib/supabase');

const router = express.Router();

// ----------------------------- employees ------------------------------

const employees = crudRouter({
  table: 'employees',
  module: 'employees',
  schema: schemas.employee,
  updateSchema: schemas.employee.partial(),
  searchColumns: ['first_name', 'last_name', 'employee_no', 'email', 'position', 'department'],
  filters: ['status', 'department'],
  order: 'created_at'
});

const CSV_COLUMNS = [
  'employee_no', 'first_name', 'last_name', 'email', 'phone', 'department', 'position',
  'status', 'employee_category', 'hire_date', 'employment_type', 'salary_grade', 'salary', 'leave_balance'
];

employees.get('/export/csv', requireAuth, requirePermission('employees', 'read'), asyncRoute(async (req, res) => {
  const rows = unwrap(
    await req.auth.db.from('employees').select(CSV_COLUMNS.join(', ')).is('archived_at', null).order('employee_no'),
    'Could not export employees'
  );
  await recordAudit(req, 'EXPORT_EMPLOYEES_CSV', { module: 'employees', details: `${rows.length} rows` });
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="employees-${new Date().toISOString().slice(0, 10)}.csv"`);
  res.send(toCsv(CSV_COLUMNS, rows));
}));

router.use('/employees', employees);

// ----------------------------- attendance -----------------------------

const attendance = crudRouter({
  table: 'attendance',
  module: 'attendance',
  schema: schemas.attendance,
  updateSchema: schemas.attendance.partial(),
  searchColumns: ['status', 'work_state', 'shift'],
  filters: ['employee_id', 'status', 'work_state'],
  order: 'work_date',
  dateColumn: 'work_date',
  embedEmployee: true
});
router.use('/attendance', attendance);

// -------------------------------- leave -------------------------------

const leave = crudRouter({
  table: 'leave_requests',
  module: 'leave',
  schema: schemas.leave,
  updateSchema: z.strictObject({
    type: z.string().trim().max(60).optional(),
    start_date: z.iso.date().optional(),
    end_date: z.iso.date().optional(),
    days: z.coerce.number().min(0.5).max(365).optional(),
    reason: z.string().trim().max(2000).optional(),
    status: z.enum(schemas.enums.LEAVE_STATUS).optional()
  }),
  searchColumns: ['type', 'reason'],
  filters: ['employee_id', 'status', 'type'],
  order: 'start_date',
  dateColumn: 'start_date',
  embedEmployee: true
});

/**
 * Approving or rejecting goes through the database function: deciding the
 * request and charging the leave balance have to happen together, and two
 * approvers acting at once must not both succeed.
 */
leave.post('/:id/decision', writeLimiter, requireAuth, requirePermission('leave', 'write'), requireUuidParam(),
  validateBody(schemas.leaveDecision), asyncRoute(async (req, res) => {
    const data = unwrap(
      await req.auth.db.rpc('decide_leave', {
        p_leave: req.params.id, p_status: req.body.status, p_note: req.body.note
      }),
      'Could not record the leave decision'
    );
    res.json({ data });
  }));

router.use('/leave', leave);

// ----------------------------- recruitment ----------------------------

const applicants = crudRouter({
  table: 'applicants',
  module: 'applicants',
  schema: schemas.applicant,
  updateSchema: schemas.applicant.partial(),
  searchColumns: ['name', 'email', 'position', 'source'],
  filters: ['stage'],
  order: 'created_at'
});

/**
 * Hiring an applicant creates the employee record and links the two, so the
 * pipeline and the directory cannot drift apart.
 */
applicants.post('/:id/hire', writeLimiter, requireAuth, requirePermission('employees', 'write'), requireUuidParam(),
  validateBody(schemas.employee), asyncRoute(async (req, res) => {
    const applicant = unwrap(
      await req.auth.db.from('applicants').select('*').eq('id', req.params.id).maybeSingle(),
      'Could not load the applicant'
    );
    if (!applicant) throw new HttpError(404, 'Applicant not found');
    if (applicant.hired_employee_id) throw new HttpError(409, 'This applicant has already been hired');

    const employee = unwrap(
      await req.auth.db.from('employees').insert(req.body).select('*').single(),
      'Could not create the employee record'
    );
    unwrap(
      await req.auth.db.from('applicants')
        .update({ stage: 'Hired', hired_employee_id: employee.id }).eq('id', applicant.id).select('id').single(),
      'The employee was created but the applicant could not be updated'
    );
    await recordAudit(req, 'APPLICANT_HIRED', {
      module: 'applicants', recordId: applicant.id, details: `${applicant.name} -> ${employee.employee_no}`
    });
    res.status(201).json({ data: { applicant_id: applicant.id, employee } });
  }));

router.use('/applicants', applicants);

const onboarding = crudRouter({
  table: 'onboarding',
  module: 'onboarding',
  schema: schemas.onboarding,
  updateSchema: schemas.onboarding.partial(),
  searchColumns: ['owner', 'notes'],
  filters: ['employee_id', 'status'],
  order: 'start_date',
  dateColumn: 'start_date',
  embedEmployee: true
});
router.use('/onboarding', onboarding);

// ------------------------------- payroll ------------------------------

const payroll = crudRouter({
  table: 'payroll',
  module: 'payroll',
  schema: schemas.payroll,
  updateSchema: schemas.payroll.partial(),
  searchColumns: ['period', 'status', 'notes'],
  filters: ['employee_id', 'status', 'period'],
  order: 'created_at',
  embedEmployee: true
});

payroll.post('/:id/release', writeLimiter, requireAuth, requirePermission('payroll', 'write'), requireUuidParam(),
  validateBody(schemas.payrollRelease), asyncRoute(async (req, res) => {
    const data = unwrap(
      await req.auth.db.rpc('release_payslip', { p_payroll: req.params.id, p_release: req.body.release }),
      'Could not change the payslip release'
    );
    res.json({ data });
  }));

/**
 * The period the cadence puts a date in — what the Payroll screen fills the
 * generate form in with, so the dates and the label come from the settings
 * rather than from the browser guessing at them.
 */
payroll.get('/period', requireAuth, requirePermission('payroll', 'read'), asyncRoute(async (req, res) => {
  const on = typeof req.query.on === 'string' && req.query.on ? req.query.on : null;
  const cadence = ['weekly', 'biweekly', 'monthly'].includes(req.query.cadence)
    ? req.query.cadence : null;
  const rows = unwrap(
    await req.auth.db.rpc('payroll_period_for', { p_on: on, p_cadence: cadence }),
    'Could not work out the payroll period');
  res.json({ data: Array.isArray(rows) ? rows[0] : rows });
}));

/**
 * Payroll by batch: one entry per period, with how many people it pays and
 * what it adds up to. The Payroll screen lists these instead of every
 * person's row; a batch opens to its register.
 *
 * Read through the caller's own client, so row level security decides what
 * is counted, and in pages, so a long history is never cut off at a limit.
 */
const BATCH_COLUMNS =
  'period, week_start, week_end, status, portal_released, created_at, ' +
  'base_salary, overtime, bonus, deductions, benefits_total, final_salary';
const STATUSES = ['Draft', 'Ready', 'Sent to Finance', 'Paid', 'On Hold'];
const cents = value => Math.round(Number(value || 0) * 100);

payroll.get('/batches', requireAuth, requirePermission('payroll', 'read'), asyncRoute(async (req, res) => {
  const PAGE = 1000;
  const rows = [];
  for (let from = 0; ; from += PAGE) {
    const page = unwrap(
      await req.auth.db.from('payroll').select(BATCH_COLUMNS)
        .is('archived_at', null)
        .order('created_at', { ascending: true })
        .range(from, from + PAGE - 1),
      'Could not read payroll');
    rows.push(...page);
    if (page.length < PAGE) break;
  }

  const batches = new Map();
  for (const row of rows) {
    let batch = batches.get(row.period);
    if (!batch) {
      batch = {
        period: row.period, week_start: row.week_start, week_end: row.week_end,
        generated_at: row.created_at, employees: 0, released: 0,
        base: 0, overtime: 0, bonus: 0, deductions: 0, contributions: 0, net: 0,
        statuses: Object.fromEntries(STATUSES.map(status => [status, 0]))
      };
      batches.set(row.period, batch);
    }
    batch.employees += 1;
    if (row.portal_released) batch.released += 1;
    if (row.week_start && (!batch.week_start || row.week_start < batch.week_start)) batch.week_start = row.week_start;
    if (row.week_end && (!batch.week_end || row.week_end > batch.week_end)) batch.week_end = row.week_end;
    // Summed in centavos, so a long batch never drifts by a fraction.
    batch.base += cents(row.base_salary);
    batch.overtime += cents(row.overtime);
    batch.bonus += cents(row.bonus);
    batch.deductions += cents(row.deductions);
    batch.contributions += cents(row.benefits_total);
    batch.net += cents(row.final_salary);
    batch.statuses[row.status] = (batch.statuses[row.status] || 0) + 1;
  }

  const data = [...batches.values()].map(batch => {
    const pesos = {};
    for (const key of ['base', 'overtime', 'bonus', 'deductions', 'contributions', 'net']) pesos[key] = batch[key] / 100;
    return { ...batch, ...pesos, gross: (batch.base + batch.overtime + batch.bonus) / 100 };
  }).sort((a, b) =>
    // Newest period first; a batch without dates goes by when it was made.
    String(b.week_end || b.generated_at).localeCompare(String(a.week_end || a.generated_at)));

  res.set('Cache-Control', 'no-store');
  res.json({ data });
}));

/**
 * Moves a whole batch to one status — every live row in the period, or only
 * those currently in `from_status`. One statement through the caller's own
 * client, so row level security decides, and the audit trigger records
 * each row that changes, as it would for a change made one at a time.
 */
payroll.post('/batches/status', writeLimiter, requireAuth, requirePermission('payroll', 'write'),
  validateBody(schemas.payrollBatchStatus), asyncRoute(async (req, res) => {
    let query = req.auth.db.from('payroll')
      .update({ status: req.body.status })
      .eq('period', req.body.period)
      .is('archived_at', null)
      .neq('status', req.body.status);
    if (req.body.from_status) query = query.eq('status', req.body.from_status);
    const changed = unwrap(await query.select('id'), 'Could not change the status of that batch');
    res.json({ data: { period: req.body.period, status: req.body.status, changed: changed.length } });
  }));

/**
 * Builds a period's Draft rows. The work is one statement in the database:
 * every employee on the books is covered, amounts are computed by the
 * payroll trigger, and an employee who already has a live row for the
 * period is skipped, so pressing it twice changes nothing.
 */
payroll.post('/generate', writeLimiter, requireAuth, requirePermission('payroll', 'write'),
  validateBody(schemas.payrollGenerate), asyncRoute(async (req, res) => {
    const data = unwrap(
      await req.auth.db.rpc('generate_payroll', {
        p_from: req.body.from,
        p_to: req.body.to,
        p_period: req.body.period || null,
        p_cadence: req.body.cadence || null
      }),
      'Could not generate payroll for that period'
    );
    // The trail entry is written inside the database function, against the
    // session that called it, so it is not repeated here.
    res.json({ data });
  }));

/**
 * When payroll last looked at itself, and what it found.
 *
 * Automatic generation has no scheduler to watch, so this is how someone
 * confirms it is alive: Settings shows the last check and the last period
 * it actually produced.
 */
payroll.get('/automation', requireAuth, requirePermission('payroll', 'read'), asyncRoute(async (req, res) => {
  // job_runs is readable by the service role only; the caller gets the
  // three facts that answer "is it working?", not the row.
  const { data } = await adminClient()
    .from('job_runs').select('last_checked_at, last_ran_at, last_result')
    .eq('name', 'payroll_autorun').maybeSingle();
  res.set('Cache-Control', 'no-store');
  res.json({
    data: {
      last_checked_at: data?.last_checked_at || null,
      last_ran_at: data?.last_ran_at || null,
      last_result: data?.last_result || null
    }
  });
}));

router.use('/payroll', payroll);

// ------------------------- compensation rules -------------------------
// Rates are versioned by effective date: a change applies from its date
// forward and never rewrites payroll for an earlier period.

const payrollRules = express.Router();
payrollRules.use(requireAuth);

payrollRules.get('/', requirePermission('payroll_rules', 'read'), asyncRoute(async (req, res) => {
  const versions = unwrap(
    await req.auth.db.from('payroll_rule_versions').select('*').order('effective_from', { ascending: true }),
    'Could not load the compensation rules'
  );
  const today = new Date().toISOString().slice(0, 10);
  const current = [...versions].reverse().find(v => v.effective_from <= today) || versions[0] || null;
  res.json({ data: { versions, current } });
}));

// The pay categories, for the forms that put a person in one. Any signed-in
// screen may need the list (the employee form, payroll rows), and a name and
// a pay method say nothing about anyone's pay, so it is not behind the
// compensation-rules permission. The current version's categories come
// first, then any added by a version that has not started yet.
payrollRules.get('/categories', asyncRoute(async (req, res) => {
  const versions = unwrap(
    await adminClient().from('payroll_rule_versions').select('effective_from, categories')
      .order('effective_from', { ascending: true }),
    'Could not load the pay categories'
  );
  const today = new Date().toISOString().slice(0, 10);
  const currentIndex = Math.max(0, versions.findLastIndex(v => v.effective_from <= today));
  const found = new Map();
  for (const version of versions.slice(currentIndex)) {
    for (const [name, rule] of Object.entries(version.categories || {})) {
      if (!found.has(name)) found.set(name, { name, type: rule.type, description: rule.description || '' });
    }
  }
  res.json({ data: [...found.values()] });
}));

/**
 * A version that is (or becomes) the latest decides what people are paid
 * from now on, so it may not drop a category someone is still in: they
 * would silently fall back to a fixed amount of nothing.
 */
async function assertCategoriesInUseKept(req, effectiveFrom, categories, exceptId = null) {
  let later = adminClient().from('payroll_rule_versions').select('id').gt('effective_from', effectiveFrom).limit(1);
  if (exceptId) later = later.neq('id', exceptId);
  const laterVersions = unwrap(await later, 'Could not load the compensation rules');
  if (laterVersions.length) return;
  const people = unwrap(
    await adminClient().from('employees').select('employee_category').is('archived_at', null),
    'Could not check which categories are in use'
  );
  const missing = [...new Set(people.map(p => p.employee_category))].filter(name => !categories[name]);
  if (missing.length) {
    throw new HttpError(409, `Still in use by employees, so it cannot be removed: ${missing.join(', ')}. `
      + 'Move those people to another category on the Employees screen first.');
  }
}

payrollRules.post('/', writeLimiter, requirePermission('payroll_rules', 'write'),
  validateBody(schemas.payrollRules), asyncRoute(async (req, res) => {
    const { effective_from: effectiveFrom, note, categories } = req.body;
    await assertCategoriesInUseKept(req, effectiveFrom, categories);
    // One version per date: saving the same date again replaces it.
    const data = unwrap(
      await req.auth.db.from('payroll_rule_versions')
        .upsert({
          effective_from: effectiveFrom, note, categories,
          created_by: req.auth.userId, created_by_email: req.auth.email
        }, { onConflict: 'effective_from' })
        .select('*').single(),
      'Could not save the compensation rules'
    );
    // Rates changed: re-run the payroll trigger over the live rows it affects.
    const { error } = await req.auth.db.from('payroll')
      .update({ updated_at: new Date().toISOString() })
      .is('archived_at', null)
      .or(`week_end.gte.${effectiveFrom},week_end.is.null`);
    if (error) {
      return res.status(207).json({
        data,
        warning: 'The rules were saved, but existing payroll rows could not be recalculated: ' + error.message
      });
    }
    res.status(201).json({ data });
  }));

// A version corrected in place: its rates, note, or the date it starts.
// Payroll is recalculated from whichever date is earlier, the old or the
// new one, since moving a version later hands that stretch back to the
// version before it.
payrollRules.put('/:id', writeLimiter, requirePermission('payroll_rules', 'write'), requireUuidParam(),
  validateBody(schemas.payrollRules), asyncRoute(async (req, res) => {
    const { effective_from: effectiveFrom, note, categories } = req.body;
    const existing = unwrap(
      await req.auth.db.from('payroll_rule_versions').select('id, effective_from').eq('id', req.params.id).maybeSingle(),
      'Could not load that rules version'
    );
    if (!existing) throw new HttpError(404, 'Rules version not found');
    const clash = unwrap(
      await req.auth.db.from('payroll_rule_versions').select('id')
        .eq('effective_from', effectiveFrom).neq('id', req.params.id).maybeSingle(),
      'Could not check the effective date'
    );
    if (clash) throw new HttpError(409, 'Another rate version already starts on that date. Edit that one, or pick another date.');
    await assertCategoriesInUseKept(req, effectiveFrom, categories, req.params.id);

    const data = unwrap(
      await req.auth.db.from('payroll_rule_versions')
        .update({ effective_from: effectiveFrom, note, categories })
        .eq('id', req.params.id).select('*').maybeSingle(),
      'Could not save the compensation rules'
    );
    if (!data) throw new HttpError(403, 'You cannot edit the compensation rules');

    const from = existing.effective_from < effectiveFrom ? existing.effective_from : effectiveFrom;
    const { error } = await req.auth.db.from('payroll')
      .update({ updated_at: new Date().toISOString() })
      .is('archived_at', null)
      .or(`week_end.gte.${from},week_end.is.null`);
    if (error) {
      return res.status(207).json({
        data,
        warning: 'The rules were saved, but existing payroll rows could not be recalculated: ' + error.message
      });
    }
    res.json({ data });
  }));

payrollRules.delete('/:id', writeLimiter, requirePermission('payroll_rules', 'delete'), requireUuidParam(),
  asyncRoute(async (req, res) => {
    const versions = unwrap(
      await req.auth.db.from('payroll_rule_versions').select('id').limit(2),
      'Could not load the compensation rules'
    );
    if (versions.length <= 1) throw new HttpError(409, 'At least one set of compensation rules must remain');
    const removed = unwrap(
      await req.auth.db.from('payroll_rule_versions').delete().eq('id', req.params.id).select('id').maybeSingle(),
      'Could not delete that rules version'
    );
    if (!removed) throw new HttpError(404, 'Rules version not found');
    res.json({ data: { ok: true, id: removed.id } });
  }));

router.use('/payroll-rules', payrollRules);

// ----------------------------- performance ----------------------------

router.use('/performance', crudRouter({
  table: 'performance_reviews',
  module: 'performance',
  schema: schemas.performance,
  updateSchema: schemas.performance.partial(),
  searchColumns: ['period', 'reviewer', 'notes'],
  filters: ['employee_id', 'status', 'period'],
  order: 'created_at',
  embedEmployee: true
}));

// ---------------------------- announcements ---------------------------

router.use('/announcements', crudRouter({
  table: 'announcements',
  module: 'announcements',
  schema: schemas.announcement,
  updateSchema: schemas.announcement.partial(),
  searchColumns: ['title', 'message', 'audience'],
  filters: ['status', 'audience'],
  order: 'publish_date',
  dateColumn: 'publish_date'
}));

// -------------------------------- tasks -------------------------------

router.use('/tasks', crudRouter({
  table: 'tasks',
  module: 'tasks',
  schema: schemas.task,
  updateSchema: schemas.task.partial(),
  searchColumns: ['title', 'assigned_to', 'notes'],
  filters: ['status', 'priority', 'employee_id'],
  order: 'due_date',
  dateColumn: 'due_date',
  embedEmployee: true
}));

// --------------------------- portal requests --------------------------

const portalRequests = express.Router();
portalRequests.use(requireAuth);

portalRequests.get('/', requirePermission('portal_requests', 'read'), asyncRoute(async (req, res) => {
  const data = unwrap(
    await req.auth.db.from('portal_requests')
      .select('*, employee:employees!portal_requests_employee_id_fkey(id, employee_no, first_name, last_name, department)')
      .order('created_at', { ascending: false }).limit(300),
    'Could not load employee requests'
  );
  res.json({ data });
}));

portalRequests.post('/:id/decision', writeLimiter, requirePermission('portal_requests', 'write'), requireUuidParam(),
  validateBody(schemas.portalRequestDecision), asyncRoute(async (req, res) => {
    const data = unwrap(
      await req.auth.db.from('portal_requests')
        .update({
          status: req.body.status, response: req.body.response,
          decided_by: req.auth.userId, decided_at: new Date().toISOString()
        })
        .eq('id', req.params.id).eq('status', 'Pending')
        .select('*').maybeSingle(),
      'Could not record the decision'
    );
    if (!data) throw new HttpError(409, 'That request has already been decided, or you may not decide it');
    res.json({ data });
  }));

router.use('/portal-requests', portalRequests);

// ------------------------------ settings ------------------------------

const settings = express.Router();
settings.use(requireAuth);

settings.get('/', asyncRoute(async (req, res) => {
  const rows = unwrap(await req.auth.db.from('app_settings').select('key, value, updated_at'), 'Could not load settings');
  res.json({ data: Object.fromEntries(rows.map(r => [r.key, r.value])) });
}));

settings.put('/:key', writeLimiter, requirePermission('settings', 'write'),
  validateBody(schemas.settingUpdate), asyncRoute(async (req, res) => {
    const key = String(req.params.key || '');
    if (!/^[a-z][a-z0-9_]{1,40}$/.test(key)) throw new HttpError(400, 'Invalid setting name');
    const data = unwrap(
      await req.auth.db.from('app_settings')
        .upsert({ key, value: req.body.value, updated_by: req.auth.userId, updated_at: new Date().toISOString() },
                { onConflict: 'key' })
        .select('key, value').single(),
      'Could not save that setting'
    );
    res.json({ data });
  }));

router.use('/settings', settings);

// ----------------------------- departments ----------------------------
// The department list is a setting, but keeping it is HR's job, not only a
// settings administrator's: whoever may edit employees may add, rename and
// remove departments and tag people with one. A rename carries everyone in
// the old department across with it.

const departments = express.Router();
departments.use(requireAuth);

const DEPARTMENT_ENTRY = 'departments';

async function readDepartments() {
  const row = unwrap(
    await adminClient().from('app_settings').select('value').eq('key', DEPARTMENT_ENTRY).maybeSingle(),
    'Could not load the departments'
  );
  return Array.isArray(row?.value) ? row.value.map(String) : [];
}

async function writeDepartments(req, list) {
  unwrap(
    await adminClient().from('app_settings')
      .upsert({ key: DEPARTMENT_ENTRY, value: list, updated_by: req.auth.userId, updated_at: new Date().toISOString() },
        { onConflict: 'key' }),
    'Could not save the departments'
  );
}

const sameName = (a, b) => a.localeCompare(b, undefined, { sensitivity: 'accent' }) === 0;

// Every department, with how many current employees are in it. Names in use
// on an employee but missing from the list are shown too, so nothing is lost.
departments.get('/', requirePermission('employees', 'read'), asyncRoute(async (req, res) => {
  const list = await readDepartments();
  const people = unwrap(
    await req.auth.db.from('employees').select('id, department').is('archived_at', null),
    'Could not count the employees per department'
  );
  const counts = new Map();
  for (const person of people) counts.set(person.department, (counts.get(person.department) || 0) + 1);
  const names = [...list];
  for (const name of counts.keys()) if (name && !names.some(n => sameName(n, name))) names.push(name);
  res.json({ data: names.map(name => ({ name, employees: counts.get(name) || 0, listed: list.includes(name) })) });
}));

departments.post('/', writeLimiter, requirePermission('employees', 'write'),
  validateBody(schemas.departmentName), asyncRoute(async (req, res) => {
    const list = await readDepartments();
    if (list.some(n => sameName(n, req.body.name))) throw new HttpError(409, `There is already a department called ${req.body.name}`);
    await writeDepartments(req, [...list, req.body.name]);
    await recordAudit(req, 'CREATE', { module: 'employees', details: `Department added: ${req.body.name}` });
    res.status(201).json({ data: { name: req.body.name } });
  }));

departments.post('/rename', writeLimiter, requirePermission('employees', 'write'),
  validateBody(schemas.departmentRename), asyncRoute(async (req, res) => {
    const { from, to } = req.body;
    const list = await readDepartments();
    if (!sameName(from, to) && list.some(n => sameName(n, to))) {
      throw new HttpError(409, `There is already a department called ${to}. Tag its people instead of renaming.`);
    }
    const moved = unwrap(
      await req.auth.db.from('employees').update({ department: to }).eq('department', from).select('id'),
      'Could not move the employees to the new name'
    );
    const next = list.some(n => n === from) ? list.map(n => (n === from ? to : n)) : [...list, to];
    await writeDepartments(req, next);
    await recordAudit(req, 'UPDATE', {
      module: 'employees', details: `Department renamed: ${from} → ${to} (${moved.length} employee(s))`,
      changes: { from, to, employees: moved.length }
    });
    res.json({ data: { from, to, employees: moved.length } });
  }));

departments.post('/remove', writeLimiter, requirePermission('employees', 'write'),
  validateBody(schemas.departmentName), asyncRoute(async (req, res) => {
    const { name } = req.body;
    const people = unwrap(
      await req.auth.db.from('employees').select('id').eq('department', name).is('archived_at', null).limit(1),
      'Could not check who is in that department'
    );
    if (people.length) throw new HttpError(409, `${name} still has employees. Tag them with another department first.`);
    const list = await readDepartments();
    await writeDepartments(req, list.filter(n => n !== name));
    await recordAudit(req, 'DELETE', { module: 'employees', details: `Department removed: ${name}` });
    res.json({ data: { name } });
  }));

// Tags people with a department: everyone listed moves into it.
departments.post('/assign', writeLimiter, requirePermission('employees', 'write'),
  validateBody(schemas.departmentAssign), asyncRoute(async (req, res) => {
    const { name, employee_ids: ids } = req.body;
    const list = await readDepartments();
    if (!list.some(n => n === name)) await writeDepartments(req, [...list, name]);
    const moved = ids.length ? unwrap(
      await req.auth.db.from('employees').update({ department: name }).in('id', ids).neq('department', name).select('id'),
      'Could not tag those employees'
    ) : [];
    if (moved.length) {
      await recordAudit(req, 'UPDATE', {
        module: 'employees', details: `${moved.length} employee(s) tagged ${name}`,
        changes: { department: name, employees: moved.map(m => m.id) }
      });
    }
    res.json({ data: { name, changed: moved.length } });
  }));

router.use('/departments', departments);

// -------------------------- module maintenance ------------------------
// Archive, restore and permanent delete live on each module's routes.
// Resetting a whole module is the one destructive operation left, and it
// needs the HR Administrator plus the module name typed as confirmation.

router.post('/maintenance/reset/:module', writeLimiter, requireAuth, requireRole('HR Administrator'),
  validateBody(schemas.moduleReset), asyncRoute(async (req, res) => {
    const data = unwrap(
      await req.auth.db.rpc('reset_module', { p_module: req.params.module, p_confirm: req.body.confirm }),
      'Could not reset that module'
    );
    res.json({ data });
  }));

module.exports = router;
