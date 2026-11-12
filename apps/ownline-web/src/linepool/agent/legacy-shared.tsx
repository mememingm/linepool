export function money(value: number | null | undefined, currency = 'USD') { return value == null ? '待核算' : `${currency} ${(value / 100).toFixed(2)}`; }
export function exportCsv(name: string, rows: Array<Array<string | number>>) {
  const csv = rows.map(row => row.map(value => {
    // Prevent formula execution when downloaded business data is opened in a spreadsheet.
    const text = String(value); const safe = /^[=+@\-\t\r]/.test(text) ? `'${text}` : text;
    return `"${safe.replaceAll('"', '""')}"`;
  }).join(',')).join('\r\n');
  const url = URL.createObjectURL(new Blob(['\uFEFF', csv], { type: 'text/csv;charset=utf-8;' }));
  const link = document.createElement('a'); link.href = url; link.download = name; link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
