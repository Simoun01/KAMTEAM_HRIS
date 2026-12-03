import { api } from './api.js';

/** Session, reference data and the lists other screens need to build forms. */
export const state = {
  user: null,
  permissions: {},
  settings: {},
  employees: [],
  payCategories: [],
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
  tasks.push(api.get('/api/payroll-rules/categories').catch(() => ({ data: [] })));
  const [settings, employees, categories] = await Promise.all(tasks);
  state.settings = settings.data || {};
  state.employees = employees.data || [];
  state.payCategories = categories.data || [];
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

// ------------------------- pay categories -------------------------------
// The categories HR has defined in the compensation rules. The four the
// system ships with stand in until the list has loaded.

const BUILT_IN_CATEGORIES = [
  { name: 'Regular', type: 'hourly' },
  { name: 'B-Trainee', type: 'daily' },
  { name: 'P-Trainee', type: 'daily' },
  { name: 'Team Leader', type: 'manual' }
];

export const PAY_BASIS_LABEL = { hourly: 'paid by the hour', daily: 'paid by the day', manual: 'fixed amount' };

export const payCategories = () => (state.payCategories.length ? state.payCategories : BUILT_IN_CATEGORIES);

/** Options for a select: the category name, with how it is paid. */
export const payCategoryOptions = () => payCategories()
  .map(c => [c.name, `${c.name} — ${PAY_BASIS_LABEL[c.type] || c.type}`]);

/** How a category is paid: 'hourly', 'daily' or 'manual'. */
export const payBasisOf = name => payCategories().find(c => c.name === name)?.type
  || (String(name || '').endsWith('Trainee') ? 'daily' : name === 'Team Leader' ? 'manual' : 'hourly');

// ---------------------------- departments -------------------------------
// From settings, plus any name already on an employee, so the list is never
// empty while people are filed under a department.
export const departmentNames = () => {
  const listed = Array.isArray(state.settings?.departments) ? state.settings.departments : [];
  const names = [...listed];
  for (const employee of state.employees) {
    if (employee.department && !names.includes(employee.department)) names.push(employee.department);
  }
  return names;
};
