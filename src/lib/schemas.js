'use strict';
/**
 * Request validation. Every write is parsed against a strict schema, so an
 * unexpected field is a 400 rather than something that quietly reaches the
 * database — and computed payroll columns can never be posted by a client.
 */
const { z } = require('zod');

const text = (max = 200) => z.string().trim().max(max);
const requiredText = (max = 200) => z.string().trim().min(1, 'Required').max(max);
const money = () => z.coerce.number().min(0).max(100_000_000);
const hours = () => z.coerce.number().min(0).max(24);
const date = () => z.iso.date('Use the format YYYY-MM-DD');
const uuid = () => z.string().uuid('Expected a record id');
const optionalDate = () => z.union([date(), z.literal(''), z.null()]).transform(v => (v ? v : null)).optional();
const clock = () => z.union([z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use a 24-hour time such as 08:30'), z.literal('')]);

const EMPLOYEE_STATUS = ['Active', 'On Leave', 'Probationary', 'Resigned', 'Terminated', 'Contractual', 'Intern'];
// The categories the system ships with. HR can add more on the
// Compensation rules screen, so an employee's category is any name the
// rules define; the database checks it against them.
const EMPLOYEE_CATEGORY = ['Regular', 'B-Trainee', 'P-Trainee', 'Team Leader'];
const categoryName = () => z.string().trim()
  .min(1, 'Give the category a name').max(40, 'Keep the name to 40 characters')
  .regex(/^[\p{L}\p{N}][\p{L}\p{N} .&'()\/-]*$/u,
    "Use letters, numbers, spaces and . & ' ( ) / - only, starting with a letter or number");
// How often this person is paid. It decides which generation run picks
// them up, so one payroll can pay some people weekly and others monthly.
const PAY_FREQUENCY = ['Weekly', 'Biweekly', 'Monthly'];
const ATTENDANCE_STATUS = ['Present', 'Late', 'Absent', 'Half Day', 'Holiday', 'Rest Day'];
const WORK_STATE = ['Work On Site', 'Work From Home'];
const LEAVE_STATUS = ['Pending', 'Approved', 'Rejected', 'Cancelled'];
const HIRING_STAGE = ['New Applicant', 'Screening', 'Interview', 'Assessment', 'Offered', 'Hired', 'Rejected'];
const PAYROLL_STATUS = ['Draft', 'Ready', 'Sent to Finance', 'Paid', 'On Hold'];
const DOCUMENT_STATUS = ['Draft', 'Active', 'Signed', 'Expired', 'Archived'];
const REVIEW_STATUS = ['Scheduled', 'In Progress', 'Completed', 'Cancelled'];
const ANNOUNCEMENT_STATUS = ['Draft', 'Published', 'Expired'];
const TASK_PRIORITY = ['Low', 'Normal', 'High', 'Urgent'];
const TASK_STATUS = ['Not Started', 'In Progress', 'Review', 'Completed', 'Blocked'];
const ONBOARDING_STATUS = ['Not Started', 'In Progress', 'Completed', 'On Hold'];
const REQUEST_TYPE = ['HR Inquiry', 'Attendance Correction', 'Overtime', 'Schedule', 'Profile Update', 'Document', 'Training'];
const ROLES = ['HR Administrator', 'HR Manager', 'Recruitment Officer', 'Payroll Coordinator', 'Compliance Officer', 'Viewer', 'Employee'];

/**
 * Password rules, applied here and again by Supabase Auth. Ten characters
 * with mixed classes, matching the desktop edition's policy.
 */
const password = () => z.string()
  .min(10, 'Use at least 10 characters')
  .max(200, 'That password is too long')
  .refine(v => /[a-z]/.test(v), 'Include a lowercase letter')
  .refine(v => /[A-Z]/.test(v), 'Include an uppercase letter')
  .refine(v => /\d/.test(v), 'Include a number')
  .refine(v => /[^A-Za-z0-9]/.test(v), 'Include a symbol');

/**
 * What a person types at sign-in. The same shape the database enforces in
 * profiles_username_ck: lower case, 3-40 characters, starting with a letter
 * or a digit. An email address is rejected with its own message rather than
 * a shape complaint, because typing one is the obvious mistake to make.
 */
const username = () => z.string().trim().toLowerCase()
  .min(1, 'Enter your username')
  .refine(v => !v.includes('@'), 'Enter your username, not your email address')
  .pipe(z.string()
    .min(3, 'A username is at least 3 characters')
    .max(40, 'That username is too long')
    .regex(/^[a-z0-9][a-z0-9._-]*$/, 'Use letters, numbers, dots, dashes or underscores'));

const login = z.strictObject({
  username: username(),
  password: z.string().min(1, 'Enter your HRIS password').max(200)
});

const changePassword = z.strictObject({
  current_password: z.string().min(1, 'Enter your current password').max(200),
  new_password: password()
});

const employee = z.strictObject({
  employee_no: requiredText(40),
  first_name: requiredText(120),
  last_name: requiredText(120),
  email: z.string().trim().toLowerCase().email('Enter a valid email address').max(200),
  phone: text(40).default(''),
  department: requiredText(80),
  position: text(120).default(''),
  status: z.enum(EMPLOYEE_STATUS).default('Active'),
  employee_category: categoryName().default('Regular'),
  pay_frequency: z.enum(PAY_FREQUENCY).default('Weekly'),
  hire_date: date(),
  employment_type: text(60).default('Full Time'),
  salary_grade: text(40).default(''),
  salary: money().default(0),
  leave_balance: z.coerce.number().min(0).max(400).default(10),
  emergency_contact: text(200).default(''),
  address: text(300).default(''),
  notes: text(2000).default(''),
  manager_id: uuid().nullish()
});

const attendance = z.strictObject({
  employee_id: uuid(),
  work_date: date(),
  clock_in: clock().default(''),
  clock_out: clock().default(''),
  total_hours: hours().default(0),
  overtime_hours: hours().default(0),
  status: z.enum(ATTENDANCE_STATUS).default('Present'),
  work_state: z.enum(WORK_STATE).default('Work On Site'),
  shift: text(60).default('Day Shift'),
  notes: text(1000).default('')
});

const leave = z.strictObject({
  employee_id: uuid(),
  type: requiredText(60),
  start_date: date(),
  end_date: date(),
  days: z.coerce.number().min(0.5).max(365),
  reason: text(2000).default(''),
  status: z.enum(LEAVE_STATUS).default('Pending')
}).refine(v => v.end_date >= v.start_date, { message: 'The end date must fall on or after the start date', path: ['end_date'] });

const applicant = z.strictObject({
  name: requiredText(160),
  email: z.string().trim().toLowerCase().email('Enter a valid email address').max(200),
  phone: text(40).default(''),
  position: text(120).default(''),
  stage: z.enum(HIRING_STAGE).default('New Applicant'),
  source: text(80).default('Direct'),
  interview_date: optionalDate(),
  notes: text(2000).default('')
});

const onboarding = z.strictObject({
  employee_id: uuid(),
  start_date: date(),
  owner: text(120).default('HR Team'),
  status: z.enum(ONBOARDING_STATUS).default('In Progress'),
  tasks: z.array(z.strictObject({ name: requiredText(200), done: z.coerce.boolean().default(false) })).max(50).default([]),
  notes: text(2000).default('')
});

/**
 * Payroll inputs only. Rates, base pay, overtime pay and net pay are
 * computed by the database trigger from the rules in force for the period,
 * so they are not accepted from a client at all.
 */
const payroll = z.strictObject({
  employee_id: uuid(),
  period: requiredText(40),
  week_start: optionalDate(),
  week_end: optionalDate(),
  employee_category: categoryName().optional(),
  wfh_hours_per_week: z.coerce.number().min(0).max(168).default(0),
  onsite_hours_per_week: z.coerce.number().min(0).max(168).default(0),
  overtime_hours: z.coerce.number().min(0).max(168).default(0),
  trainee_paid_days: z.coerce.number().int().min(0).max(7).default(0),
  manual_fixed_amount: money().default(0),
  bonus: money().default(0),
  deductions: money().default(0),
  benefit_sss: money().default(0),
  benefit_sss_selected: z.coerce.boolean().default(false),
  benefit_pagibig: money().default(0),
  benefit_pagibig_selected: z.coerce.boolean().default(false),
  benefit_philhealth: money().default(0),
  benefit_philhealth_selected: z.coerce.boolean().default(false),
  benefits: money().default(0),
  status: z.enum(PAYROLL_STATUS).default('Draft'),
  notes: text(1000).default('')
});

const payrollCategory = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('hourly'), label: text(60).default('Regular'), description: text(200).default(''),
    onsite_rate: money(), wfh_rate: money(), overtime_rate: money(),
    wfh_weekdays_only: z.coerce.boolean().default(true), overtime_enabled: z.coerce.boolean().default(true)
  }),
  z.strictObject({
    type: z.literal('daily'), label: text(60).default(''), description: text(200).default(''),
    daily_rate: money(), max_paid_days: z.coerce.number().int().min(0).max(7),
    weekdays_only: z.coerce.boolean().default(true), onsite_only: z.coerce.boolean().default(true)
  }),
  z.strictObject({
    type: z.literal('manual'), label: text(60).default(''), description: text(200).default('')
  })
]);

const payrollRules = z.strictObject({
  effective_from: date(),
  note: text(200).default(''),
  // Any number of categories, each paid by the hour, by the day or a fixed
  // amount. Regular stays: it is what a new employee is paid as.
  categories: z.record(categoryName(), payrollCategory)
    .refine(c => Object.keys(c).length <= 40, 'Keep it to 40 categories')
    .refine(c => Boolean(c.Regular), 'The Regular category cannot be removed')
    .transform(c => Object.fromEntries(Object.entries(c).map(([name, rule]) => [name, { ...rule, label: name }])))
});

const document = z.strictObject({
  title: requiredText(200),
  employee_id: uuid().nullish(),
  owner: text(160).default('Company'),
  category: text(80).default('General'),
  status: z.enum(DOCUMENT_STATUS).default('Active'),
  expiry_date: optionalDate(),
  filename: text(260).default('')
});

const performance = z.strictObject({
  employee_id: uuid(),
  period: requiredText(40),
  score: z.coerce.number().min(0).max(100).default(0),
  goals_completed: z.coerce.number().int().min(0).max(999).default(0),
  goals_total: z.coerce.number().int().min(0).max(999).default(0),
  status: z.enum(REVIEW_STATUS).default('Scheduled'),
  reviewer: text(160).default(''),
  notes: text(2000).default('')
});

const announcement = z.strictObject({
  title: requiredText(200),
  message: text(4000).default(''),
  audience: text(120).default('All Departments'),
  publish_date: date(),
  status: z.enum(ANNOUNCEMENT_STATUS).default('Draft')
});

const task = z.strictObject({
  title: requiredText(200),
  employee_id: uuid().nullish(),
  assigned_to: text(160).default('HR Team'),
  priority: z.enum(TASK_PRIORITY).default('Normal'),
  due_date: optionalDate(),
  status: z.enum(TASK_STATUS).default('Not Started'),
  notes: text(2000).default('')
});

// ---------------------------- self-service ----------------------------

const portalClockIn = z.strictObject({ work_state: z.enum(WORK_STATE) });
const portalLeave = z.strictObject({
  type: requiredText(60), start_date: date(), end_date: date(), reason: text(2000).default('')
});
const portalRequest = z.strictObject({ type: z.enum(REQUEST_TYPE), details: requiredText(2000) });
const portalTask = z.strictObject({ id: uuid() });

// ------------------------------ admin ---------------------------------

const account = z.strictObject({
  username: username(),
  email: z.string().trim().toLowerCase().email('Enter a valid email address').max(200),
  full_name: requiredText(160),
  role: z.enum(ROLES),
  password: password(),
  employee_id: uuid().nullish(),
  must_change_password: z.coerce.boolean().default(true)
}).refine(v => v.role !== 'Employee' || Boolean(v.employee_id), {
  message: 'An employee portal account must be linked to an employee record', path: ['employee_id']
});

const accountUpdate = z.strictObject({
  username: username().optional(),
  full_name: requiredText(160).optional(),
  role: z.enum(ROLES).optional(),
  status: z.enum(['Active', 'Disabled', 'Locked']).optional(),
  employee_id: uuid().nullish(),
  must_change_password: z.coerce.boolean().optional()
});

const accountPasswordReset = z.strictObject({ password: password(), must_change_password: z.coerce.boolean().default(true) });
const leaveDecision = z.strictObject({ status: z.enum(['Approved', 'Rejected', 'Cancelled']), note: text(500).default('') });
const payrollRelease = z.strictObject({ release: z.coerce.boolean().default(true) });
/** Sets the status of every live row in one batch, optionally only those in one status now. */
const departmentLabel = () => z.string().trim()
  .min(1, 'Give the department a name').max(80, 'Keep the name to 80 characters');
const departmentName = z.strictObject({ name: departmentLabel() });
const departmentRename = z.strictObject({ from: departmentLabel(), to: departmentLabel() });
const departmentAssign = z.strictObject({
  name: departmentLabel(),
  employee_ids: z.array(uuid()).max(1000)
});

const payrollBatchStatus = z.strictObject({
  period: text(40).min(1),
  status: z.enum(PAYROLL_STATUS),
  from_status: z.enum(PAYROLL_STATUS).optional()
});

// Generating a period. The label may be left out, and the database names
// the period from the cadence in force rather than the browser guessing.
const payrollGenerate = z.strictObject({
  from: date(),
  to: date(),
  period: requiredText(40).optional(),
  // Left out means every employee whatever their tag, which is what a
  // one-off generation over a chosen range should do.
  cadence: z.enum(['weekly', 'biweekly', 'monthly']).optional()
}).refine(value => value.to >= value.from, {
  message: 'The period must end on or after it starts', path: ['to']
});
const portalRequestDecision = z.strictObject({ status: z.enum(['Approved', 'Rejected']), response: text(2000).default('') });
const archiveAction = z.strictObject({ archived: z.coerce.boolean().default(true) });
const moduleReset = z.strictObject({ confirm: requiredText(60) });
const settingUpdate = z.strictObject({ value: z.unknown() });

const listQuery = z.object({
  limit: z.coerce.number().int().min(1).max(1000).default(200),
  offset: z.coerce.number().int().min(0).max(100000).default(0),
  search: text(120).optional(),
  status: text(60).optional(),
  department: text(80).optional(),
  employee_id: uuid().optional(),
  period: text(40).optional(),
  from: date().optional(),
  to: date().optional(),
  stage: text(60).optional(),
  include_archived: z.enum(['true', 'false']).default('false'),
  order: text(60).optional(),
  direction: z.enum(['asc', 'desc']).default('desc')
}).partial({ limit: true, offset: true, include_archived: true, direction: true });

module.exports = {
  enums: {
    EMPLOYEE_STATUS, EMPLOYEE_CATEGORY, PAY_FREQUENCY, ATTENDANCE_STATUS, WORK_STATE, LEAVE_STATUS,
    HIRING_STAGE, PAYROLL_STATUS, DOCUMENT_STATUS, REVIEW_STATUS, ANNOUNCEMENT_STATUS,
    TASK_PRIORITY, TASK_STATUS, ONBOARDING_STATUS, REQUEST_TYPE, ROLES
  },
  password, username, login, changePassword, employee, attendance, leave, applicant, onboarding,
  payroll, payrollRules, document, performance, announcement, task,
  portalClockIn, portalLeave, portalRequest, portalTask,
  account, accountUpdate, accountPasswordReset, leaveDecision, payrollRelease, payrollBatchStatus, departmentName, departmentRename, departmentAssign, payrollGenerate,
  portalRequestDecision, archiveAction, moduleReset, settingUpdate, listQuery
};
