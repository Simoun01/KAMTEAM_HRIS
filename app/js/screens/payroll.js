import { api } from '../api.js';
import { resourceScreen } from '../resource.js';
import { el, fmt, badge, modal, toast, toastError, card, table, clear, spinner, confirmAction, stat as statTile } from '../ui.js';
import { can, employeeOptions, employeeById, setting, state } from '../state.js';

const today = () => new Date().toISOString().slice(0, 10);
const thisMonth = () => today().slice(0, 7);
const PAYROLL_STATUS = ['Draft', 'Ready', 'Sent to Finance', 'Paid', 'On Hold'];

const PAID_LABEL = { Weekly: 'weekly', Biweekly: 'fortnightly', Monthly: 'monthly' };

const employeeCell = row => {
  const employee = row.employee || employeeById(row.employee_id);
  if (!employee) return '—';
  const paid = PAID_LABEL[row.pay_frequency || employee.pay_frequency];
  return el('div', { class: 'cell-person' }, [
    el('strong', { text: fmt.name(employee) }),
    el('small', { text: `${employee.employee_no} · ${row.employee_category}${paid ? ` · paid ${paid}` : ''}` })
  ]);
};

// -------------------------------- payroll ------------------------------

export const payrollScreen = resourceScreen({
  module: 'payroll',
  title: 'Payroll',
  subtitle: 'Rates, base pay, overtime and net pay are computed by the database from the rules in force for the period.',
  createLabel: 'Add payroll row',
  filters: [{ name: 'status', label: 'All statuses', options: PAYROLL_STATUS }],
  columns: () => [
    { label: 'Employee', render: employeeCell },
    { label: 'Period', key: 'period' },
    {
      label: 'Inputs',
      render: row => el('small', {
        class: 'muted', text: row.employee_category === 'Team Leader'
          ? `fixed ${fmt.money(row.manual_fixed_amount)}`
          : row.employee_category.endsWith('Trainee')
            ? `${row.trainee_paid_days} day(s) @ ${fmt.money(row.trainee_daily_rate)}`
            : `${row.onsite_hours_per_week}h on-site @ ${fmt.money(row.onsite_rate_per_hour)}, ${row.wfh_hours_per_week}h WFH @ ${fmt.money(row.wfh_rate_per_hour)}, ${row.overtime_hours}h OT @ ${fmt.money(row.overtime_rate_per_hour)}`
      })
    },
    { label: 'Base', align: 'right', render: row => fmt.money(row.base_salary) },
    { label: 'Overtime', align: 'right', render: row => fmt.money(row.overtime) },
    { label: 'Benefits', align: 'right', render: row => fmt.money(row.benefits_total) },
    { label: 'Net pay', align: 'right', render: row => el('strong', { text: fmt.money(row.final_salary) }) },
    { label: 'Status', render: row => badge(row.status) },
    { label: 'Portal', render: row => badge(row.portal_released ? 'Released' : 'Withheld') }
  ],
  fields: row => {
    const category = row?.employee_category
      || (row?.employee_id ? employeeById(row.employee_id)?.employee_category : null)
      || 'Regular';
    return [
      { name: 'employee_id', label: 'Employee', type: 'select', options: employeeOptions(), required: true },
      { name: 'period', label: 'Period', required: true, value: thisMonth(), hint: 'YYYY-MM, or a specific date' },
      { name: 'week_start', label: 'Week start', type: 'date' },
      { name: 'week_end', label: 'Week end', type: 'date', hint: 'Decides which rate version applies' },
      { type: 'section', label: 'Hours and days worked' },
      { name: 'onsite_hours_per_week', label: 'On-site hours', type: 'number', step: '0.01', min: '0', value: 0 },
      { name: 'wfh_hours_per_week', label: 'Work-from-home hours', type: 'number', step: '0.01', min: '0', value: 0 },
      { name: 'overtime_hours', label: 'Overtime hours', type: 'number', step: '0.01', min: '0', value: 0 },
      { name: 'trainee_paid_days', label: 'Trainee paid days', type: 'number', min: '0', max: '7', value: 0, hint: 'Used for B-Trainee and P-Trainee' },
      { name: 'manual_fixed_amount', label: 'Fixed amount', type: 'number', step: '0.01', min: '0', value: 0, hint: 'Used for Team Leader' },
      { type: 'section', label: 'Adjustments' },
      { name: 'bonus', label: 'Bonus', type: 'number', step: '0.01', min: '0', value: 0 },
      { name: 'deductions', label: 'Deductions', type: 'number', step: '0.01', min: '0', value: 0 },
      { type: 'section', label: 'Statutory contributions (deducted from net pay)' },
      { name: 'benefit_sss_selected', label: 'Deduct SSS', type: 'checkbox' },
      { name: 'benefit_sss', label: 'SSS amount', type: 'number', step: '0.01', min: '0', value: 0 },
      { name: 'benefit_pagibig_selected', label: 'Deduct PAG-IBIG', type: 'checkbox' },
      { name: 'benefit_pagibig', label: 'PAG-IBIG amount', type: 'number', step: '0.01', min: '0', value: 0 },
      { name: 'benefit_philhealth_selected', label: 'Deduct PhilHealth', type: 'checkbox' },
      { name: 'benefit_philhealth', label: 'PhilHealth amount', type: 'number', step: '0.01', min: '0', value: 0 },
      { type: 'section', label: `Status — this row is calculated as ${category}` },
      { name: 'status', label: 'Status', type: 'select', options: PAYROLL_STATUS },
      { name: 'notes', label: 'Notes', type: 'textarea', full: true }
    ];
  },
  toPayload: values => ({
    ...values,
    week_start: values.week_start || null,
    week_end: values.week_end || null
  }),
  rowActions: (row, reload) => {
    if (!can('payroll', 'write')) return [];
    const release = async () => {
      const next = !row.portal_released;
      if (next && !['Ready', 'Sent to Finance', 'Paid'].includes(row.status)) {
        toast('Mark the row Ready before releasing it to the employee', 'warn');
        return;
      }
      try {
        await api.post(`/api/payroll/${row.id}/release`, { release: next });
        toast(next ? 'Payslip released to the employee portal' : 'Payslip withdrawn', 'good');
        reload();
      } catch (error) { toastError(error); }
    };
    return [[row.portal_released ? 'Withdraw' : 'Release', release, row.portal_released ? 'warn' : 'good']];
  },
  beforeTable(container, rows, reload) {
    const totals = rows.reduce((sum, row) => ({
      base: sum.base + Number(row.base_salary || 0),
      overtime: sum.overtime + Number(row.overtime || 0),
      net: sum.net + Number(row.final_salary || 0)
    }), { base: 0, overtime: 0, net: 0 });

    const tools = el('div', { class: 'inline-tools' }, [
      el('span', { class: 'muted', text: `Shown: base ${fmt.money(totals.base)} · overtime ${fmt.money(totals.overtime)} · net ${fmt.money(totals.net)}` }),
      el('button', {
        class: 'btn btn-ghost btn-sm', type: 'button', text: 'View results',
        title: 'A printable payroll register for one period',
        onclick: () => openPayrollResults(rows[0]?.period || '')
      })
    ]);
    // Reading attendance is no longer needed to press this: the database
    // reads it, under its own rules, so the permission that matters is the
    // one for writing payroll.
    if (can('payroll', 'write')) {
      tools.append(el('button', {
        class: 'btn btn-ghost btn-sm', type: 'button', text: 'Generate payroll',
        onclick: () => generateFromAttendance(reload)
      }));
      tools.append(autoGenerateControl(reload));
    }
    container.append(tools);
  }
});

/**
 * The automatic run, switched from the screen it affects.
 *
 * Pressing Generate payroll is the manual path; this is the same work left
 * to the system. It writes the one setting the database reads — nothing is
 * scheduled here, because there is no scheduler: a finished period is closed
 * off on the application's own traffic, the next time anybody is using it.
 *
 * The switch belongs to settings, so someone who may generate payroll but
 * not change settings sees where it stands and cannot move it.
 */
function autoGenerateControl(reload) {
  const payroll = setting('payroll', {}) || {};
  const on = payroll.auto_generate === true;
  const grace = Number(payroll.generate_after_days ?? 1);
  const waits = `${grace} day${grace === 1 ? '' : 's'} after a period ends`;

  if (!can('settings', 'write')) {
    return el('span', {
      class: 'muted',
      text: `Auto-generate: ${on ? 'On' : 'Off'}`,
      title: on
        ? `Each finished period is built automatically, ${waits}. Changed in Settings → Payroll schedule.`
        : 'Periods are built only when someone presses Generate payroll. Changed in Settings → Payroll schedule.'
    });
  }

  return el('button', {
    class: `btn btn-sm ${on ? 'btn-good' : 'btn-ghost'}`,
    type: 'button',
    text: `Auto-generate: ${on ? 'On' : 'Off'}`,
    title: on
      ? `Each finished period is built automatically, ${waits}.`
      : 'Periods are built only when someone presses Generate payroll.',
    onclick: async () => {
      const next = !on;
      const confirmed = await confirmAction({
        title: next ? 'Generate each period automatically?' : 'Switch automatic generation off?',
        message: next
          ? `Every cadence in use will be closed off on its own, ${waits}, the next time anybody is using the system. `
            + 'The rows are Draft: nothing is released to employees or paid without someone doing it.'
          : 'Finished periods will wait for someone to press Generate payroll. Rows already generated are not affected.',
        confirmLabel: next ? 'Switch on' : 'Switch off',
        tone: next ? 'good' : 'warn'
      });
      if (!confirmed) return;

      // Settings are stored whole, so the rest of the schedule is carried
      // over rather than dropped back to its defaults.
      const value = { ...payroll, auto_generate: next };
      try {
        await api.put('/api/settings/payroll', { value });
        state.settings = { ...state.settings, payroll: value };
        toast(next
          ? 'Automatic generation is on. The next finished period is built for you.'
          : 'Automatic generation is off.', 'good');
        reload();
      } catch (error) { toastError(error); }
    }
  });
}

/**
 * Generates a payroll period.
 *
 * The work is done by the database in one statement: every employee on the
 * books is covered — not only those with attendance — the amounts are
 * computed by the payroll rules in force, and anyone who already has a live
 * row for the period is skipped, so pressing this twice changes nothing.
 *
 * The dates and the label are filled in from the cadence set in Settings, so
 * the period offered is the one the company actually pays on.
 */
async function generateFromAttendance(reload) {
  let period = null;
  try {
    ({ data: period } = await api.get('/api/payroll/period'));
  } catch {
    // The period is a convenience; without it the form still opens, just
    // with the current month in the boxes.
  }

  const values = await modal({
    title: 'Generate payroll',
    description: period
      ? `Creates one Draft row per employee for ${period.label}, from the attendance recorded in the period. `
        + 'Only the people paid on the chosen cadence are included, and anyone who already has a row '
        + 'for the period is left alone — so this is safe to run again.'
      : 'Creates one Draft row per employee from the attendance recorded in the range. '
        + 'Anyone who already has a row for the period is left alone.',
    submitLabel: 'Generate',
    fields: [
      { name: 'cadence', label: 'Pay these employees', type: 'select', value: '',
        options: [
          ['', 'Everyone, whatever their tag'],
          ['weekly', 'Paid weekly'],
          ['biweekly', 'Paid every two weeks'],
          ['monthly', 'Paid monthly']
        ],
        hint: 'Each employee carries their own tag on their record. Pick one here to pay just that group.' },
      { name: 'from', label: 'From date', type: 'date', required: true,
        value: period?.period_start || today().slice(0, 8) + '01' },
      { name: 'to', label: 'To date', type: 'date', required: true,
        value: period?.period_end || today() },
      { name: 'period', label: 'Payroll period label', required: true,
        value: period?.label || thisMonth(),
        hint: 'Set the default period length in Settings and this is filled in for you.' }
    ]
  });
  if (!values) return;

  try {
    const body = { from: values.from, to: values.to, period: values.period };
    if (values.cadence) body.cadence = values.cadence;
    const { data } = await api.post('/api/payroll/generate', body);
    toast(data.created
      ? `${data.created} payroll row(s) created for ${data.period}`
      : `Nothing to create: ${data.rows_in_period} row(s) already cover ${data.period}`,
    data.created ? 'good' : 'warn');
    // Straight to what was made: the period's results, ready to check and
    // print. With nothing in the period there is nothing to show, so stay.
    if (data.rows_in_period) openPayrollResults(data.period);
    else reload();
  } catch (error) {
    toastError(error);
  }
}

// --------------------------- payroll results ---------------------------
// One period, laid out as a payroll register: everyone paid in it, what
// each was paid and why, the totals, and lines to sign. It is a page to
// check and to print, so it reads straight from the payroll rows and
// changes nothing.

/** The period named in the address, e.g. #payroll-report?period=2026-W49. */
const reportPeriod = () =>
  new URLSearchParams(location.hash.split('?')[1] || '').get('period') || '';

export function openPayrollResults(period) {
  location.hash = period ? `#payroll-report?period=${encodeURIComponent(period)}` : '#payroll-report';
}

const sum = (rows, pick) => rows.reduce((total, row) => total + Number(pick(row) || 0), 0);
const hours = value => `${Number(value || 0).toLocaleString(undefined, { maximumFractionDigits: 2 })}`;
const gross = row => Number(row.base_salary || 0) + Number(row.overtime || 0) + Number(row.bonus || 0);

/** What the base pay was worked out from, in the row's own terms. */
function basisOf(row) {
  if (row.employee_category === 'Team Leader') return 'Fixed amount';
  if (String(row.employee_category).endsWith('Trainee')) {
    return `${row.trainee_paid_days} day(s) @ ${fmt.money(row.trainee_daily_rate)}`;
  }
  const parts = [];
  if (Number(row.onsite_hours_per_week)) parts.push(`${hours(row.onsite_hours_per_week)}h on-site`);
  if (Number(row.wfh_hours_per_week)) parts.push(`${hours(row.wfh_hours_per_week)}h WFH`);
  return parts.join(' · ') || 'No hours';
}

export async function payrollReportScreen(container, { quiet = false } = {}) {
  if (!quiet) clear(container).append(spinner());
  try {
    // The periods on offer are the ones that have payroll, newest first.
    const { data: recent } = await api.list('payroll', { limit: 1000, order: 'week_end', direction: 'desc' });
    const periods = [];
    for (const row of recent) {
      if (!periods.some(p => p.label === row.period)) {
        periods.push({ label: row.period, start: row.week_start, end: row.week_end });
      }
    }

    clear(container);
    if (!periods.length) {
      container.append(card('Payroll results', 'Nothing has been generated yet.',
        el('p', { class: 'empty', text: 'Generate a period on the Payroll screen and its results appear here.' })));
      return;
    }

    const chosen = periods.find(p => p.label === reportPeriod()) || periods[0];
    const { data } = await api.list('payroll', {
      period: chosen.label, limit: 1000, order: 'created_at', direction: 'asc'
    });
    const rows = [...data].sort((a, b) =>
      `${a.employee?.last_name} ${a.employee?.first_name}`.localeCompare(`${b.employee?.last_name} ${b.employee?.first_name}`));

    const picker = el('select', {
      'aria-label': 'Payroll period',
      onchange: event => openPayrollResults(event.target.value)
    }, periods.map(p => el('option', {
      value: p.label, text: `${p.label}${p.start ? ` · ${fmt.date(p.start)} – ${fmt.date(p.end)}` : ''}`,
      selected: p.label === chosen.label
    })));
    const tools = el('div', { class: 'tools' }, [
      picker,
      el('button', { class: 'btn btn-ghost btn-sm', type: 'button', text: 'Back to payroll',
        onclick: () => { location.hash = '#payroll'; } }),
      el('button', { class: 'btn btn-primary btn-sm', type: 'button', text: 'Print',
        onclick: () => window.print() })
    ]);

    const company = setting('company', {}) || {};
    const companyName = company.legal_name || company.name || 'KAM TEAM';
    const totals = {
      regular: sum(rows, r => Number(r.onsite_hours_per_week || 0) + Number(r.wfh_hours_per_week || 0)),
      overtimeHours: sum(rows, r => r.overtime_hours),
      base: sum(rows, r => r.base_salary),
      overtime: sum(rows, r => r.overtime),
      bonus: sum(rows, r => r.bonus),
      gross: sum(rows, gross),
      deductions: sum(rows, r => r.deductions),
      contributions: sum(rows, r => r.benefits_total),
      net: sum(rows, r => r.final_salary)
    };
    const byStatus = PAYROLL_STATUS
      .map(status => [status, rows.filter(r => r.status === status).length])
      .filter(([, count]) => count)
      .map(([status, count]) => `${count} ${status}`).join(' · ');

    const money = value => el('td', { class: 'right', text: fmt.money(value) });
    const number = value => el('td', { class: 'right', text: hours(value) });

    const register = el('div', { class: 'table-wrap' }, el('table', { class: 'register' }, [
      el('thead', {}, el('tr', {}, [
        ['#'], ['Employee'], ['Category'], ['Basis'], ['Regular h', 'right'], ['OT h', 'right'],
        ['Base pay', 'right'], ['Overtime', 'right'], ['Bonus', 'right'], ['Gross', 'right'],
        ['Deductions', 'right'], ['Contributions', 'right'], ['Net pay', 'right'], ['Status']
      ].map(([label, align]) => el('th', { text: label, class: align || null })))),
      el('tbody', {}, rows.map((row, index) => el('tr', {}, [
        el('td', { class: 'muted', text: String(index + 1) }),
        el('td', {}, el('div', { class: 'cell-person' }, [
          el('strong', { text: fmt.name(row.employee) }),
          el('small', { text: [row.employee?.employee_no, row.employee?.department].filter(Boolean).join(' · ') })
        ])),
        el('td', { text: row.employee_category }),
        el('td', { class: 'muted', text: basisOf(row) }),
        number(Number(row.onsite_hours_per_week || 0) + Number(row.wfh_hours_per_week || 0)),
        number(row.overtime_hours),
        money(row.base_salary),
        money(row.overtime),
        money(row.bonus),
        money(gross(row)),
        money(row.deductions),
        money(row.benefits_total),
        el('td', { class: 'right' }, el('strong', { text: fmt.money(row.final_salary) })),
        el('td', {}, [badge(row.status), row.portal_released ? el('small', { class: 'muted', text: ' released' }) : null])
      ]))),
      el('tfoot', {}, el('tr', {}, [
        el('td', {}),
        el('td', { text: `Total · ${rows.length} employee(s)` }),
        el('td', {}), el('td', {}),
        number(totals.regular), number(totals.overtimeHours),
        money(totals.base), money(totals.overtime), money(totals.bonus), money(totals.gross),
        money(totals.deductions), money(totals.contributions),
        el('td', { class: 'right' }, el('strong', { text: fmt.money(totals.net) })),
        el('td', {})
      ]))
    ]));

    const signature = label => el('div', { class: 'signature' }, [
      el('span', { class: 'signature-line' }),
      el('span', { text: label })
    ]);

    container.append(el('section', { class: 'card payroll-report' }, [
      el('header', { class: 'card-head' }, [
        el('div', {}, [
          el('p', { class: 'report-company', text: companyName }),
          el('h2', { text: `Payroll register — ${chosen.label}` }),
          el('p', { text: chosen.start
            ? `Pay period ${fmt.date(chosen.start)} to ${fmt.date(chosen.end)}`
            : 'Pay period dates not recorded' }),
          el('p', { class: 'muted', text: `Printed ${fmt.dateTime(new Date())} by ${state.user?.name || state.user?.email || 'HR'}` })
        ]),
        tools
      ]),
      el('div', { class: 'stat-grid' }, [
        statTile('Employees paid', rows.length, byStatus),
        statTile('Regular hours', hours(totals.regular), `${hours(totals.overtimeHours)}h overtime`),
        statTile('Gross pay', fmt.money(totals.gross), 'base + overtime + bonus'),
        statTile('Deductions', fmt.money(totals.deductions + totals.contributions),
          `${fmt.money(totals.contributions)} in contributions`),
        statTile('Net pay', fmt.money(totals.net), 'what is paid out')
      ]),
      register,
      el('p', { class: 'muted report-note', text:
        'Net pay = base pay + overtime + bonus − deductions − contributions. Rates come from the compensation '
        + 'rules in force for the period; amounts are computed by the system, not typed.' }),
      el('div', { class: 'signatures' }, [
        signature('Prepared by'), signature('Checked by'), signature('Approved by')
      ])
    ]));
  } catch (error) {
    clear(container).append(el('p', { class: 'form-error', text: error.message }));
  }
}

// -------------------------- compensation rules -------------------------

export async function payrollRulesScreen(container, { quiet = false } = {}) {
  if (!quiet) clear(container).append(spinner());
  try {
    const { data } = await api.get('/api/payroll-rules');
    const { versions, current } = data;

    const summary = current ? el('div', { class: 'stat-grid' }, [
      stat('In force since', fmt.date(current.effective_from)),
      stat('Regular — on site', fmt.money(current.categories.Regular.onsite_rate) + ' /hour'),
      stat('Regular — work from home', fmt.money(current.categories.Regular.wfh_rate) + ' /hour'),
      stat('Regular — overtime', current.categories.Regular.overtime_enabled
        ? fmt.money(current.categories.Regular.overtime_rate) + ' /hour' : 'disabled'),
      stat('B-Trainee', `${fmt.money(current.categories['B-Trainee'].daily_rate)} /day, max ${current.categories['B-Trainee'].max_paid_days}`),
      stat('P-Trainee', `${fmt.money(current.categories['P-Trainee'].daily_rate)} /day, max ${current.categories['P-Trainee'].max_paid_days}`),
      stat('Team Leader', 'fixed amount per row')
    ]) : el('p', { class: 'empty', text: 'No compensation rules are configured.' });

    const tools = el('div', { class: 'tools' });
    if (can('payroll_rules', 'write')) {
      tools.append(el('button', {
        class: 'btn btn-primary', type: 'button', text: '+ New rate version',
        onclick: () => openRulesForm(current, container)
      }));
    }

    const versionTable = table([
      { label: 'Effective from', render: row => fmt.date(row.effective_from) },
      { label: 'Regular (on site / WFH / OT)', render: row => `${fmt.money(row.categories.Regular.onsite_rate)} / ${fmt.money(row.categories.Regular.wfh_rate)} / ${row.categories.Regular.overtime_enabled ? fmt.money(row.categories.Regular.overtime_rate) : '—'}` },
      { label: 'B-Trainee', render: row => `${fmt.money(row.categories['B-Trainee'].daily_rate)} × ${row.categories['B-Trainee'].max_paid_days}d` },
      { label: 'P-Trainee', render: row => `${fmt.money(row.categories['P-Trainee'].daily_rate)} × ${row.categories['P-Trainee'].max_paid_days}d` },
      { label: 'Note', key: 'note' },
      { label: 'Saved by', render: row => `${row.created_by_email || 'system'}${row.created_at ? ' · ' + fmt.date(row.created_at) : ''}` },
      {
        label: '', align: 'right',
        render: row => (can('payroll_rules', 'delete') && versions.length > 1
          ? el('button', {
            class: 'btn btn-sm btn-danger', type: 'button', text: 'Delete',
            onclick: async () => {
              const ok = await confirmAction({
                title: 'Delete this rate version?',
                message: 'Payroll rows in periods covered by this version will be recalculated with the version before it.',
                confirmLabel: 'Delete version'
              });
              if (!ok) return;
              try {
                await api.del(`/api/payroll-rules/${row.id}`);
                toast('Rate version deleted', 'good');
                payrollRulesScreen(container);
              } catch (error) { toastError(error); }
            }
          })
          : el('span'))
      }
    ], [...versions].reverse(), { empty: 'No versions yet.' });

    clear(container).append(
      card('Compensation rules in force', 'A rate change applies from its effective date forward and never rewrites payroll already calculated for an earlier period.', summary, tools),
      card('Rate history', 'Each version is kept so any past payslip can be explained.', versionTable)
    );
  } catch (error) {
    // A refresh nobody asked for leaves what is on screen alone: stale
    // figures beat an error page replacing a screen being read.
    if (quiet) return;
    clear(container).append(el('p', { class: 'form-error', text: error.message }));
  }
}

const stat = (label, value) => el('div', { class: 'stat' }, [
  el('span', { class: 'stat-label', text: label }),
  el('strong', { class: 'stat-value', text: String(value) })
]);

async function openRulesForm(current, container) {
  const base = current?.categories || {};
  const regular = base.Regular || {};
  const bTrainee = base['B-Trainee'] || {};
  const pTrainee = base['P-Trainee'] || {};

  const values = await modal({
    title: 'New compensation rate version',
    description: 'These rates take effect on the date you choose. Earlier periods keep the rates they were paid with.',
    submitLabel: 'Save version',
    wide: true,
    fields: [
      { name: 'effective_from', label: 'Effective from', type: 'date', required: true, value: today() },
      { name: 'note', label: 'Note', placeholder: 'Reason for the change' },
      { type: 'section', label: 'Regular — paid by the hour' },
      { name: 'onsite_rate', label: 'On-site rate per hour', type: 'number', step: '0.01', min: '0', required: true, value: regular.onsite_rate ?? 75 },
      { name: 'wfh_rate', label: 'Work-from-home rate per hour', type: 'number', step: '0.01', min: '0', required: true, value: regular.wfh_rate ?? 18.75 },
      { name: 'overtime_rate', label: 'Overtime rate per hour', type: 'number', step: '0.01', min: '0', required: true, value: regular.overtime_rate ?? 40 },
      { name: 'overtime_enabled', label: 'Overtime is paid', type: 'checkbox', value: regular.overtime_enabled !== false },
      { name: 'wfh_weekdays_only', label: 'Work from home on weekdays only', type: 'checkbox', value: regular.wfh_weekdays_only !== false },
      { type: 'section', label: 'B-Trainee — paid by the day' },
      { name: 'b_daily_rate', label: 'Daily rate', type: 'number', step: '0.01', min: '0', required: true, value: bTrainee.daily_rate ?? 150 },
      { name: 'b_max_paid_days', label: 'Maximum paid days per week', type: 'number', min: '0', max: '7', required: true, value: bTrainee.max_paid_days ?? 5 },
      { name: 'b_weekdays_only', label: 'Weekdays only', type: 'checkbox', value: bTrainee.weekdays_only !== false },
      { name: 'b_onsite_only', label: 'On-site only', type: 'checkbox', value: bTrainee.onsite_only !== false },
      { type: 'section', label: 'P-Trainee — paid by the day' },
      { name: 'p_daily_rate', label: 'Daily rate', type: 'number', step: '0.01', min: '0', required: true, value: pTrainee.daily_rate ?? 250 },
      { name: 'p_max_paid_days', label: 'Maximum paid days per week', type: 'number', min: '0', max: '7', required: true, value: pTrainee.max_paid_days ?? 5 },
      { name: 'p_weekdays_only', label: 'Weekdays only', type: 'checkbox', value: pTrainee.weekdays_only !== false },
      { name: 'p_onsite_only', label: 'On-site only', type: 'checkbox', value: pTrainee.onsite_only !== false },
      { type: 'section', label: 'Team Leader — fixed amount entered on each payroll row' },
      { name: 'tl_description', label: 'Note for this category', value: base['Team Leader']?.description || '' }
    ]
  });
  if (!values) return;

  const payload = {
    effective_from: values.effective_from,
    note: values.note,
    categories: {
      'Regular': {
        type: 'hourly', label: 'Regular', description: '',
        onsite_rate: values.onsite_rate, wfh_rate: values.wfh_rate, overtime_rate: values.overtime_rate,
        wfh_weekdays_only: values.wfh_weekdays_only, overtime_enabled: values.overtime_enabled
      },
      'B-Trainee': {
        type: 'daily', label: 'B-Trainee', description: '',
        daily_rate: values.b_daily_rate, max_paid_days: values.b_max_paid_days,
        weekdays_only: values.b_weekdays_only, onsite_only: values.b_onsite_only
      },
      'P-Trainee': {
        type: 'daily', label: 'P-Trainee', description: '',
        daily_rate: values.p_daily_rate, max_paid_days: values.p_max_paid_days,
        weekdays_only: values.p_weekdays_only, onsite_only: values.p_onsite_only
      },
      'Team Leader': { type: 'manual', label: 'Team Leader', description: values.tl_description }
    }
  };

  try {
    const result = await api.post('/api/payroll-rules', payload);
    toast(result?.warning || 'Rate version saved; live payroll recalculated', result?.warning ? 'warn' : 'good');
    payrollRulesScreen(container);
  } catch (error) {
    toastError(error);
  }
}
