import { describe, expect, it } from 'vitest';
import { buildFacts } from '../../server/generation/facts.js';
import { chooseFormatting } from '../../server/generation/pipeline.js';
import { exampleNames, pptxSlidesText, redact, reportStyleGuide, slidesStyleGuide } from '../../server/generation/style.js';
import { checkParagraph } from '../../server/generation/validate.js';
import { validateOrder } from '../../server/order.js';
import { EXAMPLE_REPORT, makePptx, VALID_ORDER } from './fixtures.js';

describe('style guidance from the example report', () => {
  it('redacts names, organisations, places, figures and contact details', () => {
    const out = redact(EXAMPLE_REPORT);
    for (const secret of ['Zenith', 'Port Harcourt', 'Musa', 'Bello', '08031234567', 'zenithpipeline', '150', '12 pipeline']) expect(out).not.toContain(secret);
    expect(out).toContain('Hydrostatic testing is a non-destructive procedure');
  });

  it('describes style and depth and gives only redacted, impersonal samples', () => {
    const guide = reportStyleGuide(EXAMPLE_REPORT, { applied: { headings: [{ text: '1.1 Background' }, { text: '1.2 Objectives' }] } });
    expect(guide).toMatch(/ONLY for tone, level of technical detail/);
    expect(guide).toMatch(/Typical paragraph length: about \d+ words/);
    expect(guide).toMatch(/decimal style/);
    expect(guide).toMatch(/summarises information in tables/);
    expect(guide).toMatch(/Sample 1: (Hydrostatic|Cathodic)/);
    for (const secret of ['Zenith', 'Port Harcourt', 'Musa', 'Bello', 'I assisted']) expect(guide).not.toContain(secret);
  });

  it('blocks names that come from the example but not from the student', () => {
    const { order } = validateOrder(VALID_ORDER, { product: 'report' });
    const facts = buildFacts({ ...order, student_references: order.references });
    const names = exampleNames(EXAMPLE_REPORT, facts.sourceText);
    expect(names).toEqual(expect.arrayContaining(['Zenith Pipeline Services', 'Port Harcourt']));
    const leaked = { kind: 'experience', text: 'In week 1, I crimped and tested Cat6 cables at Zenith Pipeline Services.', sources: ['w1a2'], role: 'performed' };
    expect(checkParagraph(leaked, facts, { exampleNames: names }).join()).toMatch(/not in your records/);
    expect(checkParagraph(leaked, facts, { exampleNames: names }).join()).not.toMatch(/Zenith|Musa/); // never quoted back to the student
    const clean = { kind: 'experience', text: 'In week 1, I crimped and tested Cat6 cables.', sources: ['w1a2'], role: 'performed' };
    expect(checkParagraph(clean, facts, { exampleNames: names })).toEqual([]);
  });

  it('summarises an example deck by structure only', async () => {
    const slides = await pptxSlidesText(await makePptx(['Introduction', 'Zenith Pipeline Services', 'Conclusion']));
    expect(slides.map((s) => s.title)).toEqual(['Introduction', 'Zenith Pipeline Services', 'Conclusion']);
    const guide = slidesStyleGuide(slides);
    expect(guide).toMatch(/About 3 slides/);
    expect(guide).toMatch(/Introduction; Conclusion/);
    expect(guide).not.toContain('Zenith');
  });
});

describe('formatting source', () => {
  const docxTpl = { id: 't1', filename: 'uni.docx', inspection: { format: 'docx', applied: { font: 'Arial' }, unsupported: ['Text boxes'] } };
  const pdfTpl = { id: 't2', filename: 'uni.pdf', inspection: { format: 'pdf', applied: {} } };
  const example = { id: 'e1', inspection: { format: 'docx', applied: { font: 'Cambria' } } };
  const exampleDeck = { id: 'e2', inspection: { format: 'pptx', applied: { headingFont: 'Georgia' } } };
  const deck = { id: 't3', filename: 'school.pptx', inspection: { format: 'pptx', applied: {}, unsupported: [] } };
  it('prefers the student template, then the example document, then the DAVELYX default', () => {
    expect(chooseFormatting('report', { student: docxTpl, example })).toMatchObject({ source: 'student_template', fileId: 't1', applied: { font: 'Arial' } });
    // Reports never take page formatting from the example report: the DAVELYX default applies.
    expect(chooseFormatting('report', { example })).toMatchObject({ source: 'davelyx_default', fileId: null });
    expect(chooseFormatting('slides', { student: deck, example: exampleDeck })).toMatchObject({ source: 'student_template', fileId: 't3' });
    expect(chooseFormatting('slides', { example: exampleDeck })).toMatchObject({ source: 'example_document', fileId: 'e2' });
    expect(chooseFormatting('report', {})).toMatchObject({ source: 'davelyx_default', fileId: null });
  });
  it('explains when a PDF template cannot be applied', () => {
    const f = chooseFormatting('report', { student: pdfTpl, example });
    expect(f.source).toBe('davelyx_default');
    expect(f.notes[0]).toMatch(/"uni\.pdf" could not be applied automatically/);
  });
});
