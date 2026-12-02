// Shared helpers for the renderer tests: a full offline-drafted report for the fixture student,
// and readers that open the generated files the way a viewer would (no buffer-only checks).
import { inflateSync } from 'node:zlib';
import JSZip from 'jszip';
import { offlineLlm } from '../../server/ai/llm.js';
import { buildFacts } from '../../server/generation/facts.js';
import { chooseOutline } from '../../server/generation/outline.js';
import { assembleReport, draftNext } from '../../server/generation/pipeline.js';
import { validateOrder } from '../../server/order.js';

export async function offlineReport(input, { outline = chooseOutline({}) } = {}) {
  const { order } = validateOrder(input, { product: 'bundle' });
  const row = { ...order, student_references: order.references };
  const facts = buildFacts(row);
  const tasks = [];
  outline.chapters.forEach((ch, ci) => ch.sections.forEach((s, si) => {
    if (s.purpose === 'weeks') for (const week of facts.weeks) tasks.push({ ci, si, week, title: `Week ${week}`, purpose: 'week' });
    else tasks.push({ ci, si, title: s.title, purpose: s.purpose });
  }));
  tasks.push({ ci: -1, si: 0, title: 'Executive Summary', purpose: 'abstract' });
  let content = { kind: 'report', outline, tasks, drafted: {}, cursor: 0, usage: { input: 0, output: 0 }, removed: [] };
  let r; do { r = await draftNext({ llm: offlineLlm(), content, order: row }); content = r.content; } while (!r.done);
  return { order: row, content, report: assembleReport(content, row) };
}

// ---------- DOCX ----------
const decodeXml = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');

export async function readDocx(buffer) {
  const zip = await JSZip.loadAsync(buffer);
  const xml = await zip.file('word/document.xml').async('string');
  const styles = await zip.file('word/styles.xml').async('string');
  const paragraphs = [...xml.matchAll(/<w:p[ >][\s\S]*?<\/w:p>/g)].map((m) => ({
    style: /<w:pStyle w:val="([^"]+)"/.exec(m[0])?.[1] || '',
    text: decodeXml([...m[0].matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>|<w:tab\/>/g)].map((t) => (t[1] === undefined ? '\t' : t[1])).join('')),
    xml: m[0],
  }));
  const sections = [...xml.matchAll(/<w:sectPr[\s\S]*?<\/w:sectPr>/g)].map((m) => m[0]);
  return { zip, xml, styles, paragraphs, sections, files: Object.keys(zip.files) };
}

// ---------- PDF ----------
// A small reader for the PDFs we generate: objects, page tree, inflated content streams and
// the text drawn on each page (pdfkit writes standard-font text as hex WinAnsi strings).
export function readPdf(buffer) {
  const raw = buffer.toString('latin1');
  const objects = new Map();
  for (const m of raw.matchAll(/(\d+) 0 obj\s*([\s\S]*?)endobj/g)) objects.set(Number(m[1]), m[2]);
  const streamOf = (body) => {
    const s = /stream\r?\n([\s\S]*?)\r?\nendstream/.exec(body);
    if (!s) return '';
    const bytes = Buffer.from(s[1], 'latin1');
    return /\/FlateDecode/.test(body) ? inflateSync(bytes).toString('latin1') : s[1];
  };
  const catalog = [...objects.values()].find((b) => /\/Type \/Catalog/.test(b));
  const pagesRef = Number(/\/Pages (\d+) 0 R/.exec(catalog)[1]);
  const pageIds = [];
  const walk = (id) => {
    const body = objects.get(id);
    if (/\/Type \/Page\b/.test(body)) { pageIds.push(id); return; }
    const kids = /\/Kids \[([^\]]*)\]/.exec(body)[1];
    for (const k of kids.matchAll(/(\d+) 0 R/g)) walk(Number(k[1]));
  };
  walk(pagesRef);
  const pages = pageIds.map((id) => {
    const body = objects.get(id);
    const box = /\/MediaBox \[([^\]]*)\]/.exec(body)[1].trim().split(/\s+/).map(Number);
    const contentIds = [...(/\/Contents (\[[^\]]*\]|\d+ 0 R)/.exec(body)?.[1] || '').matchAll(/(\d+) 0 R/g)].map((m) => Number(m[1]));
    const ops = contentIds.map((c) => streamOf(objects.get(c))).join('\n');
    // In a TJ array a large negative adjustment is a justified word gap: read it as a space.
    const text = [...ops.matchAll(/\[((?:<[0-9a-fA-F]*>|-?[\d.]+|\s)*)\]\s*TJ|<([0-9a-fA-F]*)>\s*Tj/g)].map((m) => {
      if (!m[1]) return Buffer.from(m[2], 'hex').toString('latin1');
      return [...m[1].matchAll(/<([0-9a-fA-F]*)>|(-?[\d.]+)/g)].map((t) => (t[1] !== undefined ? Buffer.from(t[1], 'hex').toString('latin1') : Number(t[2]) <= -100 ? ' ' : '')).join('');
    }).join(' ').replace(/\s+/g, ' ');
    return { width: box[2] - box[0], height: box[3] - box[1], text, ops };
  });
  const fonts = [...new Set([...raw.matchAll(/\/BaseFont \/([\w-]+)/g)].map((m) => m[1]))];
  return { pages, fonts, raw, outlines: new RegExp('/Type /Catalog[^]*?/Outlines \\d+ 0 R').test(raw) };
}

// ---------- PPTX ----------
export async function readPptx(buffer) {
  const zip = await JSZip.loadAsync(buffer);
  const names = Object.keys(zip.files).filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n)).sort((a, b) => Number(/(\d+)\.xml/.exec(a)[1]) - Number(/(\d+)\.xml/.exec(b)[1]));
  const slides = [];
  for (const n of names) {
    const xml = await zip.file(n).async('string');
    const num = /(\d+)\.xml/.exec(n)[1];
    const notesName = Object.keys(zip.files).find((f) => f === `ppt/notesSlides/notesSlide${num}.xml`);
    const notes = notesName ? decodeXml([...(await zip.file(notesName).async('string')).matchAll(/<a:t>([^<]*)<\/a:t>/g)].map((m) => m[1]).join(' ')) : '';
    const paras = [...xml.matchAll(/<a:p>([\s\S]*?)<\/a:p>/g)].map((m) => decodeXml([...m[1].matchAll(/<a:t>([^<]*)<\/a:t>/g)].map((t) => t[1]).join(''))).filter(Boolean);
    slides.push({ xml, paras, text: paras.join(' | '), notes, pictures: (xml.match(/<p:pic>/g) || []).length, sizes: [...xml.matchAll(/ sz="(\d+)"/g)].map((m) => Number(m[1]) / 100), fonts: [...new Set([...xml.matchAll(/<a:latin typeface="([^"]+)"/g)].map((m) => m[1]))] });
  }
  return { zip, slides, files: Object.keys(zip.files) };
}
