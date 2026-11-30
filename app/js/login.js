import { api } from './api.js';

const form = document.getElementById('login-form');
const errorBox = document.getElementById('error');
const notice = document.getElementById('notice');
const submit = document.getElementById('submit');

const params = new URLSearchParams(location.search);
if (params.get('reason') === 'expired') {
  notice.textContent = 'Your session ended. Sign in again to continue.';
  notice.hidden = false;
}

/** Only same-site paths are followed after sign-in, never an absolute URL. */
function safeNext(fallback) {
  const next = params.get('next') || '';
  return /^\/(?!\/)/.test(next) ? next : fallback;
}

form.addEventListener('submit', async event => {
  event.preventDefault();
  errorBox.hidden = true;
  submit.disabled = true;
  submit.textContent = 'Signing in…';

  try {
    const { data } = await api.login(
      document.getElementById('email').value.trim(),
      document.getElementById('password').value
    );
    const landing = data.landing === '/portal' ? '/portal' : safeNext('/');
    location.replace(landing);
  } catch (error) {
    errorBox.textContent = error.message;
    errorBox.hidden = false;
    document.getElementById('password').value = '';
    document.getElementById('password').focus();
  } finally {
    submit.disabled = false;
    submit.textContent = 'Sign in';
  }
});
