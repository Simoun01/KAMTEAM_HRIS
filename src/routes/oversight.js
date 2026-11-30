'use strict';
/**
 * Audit trail, security centre and reporting.
 *
 * The trail is append-only: there is no policy on audit_logs for insert,
 * update or delete, so nothing reachable from a user's token can rewrite
 * history. These routes only read it.
 */
const express = require('express');
const { requireAuth, requirePermission } = require('../middleware/auth');
const { validateQuery } = require('../middleware/validate');
const { writeLimiter } = require('../middleware/security');
const { asyncRoute, unwrap } = require('../lib/http');
const { HttpError } = require('../lib/errors');
const { z } = require('zod');

// Mounted at /api, so this router must not claim every path under it:
// each route states the authentication and permission it needs.
const router = express.Router();

// ------------------------------ audit log -----------------------------

const auditQuery = z.object({
  limit: z.coerce.number().int().min(1).max(500).default(100),
  offset: z.coerce.number().int().min(0).max(100000).default(0),
  module: z.string().trim().max(40).optional(),
  action: z.string().trim().max(60).optional(),
  actor: z.string().trim().max(200).optional(),
  from: z.iso.date().optional(),
  to: z.iso.date().optional()
});

router.get('/audit', requirePermission('audit', 'read'), validateQuery(auditQuery), asyncRoute(async (req, res) => {
  const q = req.listQuery;
  let query = req.auth.db.from('audit_logs')
    .select('id, occurred_at, actor_email, actor_role, action, module, record_id, details, ip_address', { count: 'exact' })
    .order('occurred_at', { ascending: false })
    .range(q.offset, q.offset + q.limit - 1);

  if (q.module) query = query.eq('module', q.module);
  if (q.action) query = query.ilike('action', `%${q.action.replace(/[%,]/g, '')}%`);
  if (q.actor) query = query.ilike('actor_email', `%${q.actor.replace(/[%,]/g, '')}%`);
  if (q.from) query = query.gte('occurred_at', `${q.from}T00:00:00Z`);
  if (q.to) query = query.lte('occurred_at', `${q.to}T23:59:59Z`);

  const { data, error, count } = await query;
  if (error) throw new HttpError(403, 'You may not read the audit trail');
  res.json({ data, count, limit: q.limit, offset: q.offset });
}));

/** One record's full history, including the before/after of each change. */
router.get('/audit/record/:module/:id', requirePermission('audit', 'read'), asyncRoute(async (req, res) => {
  const data = unwrap(
    await req.auth.db.from('audit_logs')
      .select('id, occurred_at, actor_email, actor_role, action, details, changes')
      .eq('module', req.params.module).eq('record_id', req.params.id)
      .order('occurred_at', { ascending: false }).limit(200),
    'Could not load that record history'
  );
  res.json({ data });
}));

// --------------------------- security centre --------------------------
// What the desktop edition showed as its security command centre, built from
// data the system actually holds: failed sign-ins, lockouts, refused
// requests, live sessions, accounts needing attention.

router.get('/security/overview', requirePermission('security', 'read'), asyncRoute(async (req, res) => {
  const db = req.auth.db;
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  const weekAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();

  const [events, openEvents, attempts, failed24h, sessions, accounts, adminCount] = await Promise.all([
    db.from('security_events')
      .select('id, occurred_at, type, severity, actor_email, ip_address, detail, resolved_at')
      .order('occurred_at', { ascending: false }).limit(100),
    db.from('security_events').select('id', { count: 'exact', head: true }).is('resolved_at', null),
    db.from('login_attempts')
      .select('identifier, ip_address, succeeded, attempted_at')
      .gte('attempted_at', weekAgo).order('attempted_at', { ascending: false }).limit(200),
    db.from('login_attempts').select('id', { count: 'exact', head: true })
      .eq('succeeded', false).gte('attempted_at', since),
    db.from('user_sessions').select('id', { count: 'exact', head: true }).is('revoked_at', null),
    db.from('profiles').select('id, email, role, status, last_login_at, must_change_password, password_changed_at'),
    db.from('profiles').select('id', { count: 'exact', head: true }).eq('role', 'HR Administrator').eq('status', 'Active')
  ]);

  const accountRows = unwrap(accounts, 'Could not read accounts');
  const severity = { critical: 0, high: 0, medium: 0, low: 0, info: 0 };
  for (const event of unwrap(events, 'Could not read security events') || []) {
    if (!event.resolved_at) severity[event.severity] = (severity[event.severity] || 0) + 1;
  }

  // A plain, explainable posture score: open findings and accounts that need
  // attention pull it down. No hidden model, nothing invented.
  const staleAccounts = accountRows.filter(a =>
    a.status === 'Active' && !a.password_changed_at && !a.must_change_password).length;
  const neverSignedIn = accountRows.filter(a => a.status === 'Active' && !a.last_login_at).length;
  const posture = Math.max(0, 100
    - severity.critical * 25 - severity.high * 10 - severity.medium * 4 - severity.low
    - staleAccounts * 2
    - ((adminCount.count || 0) > 3 ? ((adminCount.count || 0) - 3) * 5 : 0));

  res.json({
    data: {
      posture_score: posture,
      open_findings: openEvents.count || 0,
      failed_logins_24h: failed24h.count || 0,
      active_sessions: sessions.count || 0,
      administrators: adminCount.count || 0,
      accounts_total: accountRows.length,
      accounts_disabled: accountRows.filter(a => a.status !== 'Active').length,
      accounts_never_signed_in: neverSignedIn,
      accounts_password_never_changed: staleAccounts,
      severity_counts: severity,
      events: unwrap(events, 'Could not read security events'),
      recent_attempts: unwrap(attempts, 'Could not read sign-in attempts'),
      controls: [
        { control: 'Row level security', detail: 'Every HRIS table denies by default; access is granted per role and per row.', state: 'enforced' },
        { control: 'Password storage', detail: 'Supabase Auth (bcrypt). The application never sees a stored password.', state: 'enforced' },
        { control: 'Session tokens', detail: 'httpOnly, SameSite=Strict cookies. No token is readable by page scripts.', state: 'enforced' },
        { control: 'CSRF', detail: 'Double-submit token required on every state-changing request.', state: 'enforced' },
        { control: 'Sign-in throttling', detail: 'Per account and per address, recorded in the database so it survives a restart.', state: 'enforced' },
        { control: 'Audit trail', detail: 'Append-only; written by database triggers, not by the application.', state: 'enforced' },
        { control: 'Payroll integrity', detail: 'Amounts are computed by a database trigger from dated rules; clients cannot post them.', state: 'enforced' },
        { control: 'Document storage', detail: 'Private bucket; downloads are short-lived signed URLs.', state: 'enforced' }
      ]
    }
  });
}));

router.post('/security/events/:id/resolve', writeLimiter, requirePermission('security', 'write'),
  asyncRoute(async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id < 1) throw new HttpError(400, 'Invalid event id');
    const data = unwrap(
      await req.auth.db.rpc('resolve_security_event', { p_event: id }),
      'Could not resolve that finding'
    );
    res.json({ data });
  }));

// ------------------------------- reports ------------------------------

router.get('/reports/overview', requirePermission('reports', 'read'), asyncRoute(async (req, res) => {
  const db = req.auth.db;
  const today = new Date().toISOString().slice(0, 10);
  const monthStart = today.slice(0, 7) + '-01';

  const [headcount, attendanceDaily, payrollTotals, leaveUse, funnel, expiring, pendingLeave, openTasks] =
    await Promise.all([
      db.from('v_headcount_by_department').select('*'),
      db.from('v_attendance_daily').select('*').gte('work_date', monthStart).order('work_date', { ascending: false }),
      db.from('v_payroll_period_totals').select('*').limit(12),
      db.from('v_leave_utilization').select('*').order('days_approved', { ascending: false }).limit(50),
      db.from('v_recruitment_funnel').select('*'),
      db.from('v_document_expiry').select('*').lte('days_remaining', 60).limit(50),
      db.from('leave_requests').select('id', { count: 'exact', head: true }).eq('status', 'Pending').is('archived_at', null),
      db.from('tasks').select('id', { count: 'exact', head: true }).neq('status', 'Completed').is('archived_at', null)
    ]);

  const soft = result => (result.error ? [] : result.data); // a role without payroll access still gets the rest
  res.json({
    data: {
      generated_at: new Date().toISOString(),
      headcount_by_department: soft(headcount),
      attendance_this_month: soft(attendanceDaily),
      payroll_periods: soft(payrollTotals),
      leave_utilisation: soft(leaveUse),
      recruitment_funnel: soft(funnel),
      documents_expiring: soft(expiring),
      pending_leave: pendingLeave.count || 0,
      open_tasks: openTasks.count || 0
    }
  });
}));

/** The figures behind the dashboard tiles. */
router.get('/reports/dashboard', requireAuth, asyncRoute(async (req, res) => {
  const db = req.auth.db;
  const today = new Date().toISOString().slice(0, 10);

  const counts = await Promise.all([
    db.from('employees').select('id', { count: 'exact', head: true }).is('archived_at', null),
    db.from('employees').select('id', { count: 'exact', head: true }).is('archived_at', null).eq('status', 'Active'),
    db.from('attendance').select('id', { count: 'exact', head: true }).eq('work_date', today).is('archived_at', null),
    db.from('leave_requests').select('id', { count: 'exact', head: true }).eq('status', 'Pending').is('archived_at', null),
    db.from('applicants').select('id', { count: 'exact', head: true }).is('archived_at', null).not('stage', 'in', '("Hired","Rejected")'),
    db.from('payroll').select('id', { count: 'exact', head: true }).is('archived_at', null).eq('status', 'Draft'),
    db.from('tasks').select('id', { count: 'exact', head: true }).neq('status', 'Completed').is('archived_at', null),
    db.from('portal_requests').select('id', { count: 'exact', head: true }).eq('status', 'Pending'),
    db.from('documents').select('id', { count: 'exact', head: true }).is('archived_at', null)
  ]);

  const [employees, active, attendanceToday, pendingLeave, openApplicants, draftPayroll, openTasks, portalPending, documents] =
    counts.map(result => (result.error ? null : result.count || 0));

  const [announcements, recentAudit] = await Promise.all([
    db.from('announcements').select('id, title, message, publish_date, audience')
      .eq('status', 'Published').lte('publish_date', today)
      .order('publish_date', { ascending: false }).limit(5),
    db.from('audit_logs').select('occurred_at, actor_email, action, module, details')
      .order('occurred_at', { ascending: false }).limit(10)
  ]);

  res.json({
    data: {
      employees, active_employees: active, attendance_today: attendanceToday,
      pending_leave: pendingLeave, open_applicants: openApplicants, draft_payroll: draftPayroll,
      open_tasks: openTasks, portal_requests_pending: portalPending, documents,
      announcements: announcements.error ? [] : announcements.data,
      recent_activity: recentAudit.error ? [] : recentAudit.data
    }
  });
}));

module.exports = router;
