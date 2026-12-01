import { api } from '../api.js';
import { el, fmt, badge, modal, toast, toastError, card, table, clear, spinner, confirmAction, stat } from '../ui.js';
import { state, can, employeeOptions, loadReferenceData } from '../state.js';

const ROLES = ['HR Administrator', 'HR Manager', 'Recruitment Officer', 'Payroll Coordinator', 'Compliance Officer', 'Viewer', 'Employee'];

// ------------------------------- accounts ------------------------------

export async function accountsScreen(container, { quiet = false } = {}) {
  if (!quiet) clear(container).append(spinner());
  try {
    const [{ data: accounts }, { data: sessions }] = await Promise.all([
      api.get('/api/accounts'),
      api.get('/api/accounts/sessions').catch(() => ({ data: [] }))
    ]);
    const sessionCount = id => sessions.filter(s => s.user_id === id).length;
    const reload = () => accountsScreen(container);

    const tools = el('div', { class: 'tools' });
    if (can('accounts', 'write')) {
      tools.append(el('button', {
        class: 'btn btn-primary', type: 'button', text: '+ New account',
        onclick: () => openAccountForm(reload)
      }));
    }

    const rows = table([
      {
        label: 'Account',
        render: row => el('div', { class: 'cell-person' }, [
          el('strong', { text: row.full_name || row.username }),
          el('small', { text: `${row.username} · ${row.email}` })
        ])
      },
      { label: 'Role', render: row => badge(row.role) },
      { label: 'Status', render: row => badge(row.status) },
      {
        label: 'Employee record',
        render: row => (row.employee
          ? `${row.employee.first_name} ${row.employee.last_name} (${row.employee.employee_no})`
          : '—')
      },
      { label: 'Last sign-in', render: row => fmt.dateTime(row.last_login_at) },
      { label: 'Sessions', align: 'right', render: row => String(sessionCount(row.id)) },
      {
        label: 'Password',
        render: row => (row.must_change_password
          ? badge('Change required')
          : el('small', { class: 'muted', text: row.password_changed_at ? fmt.date(row.password_changed_at) : 'never changed' }))
      },
      {
        label: '', align: 'right',
        render: row => {
          if (!can('accounts', 'write')) return el('span');
          const buttons = [
            el('button', { class: 'btn btn-sm btn-ghost', type: 'button', text: 'Edit', onclick: () => openAccountForm(reload, row) }),
            el('button', { class: 'btn btn-sm btn-ghost', type: 'button', text: 'Set password', onclick: () => resetPassword(row, reload) })
          ];
          if (row.id !== state.user.id) {
            buttons.push(el('button', {
              class: 'btn btn-sm btn-warn', type: 'button',
              text: row.status === 'Active' ? 'Disable' : 'Enable',
              onclick: async () => {
                try {
                  if (row.status === 'Active') await api.post(`/api/accounts/${row.id}/disable`);
                  else await api.put(`/api/accounts/${row.id}`, { status: 'Active' });
                  toast('Account updated', 'good');
                  reload();
                } catch (error) { toastError(error); }
              }
            }));
          }
          if (sessionCount(row.id)) {
            buttons.push(el('button', {
              class: 'btn btn-sm btn-danger', type: 'button', text: 'Sign out',
              onclick: async () => {
                try {
                  await api.post(`/api/accounts/${row.id}/revoke-sessions`);
                  toast('Sessions ended', 'good');
                  reload();
                } catch (error) { toastError(error); }
              }
            }));
          }
          return el('div', { class: 'row-actions' }, buttons);
        }
      }
    ], accounts, { empty: 'No accounts yet.' });

    clear(container).append(
      card('Accounts and access', 'A role decides what an account may read and change. Changing a role or status ends that account\'s sessions immediately.', rows, tools),
      card('Role permissions', 'The matrix the database itself enforces (table role_permissions).', await permissionMatrix())
    );
  } catch (error) {
    // A refresh nobody asked for leaves what is on screen alone: stale
    // figures beat an error page replacing a screen being read.
    if (quiet) return;
    clear(container).append(el('p', { class: 'form-error', text: error.message }));
  }
}

async function permissionMatrix() {
  const modules = Object.keys(state.permissions);
  if (!modules.length) return el('p', { class: 'empty', text: 'No permissions to show.' });
  return table([
    { label: 'Module', render: row => row.module.replace(/_/g, ' ') },
    { label: 'Read', render: row => (row.read ? '✓' : '—') },
    { label: 'Create and change', render: row => (row.write ? '✓' : '—') },
    { label: 'Delete permanently', render: row => (row.delete ? '✓' : '—') }
  ], modules.map(module => ({ module, ...state.permissions[module] })));
}

async function openAccountForm(reload, row = null) {
  await loadReferenceData();
  const values = await modal({
    title: row ? `Edit ${row.username}` : 'New account',
    description: row
      ? 'The username is what this person types at sign-in. Changing the role or status signs this account out of every device.'
      : 'This creates the sign-in and the HRIS profile together. The person signs in with the username and password set here. An employee portal account must be linked to an employee record.',
    submitLabel: row ? 'Save changes' : 'Create account',
    fields: row
      ? [
        { name: 'username', label: 'Username', required: true, value: row.username, autocomplete: 'off',
          hint: 'Typed at sign-in. Lower case letters, numbers, dots, dashes or underscores.' },
        { name: 'full_name', label: 'Full name', required: true, value: row.full_name },
        { name: 'role', label: 'Role', type: 'select', options: ROLES, value: row.role, disabled: row.id === state.user.id },
        { name: 'status', label: 'Status', type: 'select', options: ['Active', 'Disabled', 'Locked'], value: row.status, disabled: row.id === state.user.id },
        {
          name: 'employee_id', label: 'Linked employee record', type: 'select',
          options: employeeOptions({ includeBlank: true }), value: row.employee_id || ''
        },
        { name: 'must_change_password', label: 'Require a password change at next sign-in', type: 'checkbox', value: row.must_change_password }
      ]
      : [
        { name: 'username', label: 'Username', required: true, autocomplete: 'off',
          hint: 'Typed at sign-in. Lower case letters, numbers, dots, dashes or underscores.' },
        { name: 'email', label: 'Email', type: 'email', required: true, autocomplete: 'off',
          hint: 'How HR reaches this person. It is not typed at sign-in.' },
        { name: 'full_name', label: 'Full name', required: true },
        { name: 'role', label: 'Role', type: 'select', options: ROLES, value: 'Viewer' },
        {
          name: 'employee_id', label: 'Linked employee record', type: 'select',
          options: employeeOptions({ includeBlank: true }),
          hint: 'Required for an Employee portal account'
        },
        {
          name: 'password', label: 'Initial password', type: 'password', required: true, autocomplete: 'new-password',
          hint: 'At least 10 characters with upper and lower case, a number and a symbol'
        },
        { name: 'must_change_password', label: 'Require a password change at next sign-in', type: 'checkbox', value: true }
      ]
  });
  if (!values) return;

  try {
    const payload = { ...values, employee_id: values.employee_id || null };
    if (payload.username) payload.username = String(payload.username).trim().toLowerCase();
    // An unchanged username would be a needless uniqueness check on save.
    if (row && payload.username === row.username) delete payload.username;
    if (row) {
      if (row.id === state.user.id) { delete payload.role; delete payload.status; }
      await api.put(`/api/accounts/${row.id}`, payload);
    } else {
      await api.create('accounts', payload);
    }
    toast(row ? 'Account updated' : 'Account created', 'good');
    reload();
  } catch (error) {
    toastError(error);
  }
}

async function resetPassword(row, reload) {
  const values = await modal({
    title: `Set a password for ${row.username}`,
    description: 'The account is signed out everywhere once the password changes. Hand the new password over in person or through a channel you trust.',
    submitLabel: 'Set password',
    fields: [
      { name: 'password', label: 'New password', type: 'password', required: true, autocomplete: 'new-password' },
      { name: 'must_change_password', label: 'Require a change at next sign-in', type: 'checkbox', value: true }
    ]
  });
  if (!values) return;
  try {
    const { data } = await api.post(`/api/accounts/${row.id}/password`, values);
    toast(data.message || 'Password set', 'good');
    reload();
  } catch (error) { toastError(error); }
}

// ------------------------------- settings ------------------------------

const LIST_SETTINGS = [
  ['departments', 'Departments'],
  ['employee_statuses', 'Employment statuses'],
  ['leave_types', 'Leave types'],
  ['document_categories', 'Document categories']
];

export async function settingsScreen(container, { quiet = false } = {}) {
  if (!quiet) clear(container).append(spinner());
  try {
    await loadReferenceData({ force: true });
    const settings = state.settings;
    const editable = can('settings', 'write');

    const listCards = LIST_SETTINGS.map(([key, label]) => {
      const items = Array.isArray(settings[key]) ? settings[key] : [];
      const tools = editable ? el('div', { class: 'tools' }, el('button', {
        class: 'btn btn-ghost btn-sm', type: 'button', text: 'Edit list',
        onclick: async () => {
          const values = await modal({
            title: `Edit ${label.toLowerCase()}`,
            description: 'One entry per line. Entries already used by a record stay on that record even if removed here.',
            submitLabel: 'Save',
            fields: [{ name: 'items', label, type: 'textarea', rows: 10, full: true, value: items.join('\n') }]
          });
          if (!values) return;
          const next = values.items.split('\n').map(line => line.trim()).filter(Boolean);
          try {
            await api.put(`/api/settings/${key}`, { value: next });
            toast(`${label} saved`, 'good');
            settingsScreen(container);
          } catch (error) { toastError(error); }
        }
      })) : null;
      return card(label, `${items.length} entr${items.length === 1 ? 'y' : 'ies'}`,
        el('div', { class: 'chip-list' }, items.map(item => el('span', { class: 'chip', text: item }))), tools);
    });

    const company = settings.company || {};
    const companyTools = editable ? el('div', { class: 'tools' }, el('button', {
      class: 'btn btn-ghost btn-sm', type: 'button', text: 'Edit company',
      onclick: async () => {
        const values = await modal({
          title: 'Company details',
          submitLabel: 'Save',
          fields: [
            { name: 'name', label: 'Display name', required: true, value: company.name || '' },
            { name: 'legal_name', label: 'Legal name', value: company.legal_name || '' },
            { name: 'timezone', label: 'Time zone', value: company.timezone || 'Asia/Manila' },
            { name: 'currency', label: 'Currency', value: company.currency || 'PHP' },
            { name: 'approval_workflow', label: 'Approval workflow', value: company.approval_workflow || '' }
          ]
        });
        if (!values) return;
        try {
          await api.put('/api/settings/company', { value: values });
          toast('Company details saved', 'good');
          settingsScreen(container);
        } catch (error) { toastError(error); }
      }
    })) : null;

    // --------------------------- payroll schedule ---------------------------
    // There is no scheduler to look at, so the card says when the system
    // last checked and when it last actually produced a period. That is how
    // someone tells a quiet automation from a broken one.
    let automation = null;
    if (can('payroll')) {
      try { ({ data: automation } = await api.get('/api/payroll/automation')); } catch { /* shown as unknown */ }
    }

    const payroll = settings.payroll || {};
    const cadence = payroll.cadence || 'weekly';
    const CADENCE_LABEL = { weekly: 'Weekly', biweekly: 'Every two weeks', monthly: 'Monthly' };
    const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
    const endsOn = Number.isInteger(payroll.week_ends_on) ? payroll.week_ends_on : 6;
    const auto = payroll.auto_generate === true;
    const grace = Number(payroll.generate_after_days ?? 1);

    const payrollTools = editable ? el('div', { class: 'tools' }, el('button', {
      class: 'btn btn-ghost btn-sm', type: 'button', text: 'Edit schedule',
      onclick: async () => {
        const values = await modal({
          title: 'Payroll schedule',
          description: 'Sets how long a payroll period is, and whether a finished period is generated on its own. '
            + 'Each employee carries their own "Paid" tag on their record — weekly, fortnightly or monthly — and every '
            + 'cadence in use is closed off on its own schedule. The pay period below is the default a new employee is given. '
            + 'Generating creates Draft rows; nothing is paid or released automatically.',
          submitLabel: 'Save',
          fields: [
            { name: 'cadence', label: 'Default pay period', type: 'select', required: true, value: cadence,
              options: [['weekly', 'Weekly'], ['biweekly', 'Every two weeks'], ['monthly', 'Monthly']],
              hint: 'What a new employee is tagged with. Change an individual on their own record.' },
            { name: 'week_ends_on', label: 'Week ends on', type: 'select', value: String(endsOn),
              options: DAYS.map((day, index) => [String(index), day]),
              hint: 'Weekly and fortnightly periods only.' },
            { name: 'anchor_date', label: 'Fortnight starts from', type: 'date',
              value: payroll.anchor_date || '2026-01-04',
              hint: "The first day of one fortnight. Every other fortnight is counted from it, so the cycle never drifts." },
            { name: 'generate_after_days', label: 'Wait after the period ends (days)', type: 'number',
              value: grace, min: 0, max: 14,
              hint: 'Time for late attendance corrections before the rows are built.' },
            { name: 'auto_generate', label: 'Generate each period automatically', type: 'checkbox', value: auto }
          ]
        });
        if (!values) return;
        try {
          await api.put('/api/settings/payroll', {
            value: {
              cadence: values.cadence,
              week_ends_on: Number(values.week_ends_on),
              anchor_date: values.anchor_date,
              generate_after_days: Number(values.generate_after_days),
              auto_generate: values.auto_generate === true
            }
          });
          toast('Payroll schedule saved', 'good');
          settingsScreen(container);
        } catch (error) { toastError(error); }
      }
    })) : null;

    const payrollCard = card('Payroll schedule',
      auto
        ? 'A finished period is closed off by itself while the system is in use — there is nothing to schedule and nothing to switch on each time. Each cadence is closed on its own, as Draft rows; nothing is released or paid without someone doing it.'
        : 'Periods are generated when someone presses Generate payroll. Switch automatic generation on below and each finished period is built for you the next time anyone is using the system.',
      el('div', { class: 'stat-grid' }, [
        stat('Default pay period', CADENCE_LABEL[cadence] || cadence),
        stat('Week ends on', cadence === 'monthly' ? 'End of month' : DAYS[endsOn]),
        stat('Generated after', `${grace} day${grace === 1 ? '' : 's'}`),
        stat('Automatic', auto ? 'On' : 'Off'),
        stat('Last checked', automation?.last_checked_at ? fmt.dateTime(automation.last_checked_at) : 'Not yet'),
        stat('Last generated', automation?.last_ran_at ? fmt.dateTime(automation.last_ran_at) : 'Nothing yet')
      ]), payrollTools);

    const securitySettings = settings.security || {};
    const securityCard = card('Security policy', 'Enforced by the server and the database, not only displayed here.',
      el('div', { class: 'stat-grid' }, [
        stat('Minimum password length', securitySettings.password_min_length ?? 10),
        stat('Failed sign-ins before lockout', securitySettings.max_failed_logins ?? 5),
        stat('Lockout window', `${securitySettings.login_window_minutes ?? 15} minutes`),
        stat('Session length', `${securitySettings.session_hours ?? 8} hours`)
      ]));

    const maintenance = el('div', {});
    if (state.user.role === 'HR Administrator') {
      maintenance.append(el('p', { class: 'muted', text: 'Resetting a module deletes every record in it. The module name must be typed to confirm, and the action is recorded in the audit trail.' }));
      maintenance.append(el('div', { class: 'row-actions' },
        ['attendance', 'payroll', 'leave', 'applicants', 'tasks', 'announcements'].map(module =>
          el('button', {
            class: 'btn btn-sm btn-danger', type: 'button', text: `Reset ${module}`,
            onclick: async () => {
              const ok = await confirmAction({
                title: `Reset ${module}?`,
                message: `Every ${module} record will be deleted permanently. This cannot be undone.`,
                confirmLabel: `Reset ${module}`,
                requireText: module
              });
              if (!ok) return;
              try {
                const { data } = await api.post(`/api/maintenance/reset/${module}`, { confirm: module });
                toast(`${data.removed} record(s) removed from ${module}`, 'good');
              } catch (error) { toastError(error); }
            }
          }))));
    } else {
      maintenance.append(el('p', { class: 'empty', text: 'Module resets are limited to the HR Administrator.' }));
    }

    clear(container).append(
      card('Company', company.legal_name || 'Organisation details used across the system',
        el('div', { class: 'stat-grid' }, [
          stat('Name', company.name || '—'),
          stat('Time zone', company.timezone || 'Asia/Manila'),
          stat('Currency', company.currency || 'PHP'),
          stat('Approval workflow', company.approval_workflow || '—')
        ]), companyTools),
      payrollCard,
      securityCard,
      ...listCards,
      card('Maintenance', 'Destructive operations', maintenance)
    );
  } catch (error) {
    // A refresh nobody asked for leaves what is on screen alone: stale
    // figures beat an error page replacing a screen being read.
    if (quiet) return;
    clear(container).append(el('p', { class: 'form-error', text: error.message }));
  }
}

// ------------------------------ audit trail ----------------------------

export async function auditScreen(container, { quiet = false } = {}) {
  const query = { limit: 100, offset: 0 };
  const body = el('div');
  const countLabel = el('span', { class: 'muted' });

  // The trail grows with every change anyone makes, so it is the screen a
  // live refresh matters most on — and the one where a spinner would be
  // flashing constantly. The rows are swapped in once they have arrived.
  const reload = async ({ silent = quiet } = {}) => {
    if (!silent) clear(body).append(spinner());
    try {
      const result = await api.get('/api/audit', query);
      countLabel.textContent = `${fmt.number(result.count || 0)} entries`;
      clear(body).append(table([
        { label: 'When', render: row => fmt.dateTime(row.occurred_at) },
        {
          label: 'Who',
          render: row => el('div', { class: 'cell-person' }, [
            el('strong', { text: row.actor_email }),
            el('small', { text: row.actor_role || '' })
          ])
        },
        { label: 'Action', render: row => el('code', { text: row.action }) },
        { label: 'Module', render: row => fmt.text(row.module) },
        { label: 'Detail', render: row => el('span', { class: 'cell-wrap', text: row.details || '' }) },
        { label: 'From', render: row => fmt.text(row.ip_address) }
      ], result.data, { empty: 'No audit entries match these filters.' }));
    } catch (error) {
      if (silent) return;
      clear(body).append(el('p', { class: 'form-error', text: error.message }));
    }
  };

  const tools = el('div', { class: 'tools' }, [
    el('input', {
      type: 'search', placeholder: 'Filter by account…', 'aria-label': 'Filter by account',
      oninput: event => { query.actor = event.target.value; query.offset = 0; reload(); }
    }),
    el('input', {
      type: 'search', placeholder: 'Filter by action…', 'aria-label': 'Filter by action',
      oninput: event => { query.action = event.target.value; query.offset = 0; reload(); }
    }),
    el('input', { type: 'date', 'aria-label': 'From date', onchange: event => { query.from = event.target.value; reload(); } }),
    el('input', { type: 'date', 'aria-label': 'To date', onchange: event => { query.to = event.target.value; reload(); } })
  ]);

  const pager = el('div', { class: 'pager' }, [
    countLabel,
    el('button', {
      class: 'btn btn-ghost btn-sm', type: 'button', text: 'Previous',
      onclick: () => { query.offset = Math.max(0, query.offset - query.limit); reload(); }
    }),
    el('button', {
      class: 'btn btn-ghost btn-sm', type: 'button', text: 'Next',
      onclick: () => { query.offset += query.limit; reload(); }
    })
  ]);

  clear(container).append(card(
    'Audit trail',
    'Written by database triggers and append-only: no role can change or delete an entry.',
    el('div', {}, [body, pager]), tools
  ));
  await reload();
}

// ---------------------------- security centre --------------------------

export async function securityScreen(container, { quiet = false } = {}) {
  if (!quiet) clear(container).append(spinner());
  try {
    const { data } = await api.get('/api/security/overview');
    const reload = () => securityScreen(container);

    const posture = el('div', { class: 'posture' }, [
      el('div', { class: `posture-score score-${data.posture_score >= 85 ? 'good' : data.posture_score >= 60 ? 'warn' : 'bad'}` }, [
        el('strong', { text: String(data.posture_score) }),
        el('small', { text: '/ 100' })
      ]),
      el('div', { class: 'stat-grid' }, [
        stat('Open findings', data.open_findings),
        stat('Failed sign-ins, 24h', data.failed_logins_24h),
        stat('Active sessions', data.active_sessions),
        stat('Administrators', data.administrators),
        stat('Accounts', data.accounts_total, `${data.accounts_disabled} disabled`),
        stat('Never signed in', data.accounts_never_signed_in),
        stat('Password never changed', data.accounts_password_never_changed)
      ])
    ]);

    const controls = table([
      { label: 'Control', key: 'control' },
      { label: 'How it works', render: row => el('span', { class: 'cell-wrap', text: row.detail }) },
      { label: 'State', render: row => badge(row.state === 'enforced' ? 'Active' : row.state) }
    ], data.controls);

    const events = table([
      { label: 'When', render: row => fmt.dateTime(row.occurred_at) },
      { label: 'Type', render: row => el('code', { text: row.type }) },
      { label: 'Severity', render: row => badge(row.severity) },
      { label: 'Account', render: row => fmt.text(row.actor_email) },
      { label: 'From', render: row => fmt.text(row.ip_address) },
      {
        label: 'Detail',
        render: row => el('span', { class: 'cell-wrap', text: Object.entries(row.detail || {}).map(([k, v]) => `${k}: ${v}`).join(', ') })
      },
      {
        label: '', align: 'right',
        render: row => (row.resolved_at
          ? el('small', { class: 'muted', text: 'resolved' })
          : can('security', 'write')
            ? el('button', {
              class: 'btn btn-sm btn-ghost', type: 'button', text: 'Resolve',
              onclick: async () => {
                try {
                  await api.post(`/api/security/events/${row.id}/resolve`);
                  toast('Finding resolved', 'good');
                  reload();
                } catch (error) { toastError(error); }
              }
            })
            : el('span'))
      }
    ], data.events, { empty: 'No security events recorded.' });

    const attempts = table([
      { label: 'When', render: row => fmt.dateTime(row.attempted_at) },
      { label: 'Account', key: 'identifier' },
      { label: 'From', render: row => fmt.text(row.ip_address) },
      { label: 'Result', render: row => badge(row.succeeded ? 'Active' : 'Rejected') }
    ], data.recent_attempts, { empty: 'No sign-in attempts recorded.' });

    clear(container).append(
      card('Security posture', 'A plain score: open findings and accounts needing attention bring it down.', posture),
      card('Controls in force', 'What is actually enforced, and where.', controls),
      card('Findings', 'Lockouts, rejected requests and other events worth a look.', events),
      card('Recent sign-in attempts', 'The last seven days.', attempts)
    );
  } catch (error) {
    // A refresh nobody asked for leaves what is on screen alone: stale
    // figures beat an error page replacing a screen being read.
    if (quiet) return;
    clear(container).append(el('p', { class: 'form-error', text: error.message }));
  }
}
