import { api } from './api.js';
import { el, clear, modal, toast, toastError, fmt } from './ui.js';
import { state, loadSession, loadReferenceData, can } from './state.js';
import { overviewScreen, reportsScreen } from './screens/overview.js';
import {
  employeesScreen, attendanceScreen, leaveScreen, recruitmentScreen, onboardingScreen,
  performanceScreen, announcementsScreen, tasksScreen, documentsScreen, portalRequestsScreen
} from './screens/hr.js';
import { payrollScreen, payrollRulesScreen } from './screens/payroll.js';
import { accountsScreen, settingsScreen, auditScreen, securityScreen } from './screens/admin.js';
import { openHelp } from './help.js';
import { startLive, releaseWatchers, redrawOn, isWatched } from './live.js';

/**
 * Every screen names the permission it needs. The sidebar is built from the
 * permissions the server reported for this session, so a role never sees a
 * screen it cannot use — and if it reaches one anyway, the API and the
 * database both refuse it.
 */
const SCREENS = [
  // `watches` is for a screen whose figures come from modules other than its
  // own: the dashboard counts nine of them, and the reports are drawn from
  // the records behind them. Everything else watches the module it shows.
  { id: 'overview', label: 'Overview', icon: '◉', render: overviewScreen,
    watches: ['employees', 'attendance', 'leave', 'applicants', 'payroll',
              'tasks', 'portal_requests', 'documents', 'announcements'] },
  { id: 'employees', label: 'Employees', icon: '◍', module: 'employees', render: employeesScreen },
  { id: 'attendance', label: 'Attendance', icon: '◷', module: 'attendance', render: attendanceScreen },
  { id: 'leave', label: 'Leave', icon: '◎', module: 'leave', render: leaveScreen },
  { id: 'recruitment', label: 'Recruitment', icon: '◈', module: 'applicants', render: recruitmentScreen },
  { id: 'onboarding', label: 'Onboarding', icon: '◆', module: 'onboarding', render: onboardingScreen },
  { id: 'payroll', label: 'Payroll', icon: '▣', module: 'payroll', render: payrollScreen },
  { id: 'payroll-rules', label: 'Compensation rules', icon: '▤', module: 'payroll_rules', render: payrollRulesScreen },
  { id: 'documents', label: 'Documents', icon: '▧', module: 'documents', render: documentsScreen },
  { id: 'performance', label: 'Performance', icon: '◭', module: 'performance', render: performanceScreen },
  { id: 'announcements', label: 'Announcements', icon: '◫', module: 'announcements', render: announcementsScreen },
  { id: 'tasks', label: 'Tasks', icon: '☑', module: 'tasks', render: tasksScreen },
  { id: 'requests', label: 'Employee requests', icon: '◰', module: 'portal_requests', render: portalRequestsScreen },
  { id: 'reports', label: 'Reports', icon: '◱', module: 'reports', render: reportsScreen,
    watches: ['employees', 'attendance', 'leave', 'payroll'] },
  { id: 'accounts', label: 'Accounts', icon: '◪', module: 'accounts', render: accountsScreen },
  { id: 'security', label: 'Security', icon: '⛨', module: 'security', render: securityScreen },
  { id: 'audit', label: 'Audit trail', icon: '◲', module: 'audit', render: auditScreen },
  { id: 'settings', label: 'Settings', icon: '⚙', module: 'settings', render: settingsScreen }
];

const available = () => SCREENS.filter(screen => !screen.module || can(screen.module, 'read'));

const content = () => document.getElementById('content');
const nav = () => document.getElementById('nav');

function setActive(id) {
  for (const button of nav().querySelectorAll('button')) {
    button.classList.toggle('active', button.dataset.screen === id);
  }
  const screen = SCREENS.find(s => s.id === id);
  document.title = `${screen ? screen.label : 'HRIS'} · KAM TEAM HRIS`;
}

async function show(id) {
  const screen = available().find(s => s.id === id) || available()[0];
  if (!screen) {
    clear(content()).append(el('p', { class: 'empty', text: 'Your role has no modules assigned. Contact your HR administrator.' }));
    return;
  }
  setActive(screen.id);
  // The screen being replaced takes its live subscriptions with it; the new
  // one registers its own as it renders.
  releaseWatchers();
  try {
    await screen.render(content());
    keepLive(screen);
  } catch (error) {
    clear(content()).append(el('p', { class: 'form-error', text: error.message }));
  }
}

/**
 * Makes the screen that has just been drawn keep itself current.
 *
 * A list screen built on resourceScreen has already subscribed and refreshes
 * its rows in place, which is better than redrawing it, so it is left alone.
 * Anything else is redrawn whole, quietly — `quiet` tells a screen not to
 * clear itself to a spinner for a refresh nobody asked for.
 */
function keepLive(screen) {
  const modules = screen.watches || (screen.module ? [screen.module] : []);
  const unwatched = modules.filter(module => !isWatched(module));
  if (!unwatched.length) return;
  redrawOn(unwatched, content(), () => screen.render(content(), { quiet: true }));
}

function buildNav() {
  const host = clear(nav());
  for (const screen of available()) {
    host.append(el('button', {
      type: 'button',
      class: 'nav-item',
      dataset: { screen: screen.id },
      onclick: () => { location.hash = `#${screen.id}`; }
    }, [el('span', { class: 'nav-icon', text: screen.icon }), el('span', { text: screen.label })]));
  }
}

// ----------------------------- account menu ----------------------------

async function changeOwnPassword({ forced = false } = {}) {
  const values = await modal({
    title: forced ? 'Choose a new password' : 'Change your password',
    description: forced
      ? 'This account was given a temporary password. Choose your own before continuing.'
      : 'Changing your password signs out your other sessions.',
    submitLabel: 'Change password',
    fields: [
      { name: 'current_password', label: 'Current password', type: 'password', required: true, autocomplete: 'current-password' },
      {
        name: 'new_password', label: 'New password', type: 'password', required: true, autocomplete: 'new-password',
        hint: 'At least 10 characters with upper and lower case, a number and a symbol'
      }
    ]
  });
  if (!values) {
    if (forced) return changeOwnPassword({ forced: true });
    return;
  }
  try {
    const { data } = await api.post('/api/auth/password', values);
    toast(data.message || 'Password changed', 'good');
    state.user.must_change_password = false;
  } catch (error) {
    toastError(error);
    if (forced) return changeOwnPassword({ forced: true });
  }
}

async function showSessions() {
  try {
    const { data } = await api.get('/api/auth/sessions');
    await modal({
      title: 'Your sessions',
      description: 'Devices currently signed in to this account.',
      submitLabel: 'Close',
      wide: true,
      fields: data.slice(0, 12).map(session => ({
        name: session.id,
        label: `${session.current ? 'This device' : 'Other device'} · ${fmt.dateTime(session.issued_at)}`,
        value: `${session.ip_address || 'unknown address'} — ${session.revoked_at ? 'signed out' : 'active until ' + fmt.dateTime(session.expires_at)}`,
        disabled: true,
        full: true
      }))
    });
  } catch (error) { toastError(error); }
}

function buildHeader() {
  const host = clear(document.getElementById('account'));
  host.append(
    el('div', { class: 'account-id' }, [
      el('strong', { text: state.user.name || state.user.email }),
      el('small', { text: state.user.role })
    ]),
    // The guide opens on whichever screen the person is looking at, so the
    // answer to "what does this button do" is one press away from the button.
    el('button', {
      class: 'btn btn-ghost btn-sm btn-help', type: 'button', text: '?',
      title: 'How to use this program',
      'aria-label': 'How to use this program',
      onclick: () => openHelp(location.hash.slice(1) || 'overview')
    }),
    el('button', { class: 'btn btn-ghost btn-sm', type: 'button', text: 'Password', onclick: () => changeOwnPassword() }),
    el('button', { class: 'btn btn-ghost btn-sm', type: 'button', text: 'Sessions', onclick: showSessions }),
    el('button', {
      class: 'btn btn-ghost btn-sm', type: 'button', text: 'Sign out',
      onclick: async () => {
        try { await api.logout(); } catch { /* the cookies are cleared either way */ }
        location.replace('/login');
      }
    })
  );
}

// -------------------------------- start --------------------------------

async function start() {
  try {
    await loadSession();
  } catch {
    location.replace(`/login?next=${encodeURIComponent(location.pathname + location.hash)}`);
    return;
  }

  if (state.user.role === 'Employee') {
    location.replace('/portal');
    return;
  }

  await loadReferenceData();
  buildHeader();
  buildNav();

  window.addEventListener('hashchange', () => show(location.hash.slice(1) || 'overview'));
  await show(location.hash.slice(1) || 'overview');

  if (state.user.must_change_password) await changeOwnPassword({ forced: true });

  // From here the screens keep themselves current: the poller tells each one
  // when its module has changed and it reloads itself. Nobody has to press
  // refresh to see what a colleague has just done.
  startLive();

  // Reference lists change rarely; refresh them quietly so long-open tabs do
  // not drift from the database.
  setInterval(() => loadReferenceData({ force: true }).catch(() => {}), 5 * 60 * 1000);
}

start();
