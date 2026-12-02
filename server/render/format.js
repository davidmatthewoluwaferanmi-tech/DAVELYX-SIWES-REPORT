// Page formatting for the technical report.
// DAVELYX default (mandatory unless the student uploads a school format): A4 210 x 297 mm,
// Times New Roman 12 pt, 1.5 line spacing, 1-inch margins on all sides.
// A student's DOCX format overrides page size, margins, font and size where its values are sane.

export const CM_PER_INCH = 2.54;
export const DEFAULT_FORMAT = Object.freeze({
  source: 'davelyx_default',
  pageWidthCm: 21.0,
  pageHeightCm: 29.7,
  marginsCm: Object.freeze({ top: 2.54, right: 2.54, bottom: 2.54, left: 2.54 }),
  font: 'Times New Roman',
  fontSizePt: 12,
  lineSpacing: 1.5,
});

const within = (v, lo, hi) => typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi;

/** Resolve the formatting to use, and plain-language notes about what was (not) applied. */
export function resolveReportFormat(formatting) {
  const notes = [...(formatting?.notes || [])];
  if (formatting?.source !== 'student_template') return { ...DEFAULT_FORMAT, marginsCm: { ...DEFAULT_FORMAT.marginsCm }, useTemplateStyles: false, notes };
  const a = formatting.applied || {};
  const fmt = { ...DEFAULT_FORMAT, marginsCm: { ...DEFAULT_FORMAT.marginsCm }, source: 'student_template', useTemplateStyles: true, notes };
  const applied = [];
  if (within(a.pageWidthCm, 10, 60) && within(a.pageHeightCm, 10, 60)) {
    fmt.pageWidthCm = a.pageWidthCm; fmt.pageHeightCm = a.pageHeightCm;
    applied.push(`page size ${a.pageWidthCm} × ${a.pageHeightCm} cm`);
  }
  const m = a.marginsCm || {};
  if (['top', 'right', 'bottom', 'left'].every((k) => within(m[k], 0.5, 6))) {
    fmt.marginsCm = { top: m.top, right: m.right, bottom: m.bottom, left: m.left };
    applied.push(`margins ${m.top}/${m.right}/${m.bottom}/${m.left} cm (top/right/bottom/left)`);
  }
  if (a.font && /^[\w .,'-]{2,60}$/.test(a.font)) { fmt.font = a.font; applied.push(`font ${a.font}`); }
  if (within(a.fontSizePt, 8, 16)) { fmt.fontSizePt = a.fontSizePt; applied.push(`${a.fontSizePt} pt text`); }
  if (applied.length) notes.push(`Applied from your school format: ${applied.join(', ')}, and its heading styles where they exist.`);
  if ((a.headings || []).length) notes.push('Your school format\'s chapters and headings were followed.');
  for (const u of formatting.unsupported || []) notes.push(`Not reproduced from your school format: ${u}`);
  return fmt;
}

/** PDF can only use its built-in fonts; map the requested font to the closest one. */
export function pdfFontFamily(font) {
  const f = String(font || '').toLowerCase();
  if (/courier|consolas|mono/.test(f)) return 'Courier';
  if (/arial|calibri|helvetica|verdana|tahoma|segoe|aptos|century gothic|trebuchet|open sans|roboto|sans/.test(f)) return 'Helvetica';
  return 'Times';
}

export const cmToTwips = (cm) => Math.round((cm / CM_PER_INCH) * 1440);
export const cmToPt = (cm) => (cm / CM_PER_INCH) * 72;
