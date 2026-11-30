'use strict';
/**
 * Employee self-service.
 *
 * Every write here is a database function (migration 0004), so the rules that
 * matter — one attendance record a day, no overlapping leave, enough balance
 * — are enforced where the data is, not in the browser. Reads use the
 * employee's own token, and the policies limit each one to their own rows:
 * a payslip, for instance, is only visible once HR has released that exact
 * set of figures.
 */
const express = require('express');
const { requireAuth, requireEmployeeAccount } = require('../middleware/auth');
const { validateBody } = require('../middleware/validate');
const { writeLimiter } = require('../middleware/security');
const { asyncRoute, unwrap } = require('../lib/http');
const schemas = require('../lib/schemas');

const router = express.Router();
router.use(requireAuth, requireEmployeeAccount);

const todayInManila = () =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila', year: 'numeric', month: '2-digit', day: '2-digit' })
    .format(new Date());

// ----------------------------- dashboard ------------------------------

router.get('/dashboard', asyncRoute(async (req, res) => {
  const db = req.auth.db;
  const employeeId = req.auth.employeeId;
  const today = todayInManila();

  const [profile, attendance, leave, payroll, tasks, documents, performance, announcements, requests, settings] =
    await Promise.all([
      db.from('employees')
        .select('id, employee_no, first_name, last_name, email, phone, department, position, status, employee_category, hire_date, leave_balance')
        .eq('id', employeeId).maybeSingle(),
      db.from('attendance')
        .select('id, work_date, clock_in, clock_out, total_hours, overtime_hours, status, work_state, shift')
        .eq('employee_id', employeeId).is('archived_at', null)
        .order('work_date', { ascending: false }).limit(60),
      db.from('leave_requests')
        .select('id, type, start_date, end_date, days, status, reason, decided_at')
        .eq('employee_id', employeeId).is('archived_at', null)
        .order('start_date', { ascending: false }).limit(50),
      db.from('payroll')
        .select('id, period, week_start, week_end, base_salary, overtime, bonus, deductions, benefit_sss, benefit_pagibig, benefit_philhealth, benefits_total, final_salary, status, released_at')
        .eq('employee_id', employeeId)
        .order('period', { ascending: false }).limit(24),
      db.from('tasks')
        .select('id, title, priority, due_date, status, notes')
        .eq('employee_id', employeeId).is('archived_at', null)
        .order('due_date', { ascending: true }).limit(50),
      db.from('documents')
        .select('id, title, category, status, expiry_date, filename, storage_path')
        .eq('employee_id', employeeId).is('archived_at', null)
        .order('created_at', { ascending: false }).limit(50),
      db.from('performance_reviews')
        .select('id, period, score, goals_completed, goals_total, status, notes')
        .eq('employee_id', employeeId).eq('status', 'Completed')
        .order('period', { ascending: false }).limit(20),
      db.from('announcements')
        .select('id, title, message, publish_date, audience')
        .eq('status', 'Published').lte('publish_date', today)
        .order('publish_date', { ascending: false }).limit(20),
      db.from('portal_requests')
        .select('id, type, details, status, response, created_at, decided_at')
        .eq('employee_id', employeeId)
        .order('created_at', { ascending: false }).limit(50),
      db.from('app_settings').select('key, value').in('key', ['leave_types', 'company'])
    ]);

  const first = result => unwrap(result, 'Could not load your dashboard');
  const config = Object.fromEntries((first(settings) || []).map(r => [r.key, r.value]));
  const openShift = (first(attendance) || []).find(r => r.work_date === today && !r.clock_out);

  res.json({
    data: {
      today,
      profile: first(profile),
      attendance: first(attendance),
      leave: first(leave),
      payroll: first(payroll),
      tasks: first(tasks),
      documents: first(documents),
      performance: first(performance),
      announcements: (first(announcements) || []).filter(a =>
        a.audience === 'All Departments' || a.audience === first(profile)?.department),
      requests: first(requests),
      leave_types: config.leave_types || [],
      company: config.company || {},
      clock_state: openShift ? 'open' : (first(attendance) || []).some(r => r.work_date === today) ? 'done' : 'out',
      request_types: schemas.enums.REQUEST_TYPE
    }
  });
}));

// ------------------------------ attendance ----------------------------

router.post('/clock-in', writeLimiter, validateBody(schemas.portalClockIn), asyncRoute(async (req, res) => {
  const data = unwrap(
    await req.auth.db.rpc('portal_clock_in', { p_work_state: req.body.work_state }),
    'Could not record your clock-in'
  );
  res.status(201).json({ data });
}));

router.post('/clock-out', writeLimiter, asyncRoute(async (req, res) => {
  const data = unwrap(await req.auth.db.rpc('portal_clock_out'), 'Could not record your clock-out');
  res.json({ data });
}));

// -------------------------------- leave -------------------------------

router.post('/leave', writeLimiter, validateBody(schemas.portalLeave), asyncRoute(async (req, res) => {
  const data = unwrap(
    await req.auth.db.rpc('portal_request_leave', {
      p_type: req.body.type, p_start: req.body.start_date, p_end: req.body.end_date, p_reason: req.body.reason
    }),
    'Could not submit your leave request'
  );
  res.status(201).json({ data });
}));

// ------------------------------ requests ------------------------------

router.post('/requests', writeLimiter, validateBody(schemas.portalRequest), asyncRoute(async (req, res) => {
  const data = unwrap(
    await req.auth.db.rpc('portal_submit_request', { p_type: req.body.type, p_details: req.body.details }),
    'Could not submit your request'
  );
  res.status(201).json({ data });
}));

router.post('/tasks/complete', writeLimiter, validateBody(schemas.portalTask), asyncRoute(async (req, res) => {
  const data = unwrap(
    await req.auth.db.rpc('portal_task_review', { p_task: req.body.id }),
    'Could not submit that task for review'
  );
  res.json({ data });
}));

module.exports = router;
