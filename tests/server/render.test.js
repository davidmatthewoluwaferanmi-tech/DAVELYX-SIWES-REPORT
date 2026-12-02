import { AlignmentType, Document, HeadingLevel, Packer, Paragraph } from 'docx';
import PptxGenJS from 'pptxgenjs';
import { beforeAll, describe, expect, it } from 'vitest';
import { offlineLlm } from '../../server/ai/llm.js';
import { chooseOutline } from '../../server/generation/outline.js';
import { draftNext } from '../../server/generation/pipeline.js';
import { validateUpload } from '../../server/inspect.js';
import { renderDocx } from '../../server/render/docx.js';
import { renderOutputs } from '../../server/render/index.js';
import { reportModel } from '../../server/render/model.js';
import { renderPdf, roman, winAnsi } from '../../server/render/pdf.js';
import { VALID_ORDER } from './fixtures.js';
import { offlineReport, readDocx, readPdf, readPptx } from './render-helpers.js';

// A longer, realistic submission: 6 weeks, mixed roles, notes, references.
const LONG_ORDER = {
  ...VALID_ORDER,
  training: { ...VALID_ORDER.training, organisation_profile: 'Bluefield Networks Ltd installs and maintains computer networks for offices in Lagos.', challenges: 'At first I did not know the names of the network tools.', solutions: 'I asked my supervisor and wrote the names in my notebook.' },
  weeks: [
    ...VALID_ORDER.weeks,
    { week: 3, activities: [{ text: 'Learned the OSI model and the job of each layer', role: 'learned' }, { text: 'Labelled patch panel ports in the server room', role: 'performed' }] },
    { week: 4, activities: [{ text: 'Watched the installation of a wireless access point', role: 'observed' }] },
    { week: 5, activities: [{ text: 'Helped to troubleshoot a slow office LAN', role: 'assisted' }, { text: 'Backed up router settings to a USB drive', role: 'performed' }] },
    { week: 6, activities: [{ text: 'Prepared a short report on cable faults for my supervisor', role: 'performed' }] },
  ],
};

let base; let model; let docx; let pdf;
beforeAll(async () => {
  base = await offlineReport(LONG_ORDER);
  model = reportModel(base.report, base.order);
  docx = await renderDocx(model, {});
  pdf = await renderPdf(model, {});
}, 60000);

describe('technical report DOCX (DAVELYX default format)', () => {
  it('is A4 with 1-inch margins on all sides', async () => {
    const d = await readDocx(docx.buffer);
    expect(d.sections).toHaveLength(2);
    for (const s of d.sections) {
      expect(s).toMatch(/<w:pgSz w:w="11906" w:h="16838"/); // 210 x 297 mm
      expect(s).toMatch(/<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/); // 1440 twips = 1 inch
    }
  });

  it('uses Times New Roman 12 pt with 1.5 line spacing for body text', async () => {
    const { styles } = await readDocx(docx.buffer);
    const defaults = /<w:docDefaults>[\s\S]*?<\/w:docDefaults>/.exec(styles)[0];
    expect(defaults).toMatch(/w:ascii="Times New Roman"/);
    expect(defaults).toMatch(/<w:sz w:val="24"\/>/); // half-points
    expect(defaults).toMatch(/w:line="360" w:lineRule="auto"/); // 360/240 = 1.5
  });

  it('has the cover page, preliminary pages, all five chapters, references and appendix', async () => {
    const d = await readDocx(docx.buffer);
    const h1 = d.paragraphs.filter((p) => p.style === 'Heading1').map((p) => p.text);
    expect(h1).toEqual(['CERTIFICATION', 'ACKNOWLEDGEMENTS', 'EXECUTIVE SUMMARY', 'LIST OF TABLES / FIGURES / ABBREVIATIONS',
      'CHAPTER ONE: INTRODUCTION', 'CHAPTER TWO: PROFILE OF THE TRAINING ORGANISATION', 'CHAPTER THREE: ACTIVITIES AND WORK EXPERIENCE',
      'CHAPTER FOUR: CHALLENGES, SOLUTIONS, AND LEARNING', 'CHAPTER FIVE: SUMMARY, CONCLUSION, AND RECOMMENDATIONS', 'REFERENCES', 'APPENDICES']);
    const cover = d.paragraphs.filter((p) => p.style === 'CoverLine').map((p) => p.text);
    expect(cover).toEqual(expect.arrayContaining(['UNIVERSITY OF IBADAN', 'INDUSTRIAL TRAINING REPORT', 'BLUEFIELD NETWORKS LTD', 'ADAEZE OKAFOR', 'MATRICULATION NUMBER: CSC/2021/045', 'AUGUST, 2026']));
    const h2 = d.paragraphs.filter((p) => p.style === 'Heading2').map((p) => p.text);
    expect(h2.slice(0, 5)).toEqual(['1.1 Background to SIWES', '1.2 Objectives of SIWES', '1.3 Scope and Duration of Training', '1.4 Relevance of SIWES to the Programme of Study', '1.5 Organisation of the Report']);
    expect(d.paragraphs.filter((p) => p.style === 'Heading3').map((p) => p.text)).toEqual(['3.1.1 Week 1', '3.1.2 Week 2', '3.1.3 Week 3', '3.1.4 Week 4', '3.1.5 Week 5', '3.1.6 Week 6']);
  });

  it('has a real table of contents with page numbers (roman, then arabic from Chapter One)', async () => {
    const d = await readDocx(docx.buffer);
    expect(d.xml).toMatch(/TOC \\h \\o &quot;1-3&quot;/);
    expect(d.xml).toMatch(/PAGEREF _Toc\d+ \\h/);
    const toc = d.paragraphs.filter((p) => /^TOC\d$/.test(p.style)).map((p) => p.text.split('\t'));
    expect(toc.length).toBeGreaterThan(30);
    expect(toc[0]).toEqual(['CERTIFICATION', 'ii']);
    const ch1 = toc.find(([t]) => t === 'CHAPTER ONE: INTRODUCTION');
    expect(ch1[1]).toBe('1');
    const pages = toc.filter(([t]) => /^CHAPTER/.test(t)).map(([, n]) => Number(n));
    expect(pages).toEqual([...pages].sort((a, b) => a - b));
    // Footers: lower roman before Chapter One, decimal from 1 after.
    expect(d.sections[0]).toMatch(/<w:pgNumType w:start="1" w:fmt="lowerRoman"\/>/);
    expect(d.sections[1]).toMatch(/<w:pgNumType w:start="1" w:fmt="decimal"\/>/);
  });

  it('contains readable tables with header rows that repeat across pages', async () => {
    const d = await readDocx(docx.buffer);
    expect((d.xml.match(/<w:tbl>/g) || []).length).toBe(2);
    expect((d.xml.match(/<w:tblHeader\/>/g) || []).length).toBeGreaterThanOrEqual(2);
    expect(d.paragraphs.map((p) => p.text)).toEqual(expect.arrayContaining(['Table 3.1: Summary of my weekly activities', 'Table A.1: Weekly activity schedule']));
    expect(d.xml).toContain('Did it myself');
    expect(d.xml).toContain('Watched');
  });

  it('stays fully editable: real text, no images, no macros, no protection', async () => {
    const d = await readDocx(docx.buffer);
    expect(d.files.some((f) => /media\/|vbaProject|\.bin$/.test(f))).toBe(false);
    expect(d.xml).not.toMatch(/<w:drawing>|<w:pict>/);
    expect((await readDocx(docx.buffer)).zip.file('word/settings.xml')).toBeTruthy();
    expect(await d.zip.file('word/settings.xml').async('string')).not.toMatch(/documentProtection/);
    // Our own upload inspector accepts it as a normal, safe Word document.
    const check = await validateUpload('report_template', docx.buffer, 'out.docx');
    expect(check.ext).toBe('docx');
  });

  it('highlights every "Needs your input" note so the student cannot miss it', async () => {
    const d = await readDocx(docx.buffer);
    const notes = d.paragraphs.filter((p) => p.text.startsWith('Needs your input'));
    expect(notes.length).toBeGreaterThan(2);
    for (const n of notes) expect(n.xml).toMatch(/<w:highlight w:val="yellow"\/>/);
  });

  it('uses the student\'s real details and only the weeks they gave', async () => {
    const d = await readDocx(docx.buffer);
    const all = d.paragraphs.map((p) => p.text).join('\n');
    expect(all).toContain('This is to certify that Adaeze Okafor (CSC/2021/045)');
    expect(all).toContain('Cisco Networking Academy (2020)');
    expect(all).not.toMatch(/Week 7|Week 16/);
  });
});

describe('technical report PDF', () => {
  it('is A4, uses Times, has bookmarks and the same chapters as the DOCX', () => {
    const p = readPdf(pdf.buffer);
    for (const page of p.pages) { expect(page.width).toBeCloseTo(595.28, 1); expect(page.height).toBeCloseTo(841.89, 1); }
    expect(p.fonts).toEqual(expect.arrayContaining(['Times-Roman', 'Times-Bold']));
    expect(p.outlines).toBe(true);
    const text = p.pages.map((x) => x.text).join(' ');
    for (const h of model.chapters.map((c) => c.heading)) expect(text).toContain(h);
    expect(text).toContain('This is to certify that Adaeze Okafor (CSC/2021/045)');
  });

  it('numbers pages: none on the cover, roman before Chapter One, arabic after', () => {
    const p = readPdf(pdf.buffer);
    const footer = (page) => page.text.trim().split(' ').pop();
    expect(pdf.pageLabels[0]).toBe('');
    const ch1 = p.pages.findIndex((x) => x.text.includes('CHAPTER ONE: INTRODUCTION 1.1'));
    expect(pdf.pageLabels[ch1]).toBe('1');
    for (let i = 1; i < ch1; i++) { expect(pdf.pageLabels[i]).toBe(roman(i + 1)); expect(footer(p.pages[i])).toBe(roman(i + 1)); }
    expect(footer(p.pages[p.pages.length - 1])).toBe(String(p.pages.length - ch1));
  });

  it('has a table of contents whose page numbers point at the right pages', () => {
    const p = readPdf(pdf.buffer);
    expect(pdf.toc.length).toBeGreaterThan(30);
    for (const entry of pdf.toc) {
      const index = pdf.pageLabels.indexOf(String(entry.page));
      expect(index, entry.text).toBeGreaterThan(-1);
      expect(p.pages[index].text, entry.text).toContain(winAnsi(entry.text));
    }
    const tocPage = p.pages.find((x) => x.text.startsWith('TABLE OF CONTENTS'));
    expect(tocPage.text).toMatch(/CHAPTER ONE: INTRODUCTION \.+ ?1\b/);
  });

  it('draws tables with every logbook row', () => {
    const text = readPdf(pdf.buffer).pages.map((x) => x.text).join(' ');
    expect(text).toContain('Table A.1: Weekly activity schedule');
    for (const w of base.report.logbook) for (const r of w.rows) expect(text).toContain(r.text);
  });

  it('converts characters the built-in fonts cannot show instead of corrupting them', () => {
    expect(winAnsi('Costs ₦500 – “quoted” café')).toBe('Costs N500 – “quoted” café');
    expect(winAnsi('数字')).toBe('??');
  });
});

describe('student school formats (DOCX)', () => {
  let template;
  beforeAll(async () => {
    // A US Letter template with 1.25-inch left margin, Arial 11 pt and its own heading styles.
    const doc = new Document({
      styles: { default: { document: { run: { font: 'Arial', size: 22 } }, heading1: { run: { font: 'Arial', size: 32, color: '1F4E79', bold: true } } } },
      sections: [{
        properties: { page: { size: { width: 12240, height: 15840 }, margin: { top: 1440, right: 1440, bottom: 1440, left: 1800 } } },
        children: [
          new Paragraph({ text: 'CHAPTER ONE: GENERAL INTRODUCTION', heading: HeadingLevel.HEADING_1, alignment: AlignmentType.CENTER }),
          new Paragraph({ text: '1.1 History of SIWES', heading: HeadingLevel.HEADING_2 }),
          new Paragraph('Mention the ITF.'),
          new Paragraph({ text: 'CHAPTER TWO: WORK DONE', heading: HeadingLevel.HEADING_1 }),
          new Paragraph({ text: '2.1 Practical Experience', heading: HeadingLevel.HEADING_2 }),
        ],
      }],
    });
    template = await Packer.toBuffer(doc);
  });

  it('overrides the default structure, page setup, font and heading styles, and says so', async () => {
    const inspection = (await validateUpload('report_template', template, 'school.docx')).inspection;
    const outline = chooseOutline({ templateInspection: inspection });
    expect(outline.source).toBe('student_template');
    const custom = await offlineReport(VALID_ORDER, { outline });
    const formatting = { source: 'student_template', applied: inspection.applied, unsupported: ['Text boxes'], notes: [] };
    const out = await renderDocx(reportModel(custom.report, custom.order), { formatting, templateBuffer: template });
    const d = await readDocx(out.buffer);
    expect(d.sections[0]).toMatch(/<w:pgSz w:w="12240" w:h="15840"/);
    expect(Math.abs(Number(/w:left="(\d+)"/.exec(d.sections[0])[1]) - 1800)).toBeLessThan(10); // 1.25 in (inspector keeps 0.01 cm)
    expect(d.styles).toMatch(/w:ascii="Arial"/);
    expect(d.styles).toContain('1F4E79'); // the school's own Heading 1 colour
    expect(d.paragraphs.filter((p) => p.style === 'Heading1').map((p) => p.text)).toEqual(expect.arrayContaining(['CHAPTER ONE: GENERAL INTRODUCTION', 'CHAPTER TWO: WORK DONE']));
    expect(out.notes.join(' ')).toMatch(/Applied from your school format: page size 21\.59 × 27\.94 cm.*font Arial/);
    expect(out.notes.join(' ')).toMatch(/Not reproduced from your school format: Text boxes/);
    const pdfOut = await renderPdf(reportModel(custom.report, custom.order), { formatting });
    expect(readPdf(pdfOut.buffer).pages[0].width).toBeCloseTo(612, 0);
    expect(pdfOut.notes.join(' ')).toMatch(/PDF uses Helvetica in place of Arial/);
  });

  it('ignores impossible page settings from a broken template', async () => {
    const formatting = { source: 'student_template', applied: { pageWidthCm: 2, pageHeightCm: 900, marginsCm: { top: 40 }, font: '<script>', fontSizePt: 72 }, notes: [] };
    const d = await readDocx((await renderDocx(model, { formatting })).buffer);
    expect(d.sections[0]).toMatch(/<w:pgSz w:w="11906" w:h="16838"/);
    expect(d.styles).not.toContain('<script>');
  });
});

describe('presentation PPTX', () => {
  let slidesContent; let deck;
  beforeAll(async () => {
    slidesContent = { kind: 'slides', reportContent: base.report, usage: { input: 0, output: 0 }, removed: [], cursor: 0, styleWarnings: 0 };
    await draftNext({ llm: offlineLlm(), content: slidesContent, order: base.order });
    const out = await renderOutputs({ content: slidesContent, order: base.order, kind: 'slides', formatting: { source: 'davelyx_default' } });
    deck = await readPptx(out.files[0].buffer);
  });

  it('opens as an editable widescreen deck with readable, uncrowded slides and speaker notes', async () => {
    const pres = await deck.zip.file('ppt/presentation.xml').async('string');
    expect(pres).toMatch(/<p:sldSz cx="12192000" cy="6858000"/);
    expect(deck.slides.length).toBeGreaterThanOrEqual(7);
    for (const s of deck.slides) {
      expect(s.pictures).toBe(0);
      expect(s.paras.length).toBeLessThan(16);
      expect(s.notes.length).toBeGreaterThan(10);
    }
    // Content text is never smaller than 16 pt (only footers and the slide number are smaller).
    const bulletSizes = deck.slides.flatMap((s) => [...s.xml.matchAll(/<a:buChar[^>]*\/>[\s\S]*?sz="(\d+)"/g)].map((m) => Number(m[1]) / 100));
    expect(Math.min(...bulletSizes)).toBeGreaterThanOrEqual(16);
    // Not the report's Times New Roman rules: presentation fonts.
    expect(deck.slides[2].fonts).toEqual(expect.arrayContaining(['Georgia', 'Calibri']));
    expect(deck.slides.flatMap((s) => s.fonts)).not.toContain('Times New Roman');
  });

  it('includes the factual timeline diagram as editable shapes', () => {
    const timeline = deck.slides.find((s) => s.text.startsWith('My training timeline'));
    expect((timeline.xml.match(/prstGeom prst="ellipse"/g) || []).length).toBe(6);
    expect(timeline.paras).toEqual(expect.arrayContaining(['1', '2', '3', '4', '5', '6']));
  });

  it('keeps bullets short and simple', () => {
    for (const s of slidesContent.slides) for (const b of s.bullets) expect(b.text.split(/\s+/).length).toBeLessThanOrEqual(20);
  });

  it('summarises the same student\'s report accurately (bundle consistency)', () => {
    const reportIds = new Set(base.report.chapters.flatMap((c) => c.sections.flatMap((s) => [...s.paragraphs, ...(s.subsections || []).flatMap((x) => x.paragraphs)]))
      .filter((p) => p.kind === 'experience').flatMap((p) => p.sources));
    const slideIds = slidesContent.slides.flatMap((s) => s.bullets.flatMap((b) => b.sources));
    expect(slideIds.length).toBeGreaterThan(0);
    for (const id of slideIds) expect(reportIds.has(id)).toBe(true);
    // Every week in the report appears on a slide, and the deck names the same student and organisation.
    const deckText = deck.slides.map((s) => s.text).join(' ');
    for (const w of base.report.logbook) expect(deckText).toMatch(new RegExp(`Week ${w.week}\\b|Weeks [^|]*${w.week}`));
    expect(deck.slides[0].text).toContain('Adaeze Okafor');
    expect(deck.slides[0].text).toContain('Bluefield Networks Ltd');
    // Role wording never upgrades: an observed activity is shown as watched.
    expect(deckText).toContain('Watched: orientation and safety briefing');
  });

  it('applies a student\'s presentation theme colours and fonts, and lists what it cannot copy', async () => {
    const p = new PptxGenJS();
    p.theme = { headFontFace: 'Arial Black', bodyFontFace: 'Verdana' };
    p.addSlide().addText('School deck', { x: 1, y: 1, w: 5, h: 1 });
    const inspection = (await validateUpload('slides_template', await p.write({ outputType: 'nodebuffer' }), 'school.pptx')).inspection;
    const formatting = { source: 'student_template', applied: { ...inspection.applied, colors: { ...inspection.applied.colors, dk2: '102A43', accent2: 'D64545' } }, unsupported: inspection.unsupported, notes: [] };
    const out = await renderOutputs({ content: slidesContent, order: base.order, kind: 'slides', formatting });
    const d = await readPptx(out.files[0].buffer);
    expect(d.slides[2].fonts).toEqual(expect.arrayContaining(['Arial Black', 'Verdana']));
    expect(d.slides[0].xml).toContain('102A43');
    expect(out.notes.join(' ')).toMatch(/Not reproduced from your presentation template: Slide master artwork/);
  });
});
