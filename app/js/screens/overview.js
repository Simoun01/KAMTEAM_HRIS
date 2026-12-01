import { api } from '../api.js';
import { el, fmt, badge, card, table, clear, spinner, stat } from '../ui.js';
import { state, can } from '../state.js';

/** A compact bar chart drawn as elements, so no chart library is needed. */
function barChart(rows, { labelKey, valueKey, max = null }) {
  if (!rows?.length) return el('p', { class: 'empty', text: 'No data for this period.' });
  const highest = max ?? Math.max(...rows.map(r => Number(r[valueKey] || 0)), 1);
  return el('div', { class: 'chart' }, rows.map(row => {
    const value = Number(row[valueKey] || 0);
    return el('div', { class: 'chart-row' }, [
      el('span', { class: 'chart-label', text: String(row[labelKey] ?? '—') }),
      el('span', { class: 'chart-track' }, el('span', {
        class: 'chart-bar', style: `width:${Math.max(2, Math.round((value / highest) * 100))}%`
      })),
      el('span', { class: 'chart-value', text: fmt.number(value) })
    ]);
  }));
}

export async function overviewScreen(container, { quiet = false } = {}) {
  if (!quiet) clear(container).append(spinner());
  try {
    const { data } = await api.get('/api/reports/dashboard');
    const tiles = el('div', { class: 'stat-grid stat-grid-wide' }, [
      stat('Employees', fmt.number(data.employees), `${fmt.number(data.active_employees)} active`),
      stat('Attendance today', fmt.number(data.attendance_today)),
      stat('Leave awaiting decision', fmt.number(data.pending_leave)),
      stat('Open applicants', fmt.number(data.open_applicants)),
      stat('Draft payroll rows', fmt.number(data.draft_payroll)),
      stat('Open tasks', fmt.number(data.open_tasks)),
      stat('Employee requests', fmt.number(data.portal_requests_pending)),
      stat('Documents on file', fmt.number(data.documents))
    ]);

    const announcements = (data.announcements || []).length
      ? el('ul', { class: 'feed' }, data.announcements.map(a => el('li', {}, [
        el('strong', { text: a.title }),
        el('p', { text: a.message }),
        el('small', { class: 'muted', text: `${a.audience} · ${fmt.date(a.publish_date)}` })
      ])))
      : el('p', { class: 'empty', text: 'Nothing published.' });

    const activity = (data.recent_activity || []).length
      ? table([
        { label: 'When', render: row => fmt.dateTime(row.occurred_at) },
        { label: 'Who', key: 'actor_email' },
        { label: 'Action', render: row => el('code', { text: row.action }) },
        { label: 'Detail', render: row => el('span', { class: 'cell-wrap', text: row.details || '' }) }
      ], data.recent_activity)
      : el('p', { class: 'empty', text: 'No activity recorded yet.' });

    clear(container).append(
      card(`Welcome, ${state.user.name || state.user.email}`,
        `Signed in as ${state.user.role}. You see only the modules your role allows.`, tiles),
      card('Latest announcements', 'What employees are seeing in their portal', announcements),
      can('audit') ? card('Recent activity', 'From the audit trail', activity) : el('span')
    );
  } catch (error) {
    // A refresh nobody asked for keeps the figures already on screen: they
    // are a minute old, which beats replacing them with an error.
    if (quiet) return;
    clear(container).append(el('p', { class: 'form-error', text: error.message }));
  }
}

export async function reportsScreen(container, { quiet = false } = {}) {
  if (!quiet) clear(container).append(spinner());
  try {
    const { data } = await api.get('/api/reports/overview');

    const headcount = card('Headcount by department', 'Live employees, excluding archived records',
      el('div', {}, [
        barChart(data.headcount_by_department, { labelKey: 'department', valueKey: 'headcount' }),
        table([
          { label: 'Department', key: 'department' },
          { label: 'Headcount', align: 'right', key: 'headcount' },
          { label: 'Active', align: 'right', key: 'active' },
          { label: 'On leave', align: 'right', key: 'on_leave' },
          { label: 'Probationary', align: 'right', key: 'probationary' },
          { label: 'Average salary', align: 'right', render: row => fmt.money(row.average_salary) }
        ], data.headcount_by_department)
      ]));

    const attendance = card('Attendance this month', 'Daily totals from recorded attendance',
      table([
        { label: 'Date', render: row => fmt.date(row.work_date) },
        { label: 'Records', align: 'right', key: 'records' },
        { label: 'Present', align: 'right', key: 'present' },
        { label: 'Late', align: 'right', key: 'late' },
        { label: 'Absent', align: 'right', key: 'absent' },
        { label: 'Work from home', align: 'right', key: 'work_from_home' },
        { label: 'Hours', align: 'right', render: row => Number(row.total_hours || 0).toFixed(2) },
        { label: 'Overtime', align: 'right', render: row => Number(row.overtime_hours || 0).toFixed(2) }
      ], data.attendance_this_month));

    const payroll = (data.payroll_periods || []).length
      ? card('Payroll by period', 'Totals as calculated by the rules in force for each period',
        table([
          { label: 'Period', key: 'period' },
          { label: 'Rows', align: 'right', key: 'rows_count' },
          { label: 'Base', align: 'right', render: row => fmt.money(row.base_total) },
          { label: 'Overtime', align: 'right', render: row => fmt.money(row.overtime_total) },
          { label: 'Bonus', align: 'right', render: row => fmt.money(row.bonus_total) },
          { label: 'Deductions', align: 'right', render: row => fmt.money(row.deduction_total) },
          { label: 'Benefits', align: 'right', render: row => fmt.money(row.benefits_total) },
          { label: 'Net', align: 'right', render: row => el('strong', { text: fmt.money(row.net_total) }) },
          { label: 'Released', align: 'right', key: 'released_rows' }
        ], data.payroll_periods))
      : null;

    const leave = card('Leave utilisation', 'Approved and pending days against the remaining balance',
      table([
        { label: 'Employee', render: row => `${row.full_name} (${row.employee_no})` },
        { label: 'Department', key: 'department' },
        { label: 'Balance', align: 'right', render: row => `${Number(row.leave_balance || 0)} d` },
        { label: 'Approved', align: 'right', render: row => `${Number(row.days_approved || 0)} d` },
        { label: 'Pending', align: 'right', render: row => `${Number(row.days_pending || 0)} d` }
      ], data.leave_utilisation));

    const funnel = (data.recruitment_funnel || []).length
      ? card('Recruitment funnel', 'Applicants by stage',
        barChart(data.recruitment_funnel, { labelKey: 'stage', valueKey: 'applicants' }))
      : null;

    const expiring = (data.documents_expiring || []).length
      ? card('Documents expiring within 60 days', 'Contracts, IDs and certificates that need renewal',
        table([
          { label: 'Document', key: 'title' },
          { label: 'Category', key: 'category' },
          { label: 'Employee', render: row => fmt.text(row.employee_name) },
          { label: 'Expires', render: row => fmt.date(row.expiry_date) },
          {
            label: 'Days left', align: 'right',
            render: row => badge(Number(row.days_remaining) < 0 ? 'Expired' : String(row.days_remaining))
          }
        ], data.documents_expiring))
      : null;

    clear(container).append(
      card('Reports', `Generated ${fmt.dateTime(data.generated_at)}. Every figure comes from a database view that applies the same row level security as the rest of the system.`,
        el('div', { class: 'stat-grid' }, [
          stat('Leave awaiting decision', fmt.number(data.pending_leave)),
          stat('Open tasks', fmt.number(data.open_tasks))
        ])),
      headcount, attendance, payroll, leave, funnel, expiring
    );
  } catch (error) {
    // A refresh nobody asked for leaves what is on screen alone: stale
    // figures beat an error page replacing a screen being read.
    if (quiet) return;
    clear(container).append(el('p', { class: 'form-error', text: error.message }));
  }
}
