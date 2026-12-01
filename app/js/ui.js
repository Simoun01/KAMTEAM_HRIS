/**
 * Small rendering helpers. Nodes are built with the DOM API and text is set
 * through textContent, so record data can never be read as markup — which is
 * also what lets the page run under a Content Security Policy with no
 * 'unsafe-inline'.
 */

export function el(tag, attributes = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attributes)) {
    if (value === null || value === undefined || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = value;
    else if (key === 'html') node.innerHTML = value; // only ever called with markup built here
    else if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2), value);
    else if (key === 'dataset') Object.assign(node.dataset, value);
    else node.setAttribute(key, value === true ? '' : String(value));
  }
  for (const child of [].concat(children)) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

export const clear = node => { while (node.firstChild) node.firstChild.remove(); return node; };

export const fmt = {
  money(value, currency = '₱') {
    const number = Number(value || 0);
    return currency + number.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  },
  number: value => Number(value || 0).toLocaleString(),
  date(value) {
    if (!value) return '—';
    const date = new Date(String(value).length <= 10 ? `${value}T00:00:00` : value);
    return Number.isNaN(date.getTime()) ? String(value)
      : date.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: '2-digit' });
  },
  dateTime(value) {
    if (!value) return '—';
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? String(value)
      : date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  },
  time(value = new Date()) {
    const date = value instanceof Date ? value : new Date(value);
    return Number.isNaN(date.getTime()) ? String(value)
      : date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  },
  name: employee => (employee ? `${employee.first_name} ${employee.last_name}` : '—'),
  text: value => (value === null || value === undefined || value === '' ? '—' : String(value))
};

const BADGE_TONE = {
  Active: 'good', Present: 'good', Approved: 'good', Completed: 'good', Published: 'good', Signed: 'good', Paid: 'good',
  Pending: 'warn', 'In Progress': 'warn', Review: 'warn', Draft: 'warn', Probationary: 'warn', Late: 'warn',
  Screening: 'warn', Interview: 'warn', Assessment: 'warn', 'On Hold': 'warn', 'On Leave': 'warn', Expired: 'bad',
  Rejected: 'bad', Terminated: 'bad', Resigned: 'bad', Absent: 'bad', Blocked: 'bad', Disabled: 'bad', Locked: 'bad',
  critical: 'bad', high: 'bad', medium: 'warn', low: 'info', info: 'info'
};

export const badge = value =>
  el('span', { class: `badge badge-${BADGE_TONE[value] || 'info'}`, text: fmt.text(value) });

// ------------------------------- toast --------------------------------

let toastTimer = null;
export function toast(message, tone = 'info') {
  const host = document.getElementById('toast');
  if (!host) return;
  host.className = `toast toast-${tone} show`;
  host.textContent = String(message);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => host.classList.remove('show'), 4200);
}
export const toastError = error => toast(error?.message || 'Something went wrong', 'bad');

// ------------------------------- table --------------------------------

/**
 * @param {{key?:string, label:string, render?:(row:object)=>Node|string, align?:string}[]} columns
 */
export function table(columns, rows, { empty = 'Nothing to show yet.' } = {}) {
  if (!rows || !rows.length) return el('p', { class: 'empty', text: empty });
  const head = el('thead', {}, el('tr', {}, columns.map(c =>
    el('th', { text: c.label, class: c.align === 'right' ? 'right' : null }))));
  const body = el('tbody', {}, rows.map(row =>
    el('tr', {}, columns.map(column => {
      const cell = el('td', { class: column.align === 'right' ? 'right' : null });
      const content = column.render ? column.render(row) : fmt.text(row[column.key]);
      cell.append(content instanceof Node ? content : document.createTextNode(String(content)));
      return cell;
    }))));
  return el('div', { class: 'table-wrap' }, el('table', {}, [head, body]));
}

export const actions = buttons =>
  el('div', { class: 'row-actions' }, buttons.filter(Boolean).map(([label, onClick, tone = 'ghost']) =>
    el('button', { class: `btn btn-${tone} btn-sm`, type: 'button', onclick: onClick, text: label })));

// ------------------------------- modal --------------------------------

/**
 * Builds a form from a field description and resolves with the values, or
 * null if it was dismissed. Validation errors from the API are shown against
 * the field they belong to.
 */
export function modal({
  title, fields = [], values = {}, submitLabel = 'Save', description = '', wide = false,
  // Fills in the fields that are worked out from the others, as they are
  // typed. Given the form's current values, it returns the ones to set —
  // or nothing, to leave them as they are.
  recompute = null
}) {
  return new Promise(resolve => {
    const backdrop = el('div', { class: 'modal-backdrop' });
    const form = el('form', { class: 'modal-form', novalidate: true });
    const errorBox = el('p', { class: 'form-error', hidden: true });

    const inputs = new Map();
    for (const field of fields) {
      if (field.type === 'section') {
        form.append(el('h4', { class: 'form-section', text: field.label }));
        continue;
      }
      const id = `f_${field.name}`;
      const current = values[field.name] ?? field.value ?? '';
      let input;

      if (field.type === 'select') {
        input = el('select', { id, name: field.name, disabled: field.disabled });
        for (const option of field.options || []) {
          const [value, label] = Array.isArray(option) ? option : [option, option];
          input.append(el('option', { value, text: label, selected: String(current) === String(value) }));
        }
      } else if (field.type === 'textarea') {
        input = el('textarea', { id, name: field.name, rows: field.rows || 3, maxlength: field.maxlength || 2000 });
        input.value = current ?? '';
      } else if (field.type === 'checkbox') {
        input = el('input', { id, name: field.name, type: 'checkbox' });
        input.checked = Boolean(current);
      } else {
        input = el('input', {
          id, name: field.name, type: field.type || 'text',
          step: field.step, min: field.min, max: field.max,
          maxlength: field.maxlength, placeholder: field.placeholder, autocomplete: field.autocomplete || 'off',
          disabled: field.disabled
        });
        // Read-only, not disabled: a disabled box is skipped on submit, and
        // a figure worked out for you still has to be sent.
        if (field.readonly) {
          input.readOnly = true;
          input.tabIndex = -1;
          input.classList.add('is-derived');
        }
        input.value = current ?? '';
      }

      inputs.set(field.name, { input, field });
      form.append(el('label', {
        class: `field${field.type === 'checkbox' ? ' field-inline' : ''}${field.full ? ' field-full' : ''}`
      }, [
        el('span', { class: 'field-label', text: field.label + (field.required ? ' *' : '') }),
        input,
        field.hint
          ? el('small', { class: 'field-hint',
              text: typeof field.hint === 'function' ? field.hint(values) : field.hint })
          : null
      ]));
    }

    // --------------------------- derived fields ---------------------------
    const currentValues = () => {
      const out = {};
      for (const [name, { input, field }] of inputs) {
        out[name] = field.type === 'checkbox' ? input.checked : input.value;
      }
      return out;
    };

    function applyDerived() {
      if (!recompute) return;
      const derived = recompute(currentValues()) || {};
      for (const [name, value] of Object.entries(derived)) {
        const entry = inputs.get(name);
        if (!entry) continue;
        // Never type over someone's cursor: a field they are editing is
        // theirs until they leave it.
        if (document.activeElement === entry.input) continue;
        if (entry.field.type === 'checkbox') entry.input.checked = Boolean(value);
        else entry.input.value = value ?? '';
        const hint = entry.input.parentElement?.querySelector('.field-hint');
        if (hint && typeof entry.field.hint === 'function') {
          hint.textContent = entry.field.hint(currentValues());
        }
      }
    }

    if (recompute) {
      form.addEventListener('input', applyDerived);
      form.addEventListener('change', applyDerived);
      applyDerived();
    }

    const close = result => { backdrop.remove(); document.removeEventListener('keydown', onKey); resolve(result); };
    const onKey = event => { if (event.key === 'Escape') close(null); };

    form.addEventListener('submit', event => {
      event.preventDefault();
      const output = {};
      for (const [name, { input, field }] of inputs) {
        let value = field.type === 'checkbox' ? input.checked : input.value;
        if (field.type === 'number' && value !== '') value = Number(value);
        if (field.trim !== false && typeof value === 'string') value = value.trim();
        if (field.required && (value === '' || value === null)) {
          errorBox.textContent = `${field.label} is required.`;
          errorBox.hidden = false;
          input.focus();
          return;
        }
        output[name] = value;
      }
      close(output);
    });

    const card = el('div', { class: `modal-card${wide ? ' modal-wide' : ''}`, role: 'dialog', 'aria-modal': 'true' }, [
      el('header', { class: 'modal-head' }, [
        el('h3', { text: title }),
        el('button', { class: 'modal-close', type: 'button', 'aria-label': 'Close', text: '✕', onclick: () => close(null) })
      ]),
      description ? el('p', { class: 'modal-description', text: description }) : null,
      errorBox,
      form,
      el('footer', { class: 'modal-foot' }, [
        el('button', { class: 'btn btn-ghost', type: 'button', text: 'Cancel', onclick: () => close(null) }),
        el('button', { class: 'btn btn-primary', type: 'submit', text: submitLabel, onclick: () => form.requestSubmit() })
      ])
    ]);

    backdrop.append(card);
    backdrop.addEventListener('mousedown', event => { if (event.target === backdrop) close(null); });
    document.addEventListener('keydown', onKey);
    document.body.append(backdrop);
    form.querySelector('input, select, textarea')?.focus();
  });
}

/** A confirmation that has to be read: destructive wording, no default yes. */
export function confirmAction({ title, message, confirmLabel = 'Confirm', tone = 'danger', requireText = '' }) {
  return new Promise(resolve => {
    const backdrop = el('div', { class: 'modal-backdrop' });
    const input = requireText
      ? el('input', { type: 'text', placeholder: requireText, autocomplete: 'off', class: 'confirm-input' })
      : null;
    const close = result => { backdrop.remove(); resolve(result); };
    const confirm = () => {
      if (requireText && input.value.trim() !== requireText) {
        input.classList.add('invalid');
        return;
      }
      close(true);
    };
    backdrop.append(el('div', { class: 'modal-card modal-narrow', role: 'alertdialog' }, [
      el('header', { class: 'modal-head' }, el('h3', { text: title })),
      el('p', { class: 'modal-description', text: message }),
      requireText ? el('p', { class: 'modal-description', text: `Type “${requireText}” to continue.` }) : null,
      input,
      el('footer', { class: 'modal-foot' }, [
        el('button', { class: 'btn btn-ghost', type: 'button', text: 'Cancel', onclick: () => close(false) }),
        el('button', { class: `btn btn-${tone}`, type: 'button', text: confirmLabel, onclick: confirm })
      ])
    ]));
    document.body.append(backdrop);
    (input || backdrop.querySelector('.btn-ghost'))?.focus();
  });
}

export const card = (title, subtitle, content, tools = null) =>
  el('section', { class: 'card' }, [
    el('header', { class: 'card-head' }, [
      el('div', {}, [el('h2', { text: title }), subtitle ? el('p', { text: subtitle }) : null]),
      tools
    ]),
    content
  ]);

export const stat = (label, value, hint = '') =>
  el('div', { class: 'stat' }, [
    el('span', { class: 'stat-label', text: label }),
    el('strong', { class: 'stat-value', text: String(value ?? '—') }),
    hint ? el('span', { class: 'stat-hint', text: hint }) : null
  ]);

export const spinner = (message = 'Loading…') =>
  el('div', { class: 'loading' }, [el('span', { class: 'spinner' }), el('span', { text: message })]);
