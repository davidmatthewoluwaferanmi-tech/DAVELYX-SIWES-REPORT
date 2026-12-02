// PDF version of the report, laid out from the same model as the DOCX: same pages, headings,
// tables and numbering (roman for preliminary pages, arabic from Chapter One). The table of
// contents is filled in by laying the document out twice: the first pass finds where every
// heading lands, the second writes those page numbers. Headings are also PDF bookmarks.
import PDFDocument from 'pdfkit';
import { cmToPt, pdfFontFamily, resolveReportFormat } from './format.js';

const ROMAN = [['m', 1000], ['cm', 900], ['d', 500], ['cd', 400], ['c', 100], ['xc', 90], ['l', 50], ['xl', 40], ['x', 10], ['ix', 9], ['v', 5], ['iv', 4], ['i', 1]];
export function roman(n) { let out = ''; for (const [s, v] of ROMAN) while (n >= v) { out += s; n -= v; } return out; }

// The standard PDF fonts only cover Windows-1252. Map common characters and drop the rest safely.
const CP1252_EXTRA = '€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ';
const REPLACE = { '₦': 'N', '‐': '-', '‑': '-', '−': '-', ' ': ' ', '≤': '<=', '≥': '>=', '→': '->', '×': 'x', '✓': 'v' };
export function winAnsi(text) {
  return [...String(text ?? '').normalize('NFC')].map((ch) => {
    const c = ch.codePointAt(0);
    if (ch === '\n' || ch === '\t' || (c >= 0x20 && c <= 0x7e) || (c >= 0xa0 && c <= 0xff) || CP1252_EXTRA.includes(ch)) return ch;
    if (REPLACE[ch]) return REPLACE[ch];
    const base = ch.normalize('NFD').replace(/[̀-ͯ]/g, '');
    return base && base !== ch && [...base].every((b) => b.codePointAt(0) < 0x100) ? base : '?';
  }).join('');
}

function fontsFor(family) {
  if (family === 'Helvetica') return { regular: 'Helvetica', bold: 'Helvetica-Bold', italic: 'Helvetica-Oblique' };
  if (family === 'Courier') return { regular: 'Courier', bold: 'Courier-Bold', italic: 'Courier-Oblique' };
  return { regular: 'Times-Roman', bold: 'Times-Bold', italic: 'Times-Italic' };
}

function layout(model, fmt, tocPages) {
  const F = fontsFor(pdfFontFamily(fmt.font));
  const size = fmt.fontSizePt;
  const lineGap = fmt.lineSpacing > 1 ? size * 1.15 * (fmt.lineSpacing - 1) : 2;
  const margins = { top: cmToPt(fmt.marginsCm.top), right: cmToPt(fmt.marginsCm.right), bottom: cmToPt(fmt.marginsCm.bottom), left: cmToPt(fmt.marginsCm.left) };
  const doc = new PDFDocument({
    size: [cmToPt(fmt.pageWidthCm), cmToPt(fmt.pageHeightCm)], margins, bufferPages: true, autoFirstPage: false,
    info: { Title: winAnsi(model.meta.title), Author: winAnsi(model.meta.author), Creator: 'DAVELYX SIWES Report Generator' },
    pdfVersion: '1.7', displayTitle: true, lang: 'en-GB',
  });
  const chunks = [];
  doc.on('data', (c) => chunks.push(c));
  const done = new Promise((resolve) => doc.on('end', () => resolve(Buffer.concat(chunks))));

  const width = () => doc.page.width - margins.left - margins.right;
  const bottom = () => doc.page.height - margins.bottom;
  const headings = []; // { level, text, page (index), dest }
  let destCount = 0;
  let bodyStart = null;

  const ensure = (h) => { if (doc.y + h > bottom()) doc.addPage(); };
  const para = (text, { kind = 'general', align = 'justify', font = F.regular, fontSize = size, indent = 0 } = {}) => {
    const t = winAnsi(text);
    const placeholder = kind === 'placeholder';
    if (kind === 'guide') {
      doc.font(F.italic).fontSize(fontSize).fillColor('#595959').text(t, margins.left + indent, doc.y, { width: width() - indent, align: 'left', lineGap });
      doc.fillColor('black').moveDown(0.5);
      return;
    }
    doc.font(placeholder ? F.bold : font).fontSize(fontSize);
    const opts = { width: width() - indent, align: placeholder ? 'left' : align, lineGap, paragraphGap: 0 };
    if (placeholder) {
      const h = doc.heightOfString(t, opts);
      if (doc.y + Math.min(h, size * 3) > bottom()) doc.addPage();
      if (doc.y + h <= bottom()) doc.save().rect(margins.left + indent - 2, doc.y - 1, width() - indent + 4, h + 2).fill('#FFF59D').restore().fillColor('black');
    }
    doc.fillColor('black').text(t, margins.left + indent, doc.y, opts);
    doc.moveDown(0.5);
  };
  const heading = (text, level, { center = false, newPage = false, toc = true } = {}) => {
    if (newPage && doc.page && (doc.y > margins.top + 1 || headings.length)) doc.addPage();
    else if (!doc.page) doc.addPage();
    const fs = level === 1 ? size + 2 : size;
    ensure(fs * 4.5);
    const dest = `h${destCount += 1}`;
    if (toc) headings.push({ level, text, page: doc.bufferedPageRange().start + doc.bufferedPageRange().count - 1, dest });
    doc.font(F.bold).fontSize(fs).fillColor('black').text(winAnsi(text), margins.left, doc.y, { width: width(), align: center ? 'center' : 'left', destination: dest, lineGap: 2 });
    if (tocPages && toc) doc.outline.addItem(winAnsi(text));
    doc.moveDown(level === 1 ? 1 : 0.4);
  };

  const table = (tb) => {
    const w = width();
    const cols = tb.widths.map((p) => (p / 100) * w);
    const pad = 4;
    const fs = Math.max(9, size - 1);
    const rowHeight = (cells, font) => Math.max(...cells.map((c, i) => { doc.font(font).fontSize(fs); return doc.heightOfString(winAnsi(c), { width: cols[i] - pad * 2, lineGap: 1 }); })) + pad * 2;
    const drawRow = (cells, header) => {
      const font = header ? F.bold : F.regular;
      const h = rowHeight(cells, font);
      if (doc.y + h > bottom()) { doc.addPage(); if (!header) drawRow(tb.columns, true); }
      let x = margins.left;
      const y = doc.y;
      cells.forEach((c, i) => {
        if (header) doc.save().rect(x, y, cols[i], h).fill('#E7ECE8').restore();
        doc.save().lineWidth(0.5).strokeColor('#808080').rect(x, y, cols[i], h).stroke().restore();
        doc.font(font).fontSize(fs).fillColor('black').text(winAnsi(c), x + pad, y + pad, { width: cols[i] - pad * 2, lineGap: 1 });
        x += cols[i];
      });
      doc.x = margins.left;
      doc.y = y + h;
    };
    ensure(size * 6);
    doc.font(F.bold).fontSize(size).text(winAnsi(`Table ${tb.number}: ${tb.caption}`), margins.left, doc.y, { width: w, align: 'center' });
    doc.moveDown(0.3);
    drawRow(tb.columns, true);
    for (const r of tb.rows) drawRow(r, false);
    doc.moveDown(1);
  };

  // ---- Cover page ----
  doc.addPage();
  const coverHeight = model.cover.reduce((h, l) => h + (l.gap || 0) * size * 1.6 + l.size * 1.9, 0);
  doc.y = margins.top + Math.max(0, (bottom() - margins.top - coverHeight) / 2);
  for (const l of model.cover) {
    doc.y += (l.gap || 0) * size * 1.6;
    doc.font(l.bold ? F.bold : F.regular).fontSize(l.size).text(winAnsi(l.text), margins.left, doc.y, { width: width(), align: 'center', lineGap: 2 });
    doc.moveDown(0.35);
  }

  // ---- Preliminary pages ----
  heading('CERTIFICATION', 1, { center: true, newPage: true });
  model.certification.paragraphs.forEach((t) => para(t));
  for (const sig of model.certification.signatures) {
    ensure(size * 5);
    doc.moveDown(1);
    doc.font(F.bold).fontSize(size).text(winAnsi(`${sig.role}: `), margins.left, doc.y, { continued: true }).font(F.regular).text(winAnsi(sig.name || ''));
    doc.font(F.regular).text('Signature/Date: ______________________________');
  }
  heading('ACKNOWLEDGEMENTS', 1, { center: true, newPage: true });
  model.acknowledgements.forEach((p) => para(p.text, { kind: p.kind }));
  heading('EXECUTIVE SUMMARY', 1, { center: true, newPage: true });
  (model.executiveSummary.length ? model.executiveSummary : [{ kind: 'placeholder', text: 'Needs your input: write a short executive summary.' }]).forEach((p) => para(p.text, { kind: p.kind }));

  // Table of contents (page numbers from the first pass).
  doc.addPage();
  doc.font(F.bold).fontSize(size + 2).text('TABLE OF CONTENTS', margins.left, doc.y, { width: width(), align: 'center' });
  doc.moveDown(1);
  for (const [i, h] of (tocPages?.entries || tocPlaceholder(model)).entries()) {
    const indent = (h.level - 1) * 18;
    doc.font(h.level === 1 ? F.bold : F.regular).fontSize(size);
    const label = winAnsi(h.text);
    const num = tocPages ? tocPages.numbers[i] : '000';
    const numW = 36;
    const textW = width() - indent - numW - 6;
    const lh = doc.heightOfString(label, { width: textW });
    ensure(lh + 4);
    const y = doc.y;
    doc.text(label, margins.left + indent, y, { width: textW, goTo: tocPages ? h.dest : undefined, lineGap: 2 });
    const endY = doc.y;
    const lastLineW = Math.min(doc.widthOfString(label), textW) % textW || textW;
    const dotsFrom = margins.left + indent + (lh > size * 1.6 ? lastLineW : doc.widthOfString(label)) + 4;
    const dotsTo = margins.left + width() - numW - 2;
    if (dotsTo > dotsFrom) {
      const dot = doc.widthOfString('.');
      doc.font(F.regular).text('.'.repeat(Math.max(0, Math.floor((dotsTo - dotsFrom) / dot))), dotsFrom, endY - size * 1.15 - 2, { lineBreak: false, width: dotsTo - dotsFrom });
    }
    doc.font(h.level === 1 ? F.bold : F.regular).text(String(num), margins.left + width() - numW, endY - size * 1.15 - 2, { width: numW, align: 'right', lineBreak: false });
    doc.x = margins.left; doc.y = endY + 2;
  }

  heading('LIST OF TABLES / FIGURES / ABBREVIATIONS', 1, { center: true, newPage: true });
  doc.font(F.bold).fontSize(size).text('List of Tables', margins.left, doc.y); doc.moveDown(0.3);
  model.tables.forEach((t) => para(`Table ${t.number}: ${t.caption}`, { align: 'left' }));
  if (model.abbreviations.length) {
    doc.moveDown(0.5);
    doc.font(F.bold).fontSize(size).text('List of Abbreviations', margins.left, doc.y); doc.moveDown(0.3);
    for (const [k, v] of model.abbreviations) {
      ensure(size * 2);
      const y = doc.y;
      doc.font(F.bold).text(winAnsi(k), margins.left, y, { width: 80 });
      doc.font(F.regular).text(winAnsi(v), margins.left + 85, y, { width: width() - 85 });
      doc.moveDown(0.2);
    }
  }

  // ---- Body ----
  model.chapters.forEach((ch, i) => {
    doc.addPage();
    if (i === 0) bodyStart = doc.bufferedPageRange().count - 1;
    heading(ch.heading, 1, { center: true });
    for (const sec of ch.sections) {
      heading(`${sec.number} ${sec.title}`, 2);
      for (const b of sec.blocks) {
        if (b.type === 'h3') heading(`${b.number} ${b.title}`, 3);
        else if (b.type === 'table') table(b);
        else para(b.text, { kind: b.kind });
      }
    }
  });
  if (bodyStart === null) { doc.addPage(); bodyStart = doc.bufferedPageRange().count - 1; }
  heading('REFERENCES', 1, { center: true, newPage: true });
  if (model.references.length) model.references.forEach((r) => para(r, { align: 'left' }));
  else para('Needs your input: list the books, manuals or websites you actually used. None were added for you.', { kind: 'placeholder' });
  heading('APPENDICES', 1, { center: true, newPage: true });
  heading(model.appendix.title, 2);
  table(model.appendix.table);

  // ---- Page numbers (footer): none on the cover, roman before Chapter One, arabic after ----
  const range = doc.bufferedPageRange();
  const label = (i) => (i < bodyStart ? roman(i + 1) : String(i - bodyStart + 1));
  for (let i = 1; i < range.count; i++) {
    doc.switchToPage(i);
    const saved = doc.page.margins.bottom;
    doc.page.margins.bottom = 0;
    doc.font(F.regular).fontSize(size - 1).fillColor('black').text(label(i), margins.left, doc.page.height - margins.bottom / 2 - size / 2, { width: width(), align: 'center', lineBreak: false });
    doc.page.margins.bottom = saved;
  }
  doc.end();
  return done.then((buffer) => ({ buffer, headings, pageLabels: Array.from({ length: range.count }, (_, i) => (i === 0 ? '' : label(i))) }));
}

function tocPlaceholder(model) {
  const entries = [
    { level: 1, text: 'CERTIFICATION' }, { level: 1, text: 'ACKNOWLEDGEMENTS' }, { level: 1, text: 'EXECUTIVE SUMMARY' },
    { level: 1, text: 'LIST OF TABLES / FIGURES / ABBREVIATIONS' },
  ];
  for (const ch of model.chapters) {
    entries.push({ level: 1, text: ch.heading });
    for (const s of ch.sections) {
      entries.push({ level: 2, text: `${s.number} ${s.title}` });
      for (const b of s.blocks) if (b.type === 'h3') entries.push({ level: 3, text: `${b.number} ${b.title}` });
    }
  }
  entries.push({ level: 1, text: 'REFERENCES' }, { level: 1, text: 'APPENDICES' }, { level: 2, text: model.appendix.title });
  return entries;
}

export async function renderPdf(model, { formatting } = {}) {
  const fmt = resolveReportFormat(formatting);
  const notes = [...fmt.notes];
  const family = pdfFontFamily(fmt.font);
  if (fmt.source === 'student_template' && !new RegExp(family.split('-')[0], 'i').test(fmt.font)) {
    notes.push(`The PDF uses ${family === 'Times' ? 'Times New Roman' : family} in place of ${fmt.font} (the Word file keeps ${fmt.font}).`);
  }
  // Pass 1: where does each heading land? Pass 2: write those numbers into the contents.
  const first = await layout(model, fmt, null);
  const entries = first.headings;
  const numbers = entries.map((h) => first.pageLabels[h.page]);
  const second = await layout(model, fmt, { entries, numbers });
  return { buffer: second.buffer, notes, toc: entries.map((h, i) => ({ level: h.level, text: h.text, page: numbers[i] })), pageLabels: second.pageLabels };
}
