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
    super(message);
    this.status = status;
    this.fields = fields;
  }
}

async function request(method, url, { body, raw = false, formData } = {}) {
  const headers = { Accept: 'application/json' };
  if (!['GET', 'HEAD'].includes(method)) headers['X-CSRF-Token'] = readCookie('hris_csrf');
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
    const message = payload?.error || `Request failed (${response.status})`;
    // A lost session should land on the sign-in page rather than show an error
    // the user cannot act on.
    if (response.status === 401 && !url.includes('/api/auth/session')) {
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
  login: (email, password) => request('POST', '/api/auth/login', { body: { email, password } }),
  logout: () => request('POST', '/api/auth/logout'),

  list: (module, params) => request('GET', `/api/${module}${query(params)}`),
  create: (module, body) => request('POST', `/api/${module}`, { body }),
  update: (module, id, body) => request('PUT', `/api/${module}/${id}`, { body }),
  archive: (module, id, archived = true) => request('POST', `/api/${module}/${id}/archive`, { body: { archived } }),
  remove: (module, id) => request('DELETE', `/api/${module}/${id}`)
};
