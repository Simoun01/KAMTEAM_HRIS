import { api } from './api.js';

/** Session, reference data and the lists other screens need to build forms. */
export const state = {
  user: null,
  permissions: {},
  settings: {},
  employees: [],
  loadedAt: 0
};

export const can = (module, action = 'read') => Boolean(state.permissions?.[module]?.[action]);

export async function loadSession() {
  const { data } = await api.session();
  state.user = data.user;
  state.permissions = data.permissions || {};
  return state.user;
}

export async function loadReferenceData({ force = false } = {}) {
  if (!force && Date.now() - state.loadedAt < 60_000) return state;
  const tasks = [api.get('/api/settings').catch(() => ({ data: {} }))];
  tasks.push(can('employees')
    ? api.list('employees', { limit: 1000, order: 'last_name', direction: 'asc' }).catch(() => ({ data: [] }))
    : Promise.resolve({ data: [] }));
  const [settings, employees] = await Promise.all(tasks);
  state.settings = settings.data || {};
  state.employees = employees.data || [];
  state.loadedAt = Date.now();
  return state;
}

export const employeeOptions = ({ includeBlank = false, blankLabel = '— none —' } = {}) => [
  ...(includeBlank ? [['', blankLabel]] : []),
  ...state.employees
    .filter(e => !e.archived_at)
    .map(e => [e.id, `${e.last_name}, ${e.first_name} (${e.employee_no})`])
];

export const employeeById = id => state.employees.find(e => e.id === id) || null;

export const setting = (key, fallback) => {
  const value = state.settings?.[key];
  return value === undefined || value === null ? fallback : value;
};
