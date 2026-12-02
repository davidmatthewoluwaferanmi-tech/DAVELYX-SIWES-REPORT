// Editable PowerPoint presentation. Every element is a real text box, shape or table, so the
// student can change anything. Presentation design is separate from the report's Times New Roman
// rules: large sans-serif text, short bullets, one idea per slide, plenty of space.
// The only diagram is the training timeline, drawn from the student's own weeks.
import PptxGenJS from 'pptxgenjs';
import { longDate, ROLE_TEXT } from './model.js';

const DAVELYX = { dark: '0D221B', accent: 'C9A227', light: 'FBF6E4', text: '1F2937', muted: '5B6470', headingFont: 'Georgia', bodyFont: 'Calibri' };
const hex = (v) => (/^[0-9A-F]{6}$/i.test(String(v || '')) ? String(v).toUpperCase() : null);

/** Brightness 0..255, to keep text readable on any theme colour. */
const lum = (h) => { const n = parseInt(h, 16); return 0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255); };

export function resolveTheme(formatting) {
  const notes = [...(formatting?.notes || [])];
  const a = formatting?.applied || {};
  const theme = { ...DAVELYX };
  if (formatting?.source === 'student_template' || formatting?.source === 'example_document') {
    const c = a.colors || {};
    const dark = hex(c.dk2) || hex(c.accent1) || hex(c.dk1);
    if (dark && lum(dark) < 120) theme.dark = dark;
    const accent = hex(c.accent2) || hex(c.accent1);
    if (accent && accent !== theme.dark) theme.accent = accent;
    if (a.headingFont && /^[\w .'-]{2,60}$/.test(a.headingFont)) theme.headingFont = a.headingFont;
    if (a.bodyFont && /^[\w .'-]{2,60}$/.test(a.bodyFont)) theme.bodyFont = a.bodyFont;
    if (formatting.source === 'student_template') {
      notes.push(`Applied from your presentation template: theme colours and fonts (${theme.headingFont} / ${theme.bodyFont}).`);
      for (const u of formatting.unsupported || []) notes.push(`Not reproduced from your presentation template: ${u}`);
    }
  }
  return { theme, notes };
}

const weeksLabel = (weeks) => {
  const w = [...new Set(weeks)].sort((x, y) => x - y);
  if (!w.length) return '';
  if (w.length === 1) return `Week ${w[0]}`;
  const contiguous = w.every((v, i) => i === 0 || v === w[i - 1] + 1);
  return contiguous ? `Weeks ${w[0]}–${w[w.length - 1]}` : `Weeks ${w.slice(0, 4).join(', ')}${w.length > 4 ? '…' : ''}`;
};

/**
 * slides: validated slide content [{ title, bullets: [{ text, sources, role }], notes }]
 * order: student details; logbook: [{ week, dates, rows }] for the timeline.
 */
export async function renderPptx({ slides, order, logbook, formatting }) {
  const { theme, notes } = resolveTheme(formatting);
  const s = order.student || {};
  const t = order.training || {};
  const byId = {};
  for (const w of order.weeks || []) for (const a of w.activities || []) byId[a.id] = { ...a, week: w.week };

  const pptx = new PptxGenJS();
  pptx.layout = 'LAYOUT_WIDE'; // 13.33 x 7.5 in
  pptx.author = s.full_name || 'Student';
  pptx.company = s.institution || '';
  pptx.title = `SIWES Presentation - ${s.full_name || ''}`;
  pptx.theme = { headFontFace: theme.headingFont, bodyFontFace: theme.bodyFont };
  const W = 13.333;
  const H = 7.5;

  pptx.defineSlideMaster({
    title: 'DAVELYX_CONTENT',
    background: { color: 'FFFFFF' },
    objects: [
      { rect: { x: 0, y: 0, w: W, h: 0.12, fill: { color: theme.dark } } },
      { rect: { x: 0, y: H - 0.08, w: W, h: 0.08, fill: { color: theme.accent } } },
    ],
    slideNumber: { x: W - 1.0, y: H - 0.5, w: 0.6, h: 0.3, fontFace: theme.bodyFont, fontSize: 11, color: theme.muted, align: 'right' },
  });

  const titleBox = (slide, text) => slide.addText(text, { x: 0.6, y: 0.4, w: W - 1.2, h: 0.9, fontFace: theme.headingFont, fontSize: 30, bold: true, color: theme.dark, valign: 'middle', fit: 'shrink' });
  const footer = (slide) => slide.addText(`${s.full_name || ''} · ${t.organisation || ''}`, { x: 0.6, y: H - 0.5, w: 8, h: 0.3, fontFace: theme.bodyFont, fontSize: 11, color: theme.muted });

  // 1. Title slide
  const cover = pptx.addSlide();
  cover.background = { color: theme.dark };
  cover.addShape(pptx.ShapeType.rect, { x: 0.6, y: 1.55, w: 0.12, h: 2.3, fill: { color: theme.accent }, line: { color: theme.accent } });
  cover.addText('SIWES PRESENTATION', { x: 0.95, y: 1.45, w: 11, h: 0.5, fontFace: theme.bodyFont, fontSize: 16, bold: true, color: theme.accent, charSpacing: 3 });
  cover.addText(`My Industrial Training at ${t.organisation || 'my placement'}`, { x: 0.95, y: 1.95, w: 11.4, h: 1.5, fontFace: theme.headingFont, fontSize: 36, bold: true, color: 'FFFFFF', valign: 'top', fit: 'shrink' });
  cover.addText([
    { text: s.full_name || '', options: { bold: true, breakLine: true } },
    { text: `${s.matric_no || ''}${s.department ? ` · Department of ${s.department}` : ''}`, options: { breakLine: true } },
    { text: s.institution || '', options: { breakLine: true } },
    { text: `${longDate(t.start_date)} to ${longDate(t.end_date)}` },
  ], { x: 0.95, y: 4.3, w: 11.4, h: 1.8, fontFace: theme.bodyFont, fontSize: 18, color: 'FFFFFF', valign: 'top', lineSpacingMultiple: 1.15 });
  cover.addNotes(`Good day. My name is ${s.full_name}. I will talk about my SIWES training at ${t.organisation}.`);

  // 2. Outline
  const contentSlides = (slides || []).filter((x) => x.bullets?.length);
  const agenda = ['About my placement', 'My training timeline', ...contentSlides.map((x) => x.title), 'Thank you'];
  const outline = pptx.addSlide({ masterName: 'DAVELYX_CONTENT' });
  titleBox(outline, 'Outline');
  outline.addText(agenda.slice(0, 12).map((a, i) => ({ text: a, options: { bullet: { type: 'number' }, breakLine: i < Math.min(agenda.length, 12) - 1 } })),
    { x: 0.8, y: 1.5, w: W - 1.6, h: H - 2.3, fontFace: theme.bodyFont, fontSize: agenda.length > 8 ? 18 : 22, color: theme.text, valign: 'top', paraSpaceAfter: 6 });
  outline.addNotes(`In this presentation I will cover ${agenda.length - 1} parts: ${agenda.slice(0, -1).join(', ')}.`);
  footer(outline);

  // 3. Placement overview: facts only
  const facts = [
    ['Organisation', t.organisation], ['Location', t.location], ['Department / unit', t.unit],
    ['Training period', `${longDate(t.start_date)} to ${longDate(t.end_date)} (${(logbook || []).length} week${(logbook || []).length === 1 ? '' : 's'} recorded)`],
    ['Industry supervisor', t.supervisor_name ? `${t.supervisor_name}${t.supervisor_position ? `, ${t.supervisor_position}` : ''}` : ''],
  ].filter(([, v]) => v);
  const about = pptx.addSlide({ masterName: 'DAVELYX_CONTENT' });
  titleBox(about, 'About my placement');
  about.addTable(facts.map(([k, v]) => [
    { text: k, options: { bold: true, color: 'FFFFFF', fill: { color: theme.dark } } },
    { text: v, options: { color: theme.text, fill: { color: theme.light } } },
  ]), { x: 0.8, y: 1.6, w: W - 1.6, colW: [3.2, W - 1.6 - 3.2], fontFace: theme.bodyFont, fontSize: 18, border: { type: 'solid', pt: 1, color: 'FFFFFF' }, rowH: 0.7, valign: 'middle' });
  about.addNotes(`I did my training at ${t.organisation}, ${t.location}.`);
  footer(about);

  // 4. Timeline diagram (factual: one marker per recorded week)
  const timeline = pptx.addSlide({ masterName: 'DAVELYX_CONTENT' });
  titleBox(timeline, 'My training timeline');
  const weeks = (logbook || []).slice(0, 16);
  const perRow = weeks.length > 8 ? Math.ceil(weeks.length / 2) : weeks.length;
  const rows = weeks.length > 8 ? 2 : 1;
  const slotW = (W - 1.6) / Math.max(perRow, 1);
  for (let r = 0; r < rows; r++) {
    const y = 2.4 + r * 2.4;
    const rowWeeks = weeks.slice(r * perRow, (r + 1) * perRow);
    if (!rowWeeks.length) continue;
    timeline.addShape(pptx.ShapeType.line, { x: 0.8 + slotW / 2, y, w: slotW * (rowWeeks.length - 1) || 0.01, h: 0, line: { color: theme.accent, width: 3 } });
    rowWeeks.forEach((w, i) => {
      const cx = 0.8 + slotW * i + slotW / 2;
      timeline.addShape(pptx.ShapeType.ellipse, { x: cx - 0.32, y: y - 0.32, w: 0.64, h: 0.64, fill: { color: theme.dark }, line: { color: 'FFFFFF', width: 2 } });
      timeline.addText(String(w.week), { x: cx - 0.32, y: y - 0.32, w: 0.64, h: 0.64, fontFace: theme.bodyFont, fontSize: 16, bold: true, color: 'FFFFFF', align: 'center', valign: 'middle' });
      const first = w.rows[0]?.text || '';
      timeline.addText(first.length > 42 ? `${first.slice(0, 40).trim()}…` : first, { x: cx - slotW / 2 + 0.05, y: y + 0.42, w: slotW - 0.1, h: 1.1, fontFace: theme.bodyFont, fontSize: perRow > 6 ? 11 : 13, color: theme.text, align: 'center', valign: 'top', fit: 'shrink' });
    });
  }
  if ((logbook || []).length > 16) timeline.addText(`…and ${(logbook || []).length - 16} more weeks (see my report).`, { x: 0.8, y: H - 1.1, w: 8, h: 0.4, fontFace: theme.bodyFont, fontSize: 13, italic: true, color: theme.muted });
  timeline.addNotes('This timeline shows each week of my training and one main activity from that week.');
  footer(timeline);

  // 5. Content slides (validated bullets)
  for (const cs of contentSlides) {
    const slide = pptx.addSlide({ masterName: 'DAVELYX_CONTENT' });
    titleBox(slide, cs.title);
    const weeksCovered = cs.bullets.flatMap((b) => (b.sources || []).map((id) => byId[id]?.week).filter(Boolean));
    const label = weeksLabel(weeksCovered);
    if (label && !cs.title.startsWith(label)) slide.addText(label, { x: W - 3.1, y: 1.3, w: 2.5, h: 0.4, shape: pptx.ShapeType.roundRect, rectRadius: 0.1, fill: { color: theme.light }, fontFace: theme.bodyFont, fontSize: 12, bold: true, color: theme.dark, align: 'center', valign: 'middle' });
    const totalChars = cs.bullets.reduce((n, b) => n + b.text.length, 0);
    const fontSize = totalChars > 420 ? 16 : totalChars > 280 ? 18 : 20;
    slide.addText(cs.bullets.map((b, i) => ({
      text: b.text,
      options: { bullet: { code: '25A0' }, breakLine: i < cs.bullets.length - 1, color: theme.text },
    })), { x: 0.8, y: 1.85, w: W - 1.6, h: H - 2.7, fontFace: theme.bodyFont, fontSize, valign: 'top', paraSpaceAfter: 10, lineSpacingMultiple: 1.1 });
    const roles = [...new Set(cs.bullets.map((b) => ROLE_TEXT[b.role]).filter(Boolean))];
    if (roles.length) slide.addText(`My role: ${roles.join(' · ')}`, { x: 0.8, y: H - 0.95, w: 9, h: 0.35, fontFace: theme.bodyFont, fontSize: 12, italic: true, color: theme.muted });
    slide.addNotes(cs.notes || cs.bullets.map((b) => b.text).join(' '));
    footer(slide);
  }

  // 6. Closing slide
  const end = pptx.addSlide();
  end.background = { color: theme.dark };
  end.addText('Thank you', { x: 0.6, y: 2.4, w: W - 1.2, h: 1.2, fontFace: theme.headingFont, fontSize: 48, bold: true, color: 'FFFFFF', align: 'center' });
  end.addText('Questions are welcome.', { x: 0.6, y: 3.7, w: W - 1.2, h: 0.6, fontFace: theme.bodyFont, fontSize: 22, color: theme.accent, align: 'center' });
  end.addNotes('Thank you for listening. I am happy to answer your questions.');

  const buffer = await pptx.write({ outputType: 'nodebuffer' });
  return { buffer, notes, slideCount: 5 + contentSlides.length };
}
