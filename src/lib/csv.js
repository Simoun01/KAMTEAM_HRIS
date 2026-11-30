'use strict';
/** CSV export helpers. */

/**
 * Quotes a value for CSV. A leading =, +, - or @ is prefixed with an
 * apostrophe so a spreadsheet treats it as text rather than running it as a
 * formula — the usual way an exported HR report turns into code execution on
 * someone else's machine.
 */
function csvCell(value) {
  const text = value === null || value === undefined ? '' : String(value);
  const guarded = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return `"${guarded.replace(/"/g, '""')}"`;
}

/** Builds a CSV document from a column list and rows, with CRLF line endings. */
function toCsv(columns, rows) {
  return [columns.join(','), ...rows.map(row => columns.map(column => csvCell(row[column])).join(','))].join('\r\n');
}

module.exports = { csvCell, toCsv };
