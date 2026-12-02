// The public "View Default SIWES Format" page, its blank downloads, and the customer/admin pages
// that point to it. Viewing the format needs no access code and uses no credits.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { listFiles, loadPage, read, ROOT } from './helpers.js';
import { readDocx, readPdf } from './server/render-helpers.js';

const DOCX = 'assets/templates/davelyx-siwes-default-format.docx';
const PDF = 'assets/templates/davelyx-siwes-default-format.pdf';

describe('View Default SIWES Format page (siwes-format.html)', () => {
  it('runs without errors, needs no code and calls no API', async () => {
    const { errors, fetchCalls, document } = await loadPage('siwes-format.html', ['assets/js/app.js']);
    expect(errors).toEqual([]);
    expect(fetchCalls).toEqual([]);
    expect(document.querySelectorAll('form, input, textarea, select').length).toBe(0);
    expect(read('siwes-format.html')).not.toMatch(/\/api\//);
  });

  it('offers the blank DOCX and PDF downloads and explains uploading a school format', async () => {
    const { document } = await loadPage('siwes-format.html', []);
    expect(document.querySelector('.hero .eyebrow, .eyebrow').textContent).toMatch(/View Default SIWES Format/);
    expect(document.title).toMatch(/Format/i);
    expect(document.querySelector(`a[href="${DOCX}"][download]`)).not.toBeNull();
    expect(document.querySelector(`a[href="${PDF}"][download]`)).not.toBeNull();
    const text = document.body.textContent;
    for (const s of ['A4', 'Times New Roman', '12', '1.5', '1 inch', "Upload My School's Format"]) expect(text).toContain(s);
    expect(text).toMatch(/CHAPTER ONE[\s\S]*CHAPTER FIVE/i);
  });

  it('is linked from the SIWES page and the generator', () => {
    expect(read('siwes.html')).toContain('href="siwes-format.html"');
    expect(read('generate.html')).toContain('href="siwes-format.html"');
  });
});

describe('blank default format downloads', () => {
  it('the DOCX is A4, 1-inch margins, Times New Roman 12 pt, 1.5 spacing, with all five chapters', async () => {
    const docx = await readDocx(readFileSync(join(ROOT, DOCX)));
    for (const s of docx.sections) {
      expect(s).toMatch(/w:w="11906" w:h="16838"/);
      for (const side of ['top', 'right', 'bottom', 'left']) expect(s).toMatch(new RegExp(`w:${side}="1440"`));
    }
    expect(docx.styles).toMatch(/Times New Roman/);
    expect(docx.styles).toMatch(/<w:sz w:val="24"\/>/);
    expect(docx.styles).toMatch(/w:line="360"/);
    const all = docx.paragraphs.map((p) => p.text).join('\n');
    for (const n of ['ONE', 'TWO', 'THREE', 'FOUR', 'FIVE']) expect(all).toContain(`CHAPTER ${n}`);
    expect(all).toContain('[Your Full Name]');
    expect(docx.files.some((f) => f.startsWith('word/media/') || /vbaProject/.test(f))).toBe(false);
  });

  it('the PDF is A4 with Times fonts, a table of contents and all five chapters', () => {
    const pdf = readPdf(readFileSync(join(ROOT, PDF)));
    expect(pdf.pages.every((p) => Math.round(p.width) === 595 && Math.round(p.height) === 842)).toBe(true);
    expect(pdf.fonts.some((f) => /Times/.test(f))).toBe(true);
    const text = pdf.pages.map((p) => p.text).join(' ');
    expect(text).toMatch(/TABLE OF CONTENTS/);
    for (const n of ['ONE', 'TWO', 'THREE', 'FOUR', 'FIVE']) expect(text).toContain(`CHAPTER ${n}`);
  });
});

describe('no private reference material in anything public', () => {
  // Names from the administrator's private example report must never be published.
  const PRIVATE = /oluwaferanmi|akintech|olayinde|kabato|david matthew/i;
  it('public pages, scripts, styles and downloads contain none of it', async () => {
    const files = listFiles(ROOT, (f) => /\.(html|js|css|mjs)$/.test(f)).filter((f) => !f.startsWith('tests/') && !f.includes('SIWES-REFERENCE'));
    for (const f of files) expect(read(f), f).not.toMatch(PRIVATE);
    const docx = await readDocx(readFileSync(join(ROOT, DOCX)));
    expect(docx.paragraphs.map((p) => p.text).join(' ')).not.toMatch(PRIVATE);
    expect(readPdf(readFileSync(join(ROOT, PDF))).pages.map((p) => p.text).join(' ')).not.toMatch(PRIVATE);
  });
  it('the private reference folder is never committed or published', () => {
    expect(read('.gitignore')).toMatch(/^SIWES-REFERENCE\/$/m);
    expect(read('_config.yml')).toMatch(/- SIWES-REFERENCE/);
  });
});

describe('customer wizard and admin page', () => {
  it('the wizard offers school format, lecturer instructions, supporting materials and training notes', async () => {
    const { errors, document } = await loadPage('generate.html', []);
    expect(errors).toEqual([]);
    const text = document.body.textContent;
    expect(text).toContain("Upload My School's Format");
    expect(text).toContain('Additional Instructions From My Lecturer or Department');
    for (const name of ['training.tools_used', 'training.challenges', 'training.solutions', 'training.contribution', 'instructions', 'references']) {
      expect(document.querySelector(`[name="${name}"]`), name).not.toBeNull();
    }
    expect(document.getElementById('material-slots')).not.toBeNull();
    const js = read('assets/js/generate.js');
    for (const kind of ['report_template', 'slides_template', 'student_instructions', 'supporting_document']) expect(js).toContain(kind);
  });

  it('the admin page manages the four private reference slots', () => {
    const js = read('assets/js/admin.js');
    for (const kind of ['reference_report', 'reference_template', 'reference_slides', 'reference_instructions']) expect(js).toContain(`'${kind}'`);
    expect(js).toMatch(/\/api\/admin\/references\/\$\{[^}]+\}\/status/);
    expect(read('admin.html')).toContain('id="reference-panel"');
    expect(read('admin.html')).toMatch(/noindex/);
  });
});
