// Editable Word report. Real headings (Heading 1-3) so Word's navigation pane, the table of
// contents and the student's own edits all work. The TOC is written with page numbers already
// filled in (estimated as Word lays out the pages) and is also refreshed by Word on request.
import {
  AlignmentType, BorderStyle, Document, Footer, HeadingLevel, LineRuleType, NumberFormat, Packer, PageNumber,
  Paragraph, ShadingType, Table, TableCell, TableOfContents, TableRow, TextRun, WidthType,
} from 'docx';
import { estimatePageNumbers } from 'docx/layout';
import JSZip from 'jszip';
import { cmToTwips, resolveReportFormat } from './format.js';

const HIGHLIGHT = 'yellow';
const halfPoints = (pt) => Math.round(pt * 2);

/** The student's own styles.xml, if it defines the headings we rely on. */
async function templateStyles(templateBuffer) {
  if (!templateBuffer) return null;
  try {
    const zip = await JSZip.loadAsync(templateBuffer);
    const styles = await zip.file('word/styles.xml')?.async('string');
    if (!styles || /<!DOCTYPE|<!ENTITY/i.test(styles)) return null;
    const ids = ['Normal', 'Heading1', 'Heading2'];
    return ids.every((id) => styles.includes(`w:styleId="${id}"`)) ? styles : null;
  } catch { return null; }
}

function bodyParagraph(p, fmt) {
  // "guide" = instructions in the blank default template (grey italic, not an alert).
  if (p.kind === 'guide') return new Paragraph({ alignment: AlignmentType.LEFT, children: [new TextRun({ text: p.text, italics: true, color: '595959' })] });
  const placeholder = p.kind === 'placeholder';
  return new Paragraph({
    style: placeholder ? 'NeedsInput' : undefined,
    alignment: placeholder ? AlignmentType.LEFT : AlignmentType.JUSTIFIED,
    children: placeholder
      ? [new TextRun({ text: p.text, highlight: HIGHLIGHT, bold: true, size: halfPoints(fmt.fontSizePt) })]
      : [new TextRun({ text: p.text })],
  });
}

const heading = (text, level, opts = {}) => new Paragraph({ text, heading: level, ...opts });

function prelimHeading(text) {
  return heading(text, HeadingLevel.HEADING_1, { alignment: AlignmentType.CENTER, pageBreakBefore: true });
}

const cellBorders = { top: { style: BorderStyle.SINGLE, size: 4, color: '808080' }, bottom: { style: BorderStyle.SINGLE, size: 4, color: '808080' }, left: { style: BorderStyle.SINGLE, size: 4, color: '808080' }, right: { style: BorderStyle.SINGLE, size: 4, color: '808080' } };

function table(tb, fmt) {
  const size = halfPoints(Math.max(10, fmt.fontSizePt - 1));
  const cellParas = (text, bold) => String(text).split('\n').map((line) => new Paragraph({ spacing: { line: 240, before: 40, after: 40 }, children: [new TextRun({ text: line, bold, size })] }));
  const row = (cells, header) => new TableRow({
    tableHeader: header,
    cantSplit: true,
    children: cells.map((c, i) => new TableCell({
      width: { size: tb.widths[i], type: WidthType.PERCENTAGE },
      borders: cellBorders,
      shading: header ? { type: ShadingType.CLEAR, fill: 'E7ECE8', color: 'auto' } : undefined,
      margins: { top: 60, bottom: 60, left: 100, right: 100 },
      children: cellParas(c, header),
    })),
  });
  return [
    new Paragraph({ style: 'Caption', keepNext: true, children: [new TextRun({ text: `Table ${tb.number}: ${tb.caption}`, bold: true })] }),
    new Table({ width: { size: 100, type: WidthType.PERCENTAGE }, rows: [row(tb.columns, true), ...tb.rows.map((r) => row(r, false))] }),
    new Paragraph({ text: '' }),
  ];
}

function signatureBlock(sig) {
  return [
    new Paragraph({ spacing: { before: 360 }, children: [new TextRun({ text: `${sig.role}: `, bold: true }), new TextRun(sig.name || '')] }),
    new Paragraph({ children: [new TextRun('Signature/Date: ______________________________')] }),
  ];
}

const pageFooter = () => new Footer({ children: [new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ children: [PageNumber.CURRENT] })] })] });
const emptyFooter = () => new Footer({ children: [new Paragraph('')] });

export async function renderDocx(model, { formatting, templateBuffer } = {}) {
  const fmt = resolveReportFormat(formatting);
  const externalStyles = fmt.useTemplateStyles ? await templateStyles(templateBuffer) : null;
  if (fmt.useTemplateStyles && !externalStyles) fmt.notes.push('Your school format\'s heading styles could not be reused, so DAVELYX heading styles were applied with your page settings.');

  const page = {
    size: { width: cmToTwips(fmt.pageWidthCm), height: cmToTwips(fmt.pageHeightCm) },
    margin: { top: cmToTwips(fmt.marginsCm.top), right: cmToTwips(fmt.marginsCm.right), bottom: cmToTwips(fmt.marginsCm.bottom), left: cmToTwips(fmt.marginsCm.left), footer: 567, header: 567 },
  };
  const font = fmt.font;
  const size = halfPoints(fmt.fontSizePt);
  const run = { font, size };

  // DAVELYX styles. With the student's own styles.xml, only the extra styles are added so the
  // school's Normal and Heading styles stay in charge.
  const extra = [
    { id: 'NeedsInput', name: 'Needs Input', basedOn: 'Normal', run: { ...run, bold: true, highlight: HIGHLIGHT } },
    { id: 'CoverLine', name: 'Cover Line', basedOn: 'Normal', paragraph: { alignment: AlignmentType.CENTER, spacing: { before: 0, after: 120, line: 276, lineRule: LineRuleType.AUTO } }, run },
    { id: 'Caption', name: 'caption', basedOn: 'Normal', quickFormat: true, paragraph: { alignment: AlignmentType.CENTER, spacing: { before: 120, after: 60 } }, run: { ...run, bold: true } },
    { id: 'TocTitle', name: 'TOC Title', basedOn: 'Normal', paragraph: { alignment: AlignmentType.CENTER, spacing: { after: 240 }, pageBreakBefore: true }, run: { ...run, bold: true } },
  ];
  const styles = externalStyles ? { paragraphStyles: extra } : {
    default: {
      document: { run, paragraph: { spacing: { line: 360, lineRule: LineRuleType.AUTO, after: 120 } } },
      heading1: { run: { ...run, size: halfPoints(fmt.fontSizePt + 2), bold: true, color: '000000' }, paragraph: { alignment: AlignmentType.CENTER, spacing: { before: 0, after: 240, line: 360 }, keepNext: true } },
      heading2: { run: { ...run, bold: true, color: '000000' }, paragraph: { spacing: { before: 240, after: 120, line: 360 }, keepNext: true } },
      heading3: { run: { ...run, bold: true, italics: false, color: '000000' }, paragraph: { spacing: { before: 180, after: 80, line: 360 }, keepNext: true } },
    },
    paragraphStyles: extra,
  };

  // ---- Preliminary pages (roman numbers; the cover page shows none) ----
  const cover = model.cover.map((l) => new Paragraph({ style: 'CoverLine', spacing: { before: (l.gap || 0) * 240 }, children: [new TextRun({ text: l.text, bold: l.bold, size: halfPoints(l.size) })] }));
  const prelim = [
    prelimHeading('CERTIFICATION'),
    ...model.certification.paragraphs.map((t) => bodyParagraph({ kind: 'general', text: t }, fmt)),
    ...model.certification.signatures.flatMap(signatureBlock),
    prelimHeading('ACKNOWLEDGEMENTS'),
    ...model.acknowledgements.map((p) => bodyParagraph(p, fmt)),
    prelimHeading('EXECUTIVE SUMMARY'),
    ...(model.executiveSummary.length ? model.executiveSummary : [{ kind: 'placeholder', text: 'Needs your input: write a short executive summary.' }]).map((p) => bodyParagraph(p, fmt)),
    new Paragraph({ style: 'TocTitle', children: [new TextRun('TABLE OF CONTENTS')] }),
    new TableOfContents('Table of Contents', { hyperlink: true, headingStyleRange: '1-3' }),
    prelimHeading('LIST OF TABLES / FIGURES / ABBREVIATIONS'),
    new Paragraph({ children: [new TextRun({ text: 'List of Tables', bold: true })] }),
    ...model.tables.map((tb) => new Paragraph({ children: [new TextRun(`Table ${tb.number}: ${tb.caption}`)] })),
    ...(model.abbreviations.length ? [
      new Paragraph({ spacing: { before: 240 }, children: [new TextRun({ text: 'List of Abbreviations', bold: true })] }),
      ...model.abbreviations.map(([k, v]) => new Paragraph({ tabStops: [{ type: 'left', position: 1700 }], children: [new TextRun({ text: k, bold: true }), new TextRun(`\t${v}`)] })),
    ] : []),
  ];

  // ---- Chapters (arabic numbers from 1) ----
  const body = [];
  model.chapters.forEach((ch, i) => {
    body.push(heading(ch.heading, HeadingLevel.HEADING_1, { alignment: AlignmentType.CENTER, pageBreakBefore: i > 0 }));
    for (const sec of ch.sections) {
      body.push(heading(`${sec.number} ${sec.title}`, HeadingLevel.HEADING_2));
      for (const b of sec.blocks) {
        if (b.type === 'h3') body.push(heading(`${b.number} ${b.title}`, HeadingLevel.HEADING_3));
        else if (b.type === 'table') body.push(...table(b, fmt));
        else body.push(bodyParagraph(b, fmt));
      }
    }
  });
  body.push(heading('REFERENCES', HeadingLevel.HEADING_1, { alignment: AlignmentType.CENTER, pageBreakBefore: true }));
  if (model.references.length) model.references.forEach((r) => body.push(new Paragraph({ indent: { left: 720, hanging: 720 }, children: [new TextRun(r)] })));
  else body.push(bodyParagraph({ kind: 'placeholder', text: 'Needs your input: list the books, manuals or websites you actually used. None were added for you.' }, fmt));
  body.push(heading('APPENDICES', HeadingLevel.HEADING_1, { alignment: AlignmentType.CENTER, pageBreakBefore: true }));
  body.push(heading(model.appendix.title, HeadingLevel.HEADING_2));
  body.push(...table(model.appendix.table, fmt));

  const doc = new Document({
    creator: 'DAVELYX SIWES Report Generator',
    title: model.meta.title,
    description: 'SIWES technical report. Review every section and complete all highlighted "Needs your input" notes before submission.',
    externalStyles: externalStyles || undefined,
    styles,
    features: { updateFields: false },
    pageNumbers: estimatePageNumbers,
    sections: [
      { properties: { page: { ...page, pageNumbers: { start: 1, formatType: NumberFormat.LOWER_ROMAN } }, titlePage: true }, footers: { default: pageFooter(), first: emptyFooter() }, children: [...cover, ...prelim] },
      { properties: { page: { ...page, pageNumbers: { start: 1, formatType: NumberFormat.DECIMAL } } }, footers: { default: pageFooter() }, children: body },
    ],
  });
  return { buffer: await Packer.toBuffer(doc), notes: fmt.notes, format: fmt };
}
