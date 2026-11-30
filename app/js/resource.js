import { api } from './api.js';
import { el, clear, table, actions, modal, confirmAction, toast, toastError, card, spinner, fmt } from './ui.js';
import { can } from './state.js';

/**
 * Builds a standard module screen: filter bar, paged table, and create, edit,
 * archive and delete actions. Each screen only describes its columns, its
 * form and its extra buttons.
 *
 * @param {object} spec
 * @param {string} spec.module      API path and permission name
 * @param {string} spec.title
 * @param {string} spec.subtitle
 * @param {() => object[]} spec.columns
 * @param {(row:object|null) => object[]} spec.fields   form description
 * @param {(values:object, row:object|null) => object} [spec.toPayload]
 * @param {object[]} [spec.filters]  [{name, label, options}] — options may be a
 *   function, which is called at render time so a list that comes from
 *   settings is read after those settings have loaded
 * @param {boolean} [spec.searchable]
 * @param {(row:object, reload:Function) => Array} [spec.rowActions]
 * @param {(container:HTMLElement, rows:object[], reload:Function) => void} [spec.beforeTable]
 */
export function resourceScreen(spec) {
  const {
    module, title, subtitle, columns, fields, toPayload = v => v,
    filters = [], searchable = true, rowActions = () => [], beforeTable,
    createLabel = 'Add record', defaultParams = {}, allowCreate = true
  } = spec;

  return async function render(container) {
    const query = { limit: 100, offset: 0, include_archived: 'false', ...defaultParams };
    const body = el('div');
    const countLabel = el('span', { class: 'muted' });

    const reload = async () => {
      clear(body).append(spinner());
      try {
        const result = await api.list(module, query);
        const rows = result.data || [];
        countLabel.textContent = `${fmt.number(result.count ?? rows.length)} record${(result.count ?? rows.length) === 1 ? '' : 's'}`;
        clear(body);
        if (beforeTable) beforeTable(body, rows, reload);
        body.append(table(
          [...columns(), ...(hasRowActions() ? [{
            label: '', align: 'right',
            render: row => actions(buildRowActions(row, reload))
          }] : [])],
          rows,
          { empty: `No ${title.toLowerCase()} match the current filters.` }
        ));
      } catch (error) {
        clear(body).append(el('p', { class: 'form-error', text: error.message }));
      }
    };

    const hasRowActions = () => can(module, 'write') || can(module, 'delete') || rowActions({}, reload).length;

    function buildRowActions(row, reloadFn) {
      const list = [...rowActions(row, reloadFn)];
      if (can(module, 'write')) {
        list.push(['Edit', () => openForm(row, reloadFn)]);
        list.push([row.archived_at ? 'Restore' : 'Archive', async () => {
          const archiving = !row.archived_at;
          if (archiving) {
            const ok = await confirmAction({
              title: 'Archive this record?',
              message: 'It is hidden from the normal lists and kept for reporting. You can restore it later.',
              confirmLabel: 'Archive', tone: 'warn'
            });
            if (!ok) return;
          }
          try {
            await api.archive(module, row.id, archiving);
            toast(archiving ? 'Record archived' : 'Record restored', 'good');
            reloadFn();
          } catch (error) { toastError(error); }
        }, 'warn']);
      }
      if (can(module, 'delete')) {
        list.push(['Delete', async () => {
          const ok = await confirmAction({
            title: 'Delete permanently?',
            message: 'This cannot be undone. Archiving keeps the record and hides it instead.',
            confirmLabel: 'Delete permanently'
          });
          if (!ok) return;
          try {
            await api.remove(module, row.id);
            toast('Record deleted', 'good');
            reloadFn();
          } catch (error) { toastError(error); }
        }, 'danger']);
      }
      return list;
    }

    async function openForm(row, reloadFn) {
      const values = await modal({
        title: row ? `Edit ${title.replace(/s$/, '')}` : createLabel,
        fields: fields(row),
        values: row || {},
        submitLabel: row ? 'Save changes' : 'Create',
        wide: (fields(row).length > 8)
      });
      if (!values) return;
      try {
        const payload = toPayload(values, row);
        if (row) await api.update(module, row.id, payload);
        else await api.create(module, payload);
        toast(row ? 'Changes saved' : 'Record created', 'good');
        reloadFn();
      } catch (error) {
        toastError(error);
      }
    }

    // ------------------------------ chrome ------------------------------
    const tools = el('div', { class: 'tools' });

    if (searchable) {
      let debounce = null;
      tools.append(el('input', {
        type: 'search', placeholder: 'Search…', 'aria-label': `Search ${title}`,
        oninput: event => {
          clearTimeout(debounce);
          const value = event.target.value;
          debounce = setTimeout(() => { query.search = value; query.offset = 0; reload(); }, 300);
        }
      }));
    }

    for (const filter of filters) {
      const select = el('select', { 'aria-label': filter.label, onchange: event => {
        query[filter.name] = event.target.value;
        query.offset = 0;
        reload();
      } }, [
        el('option', { value: '', text: filter.label }),
        ...(typeof filter.options === 'function' ? filter.options() : filter.options || []).map(option => {
          const [value, label] = Array.isArray(option) ? option : [option, option];
          return el('option', { value, text: label });
        })
      ]);
      tools.append(select);
    }

    tools.append(el('label', { class: 'check' }, [
      el('input', { type: 'checkbox', onchange: event => {
        query.include_archived = event.target.checked ? 'true' : 'false';
        reload();
      } }),
      el('span', { text: 'Show archived' })
    ]));

    if (allowCreate && can(module, 'write')) {
      tools.append(el('button', {
        class: 'btn btn-primary', type: 'button', text: `+ ${createLabel}`,
        onclick: () => openForm(null, reload)
      }));
    }

    const pager = el('div', { class: 'pager' }, [
      countLabel,
      el('button', { class: 'btn btn-ghost btn-sm', type: 'button', text: 'Previous', onclick: () => {
        query.offset = Math.max(0, (query.offset || 0) - query.limit);
        reload();
      } }),
      el('button', { class: 'btn btn-ghost btn-sm', type: 'button', text: 'Next', onclick: () => {
        query.offset = (query.offset || 0) + query.limit;
        reload();
      } })
    ]);

    clear(container).append(card(title, subtitle, el('div', {}, [body, pager]), tools));
    await reload();
  };
}
