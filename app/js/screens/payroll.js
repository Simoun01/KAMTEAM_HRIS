import { api } from '../api.js';
import { resourceScreen } from '../resource.js';
import { el, fmt, badge, modal, toast, toastError, card, table, clear, spinner, confirmAction, stat as statTile } from '../ui.js';
import {
  can, employeeOptions, employeeById, setting, state, loadReferenceData, payBasisOf, PAY_BASIS_LABEL
} from '../state.js';

/** How a payroll row was calculated, as the database recorded it. */
const basisOfRow = row => row?.pay_basis || payBasisOf(row?.employee_category);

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

// ------------------------------ batch rows ------------------------------
// One person's row at a time, for editing and releasing. Reached from a
// batch ("Edit rows"), so it opens on that batch's people; the Payroll
// screen itself lists batches, not people.

const rowsPeriod = () => new URLSearchParams(location.hash.split('?')[1] || '').get('period') || '';

export function openBatchRows(period) {
  location.hash = period ? `#payroll-rows?period=${encodeURIComponent(period)}` : '#payroll-rows';
}

export function payrollRowsScreen(container, options) {
  const period = rowsPeriod();
  return resourceScreen({
    ...ROWS_SPEC,
    title: period ? `Payroll rows — ${period}` : 'Payroll rows — every batch',
    defaultParams: period ? { period } : {}
  })(container, options);
}

const ROWS_SPEC = {
  module: 'payroll',
  subtitle: 'One row per person. Rates, base pay, overtime and net pay are computed by the database from the rules in force for the period.',
  createLabel: 'Add payroll row',
  filters: [{ name: 'status', label: 'All statuses', options: PAYROLL_STATUS }],
  columns: () => [
    { label: 'Employee', render: employeeCell },
    { label: 'Period', key: 'period' },
    {
      label: 'Inputs',
      render: row => el('small', {
        class: 'muted', text: basisOfRow(row) === 'manual'
          ? `fixed ${fmt.money(row.manual_fixed_amount)}`
          : basisOfRow(row) === 'daily'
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
      { name: 'trainee_paid_days', label: 'Trainee paid days', type: 'number', min: '0', max: '7', value: 0, hint: 'Used for categories paid by the day' },
      { name: 'manual_fixed_amount', label: 'Fixed amount', type: 'number', step: '0.01', min: '0', value: 0, hint: 'Used for categories paid a fixed amount' },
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
      { type: 'section', label: `Status — this row is calculated as ${category} (${PAY_BASIS_LABEL[payBasisOf(category)]})` },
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

    const period = rowsPeriod();
    container.append(el('div', { class: 'inline-tools' }, [
      el('button', { class: 'btn btn-ghost btn-sm', type: 'button', text: '‹ All batches',
        onclick: () => { location.hash = '#payroll'; } }),
      el('span', { class: 'muted', text: `Shown: base ${fmt.money(totals.base)} · overtime ${fmt.money(totals.overtime)} · net ${fmt.money(totals.net)}` }),
      period ? el('button', {
        class: 'btn btn-ghost btn-sm', type: 'button', text: 'Batch results',
        title: 'The printable register for this batch',
        onclick: () => openPayrollResults(period)
      }) : null
    ]));
  }
};

// ------------------------------- batches -------------------------------
// The Payroll screen: every generated payroll as one batch, newest first.
// A batch is a period — everyone paid in it — so HR reads and prints
// payroll a batch at a time, and opens a batch to see the people in it.

const statusSummary = statuses => Object.entries(statuses || {})
  .filter(([, count]) => count)
  .map(([status, count]) => `${count} ${status}`);

export async function payrollScreen(container, { quiet = false } = {}) {
  if (!quiet) clear(container).append(spinner());
  let batches;
  try {
    ({ data: batches } = await api.get('/api/payroll/batches'));
  } catch (error) {
    clear(container).append(el('p', { class: 'form-error', text: error.message }));
    return;
  }

  const reload = () => payrollScreen(container, { quiet: true });
  const company = setting('company', {}) || {};
  const companyName = company.legal_name || company.name || 'KAM TEAM';
  const body = el('div');
  let term = '';

  const draw = () => {
    const shown = term
      ? batches.filter(batch => batch.period.toLowerCase().includes(term.toLowerCase()))
      : batches;
    const total = key => shown.reduce((sum, batch) => sum + Number(batch[key] || 0), 0);
    const money = value => el('td', { class: 'right', text: fmt.money(value) });

    const open = batch => openPayrollResults(batch.period);
    const rows = shown.map(batch => el('tr', {
      class: 'batch-row', tabindex: '0', title: `Open ${batch.period}`,
      onclick: () => open(batch),
      onkeydown: event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); open(batch); } }
    }, [
      el('td', {}, el('div', { class: 'cell-person' }, [
        el('strong', { text: batch.period }),
        el('small', { text: batch.week_start ? `${fmt.date(batch.week_start)} – ${fmt.date(batch.week_end)}` : 'No dates recorded' })
      ])),
      el('td', { text: fmt.date(batch.generated_at) }),
      el('td', { class: 'right', text: String(batch.employees) }),
      money(batch.base),
      money(batch.overtime),
      money(batch.bonus),
      money(batch.gross),
      money(batch.deductions + batch.contributions),
      el('td', { class: 'right' }, el('strong', { text: fmt.money(batch.net) })),
      el('td', {}, el('div', { class: 'batch-status' }, statusSummary(batch.statuses).map(text => {
        const [count, ...words] = text.split(' ');
        return el('span', {}, [badge(words.join(' ')), el('small', { class: 'muted', text: ` ×${count}` })]);
      }))),
      el('td', { class: 'right', text: `${batch.released}/${batch.employees}` }),
      el('td', { class: 'right no-print' }, el('span', { class: 'batch-open', text: 'Open ›' }))
    ]));

    const register = shown.length ? el('div', { class: 'table-wrap' }, el('table', { class: 'register batches' }, [
      el('thead', {}, el('tr', {}, [
        ['Batch'], ['Generated'], ['Employees', 'right'], ['Base pay', 'right'], ['Overtime', 'right'],
        ['Bonus', 'right'], ['Gross', 'right'], ['Deductions', 'right'], ['Net pay', 'right'],
        ['Status'], ['Released', 'right'], ['', 'no-print']
      ].map(([label, align]) => el('th', { text: label, class: align || null })))),
      el('tbody', {}, rows),
      el('tfoot', {}, el('tr', {}, [
        el('td', { text: `Total · ${shown.length} batch(es)` }),
        el('td', {}),
        el('td', { class: 'right', text: String(total('employees')) }),
        money(total('base')), money(total('overtime')), money(total('bonus')), money(total('gross')),
        money(total('deductions') + total('contributions')),
        el('td', { class: 'right' }, el('strong', { text: fmt.money(total('net')) })),
        el('td', {}),
        el('td', { class: 'right', text: `${total('released')}/${total('employees')}` }),
        el('td', { class: 'no-print' })
      ]))
    ])) : el('p', { class: 'empty', text: batches.length
      ? 'No batch matches that search.'
      : 'No payroll yet. Press "Generate payroll" to make the first batch.' });

    clear(body).append(
      el('p', { class: 'print-only report-company', text: companyName }),
      el('p', { class: 'print-only muted', text:
        `Payroll batches${term ? ` matching "${term}"` : ''} · printed ${fmt.dateTime(new Date())}` }),
      el('div', { class: 'stat-grid' }, [
        statTile('Batches', shown.length, batches[0] ? `latest ${batches[0].period}` : ''),
        statTile('Payslips', fmt.number(total('employees')), `${fmt.number(total('released'))} released`),
        statTile('Gross pay', fmt.money(total('gross')), 'base + overtime + bonus'),
        statTile('Deductions', fmt.money(total('deductions') + total('contributions')),
          `${fmt.money(total('contributions'))} in contributions`),
        statTile('Net pay', fmt.money(total('net')), 'across the batches shown')
      ]),
      register
    );
  };

  const tools = el('div', { class: 'tools' }, [
    el('input', { type: 'search', placeholder: 'Search batches…', 'aria-label': 'Search batches',
      oninput: event => { term = event.target.value.trim(); draw(); } }),
    can('payroll', 'write') ? el('button', { class: 'btn btn-ghost', type: 'button', text: 'Generate payroll',
      onclick: () => generateFromAttendance(reload) }) : null,
    can('payroll', 'write') ? autoGenerateControl(reload) : null,
    el('button', { class: 'btn btn-ghost', type: 'button', text: 'Individual rows',
      title: 'Every person\u2019s row, for editing one at a time', onclick: () => openBatchRows('') }),
    el('button', { class: 'btn btn-primary', type: 'button', text: 'Print totals', onclick: () => window.print() })
  ]);

  draw();
  const section = card('Payroll',
    'Each generated payroll is one batch. Click a batch to see everyone in it, their payslips and its printable register.',
    body, tools);
  section.classList.add('payroll-batches');
  clear(container).append(section);
}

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

/**
 * What the address asks for: #payroll-report?period=2026-W49 is the
 * register; add view=payslips for the payslips, and row=<payroll id> for
 * one person's alone.
 */
const reportParams = () => new URLSearchParams(location.hash.split('?')[1] || '');

export function openPayrollResults(period, { view = '', row = '' } = {}) {
  const params = new URLSearchParams();
  if (period) params.set('period', period);
  if (view) params.set('view', view);
  if (row) params.set('row', row);
  const query = params.toString();
  location.hash = query ? `#payroll-report?${query}` : '#payroll-report';
}

const sum = (rows, pick) => rows.reduce((total, row) => total + Number(pick(row) || 0), 0);
const hours = value => `${Number(value || 0).toLocaleString(undefined, { maximumFractionDigits: 2 })}`;
const gross = row => Number(row.base_salary || 0) + Number(row.overtime || 0) + Number(row.bonus || 0);

/** A batch prints as final only when every row in it has got this far. */
const FINAL_STATUSES = ['Ready', 'Sent to Finance', 'Paid'];

const ONES = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten',
  'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];

/** 0 to 999 in words. */
function hundredsInWords(value) {
  const hundred = Math.floor(value / 100);
  const rest = value % 100;
  const parts = [];
  if (hundred) parts.push(`${ONES[hundred]} Hundred`);
  if (rest >= 20) parts.push(TENS[Math.floor(rest / 10)] + (rest % 10 ? `-${ONES[rest % 10]}` : ''));
  else if (rest) parts.push(ONES[rest]);
  return parts.join(' ');
}

/**
 * An amount the way a payroll certification writes it:
 * 36000.5 → "Thirty-Six Thousand Pesos and 50/100 Only".
 */
export function pesosInWords(amount) {
  const centavos = Math.round(Math.abs(Number(amount || 0)) * 100);
  let pesos = Math.floor(centavos / 100);
  const cents = centavos % 100;
  if (!pesos && !cents) return 'Zero Pesos Only';

  const words = [];
  for (const [size, name] of [[1e9, 'Billion'], [1e6, 'Million'], [1e3, 'Thousand'], [1, '']]) {
    const chunk = Math.floor(pesos / size);
    if (chunk) words.push(`${hundredsInWords(chunk)}${name ? ` ${name}` : ''}`);
    pesos %= size;
  }
  const whole = Math.floor(centavos / 100);
  const pesoText = words.length ? `${words.join(' ')} ${whole === 1 ? 'Peso' : 'Pesos'}` : 'Zero Pesos';
  return cents ? `${pesoText} and ${String(cents).padStart(2, '0')}/100 Only` : `${pesoText} Only`;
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

    const params = reportParams();
    const chosen = periods.find(p => p.label === params.get('period')) || periods[0];
    const { data } = await api.list('payroll', {
      period: chosen.label, limit: 1000, order: 'created_at', direction: 'asc'
    });
    const rows = [...data].sort((a, b) =>
      `${a.employee?.last_name} ${a.employee?.first_name}`.localeCompare(`${b.employee?.last_name} ${b.employee?.first_name}`));

    const company = setting('company', {}) || {};
    const companyName = company.legal_name || company.name || 'KAM TEAM';

    if (params.get('view') === 'payslips') {
      renderPayslips(container, { periods, chosen, rows, companyName, only: params.get('row') || '' });
      return;
    }

    const picker = el('select', {
      'aria-label': 'Payroll period',
      onchange: event => openPayrollResults(event.target.value)
    }, periods.map(p => el('option', {
      value: p.label, text: `${p.label}${p.start ? ` · ${fmt.date(p.start)} – ${fmt.date(p.end)}` : ''}`,
      selected: p.label === chosen.label
    })));
    const tools = el('div', { class: 'tools' }, [
      picker,
      el('button', { class: 'btn btn-ghost btn-sm', type: 'button', text: '‹ All batches',
        onclick: () => { location.hash = '#payroll'; } }),
      can('payroll', 'write') ? el('button', { class: 'btn btn-ghost btn-sm', type: 'button', text: 'Edit rows',
        title: 'Change, release or archive the rows in this batch',
        onclick: () => openBatchRows(chosen.label) }) : null,
      el('button', { class: 'btn btn-ghost btn-sm', type: 'button', text: 'Payslips',
        title: 'One payslip per employee, one to a page',
        onclick: () => openPayrollResults(chosen.label, { view: 'payslips' }) }),
      el('button', { class: 'btn btn-primary btn-sm', type: 'button', text: 'Print',
        onclick: () => window.print() })
    ]);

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
    const allFinal = rows.length > 0 && rows.every(r => FINAL_STATUSES.includes(r.status));
    const preparer = state.user?.name || state.user?.email || '';
    const editable = can('payroll', 'write');
    const redraw = () => payrollReportScreen(container, { quiet: true });

    const money = value => el('td', { class: 'right', text: fmt.money(value) });
    const number = value => el('td', { class: 'right', text: hours(value) });

    // One person's status, changed where it is read. The register redraws
    // from the database afterwards, so the totals and counts follow.
    const statusCell = row => {
      if (!editable) return [badge(row.status)];
      const select = el('select', {
        class: 'status-select', 'aria-label': `Status for ${fmt.name(row.employee)}`,
        onchange: async event => {
          const next = event.target.value;
          try {
            await api.update('payroll', row.id, { status: next });
            toast(`${fmt.name(row.employee)}: ${next}`, 'good');
          } catch (error) {
            toastError(error);
          }
          redraw();
        }
      }, PAYROLL_STATUS.map(status => el('option', { value: status, text: status, selected: status === row.status })));
      return [select];
    };

    // The whole batch moved at once, optionally only the rows in one status:
    // "every Draft to Ready" is the usual step before release.
    const batchBar = editable ? (() => {
      const to = el('select', { 'aria-label': 'New status' },
        PAYROLL_STATUS.map(status => el('option', { value: status, text: status, selected: status === 'Ready' })));
      const from = el('select', { 'aria-label': 'Only rows that are' }, [
        el('option', { value: '', text: 'every row' }),
        ...PAYROLL_STATUS.map(status => el('option', { value: status, text: `rows now ${status}` }))
      ]);
      const apply = el('button', { class: 'btn btn-ghost btn-sm', type: 'button', text: 'Apply',
        onclick: async () => {
          const target = from.value ? `every row now ${from.value}` : 'every row';
          const ok = await confirmAction({
            title: `Set ${target} to ${to.value}?`,
            message: `This changes ${target} in ${chosen.label}. Each change is recorded in the audit trail.`,
            confirmLabel: `Set to ${to.value}`, tone: 'primary'
          });
          if (!ok) return;
          try {
            const body = { period: chosen.label, status: to.value };
            if (from.value) body.from_status = from.value;
            const { data: result } = await api.post('/api/payroll/batches/status', body);
            toast(result.changed
              ? `${result.changed} row(s) set to ${result.status}`
              : `Nothing to change: no matching row was in another status`, result.changed ? 'good' : 'warn');
          } catch (error) {
            toastError(error);
          }
          redraw();
        } });
      return el('div', { class: 'inline-tools batch-bar no-print' }, [
        el('strong', { text: 'Status for this batch:' }),
        el('span', { class: 'muted', text: 'set' }), from, el('span', { class: 'muted', text: 'to' }), to, apply
      ]);
    })() : null;

    const head = (label, cls = '') => el('th', { text: label, class: cls || null });
    const register = el('div', { class: 'table-wrap' }, el('table', { class: 'register' }, [
      el('thead', {}, el('tr', {}, [
        head('No.'), head('Emp. no.'), head('Name of employee'), head('Category'),
        head('Reg. hrs', 'right'), head('OT hrs', 'right'), head('Basic pay', 'right'), head('Overtime', 'right'),
        head('Bonus', 'right'), head('Gross pay', 'right'), head('Deductions', 'right'), head('Contrib.', 'right'),
        head('Net pay', 'right'), head('Status', 'no-print'), head('Signature', 'print-cell sig-cell'), head('', 'no-print')
      ])),
      el('tbody', {}, rows.map((row, index) => el('tr', {}, [
        el('td', { class: 'muted', text: String(index + 1) }),
        el('td', { class: 'nowrap', text: row.employee?.employee_no || '—' }),
        el('td', {}, el('div', { class: 'cell-person' }, [
          el('strong', { text: fmt.name(row.employee) }),
          el('small', { class: 'no-print', text: row.employee?.department || '' })
        ])),
        el('td', { text: row.employee_category }),
        number(Number(row.onsite_hours_per_week || 0) + Number(row.wfh_hours_per_week || 0)),
        number(row.overtime_hours),
        money(row.base_salary),
        money(row.overtime),
        money(row.bonus),
        money(gross(row)),
        money(row.deductions),
        money(row.benefits_total),
        el('td', { class: 'right' }, el('strong', { text: fmt.money(row.final_salary) })),
        el('td', { class: 'no-print' }, [
          ...statusCell(row),
          row.portal_released ? el('small', { class: 'muted', text: ' released' }) : null
        ]),
        el('td', { class: 'print-cell sig-cell' }),
        el('td', { class: 'no-print' }, el('button', {
          class: 'btn btn-ghost btn-sm', type: 'button', text: 'Payslip',
          onclick: () => openPayrollResults(chosen.label, { view: 'payslips', row: row.id })
        }))
      ]))),
      el('tfoot', {}, el('tr', {}, [
        el('td', { colspan: '3', text: `TOTAL — ${rows.length} employee(s)` }),
        el('td', {}),
        number(totals.regular), number(totals.overtimeHours),
        money(totals.base), money(totals.overtime), money(totals.bonus), money(totals.gross),
        money(totals.deductions), money(totals.contributions),
        el('td', { class: 'right' }, el('strong', { text: fmt.money(totals.net) })),
        el('td', { class: 'no-print' }),
        el('td', { class: 'print-cell sig-cell' }),
        el('td', { class: 'no-print' })
      ]))
    ]));

    const longDate = value => value
      ? new Date(`${value}T00:00:00`).toLocaleDateString('en-PH', { year: 'numeric', month: 'long', day: 'numeric' })
      : '';
    const periodText = chosen.start
      ? `For the period ${longDate(chosen.start)} to ${longDate(chosen.end)}`
      : `Payroll period ${chosen.label}`;

    // Shown on paper only: the heading a payroll register carries.
    const formalHead = el('div', { class: 'formal-head print-only' }, [
      el('p', { class: 'formal-company', text: companyName.toUpperCase() }),
      el('p', { class: 'formal-title', text: 'PAYROLL REGISTER' }),
      el('p', { class: 'formal-period', text: periodText }),
      el('div', { class: 'formal-meta' }, [
        el('span', { text: `Batch: ${chosen.label}` }),
        el('span', { text: `Employees: ${rows.length}` }),
        el('span', { text: `Status: ${byStatus || '—'}` }),
        el('span', { text: `Printed: ${fmt.dateTime(new Date())}${preparer ? ` by ${preparer}` : ''}` })
      ]),
      allFinal ? null : el('p', { class: 'formal-stamp', text: 'DRAFT — NOT FOR PAYMENT' })
    ]);

    const certification = el('p', { class: 'certification' }, [
      el('strong', { text: 'CERTIFIED CORRECT: ' }),
      `This payroll covers ${rows.length} employee(s) ${chosen.start ? `for the period ${longDate(chosen.start)} to ${longDate(chosen.end)}` : `in batch ${chosen.label}`}, `
        + `with a total net pay of ${fmt.money(totals.net)} `,
      el('strong', { text: `(${pesosInWords(totals.net)})` }),
      '. Net pay = basic pay + overtime + bonus − deductions − contributions, computed by the system from the compensation rules in force for the period.'
    ]);

    // The name is printed on the line, and the signature goes over it.
    const signature = (role, name = '') => el('div', { class: 'signature' }, [
      el('span', { class: 'signature-role', text: role }),
      el('span', { class: 'signature-name', text: name || ' ' }),
      el('span', { class: 'signature-caption', text: 'Signature over printed name' })
    ]);

    const density = rows.length <= 14 ? 'density-normal' : rows.length <= 24 ? 'density-compact' : 'density-dense';
    container.append(el('section', { class: `card payroll-report ${density}` }, [
      el('header', { class: 'card-head' }, [
        el('div', {}, [
          el('p', { class: 'report-company', text: companyName }),
          el('h2', { text: `Payroll register — ${chosen.label}` }),
          el('p', { text: chosen.start
            ? `Pay period ${fmt.date(chosen.start)} to ${fmt.date(chosen.end)}`
            : 'Pay period dates not recorded' })
        ]),
        tools
      ]),
      formalHead,
      el('div', { class: 'stat-grid' }, [
        statTile('Employees paid', rows.length, byStatus),
        statTile('Regular hours', hours(totals.regular), `${hours(totals.overtimeHours)}h overtime`),
        statTile('Gross pay', fmt.money(totals.gross), 'basic + overtime + bonus'),
        statTile('Deductions', fmt.money(totals.deductions + totals.contributions),
          `${fmt.money(totals.contributions)} in contributions`),
        statTile('Net pay', fmt.money(totals.net), 'what is paid out')
      ]),
      batchBar,
      register,
      certification,
      el('div', { class: 'signatures' }, [
        signature('Prepared by:', preparer),
        signature('Checked by:'),
        signature('Approved by:')
      ])
    ]));
  } catch (error) {
    clear(container).append(el('p', { class: 'form-error', text: error.message }));
  }
}

// ------------------------------- payslips -------------------------------
// The same rows, one person to a page. Every line is read from the payroll
// row as the database computed it, and split so the lines add up to the
// stored totals to the cent.

const PAID_AS = { Weekly: 'Weekly', Biweekly: 'Every two weeks', Monthly: 'Monthly' };

/** Earnings lines: [description, amount]. They sum to base pay + overtime + bonus. */
function earningsOf(row) {
  const lines = [];
  const base = Number(row.base_salary || 0);
  const basis = basisOfRow(row);
  if (basis === 'manual') {
    lines.push(['Fixed amount', base]);
  } else if (basis === 'daily') {
    const what = String(row.employee_category).endsWith('Trainee') ? 'Training allowance' : 'Daily pay';
    lines.push([`${what} · ${row.trainee_paid_days} day(s) × ${fmt.money(row.trainee_daily_rate)}`, base]);
  } else {
    const onsiteHours = Number(row.onsite_hours_per_week || 0);
    const wfhHours = Number(row.wfh_hours_per_week || 0);
    // Rounded once, as the database rounds the sum; the work-from-home line
    // takes the remainder so the two never disagree with base pay by a cent.
    const onsite = wfhHours ? Math.round(onsiteHours * Number(row.onsite_rate_per_hour || 0) * 100) / 100 : base;
    if (onsiteHours || !wfhHours) {
      lines.push([`On-site · ${hours(onsiteHours)}h × ${fmt.money(row.onsite_rate_per_hour)}`, onsite]);
    }
    if (wfhHours) {
      lines.push([`Work from home · ${hours(wfhHours)}h × ${fmt.money(row.wfh_rate_per_hour)}`, base - onsite]);
    }
  }
  if (Number(row.overtime_hours || 0) || Number(row.overtime || 0)) {
    lines.push([`Overtime · ${hours(row.overtime_hours)}h × ${fmt.money(row.overtime_rate_per_hour)}`, Number(row.overtime || 0)]);
  }
  if (Number(row.bonus || 0)) lines.push(['Bonus', Number(row.bonus)]);
  return lines;
}

/**
 * Deduction lines, chosen the way the payroll trigger chooses them: the
 * ticked contributions; failing any, every contribution with an amount;
 * failing that, the single "benefits" figure. Then other deductions.
 */
function deductionsOf(row) {
  const contributions = [
    ['SSS', row.benefit_sss, row.benefit_sss_selected],
    ['Pag-IBIG', row.benefit_pagibig, row.benefit_pagibig_selected],
    ['PhilHealth', row.benefit_philhealth, row.benefit_philhealth_selected]
  ].map(([label, amount, ticked]) => [label, Number(amount || 0), Boolean(ticked)]);

  let lines = contributions.filter(([, amount, ticked]) => ticked && amount).map(([l, a]) => [l, a]);
  if (!lines.length) lines = contributions.filter(([, amount]) => amount).map(([l, a]) => [l, a]);
  if (!lines.length && Number(row.benefits || 0)) lines = [['Benefits', Number(row.benefits)]];
  if (Number(row.deductions || 0)) lines.push(['Other deductions', Number(row.deductions)]);
  return lines;
}

function payslipFor(row, { chosen, companyName }) {
  const employee = row.employee || {};
  const earnings = earningsOf(row);
  const deductions = deductionsOf(row);
  const totalDeductions = Number(row.deductions || 0) + Number(row.benefits_total || 0);
  const final = ['Ready', 'Sent to Finance', 'Paid'].includes(row.status);

  const lineTable = (title, lines, totalLabel, total) => el('table', { class: 'payslip-lines' }, [
    el('thead', {}, el('tr', {}, [el('th', { text: title }), el('th', { class: 'right', text: 'Amount' })])),
    el('tbody', {}, lines.length
      ? lines.map(([label, amount]) => el('tr', {}, [el('td', { text: label }), el('td', { class: 'right', text: fmt.money(amount) })]))
      : el('tr', {}, [el('td', { class: 'muted', text: 'None' }), el('td', { class: 'right', text: fmt.money(0) })])),
    el('tfoot', {}, el('tr', {}, [el('td', { text: totalLabel }), el('td', { class: 'right', text: fmt.money(total) })]))
  ]);

  const field = (label, value) => el('div', { class: 'payslip-field' }, [
    el('span', { class: 'muted', text: label }), el('strong', { text: fmt.text(value) })
  ]);

  return el('article', { class: 'payslip' }, [
    final ? null : el('p', { class: 'payslip-draft', text: `${row.status} — not final until it is marked Ready` }),
    el('header', { class: 'payslip-head' }, [
      el('div', {}, [
        el('p', { class: 'report-company', text: companyName }),
        el('h2', { text: 'Payslip' })
      ]),
      el('div', { class: 'payslip-period' }, [
        el('strong', { text: chosen.label }),
        el('span', { text: row.week_start ? `${fmt.date(row.week_start)} – ${fmt.date(row.week_end)}` : '' })
      ])
    ]),
    el('div', { class: 'payslip-fields' }, [
      field('Employee', fmt.name(employee)),
      field('Employee no.', employee.employee_no),
      field('Department', employee.department),
      field('Position', employee.position),
      field('Category', row.employee_category),
      field('Paid', PAID_AS[row.pay_frequency] || row.pay_frequency)
    ]),
    el('div', { class: 'payslip-columns' }, [
      lineTable('Earnings', earnings, 'Gross pay', gross(row)),
      lineTable('Deductions', deductions, 'Total deductions', totalDeductions)
    ]),
    el('div', { class: 'payslip-net' }, [
      el('span', { text: 'Net pay' }),
      el('strong', { text: fmt.money(row.final_salary) })
    ]),
    el('p', { class: 'muted payslip-note', text:
      `Rates from the compensation rules in force from ${fmt.date(row.payroll_rules_effective_from)}. `
      + `Printed ${fmt.dateTime(new Date())}.` }),
    el('div', { class: 'signatures payslip-signatures' }, [
      el('div', { class: 'signature' }, [el('span', { class: 'signature-line' }), el('span', { text: 'Received by (employee) / date' })]),
      el('div', { class: 'signature' }, [el('span', { class: 'signature-line' }), el('span', { text: 'Authorized by' })])
    ])
  ]);
}

function renderPayslips(container, { periods, chosen, rows, companyName, only }) {
  const shown = only ? rows.filter(row => row.id === only) : rows;

  const periodPicker = el('select', {
    'aria-label': 'Payroll period',
    onchange: event => openPayrollResults(event.target.value, { view: 'payslips' })
  }, periods.map(p => el('option', { value: p.label, text: p.label, selected: p.label === chosen.label })));

  const personPicker = el('select', {
    'aria-label': 'Employee',
    onchange: event => openPayrollResults(chosen.label, { view: 'payslips', row: event.target.value })
  }, [
    el('option', { value: '', text: `Everyone (${rows.length})`, selected: !only }),
    ...rows.map(row => el('option', {
      value: row.id, text: `${fmt.name(row.employee)} (${row.employee?.employee_no || '—'})`, selected: row.id === only
    }))
  ]);

  const tools = el('div', { class: 'tools' }, [
    periodPicker,
    personPicker,
    el('button', { class: 'btn btn-ghost btn-sm', type: 'button', text: 'Register',
      onclick: () => openPayrollResults(chosen.label) }),
    el('button', { class: 'btn btn-primary btn-sm', type: 'button',
      text: shown.length === 1 ? 'Print payslip' : `Print ${shown.length} payslips`,
      onclick: () => window.print() })
  ]);

  // The toolbar is for the screen; on paper only the payslips are wanted.
  const toolbar = card(`Payslips — ${chosen.label}`,
    shown.length === 1 ? 'One payslip, printed on its own page.'
      : 'One payslip per employee, each printed on its own page.', null, tools);
  toolbar.classList.add('no-print');

  container.append(
    toolbar,
    shown.length
      ? el('div', { class: 'payslips' }, shown.map(row => payslipFor(row, { chosen, companyName })))
      : el('p', { class: 'empty', text: 'That payslip is not in this period.' })
  );
}

// -------------------------- compensation rules -------------------------
// Pay categories are HR's to define: each has a name and is paid one of
// three ways — by the hour, by the day, or a fixed amount entered on each
// payroll row. Rates are versioned by date, so a change never rewrites a
// period already paid.

const BUILT_IN_ORDER = ['Regular', 'B-Trainee', 'P-Trainee', 'Team Leader'];

const PAY_METHODS = [
  ['hourly', 'By the hour — on-site, work-from-home and overtime rates'],
  ['daily', 'By the day — a daily rate, up to a number of days a week'],
  ['manual', 'Fixed amount — entered on each payroll row']
];

/** Category names in a stable order: the built-in ones, then A to Z. */
const categoryNames = categories => Object.keys(categories || {}).sort((a, b) => {
  const ia = BUILT_IN_ORDER.indexOf(a);
  const ib = BUILT_IN_ORDER.indexOf(b);
  if (ia !== -1 || ib !== -1) return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
  return a.localeCompare(b);
});

/** One line saying what a category pays. */
function rateSummary(rule = {}) {
  if (rule.type === 'hourly') {
    return `${fmt.money(rule.onsite_rate)} on site · ${fmt.money(rule.wfh_rate)} WFH · `
      + `${rule.overtime_enabled === false ? 'no overtime' : `${fmt.money(rule.overtime_rate)} OT`} /hour`;
  }
  if (rule.type === 'daily') return `${fmt.money(rule.daily_rate)} /day, up to ${rule.max_paid_days} day(s) a week`;
  return 'fixed amount entered on each payroll row';
}

/** The version in force on a date: the latest that starts on or before it. */
const versionOn = (versions, date) =>
  [...versions].reverse().find(v => v.effective_from <= date) || versions[0] || null;

/** The rate fields for one category. `key` keeps each category's fields apart. */
function rateFields(key, type, rule = {}) {
  if (type === 'hourly') {
    return [
      { name: `${key}onsite_rate`, label: 'On-site rate per hour', type: 'number', step: '0.01', min: '0', required: true, value: rule.onsite_rate ?? 75 },
      { name: `${key}wfh_rate`, label: 'Work-from-home rate per hour', type: 'number', step: '0.01', min: '0', required: true, value: rule.wfh_rate ?? 18.75 },
      { name: `${key}overtime_rate`, label: 'Overtime rate per hour', type: 'number', step: '0.01', min: '0', required: true, value: rule.overtime_rate ?? 40 },
      { name: `${key}overtime_enabled`, label: 'Overtime is paid', type: 'checkbox', value: rule.overtime_enabled !== false },
      { name: `${key}wfh_weekdays_only`, label: 'Work from home on weekdays only', type: 'checkbox', value: rule.wfh_weekdays_only !== false }
    ];
  }
  if (type === 'daily') {
    return [
      { name: `${key}daily_rate`, label: 'Daily rate', type: 'number', step: '0.01', min: '0', required: true, value: rule.daily_rate ?? 150 },
      { name: `${key}max_paid_days`, label: 'Maximum paid days per week', type: 'number', min: '0', max: '7', required: true, value: rule.max_paid_days ?? 5 },
      { name: `${key}weekdays_only`, label: 'Weekdays only', type: 'checkbox', value: rule.weekdays_only !== false },
      { name: `${key}onsite_only`, label: 'On-site only', type: 'checkbox', value: rule.onsite_only !== false }
    ];
  }
  return [];
}

/** A category's rule from the form values, in the shape the server takes. */
function readRule(key, type, values, description = '') {
  if (type === 'hourly') {
    return {
      type, description,
      onsite_rate: values[`${key}onsite_rate`], wfh_rate: values[`${key}wfh_rate`],
      overtime_rate: values[`${key}overtime_rate`],
      overtime_enabled: values[`${key}overtime_enabled`], wfh_weekdays_only: values[`${key}wfh_weekdays_only`]
    };
  }
  if (type === 'daily') {
    return {
      type, description,
      daily_rate: values[`${key}daily_rate`], max_paid_days: values[`${key}max_paid_days`],
      weekdays_only: values[`${key}weekdays_only`], onsite_only: values[`${key}onsite_only`]
    };
  }
  return { type: 'manual', description };
}

async function saveRules(container, { id = null, payload, done }) {
  try {
    const result = id
      ? await api.put(`/api/payroll-rules/${id}`, payload)
      : await api.post('/api/payroll-rules', payload);
    toast(result?.warning || done, result?.warning ? 'warn' : 'good');
    // The employee and payroll forms read the category list from here.
    await loadReferenceData({ force: true }).catch(() => {});
    payrollRulesScreen(container);
    return true;
  } catch (error) {
    toastError(error);
    return false;
  }
}

export async function payrollRulesScreen(container, { quiet = false } = {}) {
  if (!quiet) clear(container).append(spinner());
  try {
    const { data } = await api.get('/api/payroll-rules');
    const { versions, current } = data;
    const editable = can('payroll_rules', 'write');

    const summary = current ? el('div', { class: 'stat-grid' }, [
      stat('In force since', fmt.date(current.effective_from)),
      ...categoryNames(current.categories).map(name => {
        const rule = current.categories[name];
        return el('div', { class: 'stat' }, [
          el('span', { class: 'stat-label', text: `${name} — ${PAY_BASIS_LABEL[rule.type] || rule.type}` }),
          el('strong', { class: 'stat-value stat-value-sm', text: rateSummary(rule) }),
          rule.description ? el('small', { class: 'muted', text: rule.description }) : null
        ]);
      })
    ]) : el('p', { class: 'empty', text: 'No compensation rules are configured.' });

    const tools = el('div', { class: 'tools' });
    if (editable) {
      tools.append(
        el('button', {
          class: 'btn btn-ghost', type: 'button', text: '+ New pay category',
          onclick: () => openCategoryForm(versions, container)
        }),
        el('button', {
          class: 'btn btn-primary', type: 'button', text: '+ New rate version',
          onclick: () => openRulesForm(current, container)
        })
      );
    }

    const versionTable = table([
      { label: 'Effective from', render: row => fmt.date(row.effective_from) },
      {
        label: 'Categories and rates',
        render: row => el('div', { class: 'rate-lines' }, categoryNames(row.categories).map(name =>
          el('div', {}, [el('strong', { text: `${name}: ` }), rateSummary(row.categories[name])])))
      },
      { label: 'Note', key: 'note' },
      { label: 'Saved by', render: row => `${row.created_by_email || 'system'}${row.created_at ? ' · ' + fmt.date(row.created_at) : ''}` },
      {
        label: '', align: 'right',
        render: row => el('div', { class: 'row-actions' }, [
          editable ? el('button', {
            class: 'btn btn-sm btn-ghost', type: 'button', text: 'Edit',
            onclick: () => openRulesForm(row, container, { edit: true })
          }) : null,
          can('payroll_rules', 'delete') && versions.length > 1 ? el('button', {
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
          }) : null
        ])
      }
    ], [...versions].reverse(), { empty: 'No versions yet.' });

    clear(container).append(
      card('Compensation rules in force',
        'Each pay category is paid by the hour, by the day, or a fixed amount. Add your own with "New pay category". '
        + 'A rate change applies from its effective date forward and never rewrites payroll already calculated for an earlier period.',
        summary, tools),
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

/**
 * A new pay category, in two steps: what it is called and how it is paid,
 * then its rates. It is added to the version in force on the chosen date
 * (or a new version starting that day), with every other category as is.
 */
async function openCategoryForm(versions, container) {
  const first = await modal({
    title: 'New pay category',
    description: 'Name the category and choose how it is paid. You set its rates next. '
      + 'Once saved, it can be chosen as an employee’s payroll category.',
    submitLabel: 'Next: rates',
    fields: [
      { name: 'name', label: 'Category name', required: true, maxlength: 40, placeholder: 'e.g. Part-time, Project-based, Intern' },
      { name: 'type', label: 'Paid', type: 'select', options: PAY_METHODS, value: 'hourly' },
      { name: 'description', label: 'Description', placeholder: 'Who this is for (optional)', full: true },
      { name: 'effective_from', label: 'Starts on', type: 'date', required: true, value: today(),
        hint: 'Earlier periods are not affected' },
      { name: 'note', label: 'Note for the rate history', placeholder: 'Reason for the change' }
    ]
  });
  if (!first) return;

  const name = first.name.trim();
  const base = versionOn(versions, first.effective_from);
  const existing = Object.keys(base?.categories || {});
  if (existing.some(n => n.toLowerCase() === name.toLowerCase())) {
    toast(`There is already a category called ${name}. Edit its rates with Edit on the rate history instead.`, 'warn');
    return;
  }

  let rule = { type: 'manual', description: first.description || '' };
  if (first.type !== 'manual') {
    const rates = await modal({
      title: `Rates for ${name}`,
      description: first.type === 'hourly'
        ? 'Paid for the hours on the attendance record: on site, from home, and overtime.'
        : 'Paid per day present on the attendance record, up to the maximum each week.',
      submitLabel: 'Save category',
      fields: rateFields('', first.type)
    });
    if (!rates) return;
    rule = readRule('', first.type, rates, first.description || '');
  }

  const sameDay = base && base.effective_from === first.effective_from;
  await saveRules(container, {
    payload: {
      effective_from: first.effective_from,
      note: first.note || (sameDay ? base.note || '' : `Added the ${name} category`),
      categories: { ...(base?.categories || {}), [name]: rule }
    },
    done: `${name} added; it can now be chosen on an employee`
  });
}

/**
 * The rate form for every category in a version. A new version starts from
 * the rates in force; editing opens the chosen version with its own date,
 * note and rates. Any category but Regular can be taken out of it.
 */
async function openRulesForm(current, container, { edit = false } = {}) {
  const categories = current?.categories || {};
  const names = categoryNames(categories);
  const keyOf = index => `c${index}_`;

  const fields = [
    { name: 'effective_from', label: 'Effective from', type: 'date', required: true,
      value: edit ? current.effective_from : today() },
    { name: 'note', label: 'Note', placeholder: 'Reason for the change', value: edit ? current.note || '' : '' }
  ];
  names.forEach((name, index) => {
    const rule = categories[name];
    const key = keyOf(index);
    fields.push({ type: 'section', label: `${name} — ${PAY_BASIS_LABEL[rule.type] || rule.type}` });
    fields.push(...rateFields(key, rule.type, rule));
    fields.push({ name: `${key}description`, label: 'Description', value: rule.description || '' });
    if (name !== 'Regular') {
      fields.push({ name: `${key}remove`, label: `Remove ${name} from this version`, type: 'checkbox', value: false });
    }
  });

  const values = await modal({
    title: edit ? `Edit rate version from ${fmt.date(current.effective_from)}` : 'New compensation rate version',
    description: edit
      ? 'Your changes replace this version. Live payroll rows in the periods it covers are recalculated; rows in other periods keep their rates.'
      : 'These rates take effect on the date you choose. Earlier periods keep the rates they were paid with. To add a category, use "New pay category".',
    submitLabel: edit ? 'Save changes' : 'Save version',
    wide: true,
    fields
  });
  if (!values) return;

  const next = {};
  names.forEach((name, index) => {
    const key = keyOf(index);
    if (values[`${key}remove`]) return;
    next[name] = readRule(key, categories[name].type, values, values[`${key}description`] || '');
  });

  await saveRules(container, {
    id: edit ? current.id : null,
    payload: { effective_from: values.effective_from, note: values.note, categories: next },
    done: edit ? 'Rate version updated; live payroll recalculated' : 'Rate version saved; live payroll recalculated'
  });
}
