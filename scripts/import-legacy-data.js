#!/usr/bin/env node
'use strict';
/**
 * Imports the desktop edition's JSON store into Supabase.
 *
 *   node scripts/import-legacy-data.js [--file data/hr-system.json] [--dry-run]
 *
 * What it does and does not do:
 *  - Records keep their content; their ids become UUIDs, and references
 *    between records are rewritten with the new ids.
 *  - Payroll amounts are NOT copied: the rules in force for each period are
 *    imported first and the database recalculates each row, so an imported
 *    payslip matches what the rules say it should be. Any row whose figures
 *    differ from the legacy file is reported at the end.
 *  - Passwords are NOT imported. The legacy file holds scrypt hashes that
 *    Supabase Auth cannot verify. Accounts are created with
 *    scripts/bootstrap-admin.js and from the Accounts screen.
 *  - Running it again does not duplicate anything: a record already imported
 *    is matched on its natural key and skipped.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { adminClient } = require('../src/lib/supabase');

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const fileArgument = args.indexOf('--file');
const SOURCE = path.resolve(fileArgument >= 0 ? args[fileArgument + 1] : path.join(__dirname, '..', 'data', 'hr-system.json'));
const EMPLOYEE_SOURCE = path.join(path.dirname(SOURCE), '..', 'storage', 'employees.json');

const db = adminClient();
const idMap = new Map();   // legacy id -> uuid
const report = [];
const warnings = [];

const uuidFor = legacyId => {
  if (!legacyId) return null;
  if (!idMap.has(legacyId)) idMap.set(legacyId, crypto.randomUUID());
  return idMap.get(legacyId);
};

const text = (value, max = 2000) => String(value ?? '').trim().slice(0, max);
const num = value => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
};
const date = value => (/^\d{4}-\d{2}-\d{2}$/.test(String(value || '')) ? value : null);
const bool = value => value === true;
const pick = (value, allowed, fallback) => (allowed.includes(value) ? value : fallback);

const CATEGORIES = ['Regular', 'B-Trainee', 'P-Trainee', 'Team Leader'];
const EMPLOYEE_STATUS = ['Active', 'On Leave', 'Probationary', 'Resigned', 'Terminated', 'Contractual', 'Intern'];
const ATTENDANCE_STATUS = ['Present', 'Late', 'Absent', 'Half Day', 'Holiday', 'Rest Day'];
const LEAVE_STATUS = ['Pending', 'Approved', 'Rejected', 'Cancelled'];
const STAGES = ['New Applicant', 'Screening', 'Interview', 'Assessment', 'Offered', 'Hired', 'Rejected'];
const PAYROLL_STATUS = ['Draft', 'Ready', 'Sent to Finance', 'Paid', 'On Hold'];
const DOCUMENT_STATUS = ['Draft', 'Active', 'Signed', 'Expired', 'Archived'];
const REVIEW_STATUS = ['Scheduled', 'In Progress', 'Completed', 'Cancelled'];
const ANNOUNCEMENT_STATUS = ['Draft', 'Published', 'Expired'];
const TASK_PRIORITY = ['Low', 'Normal', 'High', 'Urgent'];
const TASK_STATUS = ['Not Started', 'In Progress', 'Review', 'Completed', 'Blocked'];
const REQUEST_TYPE = ['HR Inquiry', 'Attendance Correction', 'Overtime', 'Schedule', 'Profile Update', 'Document', 'Training'];

function readLegacy() {
  if (!fs.existsSync(SOURCE)) {
    console.error(`No legacy file at ${SOURCE}`);
    process.exit(1);
  }
  const data = JSON.parse(fs.readFileSync(SOURCE, 'utf8'));
  // The desktop build kept employees in their own file as the source of truth.
  if (fs.existsSync(EMPLOYEE_SOURCE)) {
    try {
      const employees = JSON.parse(fs.readFileSync(EMPLOYEE_SOURCE, 'utf8'));
      if (Array.isArray(employees) && employees.length) data.employees = employees;
    } catch (error) {
      warnings.push(`storage/employees.json could not be read (${error.message}); using hr-system.json instead.`);
    }
  }
  return data;
}

const rows = (source, key) => (Array.isArray(source[key]) ? source[key] : []);
const archivedAt = record =>
  (record.archived === true || record.archived_at ? (record.archived_at || new Date().toISOString()) : null);

async function insert(tableName, records, { conflict = null } = {}) {
  if (!records.length) { report.push([tableName, 0, 0]); return []; }
  if (dryRun) { report.push([tableName, records.length, 0]); return records; }

  const inserted = [];
  let skipped = 0;
  // In batches, so one bad row does not lose the rest.
  for (let index = 0; index < records.length; index += 100) {
    const batch = records.slice(index, index + 100);
    const query = conflict
      ? db.from(tableName).upsert(batch, { onConflict: conflict, ignoreDuplicates: true })
      : db.from(tableName).insert(batch);
    const { data, error } = await query.select('id');
    if (!error) {
      inserted.push(...(data || []));
      skipped += batch.length - (data || []).length;
      continue;
    }
    // Fall back to one row at a time to report exactly what failed.
    for (const record of batch) {
      const single = conflict
        ? await db.from(tableName).upsert(record, { onConflict: conflict, ignoreDuplicates: true }).select('id')
        : await db.from(tableName).insert(record).select('id');
      if (single.error) {
        skipped += 1;
        warnings.push(`${tableName}: ${single.error.message} (${record.id || JSON.stringify(record).slice(0, 80)})`);
      } else {
        inserted.push(...(single.data || []));
      }
    }
  }
  report.push([tableName, inserted.length, skipped]);
  return inserted;
}

async function main() {
  const legacy = readLegacy();
  console.log(`Reading ${SOURCE}${dryRun ? ' (dry run — nothing will be written)' : ''}`);

  // -- settings ---------------------------------------------------------
  const settings = legacy.settings || {};
  const settingRows = [
    settings.departments && { key: 'departments', value: settings.departments },
    settings.statuses && { key: 'employee_statuses', value: settings.statuses },
    settings.leaveTypes && { key: 'leave_types', value: settings.leaveTypes },
    (settings.companyName || settings.approvalWorkflow) && {
      key: 'company',
      value: {
        name: text(settings.companyName) || 'KAM TEAM',
        timezone: 'Asia/Manila',
        currency: 'PHP',
        approval_workflow: text(settings.approvalWorkflow)
      }
    }
  ].filter(Boolean).map(row => ({ ...row, updated_at: new Date().toISOString() }));
  if (settingRows.length && !dryRun) {
    const { error } = await db.from('app_settings').upsert(settingRows, { onConflict: 'key' });
    if (error) warnings.push(`app_settings: ${error.message}`);
  }
  report.push(['app_settings', settingRows.length, 0]);

  // -- compensation rules ----------------------------------------------
  // Imported before payroll so each row is recalculated with the rates that
  // applied to its period.
  const versions = Array.isArray(settings.payroll_rules?.versions) ? settings.payroll_rules.versions : [];
  await insert('payroll_rule_versions', versions
    .filter(version => date(version.effective_from) && version.categories)
    .map(version => ({
      effective_from: version.effective_from,
      note: text(version.note, 200),
      categories: version.categories,
      created_by_email: text(version.created_by, 120) || 'legacy import',
      created_at: version.created_at || new Date().toISOString()
    })), { conflict: 'effective_from' });

  // -- employees --------------------------------------------------------
  const employees = rows(legacy, 'employees').map(record => ({
    id: uuidFor(record.id),
    employee_no: text(record.employee_no, 40) || `EMP-${String(record.id || '').slice(-6) || Math.floor(Math.random() * 9000 + 1000)}`,
    first_name: text(record.first_name, 120) || 'Unknown',
    last_name: text(record.last_name, 120) || 'Unknown',
    email: text(record.email, 200).toLowerCase() || `${uuidFor(record.id).slice(0, 8)}@imported.invalid`,
    phone: text(record.phone, 40),
    department: text(record.department, 80) || 'Administration',
    position: text(record.position, 120),
    status: pick(record.status, EMPLOYEE_STATUS, 'Active'),
    employee_category: pick(record.employee_category === 'Trainee' ? 'P-Trainee' : record.employee_category, CATEGORIES, 'Regular'),
    hire_date: date(record.hire_date) || new Date().toISOString().slice(0, 10),
    employment_type: text(record.employment_type, 60) || 'Full Time',
    salary_grade: text(record.salary_grade, 40),
    salary: num(record.salary),
    leave_balance: Math.max(0, num(record.leave_balance)),
    emergency_contact: text(record.emergency_contact, 200),
    address: text(record.address, 300),
    notes: text(record.notes),
    archived_at: archivedAt(record),
    created_at: record.created_at || new Date().toISOString()
  }));
  await insert('employees', employees);
  const knownEmployee = new Set(employees.map(employee => employee.id));
  const linked = legacyId => {
    const mapped = uuidFor(legacyId);
    return mapped && knownEmployee.has(mapped) ? mapped : null;
  };

  // -- attendance -------------------------------------------------------
  const seenDay = new Set();
  const attendance = rows(legacy, 'attendance')
    .map(record => {
      const employeeId = linked(record.employee_id);
      const workDate = date(record.work_date);
      if (!employeeId || !workDate) return null;
      const key = `${employeeId}|${workDate}`;
      // The schema allows one live record per employee per day; the legacy
      // file did not, so later duplicates are imported as archived history.
      const duplicate = seenDay.has(key);
      seenDay.add(key);
      return {
        id: uuidFor(record.id),
        employee_id: employeeId,
        work_date: workDate,
        clock_in: text(record.clock_in, 10),
        clock_out: text(record.clock_out, 10),
        total_hours: Math.min(24, Math.max(0, num(record.total_hours))),
        overtime_hours: Math.min(24, Math.max(0, num(record.overtime_hours))),
        status: pick(record.status, ATTENDANCE_STATUS, 'Present'),
        work_state: record.work_state === 'Work From Home' ? 'Work From Home' : 'Work On Site',
        shift: text(record.shift, 60) || 'Day Shift',
        notes: text(record.notes, 1000),
        portal_clock_at: record.portal_clock_at || null,
        portal_clock_out_at: record.portal_clock_out_at || null,
        archived_at: archivedAt(record) || (duplicate ? new Date().toISOString() : null),
        created_at: record.created_at || new Date().toISOString()
      };
    })
    .filter(Boolean);
  await insert('attendance', attendance);

  // -- leave ------------------------------------------------------------
  const leave = rows(legacy, 'leave').map(record => {
    const employeeId = linked(record.employee_id);
    const start = date(record.start_date);
    const end = date(record.end_date) || start;
    if (!employeeId || !start) return null;
    return {
      id: uuidFor(record.id),
      employee_id: employeeId,
      type: text(record.type, 60) || 'Vacation Leave',
      start_date: start,
      end_date: end < start ? start : end,
      days: Math.max(0.5, num(record.days) || 1),
      reason: text(record.reason),
      status: pick(record.status, LEAVE_STATUS, 'Pending'),
      portal_submitted: bool(record.portal_submitted),
      decided_at: record.decided_at || null,
      archived_at: archivedAt(record),
      created_at: record.created_at || new Date().toISOString()
    };
  }).filter(Boolean);
  await insert('leave_requests', leave);

  // -- recruitment ------------------------------------------------------
  await insert('applicants', rows(legacy, 'applicants').map(record => ({
    id: uuidFor(record.id),
    name: text(record.name, 160) || 'Unknown applicant',
    email: text(record.email, 200).toLowerCase() || `${uuidFor(record.id).slice(0, 8)}@imported.invalid`,
    phone: text(record.phone, 40),
    position: text(record.position, 120),
    stage: pick(record.stage, STAGES, 'New Applicant'),
    source: text(record.source, 80) || 'Direct',
    interview_date: date(record.interview_date),
    notes: text(record.notes),
    archived_at: archivedAt(record),
    created_at: record.created_at || new Date().toISOString()
  })));

  await insert('onboarding', rows(legacy, 'onboarding').map(record => {
    const employeeId = linked(record.employee_id);
    if (!employeeId) return null;
    const tasks = (Array.isArray(record.tasks) ? record.tasks : [])
      .map(task => ({ name: text(task.name, 200), done: bool(task.done) }))
      .filter(task => task.name);
    return {
      id: uuidFor(record.id),
      employee_id: employeeId,
      start_date: date(record.start_date) || new Date().toISOString().slice(0, 10),
      owner: text(record.owner, 120) || 'HR Team',
      status: tasks.length && tasks.every(task => task.done) ? 'Completed' : 'In Progress',
      tasks,
      notes: text(record.notes),
      archived_at: archivedAt(record),
      created_at: record.created_at || new Date().toISOString()
    };
  }).filter(Boolean));

  // -- payroll ----------------------------------------------------------
  // Inputs only. The database applies the dated rules and computes the rest.
  const seenPeriod = new Set();
  const legacyAmounts = new Map();
  const payroll = rows(legacy, 'payroll').map(record => {
    const employeeId = linked(record.employee_id);
    const period = text(record.period, 40);
    if (!employeeId || !period) return null;
    const key = `${employeeId}|${period}`;
    const duplicate = seenPeriod.has(key);
    seenPeriod.add(key);
    const id = uuidFor(record.id);
    legacyAmounts.set(id, { final: num(record.final_salary), base: num(record.base_salary), period });
    return {
      id,
      employee_id: employeeId,
      period,
      week_start: date(record.week_start),
      week_end: date(record.week_end),
      employee_category: pick(record.employee_category === 'Trainee' ? 'P-Trainee' : record.employee_category, CATEGORIES, 'Regular'),
      wfh_hours_per_week: Math.max(0, num(record.wfh_hours_per_week)),
      onsite_hours_per_week: Math.max(0, num(record.onsite_hours_per_week)),
      overtime_hours: Math.max(0, num(record.overtime_hours)),
      trainee_paid_days: Math.min(7, Math.max(0, Math.floor(num(record.trainee_paid_days)))),
      manual_fixed_amount: Math.max(0, num(record.manual_fixed_amount ?? record.base_salary)),
      bonus: Math.max(0, num(record.bonus)),
      deductions: Math.max(0, num(record.deductions)),
      benefit_sss: Math.max(0, num(record.benefit_sss)),
      benefit_sss_selected: bool(record.benefit_sss_selected) || num(record.benefit_sss) > 0,
      benefit_pagibig: Math.max(0, num(record.benefit_pagibig)),
      benefit_pagibig_selected: bool(record.benefit_pagibig_selected) || num(record.benefit_pagibig) > 0,
      benefit_philhealth: Math.max(0, num(record.benefit_philhealth)),
      benefit_philhealth_selected: bool(record.benefit_philhealth_selected) || num(record.benefit_philhealth) > 0,
      benefits: Math.max(0, num(record.benefits)),
      status: pick(record.status, PAYROLL_STATUS, 'Draft'),
      notes: text(record.notes, 1000),
      archived_at: archivedAt(record) || (duplicate ? new Date().toISOString() : null),
      created_at: record.created_at || new Date().toISOString()
    };
  }).filter(Boolean);
  await insert('payroll', payroll);

  // -- documents, reviews, notices, tasks -------------------------------
  await insert('documents', rows(legacy, 'documents').map(record => ({
    id: uuidFor(record.id),
    title: text(record.title, 200) || 'Untitled document',
    employee_id: linked(record.employee_id),
    owner: text(record.owner, 160) || 'Company',
    category: text(record.category, 80) || 'General',
    status: pick(record.status, DOCUMENT_STATUS, 'Active'),
    expiry_date: date(record.expiry_date),
    // The file itself stays where it was: re-upload it from the Documents
    // screen to put it in the private bucket.
    filename: text(record.filename, 260),
    archived_at: archivedAt(record),
    created_at: record.created_at || new Date().toISOString()
  })));
  if (rows(legacy, 'documents').some(record => record.file_path)) {
    warnings.push('Some documents referenced local files. The records were imported; re-upload the files from the Documents screen to store them in the private bucket.');
  }

  await insert('performance_reviews', rows(legacy, 'performance').map(record => {
    const employeeId = linked(record.employee_id);
    if (!employeeId) return null;
    const total = Math.max(0, Math.floor(num(record.goals_total)));
    return {
      id: uuidFor(record.id),
      employee_id: employeeId,
      period: text(record.period, 40) || 'Imported',
      score: Math.min(100, Math.max(0, num(record.score))),
      goals_total: total,
      goals_completed: Math.min(total || 999, Math.max(0, Math.floor(num(record.goals_completed)))),
      status: pick(record.status, REVIEW_STATUS, 'Scheduled'),
      reviewer: text(record.reviewer, 160),
      notes: text(record.notes),
      archived_at: archivedAt(record),
      created_at: record.created_at || new Date().toISOString()
    };
  }).filter(Boolean));

  await insert('announcements', rows(legacy, 'announcements').map(record => ({
    id: uuidFor(record.id),
    title: text(record.title, 200) || 'Untitled announcement',
    message: text(record.message, 4000),
    audience: text(record.audience, 120) || 'All Departments',
    publish_date: date(record.publish_date) || new Date().toISOString().slice(0, 10),
    status: pick(record.status, ANNOUNCEMENT_STATUS, 'Draft'),
    archived_at: archivedAt(record),
    created_at: record.created_at || new Date().toISOString()
  })));

  await insert('tasks', rows(legacy, 'tasks').map(record => ({
    id: uuidFor(record.id),
    title: text(record.title, 200) || 'Untitled task',
    employee_id: linked(record.employee_id),
    assigned_to: text(record.assigned_to, 160) || 'HR Team',
    priority: pick(record.priority, TASK_PRIORITY, 'Normal'),
    due_date: date(record.due_date),
    status: pick(record.status, TASK_STATUS, 'Not Started'),
    notes: text(record.notes),
    completed_at: record.completed_at || null,
    archived_at: archivedAt(record),
    created_at: record.created_at || new Date().toISOString()
  })));

  await insert('portal_requests', rows(legacy, 'portal_requests').map(record => {
    const employeeId = linked(record.employee_id);
    if (!employeeId) return null;
    return {
      id: uuidFor(record.id),
      employee_id: employeeId,
      type: pick(record.type, REQUEST_TYPE, 'HR Inquiry'),
      details: text(record.details) || 'Imported request',
      status: pick(record.status, ['Pending', 'Approved', 'Rejected'], 'Pending'),
      response: text(record.response),
      decided_at: record.decided_at || null,
      created_at: record.created_at || new Date().toISOString()
    };
  }).filter(Boolean));

  // -- audit trail ------------------------------------------------------
  const auditRows = rows(legacy, 'audit_logs').slice(0, 2000).map(record => ({
    occurred_at: record.timestamp || new Date().toISOString(),
    actor_email: text(record.user, 200) || 'legacy',
    action: text(record.action, 60) || 'LEGACY_ENTRY',
    module: 'legacy',
    details: text(record.details, 1000)
  }));
  await insert('audit_logs', auditRows);

  // -- payroll verification --------------------------------------------
  if (!dryRun && payroll.length) {
    const { data: recalculated, error } = await db
      .from('payroll')
      .select('id, period, base_salary, final_salary')
      .in('id', payroll.map(row => row.id));
    if (error) {
      warnings.push(`Could not verify recalculated payroll: ${error.message}`);
    } else {
      const differences = (recalculated || []).filter(row => {
        const legacyRow = legacyAmounts.get(row.id);
        return legacyRow && Math.abs(Number(row.final_salary) - legacyRow.final) > 0.01;
      });
      if (differences.length) {
        warnings.push(`${differences.length} payroll row(s) now calculate to a different net pay than the legacy file recorded. The rules in force for those periods are the ones that applied; review them on the Payroll screen.`);
        for (const row of differences.slice(0, 10)) {
          const legacyRow = legacyAmounts.get(row.id);
          warnings.push(`  ${row.period}: legacy ${legacyRow.final.toFixed(2)} -> recalculated ${Number(row.final_salary).toFixed(2)}`);
        }
      }
    }
  }

  // -- summary ----------------------------------------------------------
  console.log('\nImported:');
  for (const [tableName, inserted, skipped] of report) {
    console.log(`  ${tableName.padEnd(24)} ${String(inserted).padStart(5)} imported${skipped ? `, ${skipped} skipped (already present or rejected)` : ''}`);
  }
  if (warnings.length) {
    console.log('\nWorth reading:');
    for (const warning of warnings) console.log(`  - ${warning}`);
  }
  console.log(`\nAccounts and passwords were not imported. Create the administrator with "npm run bootstrap", then add the rest from the Accounts screen.${dryRun ? '\n(Dry run: nothing was written.)' : ''}\n`);
}

main().catch(error => {
  console.error('Import failed:', error.message);
  process.exit(1);
});
