// CSV export of a freshly issued batch. Built in the administrator's browser and never stored on the server.
const PRODUCT = { report: 'Technical Report', slides: 'Presentation Slides', bundle: 'Complete Bundle' };

// Quote every field; neutralise spreadsheet formula injection (=, +, -, @, tab, CR at the start).
export function csvField(value) {
  let s = String(value ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}

export function codesToCsv(codes, label = '') {
  const header = ['Access code', 'Product', 'Report credits', 'Slide credits', 'Batch'];
  const rows = codes.map((c) => [c.code, PRODUCT[c.product] || c.product, c.reportCredits || 0, c.slidesCredits || 0, label]);
  return '﻿' + [header, ...rows].map((r) => r.map(csvField).join(',')).join('\r\n') + '\r\n';
}
