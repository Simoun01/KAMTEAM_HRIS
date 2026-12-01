import { api } from './api.js';

const form = document.getElementById('login-form');
const errorBox = document.getElementById('error');
const notice = document.getElementById('notice');
const submit = document.getElementById('submit');

const params = new URLSearchParams(location.search);
const expired = params.get('reason') === 'expired';
if (expired) {
  notice.textContent = 'Your session ended. Sign in again to continue.';
  notice.hidden = false;
}

/**
 * Only same-site paths are followed after sign-in, never an absolute URL —
 * and never the sign-in page itself, which would land the person back here
 * after signing in successfully.
 */
function safeNext(fallback) {
  const next = params.get('next') || '';
  if (!/^\/(?!\/)/.test(next)) return fallback;
  const path = next.split('?')[0].split('#')[0];
  return path === '/login' ? fallback : next;
}

/**
 * An expired session is closed before the form is offered: the cookies are
 * cleared and the session row is revoked, so the new sign-in starts clean
 * instead of competing with the one that ran out. Signing in waits for this,
 * because a sign-out landing after a sign-in would throw the new session away.
 */
let sessionClosed = Promise.resolve();

if (expired) {
  sessionClosed = api.logout().catch(() => { /* already gone: nothing to close */ });
} else {
  // The sign-in page is the site's front door, so someone who is already
  // signed in and opens it is sent straight on rather than asked again.
  api.session()
    .then(({ data }) => location.replace(data.user.role === 'Employee' ? '/portal' : safeNext('/app')))
    .catch(() => { /* not signed in: the form below is the right thing to show */ });
}

const username = () => document.getElementById('username');
const password = () => document.getElementById('password');

function showError(message, focus = password()) {
  errorBox.textContent = message;
  errorBox.hidden = false;
  password().value = '';
  focus.focus();
}

form.addEventListener('submit', async event => {
  event.preventDefault();
  errorBox.hidden = true;

  // Checked here as well as on the server, so an empty or obviously wrong box
  // says what to do instead of spending a sign-in attempt to be told.
  const name = username().value.trim().toLowerCase();
  username().value = name;
  if (!name) {
    showError('Enter your HRIS username.', username());
    return;
  }
  if (name.includes('@')) {
    showError('Enter your username, not your email address.', username());
    return;
  }
  if (!password().value) {
    showError('Enter your HRIS password.');
    return;
  }

  submit.disabled = true;
  submit.textContent = 'Signing in…';

  try {
    await sessionClosed;
    const { data } = await api.login(name, password().value);
    const landing = data.landing === '/portal' ? '/portal' : safeNext('/app');
    location.replace(landing);
  } catch (error) {
    showError(error.message || 'Sign-in failed. Try again.');
  } finally {
    submit.disabled = false;
    submit.textContent = 'Sign in';
  }
});
