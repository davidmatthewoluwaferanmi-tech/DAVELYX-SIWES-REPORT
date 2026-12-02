// Turns validated job content into the customer's files.
//   report -> editable DOCX + PDF (same model, same pages)
//   slides -> editable PPTX
// Returns { files, notes }: notes say plainly which formatting was and was not applied.
import { renderDocx } from './docx.js';
import { reportModel } from './model.js';
import { renderPdf } from './pdf.js';
import { renderPptx } from './pptx.js';

export const MIME = {
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  pdf: 'application/pdf',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};

function logbookFrom(order) {
  return (order.weeks || []).map((w) => ({ week: w.week, dates: w.dates || '', rows: (w.activities || []).map((a) => ({ id: a.id, text: a.text, role: a.role })) }));
}

export async function renderOutputs({ content, order, kind, formatting, templateBuffer }) {
  if (kind === 'report') {
    const model = reportModel(content.report, order);
    const docx = await renderDocx(model, { formatting, templateBuffer });
    const pdf = await renderPdf(model, { formatting });
    return {
      files: [
        { kind: 'output_docx', ext: 'docx', mime: MIME.docx, buffer: docx.buffer },
        { kind: 'output_pdf', ext: 'pdf', mime: MIME.pdf, buffer: pdf.buffer },
      ],
      notes: [...new Set([...docx.notes, ...pdf.notes])],
    };
  }
  const pptx = await renderPptx({ slides: content.slides || [], order, logbook: content.reportContent?.logbook || logbookFrom(order), formatting });
  return { files: [{ kind: 'output_pptx', ext: 'pptx', mime: MIME.pptx, buffer: pptx.buffer }], notes: pptx.notes };
}
