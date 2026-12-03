import { api } from '../api.js';
import { resourceScreen } from '../resource.js';
import { el, fmt, badge, modal, toast, toastError, card, table, clear, spinner, confirmAction } from '../ui.js';
import { splitHours, hoursHint } from '../hours.js';
import {
  can, employeeOptions, employeeById, setting, state, loadReferenceData,
  payCategoryOptions, departmentNames
} from '../state.js';

const departments = () => departmentNames();
const employeeStatuses = () => setting('employee_statuses',
  ['Active', 'On Leave', 'Probationary', 'Resigned', 'Terminated', 'Contractual', 'Intern']);
const leaveTypes = () => setting('leave_types',
  ['Vacation Leave', 'Sick Leave', 'Emergency Leave', 'Maternity Leave', 'Paternity Leave', 'Unpaid Leave']);
const documentCategories = () => setting('document_categories',
  ['Contract', 'Government ID', 'Certificate', 'Payslip', 'Policy', 'Memo', 'Clearance', 'General']);

// How often this person is paid. It decides which generation run picks them
// up, so one payroll can pay some people weekly and others monthly. The
// value on the left is what the database stores.
const PAY_FREQUENCIES = [
  ['Weekly', 'Weekly'],
  ['Biweekly', 'Every two weeks'],
  ['Monthly', 'Monthly']
];
const payFrequencyLabel = value =>
  (PAY_FREQUENCIES.find(([stored]) => stored === value) || [null, value || 'Weekly'])[1];
const today = () => new Date().toISOString().slice(0, 10);

const employeeCell = row => {
  const employee = row.employee || employeeById(row.employee_id);
  if (!employee) return '—';
  return el('div', { class: 'cell-person' }, [
    el('strong', { text: fmt.name(employee) }),
    el('small', { text: `${employee.employee_no}${employee.department ? ' · ' + employee.department : ''}` })
  ]);
};

// ------------------------------ employees ------------------------------

export const employeesScreen = resourceScreen({
  module: 'employees',
  title: 'Employees',
  subtitle: 'The directory of record. The payroll category decides how pay is calculated.',
  createLabel: 'Add employee',
  filters: [
    { name: 'department', label: 'All departments', options: departments },
    { name: 'status', label: 'All statuses', options: employeeStatuses }
  ],
  columns: () => [
    {
      label: 'Employee',
      render: row => el('div', { class: 'cell-person' }, [
        el('strong', { text: `${row.first_name} ${row.last_name}` }),
        el('small', { text: `${row.employee_no} · ${row.email}` })
      ])
    },
    { label: 'Department', key: 'department' },
    { label: 'Position', key: 'position' },
    { label: 'Category', render: row => badge(row.employee_category) },
    { label: 'Paid', render: row => badge(payFrequencyLabel(row.pay_frequency)) },
    { label: 'Status', render: row => badge(row.status) },
    { label: 'Hired', render: row => fmt.date(row.hire_date) },
    { label: 'Leave', align: 'right', render: row => `${Number(row.leave_balance || 0)} d` }
  ],
  fields: () => [
    { name: 'employee_no', label: 'Employee number', required: true, maxlength: 40 },
    { name: 'first_name', label: 'First name', required: true },
    { name: 'last_name', label: 'Last name', required: true },
    { name: 'email', label: 'Email', type: 'email', required: true },
    { name: 'phone', label: 'Phone' },
    { name: 'department', label: 'Department', type: 'select', options: departments(), required: true },
    { name: 'position', label: 'Position' },
    { name: 'status', label: 'Employment status', type: 'select', options: employeeStatuses() },
    {
      name: 'employee_category', label: 'Payroll category', type: 'select', options: payCategoryOptions(),
      hint: 'Decides how pay is calculated. Add your own categories under Compensation rules.'
    },
    {
      name: 'pay_frequency', label: 'Paid', type: 'select', options: PAY_FREQUENCIES, value: 'Weekly',
      hint: 'How often this person is paid. Payroll is generated per period for the people on that cadence, so weekly and monthly staff can sit in the same payroll.'
    },
    { name: 'hire_date', label: 'Hire date', type: 'date', value: today(), required: true },
    { name: 'employment_type', label: 'Employment type', value: 'Full Time' },
    { name: 'salary_grade', label: 'Salary grade' },
    { name: 'salary', label: 'Reference salary', type: 'number', step: '0.01', min: '0', value: 0 },
    { name: 'leave_balance', label: 'Leave balance (days)', type: 'number', step: '0.5', min: '0', value: 10 },
    { name: 'manager_id', label: 'Reports to', type: 'select', options: employeeOptions({ includeBlank: true }) },
    { name: 'emergency_contact', label: 'Emergency contact', full: true },
    { name: 'address', label: 'Address', full: true },
    { name: 'notes', label: 'HR notes', type: 'textarea', full: true }
  ],
  toPayload: values => ({ ...values, manager_id: values.manager_id || null }),
  rowActions: row => [['View', () => viewEmployee(row)]],
  beforeTable(container) {
    container.append(el('div', { class: 'inline-tools' }, [
      el('button', {
        class: 'btn btn-ghost btn-sm', type: 'button', text: 'Departments',
        onclick: () => { location.hash = '#departments'; }
      }),
      el('button', {
        class: 'btn btn-ghost btn-sm', type: 'button', text: 'Export CSV',
        onclick: () => { location.href = '/api/employees/export/csv'; }
      })
    ]));
  }
});

// ------------------------------ departments ----------------------------
// Kept by HR: add, rename (everyone in it moves with the name), remove an
// empty one, and tag people with one.

export async function departmentsScreen(container, { quiet = false } = {}) {
  if (!quiet) clear(container).append(spinner());
  try {
    const [{ data: list }] = await Promise.all([
      api.get('/api/departments'),
      loadReferenceData({ force: true })
    ]);
    const editable = can('employees', 'write');
    const refresh = () => departmentsScreen(container, { quiet: true });

    const run = async (work, done) => {
      try {
        const result = await work();
        toast(done(result?.data || {}), 'good');
      } catch (error) { toastError(error); }
      refresh();
    };

    const add = async () => {
      const values = await modal({
        title: 'Add a department',
        submitLabel: 'Add department',
        fields: [{ name: 'name', label: 'Department name', required: true, maxlength: 80 }]
      });
      if (values) run(() => api.post('/api/departments', { name: values.name }), d => `${d.name} added`);
    };

    const rename = async row => {
      const values = await modal({
        title: `Rename ${row.name}`,
        description: row.employees
          ? `The ${row.employees} employee(s) in ${row.name} move to the new name with it.`
          : 'Nobody is in this department yet.',
        submitLabel: 'Rename',
        fields: [{ name: 'to', label: 'New name', required: true, maxlength: 80, value: row.name }]
      });
      if (!values || values.to.trim() === row.name) return;
      run(() => api.post('/api/departments/rename', { from: row.name, to: values.to }),
        d => `Renamed to ${d.to}${d.employees ? `; ${d.employees} employee(s) moved` : ''}`);
    };

    const remove = async row => {
      const ok = await confirmAction({
        title: `Remove ${row.name}?`,
        message: 'It is taken off the list. Records that mention it keep the name.',
        confirmLabel: 'Remove department'
      });
      if (ok) run(() => api.post('/api/departments/remove', { name: row.name }), d => `${d.name} removed`);
    };

    // One tick box per person: ticked is in this department. Unticking does
    // not move anyone out, since everyone has to be in some department;
    // tag them with the other one instead.
    const tag = async row => {
      const people = state.employees.filter(e => !e.archived_at);
      if (!people.length) { toast('There are no employees to tag yet', 'warn'); return; }
      const values = await modal({
        title: `Tag employees with ${row.name}`,
        description: 'Tick everyone who belongs in this department. Their current department is shown beside the name. '
          + 'To take someone out, tag them with their new department.',
        submitLabel: 'Save tags',
        wide: true,
        fields: people.map(person => ({
          name: person.id, type: 'checkbox',
          label: `${person.last_name}, ${person.first_name} (${person.employee_no})${person.department && person.department !== row.name ? ` — now ${person.department}` : ''}`,
          value: person.department === row.name
        }))
      });
      if (!values) return;
      const ids = people.filter(p => values[p.id] && p.department !== row.name).map(p => p.id);
      if (!ids.length) { toast('Nobody new to tag', 'info'); return; }
      run(() => api.post('/api/departments/assign', { name: row.name, employee_ids: ids }),
        d => `${d.changed} employee(s) tagged ${d.name}`);
    };

    const tools = el('div', { class: 'tools' }, [
      el('button', { class: 'btn btn-ghost', type: 'button', text: '‹ Employees', onclick: () => { location.hash = '#employees'; } }),
      editable ? el('button', { class: 'btn btn-primary', type: 'button', text: '+ Add department', onclick: add }) : null
    ]);

    const rows = table([
      { label: 'Department', render: row => el('div', { class: 'cell-person' }, [
        el('strong', { text: row.name }),
        row.listed ? null : el('small', { class: 'muted', text: 'on an employee but not in the list — rename or tag to keep it' })
      ]) },
      { label: 'Employees', align: 'right', render: row => String(row.employees) },
      {
        label: '', align: 'right',
        render: row => (editable ? el('div', { class: 'row-actions' }, [
          el('button', { class: 'btn btn-sm btn-ghost', type: 'button', text: 'Tag employees', onclick: () => tag(row) }),
          el('button', { class: 'btn btn-sm btn-ghost', type: 'button', text: 'Rename', onclick: () => rename(row) }),
          row.employees ? null : el('button', { class: 'btn btn-sm btn-danger', type: 'button', text: 'Remove', onclick: () => remove(row) })
        ]) : el('span'))
      }
    ], list, { empty: 'No departments yet. Add the first one.' });

    clear(container).append(card('Departments',
      'The departments an employee can be filed under. Renaming one moves everyone in it; a department with people in it cannot be removed.',
      rows, tools));
  } catch (error) {
    if (quiet) return;
    clear(container).append(el('p', { class: 'form-error', text: error.message }));
  }
}

async function viewEmployee(row) {
  const lines = [
    ['Employee number', row.employee_no], ['Email', row.email], ['Phone', row.phone],
    ['Department', row.department], ['Position', row.position], ['Status', row.status],
    ['Payroll category', row.employee_category], ['Paid', payFrequencyLabel(row.pay_frequency)],
    ['Hire date', fmt.date(row.hire_date)],
    ['Employment type', row.employment_type], ['Salary grade', row.salary_grade],
    ['Reference salary', fmt.money(row.salary)], ['Leave balance', `${row.leave_balance} days`],
    ['Reports to', fmt.name(employeeById(row.manager_id))],
    ['Emergency contact', row.emergency_contact], ['Address', row.address], ['HR notes', row.notes]
  ];
  await modal({
    title: `${row.first_name} ${row.last_name}`,
    description: 'Read-only view of the employee record.',
    submitLabel: 'Close',
    wide: true,
    fields: lines.map(([label, value]) => ({
      name: label, label, value: fmt.text(value), disabled: true, full: label === 'HR notes'
    }))
  });
}

// ------------------------------ attendance -----------------------------

export const attendanceScreen = resourceScreen({
  module: 'attendance',
  title: 'Attendance',
  subtitle: 'One record per employee per day. Hours feed straight into payroll.',
  createLabel: 'Add attendance',
  filters: [
    { name: 'status', label: 'All statuses', options: ['Present', 'Late', 'Absent', 'Half Day', 'Holiday', 'Rest Day'] },
    { name: 'work_state', label: 'Any location', options: ['Work On Site', 'Work From Home'] }
  ],
  columns: () => [
    { label: 'Employee', render: employeeCell },
    { label: 'Date', render: row => fmt.date(row.work_date) },
    { label: 'In', render: row => fmt.text(row.clock_in) },
    { label: 'Out', render: row => fmt.text(row.clock_out) },
    { label: 'Hours', align: 'right', render: row => Number(row.total_hours || 0).toFixed(2) },
    { label: 'Overtime', align: 'right', render: row => Number(row.overtime_hours || 0).toFixed(2) },
    { label: 'Location', render: row => badge(row.work_state) },
    { label: 'Status', render: row => badge(row.status) }
  ],
  fields: () => [
    { name: 'employee_id', label: 'Employee', type: 'select', options: employeeOptions(), required: true },
    { name: 'work_date', label: 'Work date', type: 'date', value: today(), required: true },
    // A time input, not a box to type into: '05:00' typed by hand is five
    // in the morning to the database and five in the afternoon to the
    // person typing it, and an eight-hour day becomes a twenty-hour one.
    { name: 'clock_in', label: 'Clock in', type: 'time' },
    { name: 'clock_out', label: 'Clock out', type: 'time' },
    {
      name: 'total_hours', label: 'Working hours', type: 'number',
      step: '0.01', min: '0', max: '24', value: 0, readonly: true,
      hint: values => hoursHint(values.clock_in, values.clock_out, values.status)
    },
    {
      name: 'overtime_hours', label: 'Overtime hours', type: 'number',
      step: '0.01', min: '0', max: '24', value: 0, readonly: true,
      hint: 'Everything past the eighth hour. Worked out from the times, and checked again by the database.'
    },
    { name: 'status', label: 'Status', type: 'select', options: ['Present', 'Late', 'Absent', 'Half Day', 'Holiday', 'Rest Day'] },
    { name: 'work_state', label: 'Work location', type: 'select', options: ['Work On Site', 'Work From Home'] },
    { name: 'shift', label: 'Shift', value: 'Day Shift' },
    { name: 'notes', label: 'Notes', type: 'textarea', full: true }
  ],
  // Hours and overtime are not asked for: they follow from the clock times,
  // and the same rule runs again in the database, which has the last word.
  recompute: values => splitHours(values.clock_in, values.clock_out, values.status)
});

// -------------------------------- leave --------------------------------

export const leaveScreen = resourceScreen({
  module: 'leave',
  title: 'Leave',
  subtitle: 'Approving paid leave charges the balance in the same transaction.',
  createLabel: 'Record leave',
  filters: [
    { name: 'status', label: 'All statuses', options: ['Pending', 'Approved', 'Rejected', 'Cancelled'] },
    { name: 'type', label: 'All types', options: leaveTypes }
  ],
  columns: () => [
    { label: 'Employee', render: employeeCell },
    { label: 'Type', key: 'type' },
    { label: 'From', render: row => fmt.date(row.start_date) },
    { label: 'To', render: row => fmt.date(row.end_date) },
    { label: 'Days', align: 'right', render: row => Number(row.days || 0) },
    { label: 'Source', render: row => badge(row.portal_submitted ? 'Portal' : 'HR entry') },
    { label: 'Status', render: row => badge(row.status) }
  ],
  fields: () => [
    { name: 'employee_id', label: 'Employee', type: 'select', options: employeeOptions(), required: true },
    { name: 'type', label: 'Leave type', type: 'select', options: leaveTypes(), required: true },
    { name: 'start_date', label: 'Start date', type: 'date', value: today(), required: true },
    { name: 'end_date', label: 'End date', type: 'date', value: today(), required: true },
    { name: 'days', label: 'Days', type: 'number', step: '0.5', min: '0.5', value: 1, required: true },
    { name: 'reason', label: 'Reason', type: 'textarea', full: true }
  ],
  rowActions: (row, reload) => {
    if (row.status !== 'Pending' || !can('leave', 'write')) return [];
    const decide = async status => {
      const values = await modal({
        title: `${status === 'Approved' ? 'Approve' : 'Reject'} leave request`,
        description: `${row.days} day(s) of ${row.type}. Approving paid leave deducts the days from the balance.`,
        fields: [{ name: 'note', label: 'Note for the employee', type: 'textarea', full: true }],
        submitLabel: status
      });
      if (!values) return;
      try {
        await api.post(`/api/leave/${row.id}/decision`, { status, note: values.note });
        toast(`Leave ${status.toLowerCase()}`, 'good');
        reload();
      } catch (error) { toastError(error); }
    };
    return [['Approve', () => decide('Approved'), 'good'], ['Reject', () => decide('Rejected'), 'warn']];
  }
});

// ----------------------------- recruitment -----------------------------

const STAGES = ['New Applicant', 'Screening', 'Interview', 'Assessment', 'Offered', 'Hired', 'Rejected'];

export const recruitmentScreen = resourceScreen({
  module: 'applicants',
  title: 'Recruitment',
  subtitle: 'The hiring pipeline. Hiring an applicant creates their employee record.',
  createLabel: 'Add applicant',
  filters: [{ name: 'stage', label: 'All stages', options: STAGES }],
  columns: () => [
    {
      label: 'Applicant',
      render: row => el('div', { class: 'cell-person' }, [
        el('strong', { text: row.name }), el('small', { text: row.email })
      ])
    },
    { label: 'Position', key: 'position' },
    { label: 'Source', key: 'source' },
    { label: 'Interview', render: row => fmt.date(row.interview_date) },
    { label: 'Stage', render: row => badge(row.stage) }
  ],
  fields: () => [
    { name: 'name', label: 'Applicant name', required: true },
    { name: 'email', label: 'Email', type: 'email', required: true },
    { name: 'phone', label: 'Phone' },
    { name: 'position', label: 'Position applied for' },
    { name: 'stage', label: 'Hiring stage', type: 'select', options: STAGES },
    { name: 'source', label: 'Source', value: 'Direct' },
    { name: 'interview_date', label: 'Interview date', type: 'date' },
    { name: 'notes', label: 'Notes', type: 'textarea', full: true }
  ],
  toPayload: values => ({ ...values, interview_date: values.interview_date || null }),
  rowActions: (row, reload) => {
    if (row.stage === 'Hired' || row.hired_employee_id || !can('employees', 'write')) return [];
    return [['Hire', async () => {
      const [first, ...rest] = String(row.name || '').split(' ');
      const values = await modal({
        title: `Hire ${row.name}`,
        description: 'This creates the employee record and marks the applicant as hired.',
        submitLabel: 'Create employee',
        wide: true,
        fields: [
          { name: 'employee_no', label: 'Employee number', required: true, value: 'EMP-' + Math.floor(1000 + Math.random() * 9000) },
          { name: 'first_name', label: 'First name', required: true, value: first || row.name },
          { name: 'last_name', label: 'Last name', required: true, value: rest.join(' ') },
          { name: 'email', label: 'Work email', type: 'email', required: true, value: row.email },
          { name: 'phone', label: 'Phone', value: row.phone },
          { name: 'department', label: 'Department', type: 'select', options: departments(), required: true },
          { name: 'position', label: 'Position', value: row.position },
          { name: 'employee_category', label: 'Payroll category', type: 'select', options: payCategoryOptions() },
          { name: 'pay_frequency', label: 'Paid', type: 'select', options: PAY_FREQUENCIES },
          { name: 'status', label: 'Employment status', type: 'select', options: employeeStatuses(), value: 'Probationary' },
          { name: 'hire_date', label: 'Hire date', type: 'date', value: today(), required: true },
          { name: 'employment_type', label: 'Employment type', value: 'Full Time' },
          { name: 'salary', label: 'Reference salary', type: 'number', step: '0.01', min: '0', value: 0 },
          { name: 'leave_balance', label: 'Leave balance (days)', type: 'number', step: '0.5', min: '0', value: 10 }
        ]
      });
      if (!values) return;
      try {
        await api.post(`/api/applicants/${row.id}/hire`, values);
        toast('Employee record created from applicant', 'good');
        reload();
      } catch (error) { toastError(error); }
    }, 'good']];
  }
});

// ------------------------------ onboarding -----------------------------

const ONBOARDING_STATUS = ['Not Started', 'In Progress', 'Completed', 'On Hold'];

export const onboardingScreen = resourceScreen({
  module: 'onboarding',
  title: 'Onboarding',
  subtitle: 'Checklists for new joiners.',
  createLabel: 'Start onboarding',
  filters: [{ name: 'status', label: 'All statuses', options: ONBOARDING_STATUS }],
  columns: () => [
    { label: 'Employee', render: employeeCell },
    { label: 'Start', render: row => fmt.date(row.start_date) },
    { label: 'Owner', key: 'owner' },
    {
      label: 'Checklist',
      render: row => {
        const tasks = Array.isArray(row.tasks) ? row.tasks : [];
        const done = tasks.filter(t => t.done).length;
        return el('div', { class: 'progress' }, [
          el('span', { class: 'progress-bar' }, el('span', {
            class: 'progress-fill', style: `width:${tasks.length ? Math.round((done / tasks.length) * 100) : 0}%`
          })),
          el('small', { text: `${done}/${tasks.length}` })
        ]);
      }
    },
    { label: 'Status', render: row => badge(row.status) }
  ],
  fields: row => [
    { name: 'employee_id', label: 'Employee', type: 'select', options: employeeOptions(), required: true },
    { name: 'start_date', label: 'Start date', type: 'date', value: today(), required: true },
    { name: 'owner', label: 'Owner', value: 'HR Team' },
    { name: 'status', label: 'Status', type: 'select', options: ONBOARDING_STATUS },
    {
      name: 'task_text', label: 'Checklist — one task per line, prefix with [x] when done',
      type: 'textarea', rows: 6, full: true,
      value: (Array.isArray(row?.tasks) && row.tasks.length ? row.tasks : [
        { name: 'Documents submitted' }, { name: 'Contract signed' }, { name: 'Account setup' },
        { name: 'Orientation scheduled' }, { name: 'Policy acknowledged' }
      ]).map(t => `${t.done ? '[x] ' : ''}${t.name}`).join('\n')
    },
    { name: 'notes', label: 'Notes', type: 'textarea', full: true }
  ],
  toPayload: values => {
    const { task_text: taskText, ...rest } = values;
    const tasks = String(taskText || '').split('\n').map(line => line.trim()).filter(Boolean).map(line => ({
      name: line.replace(/^\[[ xX]\]\s*/, '').slice(0, 200),
      done: /^\[[xX]\]/.test(line)
    }));
    return { ...rest, tasks };
  }
});

// ----------------------------- performance -----------------------------

export const performanceScreen = resourceScreen({
  module: 'performance',
  title: 'Performance',
  subtitle: 'Review cycles. An employee sees a review once it is marked completed.',
  createLabel: 'Add review',
  filters: [{ name: 'status', label: 'All statuses', options: ['Scheduled', 'In Progress', 'Completed', 'Cancelled'] }],
  columns: () => [
    { label: 'Employee', render: employeeCell },
    { label: 'Period', key: 'period' },
    { label: 'Score', align: 'right', render: row => Number(row.score || 0).toFixed(1) },
    { label: 'Goals', align: 'right', render: row => `${row.goals_completed}/${row.goals_total}` },
    { label: 'Reviewer', key: 'reviewer' },
    { label: 'Status', render: row => badge(row.status) }
  ],
  fields: () => [
    { name: 'employee_id', label: 'Employee', type: 'select', options: employeeOptions(), required: true },
    { name: 'period', label: 'Review period', required: true, placeholder: '2026-H1' },
    { name: 'score', label: 'Score (0-100)', type: 'number', step: '0.1', min: '0', max: '100', value: 0 },
    { name: 'goals_completed', label: 'Goals completed', type: 'number', min: '0', value: 0 },
    { name: 'goals_total', label: 'Goals total', type: 'number', min: '0', value: 0 },
    { name: 'status', label: 'Status', type: 'select', options: ['Scheduled', 'In Progress', 'Completed', 'Cancelled'] },
    { name: 'reviewer', label: 'Reviewer' },
    { name: 'notes', label: 'Notes', type: 'textarea', full: true }
  ]
});

// ---------------------------- announcements ----------------------------

export const announcementsScreen = resourceScreen({
  module: 'announcements',
  title: 'Announcements',
  subtitle: 'A published notice reaches the employee portal on its publish date.',
  createLabel: 'New announcement',
  filters: [{ name: 'status', label: 'All statuses', options: ['Draft', 'Published', 'Expired'] }],
  columns: () => [
    { label: 'Title', key: 'title' },
    { label: 'Audience', key: 'audience' },
    { label: 'Publish date', render: row => fmt.date(row.publish_date) },
    { label: 'Status', render: row => badge(row.status) }
  ],
  fields: () => [
    { name: 'title', label: 'Title', required: true },
    { name: 'audience', label: 'Audience', type: 'select', options: ['All Departments', ...departments()] },
    { name: 'publish_date', label: 'Publish date', type: 'date', value: today(), required: true },
    { name: 'status', label: 'Status', type: 'select', options: ['Draft', 'Published', 'Expired'] },
    { name: 'message', label: 'Message', type: 'textarea', rows: 5, full: true }
  ]
});

// -------------------------------- tasks --------------------------------

export const tasksScreen = resourceScreen({
  module: 'tasks',
  title: 'Tasks',
  subtitle: 'HR work items. A task assigned to an employee appears in their portal.',
  createLabel: 'Add task',
  filters: [
    { name: 'status', label: 'All statuses', options: ['Not Started', 'In Progress', 'Review', 'Completed', 'Blocked'] },
    { name: 'priority', label: 'Any priority', options: ['Low', 'Normal', 'High', 'Urgent'] }
  ],
  columns: () => [
    { label: 'Task', key: 'title' },
    { label: 'Assigned to', key: 'assigned_to' },
    { label: 'Employee', render: row => (row.employee_id ? employeeCell(row) : '—') },
    { label: 'Due', render: row => fmt.date(row.due_date) },
    { label: 'Priority', render: row => badge(row.priority) },
    { label: 'Status', render: row => badge(row.status) }
  ],
  fields: () => [
    { name: 'title', label: 'Task title', required: true },
    { name: 'assigned_to', label: 'Assigned to', value: 'HR Team' },
    {
      name: 'employee_id', label: 'Visible to employee', type: 'select',
      options: employeeOptions({ includeBlank: true, blankLabel: '— internal only —' })
    },
    { name: 'priority', label: 'Priority', type: 'select', options: ['Low', 'Normal', 'High', 'Urgent'] },
    { name: 'due_date', label: 'Due date', type: 'date' },
    { name: 'status', label: 'Status', type: 'select', options: ['Not Started', 'In Progress', 'Review', 'Completed', 'Blocked'] },
    { name: 'notes', label: 'Notes', type: 'textarea', full: true }
  ],
  toPayload: values => ({ ...values, employee_id: values.employee_id || null, due_date: values.due_date || null })
});

// ------------------------------ documents ------------------------------

export const documentsScreen = resourceScreen({
  module: 'documents',
  title: 'Documents',
  subtitle: 'Files live in a private bucket; a download is a short-lived signed link.',
  createLabel: 'Add document record',
  filters: [{ name: 'status', label: 'All statuses', options: ['Draft', 'Active', 'Signed', 'Expired', 'Archived'] }],
  columns: () => [
    {
      label: 'Title',
      render: row => el('div', { class: 'cell-person' }, [
        el('strong', { text: row.title }),
        el('small', { text: row.filename || 'no file attached' })
      ])
    },
    { label: 'Employee', render: row => (row.employee_id ? employeeCell(row) : 'Company') },
    { label: 'Category', key: 'category' },
    { label: 'Expires', render: row => fmt.date(row.expiry_date) },
    { label: 'Status', render: row => badge(row.status) }
  ],
  fields: () => [
    { name: 'title', label: 'Document title', required: true },
    {
      name: 'employee_id', label: 'Employee', type: 'select',
      options: employeeOptions({ includeBlank: true, blankLabel: '— company document —' })
    },
    { name: 'owner', label: 'Owner', value: 'Company' },
    { name: 'category', label: 'Category', type: 'select', options: documentCategories() },
    { name: 'status', label: 'Status', type: 'select', options: ['Draft', 'Active', 'Signed', 'Expired', 'Archived'] },
    { name: 'expiry_date', label: 'Expiry date', type: 'date' },
    { name: 'filename', label: 'File name (for records with no upload)' }
  ],
  toPayload: values => ({
    ...values,
    employee_id: values.employee_id || null,
    expiry_date: values.expiry_date || null
  }),
  rowActions: row => (row.storage_path ? [['Download', async () => {
    try {
      const { data } = await api.get(`/api/documents/${row.id}/download`);
      window.open(data.url, '_blank', 'noopener');
    } catch (error) { toastError(error); }
  }]] : []),
  beforeTable(container, rows, reload) {
    if (!can('documents', 'write')) return;
    const fileInput = el('input', { type: 'file', hidden: true });
    fileInput.addEventListener('change', async () => {
      const file = fileInput.files?.[0];
      if (!file) return;
      const values = await modal({
        title: 'Upload document',
        description: `${file.name} · ${(file.size / 1024).toFixed(0)} KB`,
        submitLabel: 'Upload',
        fields: [
          { name: 'title', label: 'Document title', required: true, value: file.name.replace(/\.[^.]+$/, '') },
          {
            name: 'employee_id', label: 'Employee', type: 'select',
            options: employeeOptions({ includeBlank: true, blankLabel: '— company document —' })
          },
          { name: 'category', label: 'Category', type: 'select', options: documentCategories() },
          { name: 'status', label: 'Status', type: 'select', options: ['Active', 'Signed', 'Draft'] },
          { name: 'expiry_date', label: 'Expiry date', type: 'date' }
        ]
      });
      fileInput.value = '';
      if (!values) return;
      const form = new FormData();
      form.append('file', file);
      for (const [key, value] of Object.entries(values)) if (value) form.append(key, value);
      try {
        await api.upload('/api/documents/upload', form);
        toast('Document uploaded', 'good');
        reload();
      } catch (error) { toastError(error); }
    });
    container.append(el('div', { class: 'inline-tools' }, [
      el('button', { class: 'btn btn-ghost btn-sm', type: 'button', text: 'Upload file', onclick: () => fileInput.click() }),
      fileInput
    ]));
  }
});

// --------------------------- portal requests ---------------------------

export async function portalRequestsScreen(container, { quiet = false } = {}) {
  if (!quiet) clear(container).append(spinner());
  try {
    const { data } = await api.get('/api/portal-requests');
    const decide = async (row, status) => {
      const values = await modal({
        title: `${status === 'Approved' ? 'Approve' : 'Reject'} request`,
        description: row.details,
        fields: [{ name: 'response', label: 'Reply to the employee', type: 'textarea', full: true }],
        submitLabel: status
      });
      if (!values) return;
      try {
        await api.post(`/api/portal-requests/${row.id}/decision`, { status, response: values.response });
        toast('Request updated', 'good');
        portalRequestsScreen(container);
      } catch (error) { toastError(error); }
    };

    clear(container).append(card(
      'Employee requests',
      'Submitted from the self-service portal: corrections, inquiries, document requests.',
      table([
        { label: 'Employee', render: employeeCell },
        { label: 'Type', key: 'type' },
        { label: 'Details', render: row => el('span', { class: 'cell-wrap', text: row.details }) },
        { label: 'Submitted', render: row => fmt.dateTime(row.created_at) },
        { label: 'Status', render: row => badge(row.status) },
        {
          label: '', align: 'right',
          render: row => (row.status !== 'Pending' || !can('portal_requests', 'write')
            ? el('span', { class: 'muted', text: row.response || '' })
            : el('div', { class: 'row-actions' }, [
              el('button', { class: 'btn btn-sm btn-good', type: 'button', text: 'Approve', onclick: () => decide(row, 'Approved') }),
              el('button', { class: 'btn btn-sm btn-warn', type: 'button', text: 'Reject', onclick: () => decide(row, 'Rejected') })
            ]))
        }
      ], data, { empty: 'No employee requests yet.' })
    ));
  } catch (error) {
    // A refresh nobody asked for leaves what is on screen alone: stale
    // figures beat an error page replacing a screen being read.
    if (quiet) return;
    clear(container).append(el('p', { class: 'form-error', text: error.message }));
  }
}
