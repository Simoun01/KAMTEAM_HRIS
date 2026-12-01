import { api } from './api.js';
import { el, clear, fmt, badge, table, card, modal, toast, toastError, spinner, stat } from './ui.js';

/**
 * Employee self-service.
 *
 * Everything on this page comes from one call that reads the employee's own
 * rows under their own token. A payslip only appears here once HR has
 * released that exact set of figures; if an amount changes afterwards, the
 * database withdraws it again.
 */
let dashboard = null;
let section = 'home';

const content = () => document.getElementById('content');

const SECTIONS = [
  ['home', 'Home'],
  ['attendance', 'Attendance'],
  ['leave', 'Leave'],
  ['payslips', 'Payslips'],
  ['tasks', 'Tasks'],
  ['documents', 'Documents'],
  ['requests', 'Requests']
];

async function load() {
  const { data } = await api.get('/api/portal/dashboard');
  dashboard = data;
  return data;
}

function navigate(next) {
  section = next;
  for (const button of document.getElementById('portal-nav').querySelectorAll('button')) {
    button.classList.toggle('active', button.dataset.section === next);
  }
  render();
}

function buildNav() {
  const host = clear(document.getElementById('portal-nav'));
  for (const [id, label] of SECTIONS) {
    host.append(el('button', {
      type: 'button', class: `nav-pill${id === section ? ' active' : ''}`,
      dataset: { section: id }, text: label, onclick: () => navigate(id)
    }));
  }
}

async function act(call, successMessage) {
  try {
    await call();
    toast(successMessage, 'good');
    await load();
    render();
  } catch (error) {
    toastError(error);
  }
}

// -------------------------------- sections ------------------------------

function homeSection() {
  const profile = dashboard.profile || {};
  const pendingLeave = (dashboard.leave || []).filter(l => l.status === 'Pending').length;
  const openTasks = (dashboard.tasks || []).filter(t => !['Completed', 'Review'].includes(t.status)).length;

  const announcements = (dashboard.announcements || []).length
    ? el('ul', { class: 'feed' }, dashboard.announcements.map(a => el('li', {}, [
      el('strong', { text: a.title }),
      el('p', { text: a.message }),
      el('small', { class: 'muted', text: fmt.date(a.publish_date) })
    ])))
    : el('p', { class: 'empty', text: 'No announcements right now.' });

  return [
    card(`Hello, ${profile.first_name || 'there'}`,
      `${profile.position || ''}${profile.department ? ' · ' + profile.department : ''} · ${profile.employee_no || ''}`,
      el('div', { class: 'stat-grid stat-grid-wide' }, [
        stat('Leave balance', `${Number(profile.leave_balance || 0)} days`),
        stat('Leave awaiting decision', String(pendingLeave)),
        stat('Open tasks', String(openTasks)),
        stat('Payslips available', String((dashboard.payroll || []).length)),
        stat('Employment status', profile.status || '—'),
        stat('Today', fmt.date(dashboard.today))
      ]), clockTools()),
    card('Announcements', 'From your HR team', announcements)
  ];
}

function clockTools() {
  const tools = el('div', { class: 'tools' });
  if (dashboard.clock_state === 'out') {
    tools.append(el('button', {
      class: 'btn btn-primary', type: 'button', text: 'Clock in',
      onclick: async () => {
        const values = await modal({
          title: 'Clock in',
          description: 'Your clock-in time is taken from the server in Asia/Manila, not from this device.',
          submitLabel: 'Clock in',
          fields: [{
            name: 'work_state', label: 'Where are you working today?', type: 'select',
            options: ['Work On Site', 'Work From Home']
          }]
        });
        if (!values) return;
        act(() => api.post('/api/portal/clock-in', values), 'Clocked in');
      }
    }));
  } else if (dashboard.clock_state === 'open') {
    tools.append(el('button', {
      class: 'btn btn-good', type: 'button', text: 'Clock out',
      onclick: () => act(() => api.post('/api/portal/clock-out'), 'Clocked out')
    }));
  } else {
    tools.append(el('span', { class: 'muted', text: 'Attendance already recorded for today.' }));
  }
  return tools;
}

function attendanceSection() {
  return [card('My attendance', 'The last 60 recorded days',
    table([
      { label: 'Date', render: row => fmt.date(row.work_date) },
      { label: 'In', render: row => fmt.text(row.clock_in) },
      { label: 'Out', render: row => fmt.text(row.clock_out) },
      { label: 'Hours', align: 'right', render: row => Number(row.total_hours || 0).toFixed(2) },
      { label: 'Overtime', align: 'right', render: row => Number(row.overtime_hours || 0).toFixed(2) },
      { label: 'Location', render: row => badge(row.work_state) },
      { label: 'Status', render: row => badge(row.status) }
    ], dashboard.attendance, { empty: 'No attendance recorded yet.' }), clockTools())];
}

function leaveSection() {
  const tools = el('div', { class: 'tools' }, el('button', {
    class: 'btn btn-primary', type: 'button', text: 'Request leave',
    onclick: async () => {
      const today = dashboard.today;
      const values = await modal({
        title: 'Request leave',
        description: `You have ${Number(dashboard.profile?.leave_balance || 0)} day(s) of balance. Paid leave is checked against it when HR approves.`,
        submitLabel: 'Submit request',
        fields: [
          { name: 'type', label: 'Leave type', type: 'select', options: dashboard.leave_types, required: true },
          { name: 'start_date', label: 'From', type: 'date', value: today, required: true },
          { name: 'end_date', label: 'To', type: 'date', value: today, required: true },
          { name: 'reason', label: 'Reason', type: 'textarea', full: true }
        ]
      });
      if (!values) return;
      act(() => api.post('/api/portal/leave', values), 'Leave request submitted');
    }
  }));

  return [card('My leave', 'Requests you have submitted and their decisions',
    table([
      { label: 'Type', key: 'type' },
      { label: 'From', render: row => fmt.date(row.start_date) },
      { label: 'To', render: row => fmt.date(row.end_date) },
      { label: 'Days', align: 'right', render: row => Number(row.days || 0) },
      { label: 'Reason', render: row => el('span', { class: 'cell-wrap', text: row.reason || '' }) },
      { label: 'Status', render: row => badge(row.status) },
      { label: 'Decided', render: row => fmt.dateTime(row.decided_at) }
    ], dashboard.leave, { empty: 'No leave requests yet.' }), tools)];
}

function payslipSection() {
  const rows = dashboard.payroll || [];
  return [card('My payslips', 'Only payslips your HR team has released are shown here.',
    table([
      { label: 'Period', key: 'period' },
      { label: 'Base pay', align: 'right', render: row => fmt.money(row.base_salary) },
      { label: 'Overtime', align: 'right', render: row => fmt.money(row.overtime) },
      { label: 'Bonus', align: 'right', render: row => fmt.money(row.bonus) },
      { label: 'Deductions', align: 'right', render: row => fmt.money(row.deductions) },
      {
        label: 'SSS / PAG-IBIG / PhilHealth', align: 'right',
        render: row => `${fmt.money(row.benefit_sss)} / ${fmt.money(row.benefit_pagibig)} / ${fmt.money(row.benefit_philhealth)}`
      },
      { label: 'Net pay', align: 'right', render: row => el('strong', { text: fmt.money(row.final_salary) }) },
      { label: 'Status', render: row => badge(row.status) }
    ], rows, { empty: 'No payslips have been released to you yet.' }))];
}

function tasksSection() {
  return [card('My tasks', 'Submit a task for review when you have finished it.',
    table([
      { label: 'Task', key: 'title' },
      { label: 'Due', render: row => fmt.date(row.due_date) },
      { label: 'Priority', render: row => badge(row.priority) },
      { label: 'Status', render: row => badge(row.status) },
      { label: 'Notes', render: row => el('span', { class: 'cell-wrap', text: row.notes || '' }) },
      {
        label: '', align: 'right',
        render: row => (['Not Started', 'In Progress'].includes(row.status)
          ? el('button', {
            class: 'btn btn-sm btn-good', type: 'button', text: 'Mark for review',
            onclick: () => act(() => api.post('/api/portal/tasks/complete', { id: row.id }), 'Task submitted for review')
          })
          : el('span'))
      }
    ], dashboard.tasks, { empty: 'No tasks assigned to you.' }))];
}

function documentsSection() {
  return [
    card('My documents', 'Documents your HR team has filed against your record',
      table([
        { label: 'Title', key: 'title' },
        { label: 'Category', key: 'category' },
        { label: 'Status', render: row => badge(row.status) },
        { label: 'Expires', render: row => fmt.date(row.expiry_date) },
        {
          label: '', align: 'right',
          render: row => (row.storage_path
            ? el('button', {
              class: 'btn btn-sm btn-ghost', type: 'button', text: 'Download',
              onclick: async () => {
                try {
                  const { data } = await api.get(`/api/documents/${row.id}/download`);
                  window.open(data.url, '_blank', 'noopener');
                } catch (error) { toastError(error); }
              }
            })
            : el('span', { class: 'muted', text: 'no file' }))
        }
      ], dashboard.documents, { empty: 'No documents on file.' })),
    card('My reviews', 'Completed performance reviews',
      table([
        { label: 'Period', key: 'period' },
        { label: 'Score', align: 'right', render: row => Number(row.score || 0).toFixed(1) },
        { label: 'Goals', align: 'right', render: row => `${row.goals_completed}/${row.goals_total}` },
        { label: 'Notes', render: row => el('span', { class: 'cell-wrap', text: row.notes || '' }) }
      ], dashboard.performance, { empty: 'No completed reviews yet.' }))
  ];
}

function requestsSection() {
  const tools = el('div', { class: 'tools' }, el('button', {
    class: 'btn btn-primary', type: 'button', text: 'New request',
    onclick: async () => {
      const values = await modal({
        title: 'Send a request to HR',
        submitLabel: 'Submit',
        fields: [
          { name: 'type', label: 'Request type', type: 'select', options: dashboard.request_types, required: true },
          { name: 'details', label: 'Details', type: 'textarea', rows: 5, full: true, required: true }
        ]
      });
      if (!values) return;
      act(() => api.post('/api/portal/requests', values), 'Request submitted');
    }
  }));

  return [card('My requests', 'Corrections, inquiries and document requests',
    table([
      { label: 'Type', key: 'type' },
      { label: 'Details', render: row => el('span', { class: 'cell-wrap', text: row.details }) },
      { label: 'Submitted', render: row => fmt.dateTime(row.created_at) },
      { label: 'Status', render: row => badge(row.status) },
      { label: 'HR reply', render: row => el('span', { class: 'cell-wrap', text: row.response || '' }) }
    ], dashboard.requests, { empty: 'No requests yet.' }), tools)];
}

const RENDERERS = {
  home: homeSection, attendance: attendanceSection, leave: leaveSection,
  payslips: payslipSection, tasks: tasksSection, documents: documentsSection,
  requests: requestsSection
};

function render() {
  clear(content()).append(...(RENDERERS[section] || homeSection)());
}

// --------------------------------- start --------------------------------

async function changePassword() {
  const values = await modal({
    title: 'Change your password',
    description: 'Changing your password signs out your other devices.',
    submitLabel: 'Change password',
    fields: [
      { name: 'current_password', label: 'Current password', type: 'password', required: true, autocomplete: 'current-password' },
      {
        name: 'new_password', label: 'New password', type: 'password', required: true, autocomplete: 'new-password',
        hint: 'At least 10 characters with upper and lower case, a number and a symbol'
      }
    ]
  });
  if (!values) return;
  try {
    const { data } = await api.post('/api/auth/password', values);
    toast(data.message || 'Password changed', 'good');
  } catch (error) { toastError(error); }
}

async function start() {
  clear(content()).append(spinner('Loading your HR records…'));
  let session;
  try {
    const result = await api.session();
    session = result.data.user;
  } catch {
    location.replace('/login?next=%2Fportal');
    return;
  }
  if (session.role !== 'Employee') {
    location.replace('/');
    return;
  }

  clear(document.getElementById('account')).append(
    el('div', { class: 'account-id' }, [
      el('strong', { text: session.name || session.email }),
      el('small', { text: 'Employee' })
    ]),
    el('button', { class: 'btn btn-ghost btn-sm', type: 'button', text: 'Password', onclick: changePassword }),
    el('button', {
      class: 'btn btn-ghost btn-sm', type: 'button', text: 'Sign out',
      onclick: async () => {
        try { await api.logout(); } catch { /* cookies are cleared either way */ }
        location.replace('/login');
      }
    })
  );

  try {
    await load();
  } catch (error) {
    clear(content()).append(el('p', { class: 'form-error', text: error.message }));
    return;
  }

  document.getElementById('portal-company').textContent =
    dashboard.company?.name ? `${dashboard.company.name} · employee self-service` : 'Employee self-service';
  buildNav();
  render();

  if (session.must_change_password) await changePassword();
  keepCurrent();
}

/**
 * Keeps the portal current without anyone reloading it.
 *
 * It does not use the change feed the HR screens poll: that feed names which
 * modules have changed across the whole company, which is not an employee's
 * business, and an Employee account is refused it. What an employee needs is
 * narrower — a decision on their own leave, a new payslip, a new
 * announcement — so the portal simply re-reads its own dashboard: whenever
 * the tab is brought back to the front, and quietly every couple of minutes
 * while it is being looked at.
 */
function keepCurrent() {
  let refreshing = false;
  const refresh = async () => {
    if (refreshing || document.hidden) return;
    if (document.querySelector('.modal-backdrop')) return;   // mid-form
    refreshing = true;
    try {
      await load();
      render();
    } catch {
      // Stale figures beat an error replacing a screen being read.
    } finally {
      refreshing = false;
    }
  };

  document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
  window.addEventListener('focus', refresh);
  setInterval(refresh, 2 * 60 * 1000);
}

start();
