/**
 * The only way the browser talks to anything. There is no Supabase client in
 * the page and no token in JavaScript: the session lives in httpOnly cookies
 * that this fetch sends automatically, and the CSRF token is read from the
 * one cookie that is deliberately readable.
 */
const readCookie = name =>
  document.cookie.split(';').map(part => part.trim()).filter(Boolean)
    .map(part => [part.slice(0, part.indexOf('=')), decodeURIComponent(part.slice(part.indexOf('=') + 1))])
    .reduce((found, [key, value]) => (key === name ? value : found), '');

export class ApiError extends Error {
  constructor(status, message, fields) {
    super(String(message));
    this.status = status;
    this.fields = fields;
  }
}

/**
 * The message to show the person. `error` is a string in every response this
 * server sends, but a gateway, a proxy or an upstream service can answer with
 * an object instead; without this the page showed "[object Object]".
 */
function errorMessage(payload, status) {
  const raw = payload?.error ?? payload?.message;
  if (typeof raw === 'string' && raw.trim()) return raw.trim();
  if (raw && typeof raw === 'object') {
    const nested = raw.message || raw.error_description || raw.msg || raw.detail;
    if (typeof nested === 'string' && nested.trim()) return nested.trim();
  }
  const fields = Array.isArray(payload?.fields) ? payload.fields : [];
  const fromFields = fields.map(field => field?.message).filter(Boolean).join('; ');
  if (fromFields) return fromFields;
  return `Request failed (${status})`;
}

/**
 * The token the double-submit guard compares against its cookie.
 *
 * On a first visit there is no cookie to read: the pages come from the CDN,
 * so the server never sees the request for /login and cannot set one on the
 * way past. Asking for it is a safe GET, which the guard lets through.
 */
async function csrfToken() {
  const held = readCookie('hris_csrf');
  if (held) return held;

  let issued = '';
  try {
    const response = await fetch('/api/auth/csrf', {
      headers: { Accept: 'application/json' },
      credentials: 'same-origin'
    });
    if (response.ok) issued = (await response.json())?.data?.csrf_token || '';
  } catch { /* offline, or the API is unreachable: the write will say so */ }

  // The cookie is what the server compares against, so prefer it; the body is
  // the fallback for the moment before the browser has stored it.
  return readCookie('hris_csrf') || issued;
}

/** Endpoints whose 401 means 'those credentials are wrong', not 'session lost'. */
const NO_BOUNCE = ['/api/auth/session', '/api/auth/login', '/api/auth/logout', '/api/auth/csrf'];

async function request(method, url, { body, raw = false, formData } = {}) {
  const headers = { Accept: 'application/json' };
  if (!['GET', 'HEAD'].includes(method)) headers['X-CSRF-Token'] = await csrfToken();
  if (body !== undefined) headers['Content-Type'] = 'application/json';

  const response = await fetch(url, {
    method,
    headers,
    credentials: 'same-origin',
    body: formData || (body !== undefined ? JSON.stringify(body) : undefined)
  });

  if (raw) return response;
  if (response.status === 204) return null;

  let payload = null;
  try { payload = await response.json(); } catch { /* empty or non-JSON body */ }

  if (!response.ok) {
    const message = errorMessage(payload, response.status);
    // A lost session should land on the sign-in page rather than show an error
    // the user cannot act on.
    //
    // The sign-in calls themselves are excluded, because 401 is their normal
    // answer: a wrong password is a 401, and bouncing on it reloaded the
    // sign-in page with 'Your session ended' in place of 'Incorrect username
    // or password', so a correct password typed afterwards was never seen.
    // The page the person is already on is excluded for the same reason.
    const path = url.split('?')[0];
    const bounce = response.status === 401
      && !NO_BOUNCE.includes(path)
      && location.pathname !== '/login';
    if (bounce) {
      const next = encodeURIComponent(location.pathname + location.search);
      location.replace(`/login?next=${next}&reason=expired`);
    }
    throw new ApiError(response.status, message, payload?.fields);
  }
  return payload;
}

const query = params => {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params || {})) {
    if (value !== undefined && value !== null && value !== '') search.set(key, value);
  }
  const text = search.toString();
  return text ? `?${text}` : '';
};

export const api = {
  get: (url, params) => request('GET', url + query(params)),
  post: (url, body) => request('POST', url, { body }),
  put: (url, body) => request('PUT', url, { body }),
  del: url => request('DELETE', url),
  upload: (url, formData) => request('POST', url, { formData }),

  session: () => request('GET', '/api/auth/session'),
  login: (username, password) => request('POST', '/api/auth/login', { body: { username, password } }),
  logout: () => request('POST', '/api/auth/logout'),

  list: (module, params) => request('GET', `/api/${module}${query(params)}`),
  create: (module, body) => request('POST', `/api/${module}`, { body }),
  update: (module, id, body) => request('PUT', `/api/${module}/${id}`, { body }),
  archive: (module, id, archived = true) => request('POST', `/api/${module}/${id}/archive`, { body: { archived } }),
  remove: (module, id) => request('DELETE', `/api/${module}/${id}`)
};
