// CSV files for the dashboard's "Download CSV" buttons. Quoted as RFC 4180
// expects, and safe to open in a spreadsheet: a cell that starts like a
// formula ("=", "+", "-", "@") is prefixed with an apostrophe so it is shown
// as text and never run. Plain numbers such as "-12" stay numbers.

const FORMULA_START = /^[=+\-@\t\r]/;
const NUMBER = /^-?\d[\d,]*(\.\d+)?%?$/;

function cell(value: string) {
  const text = FORMULA_START.test(value) && !NUMBER.test(value) ? `'${value}` : value;
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** One line per row, CRLF line ends, as spreadsheets expect. */
export const toCsv = (rows: string[][]) => rows.map((r) => r.map(cell).join(",")).join("\r\n") + "\r\n";

/** The text of an HTML table, header row first, one entry per cell. */
export function tableRows(table: HTMLTableElement) {
  return [...table.rows].map((row) => [...row.cells].map((c) => (c.textContent ?? "").replace(/\s+/g, " ").trim()));
}

/** "traffic-sources-2026-12-24.csv" */
export const csvFileName = (name: string, at: Date = new Date()) =>
  `${name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "table"}-${at.toISOString().slice(0, 10)}.csv`;
