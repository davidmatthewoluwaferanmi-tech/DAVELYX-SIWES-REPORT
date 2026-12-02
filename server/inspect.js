// Upload validation and inspection. Files are treated as hostile:
// - type decided by magic bytes, not by name or browser-supplied MIME;
// - ZIP containers (DOCX/PPTX) checked for entry count, total uncompressed size and
//   compression ratio (zip bombs), macros, DTDs (XXE) and external links;
// - nothing is ever executed, rendered by an office suite, or fetched from a link inside a file.
// Inspection also reports which formatting features we can and cannot reproduce.
import JSZip from 'jszip';
import { AppError } from './errors.js';

export const LIMITS = {
  maxBytes: { logbook: 10e6, report_template: 10e6, slides_template: 25e6, reference_report: 15e6, reference_slides: 30e6, reference_instructions: 2e6, reference_template: 10e6, student_instructions: 5e6, supporting_document: 10e6 },
  maxZipEntries: 3000,
  maxUncompressed: 150e6,
  maxRatio: 120,
};
export const ALLOWED = {
  logbook: ['docx', 'txt'],
  report_template: ['docx', 'pdf'],
  slides_template: ['pptx'],
  reference_report: ['docx'],
  reference_slides: ['pptx'],
  reference_instructions: ['docx', 'txt'],
  reference_template: ['docx'],
  student_instructions: ['docx', 'txt'],
  supporting_document: ['docx', 'txt'],
};
export const MIME = {
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  pdf: 'application/pdf',
  txt: 'text/plain; charset=utf-8',
};

const reject = (msg) => new AppError(422, 'BAD_FILE', msg);

export function sniff(buffer) {
  if (buffer.length >= 4 && buffer[0] === 0x50 && buffer[1] === 0x4b && buffer[2] === 0x03 && buffer[3] === 0x04) return 'zip';
  if (buffer.slice(0, 5).toString('latin1') === '%PDF-') return 'pdf';
  if (buffer.length >= 8 && buffer.readUInt32BE(0) === 0xd0cf11e0) return 'ole'; // legacy .doc/.ppt or encrypted Office
  const sample = buffer.subarray(0, 4096);
  if (!sample.includes(0) && Buffer.from(sample.toString('utf8'), 'utf8').length === sample.length) return 'text';
  return 'unknown';
}

const decodeXml = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n))).replace(/&amp;/g, '&');

async function openZip(buffer) {
  let zip;
  try { zip = await JSZip.loadAsync(buffer, { checkCRC32: false }); }
  catch { throw reject('The file appears to be damaged or is not a valid Office document.'); }
  const entries = Object.values(zip.files);
  if (entries.length > LIMITS.maxZipEntries) throw reject('The document has too many internal parts.');
  let total = 0;
  for (const e of entries) {
    const size = e._data?.uncompressedSize ?? 0;
    total += size;
    if (e.name.includes('..') || e.name.startsWith('/')) throw reject('The document contains unsafe paths.');
  }
  if (total > LIMITS.maxUncompressed || total / Math.max(buffer.length, 1) > LIMITS.maxRatio) throw reject('The document expands to an unsafe size.');
  if (entries.some((e) => /vbaProject\.bin$|activeX|\.bin$/i.test(e.name) && !/printerSettings/i.test(e.name))) {
    throw reject('Documents with macros or embedded programs are not accepted. Save it as a normal .docx/.pptx and try again.');
  }
  return zip;
}

async function xml(zip, name) {
  const f = zip.file(name);
  if (!f) return null;
  const text = await f.async('string');
  if (/<!DOCTYPE|<!ENTITY/i.test(text)) throw reject('The document contains unsupported XML declarations.');
  return text;
}

async function externalLinks(zip) {
  let count = 0;
  for (const name of Object.keys(zip.files).filter((n) => n.endsWith('.rels'))) {
    const rels = await xml(zip, name);
    count += (rels.match(/TargetMode="External"/g) || []).length;
  }
  return count;
}

// ---------- DOCX ----------
export async function docxParagraphs(zip) {
  const doc = await xml(zip, 'word/document.xml');
  if (!doc) throw reject('This is not a Word document (word/document.xml is missing).');
  const paragraphs = [];
  for (const m of doc.matchAll(/<w:p[ >][\s\S]*?<\/w:p>/g)) {
    const p = m[0];
    const style = /<w:pStyle w:val="([^"]+)"/.exec(p)?.[1] || '';
    const outline = /<w:outlineLvl w:val="(\d)"/.exec(p)?.[1];
    const text = decodeXml([...p.matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>|<w:tab\/>/g)].map((t) => (t[1] === undefined ? '\t' : t[1])).join('')).trim();
    if (text) paragraphs.push({ style, outline: outline === undefined ? null : Number(outline), text });
  }
  return { doc, paragraphs };
}

const twipsToCm = (v) => Math.round((Number(v) / 567) * 100) / 100;

export async function inspectDocx(buffer, { withGuidance = false } = {}) {
  const zip = await openZip(buffer);
  const { doc, paragraphs } = await docxParagraphs(zip);
  const styles = (await xml(zip, 'word/styles.xml')) || '';
  const sect = /<w:sectPr[\s\S]*?<\/w:sectPr>/.exec(doc)?.[0] || '';
  const pgSz = /<w:pgSz[^>]*w:w="(\d+)"[^>]*w:h="(\d+)"/.exec(sect);
  const pgMar = /<w:pgMar([^>]*)\/>/.exec(sect)?.[1] || '';
  const mar = (k) => { const v = new RegExp(`w:${k}="(-?\\d+)"`).exec(pgMar)?.[1]; return v ? twipsToCm(v) : null; };
  const defaultFont = /<w:docDefaults>[\s\S]*?<w:rFonts[^>]*w:ascii="([^"]+)"/.exec(styles)?.[1] || null;
  const defaultSize = /<w:docDefaults>[\s\S]*?<w:sz w:val="(\d+)"/.exec(styles)?.[1];
  const headingStyle = (p) => /^(Heading|Title|Subtitle)/i.test(p.style) || p.outline !== null;
  const headings = [];
  for (const p of paragraphs) {
    if (headingStyle(p)) headings.push({ level: p.outline ?? (Number(/(\d)$/.exec(p.style)?.[1]) - 1 || 0), text: p.text.slice(0, 200), style: p.style });
    // Templates only: the instruction text written under each heading guides that section.
    else if (withGuidance && headings.length) {
      const h = headings[headings.length - 1];
      h.guide = `${h.guide ? `${h.guide} ` : ''}${p.text}`.slice(0, 700);
    }
  }

  const unsupported = [];
  const count = (re) => (doc.match(re) || []).length;
  if (count(/<w:txbxContent/g)) unsupported.push('Text boxes and shapes (their text is ignored; layout not reproduced)');
  if (count(/<w:sdt>/g)) unsupported.push('Content controls / form fields (converted to plain text)');
  if (count(/<w:cols [^>]*w:num="[2-9]"/g)) unsupported.push('Multi-column page layouts');
  if ((doc.match(/<w:sectPr/g) || []).length > 1) unsupported.push('Multiple sections with different page setups (the main page setup is used)');
  if (count(/<w:drawing>/g)) unsupported.push('Images and drawings in the body (not copied: we never reuse another document\'s pictures)');
  if (Object.keys(zip.files).some((n) => /^word\/(header|footer)\d*\.xml$/.test(n))) unsupported.push('Custom header/footer content (DAVELYX page numbering is used instead)');
  const links = await externalLinks(zip);
  if (links) unsupported.push(`${links} external link(s) or linked file(s) (ignored, never opened)`);

  return {
    format: 'docx',
    applied: {
      pageWidthCm: pgSz ? twipsToCm(pgSz[1]) : null,
      pageHeightCm: pgSz ? twipsToCm(pgSz[2]) : null,
      marginsCm: { top: mar('top'), right: mar('right'), bottom: mar('bottom'), left: mar('left') },
      font: defaultFont,
      fontSizePt: defaultSize ? Number(defaultSize) / 2 : null,
      headings: headings.slice(0, 200),
    },
    unsupported,
    paragraphCount: paragraphs.length,
  };
}

// ---------- PPTX ----------
export async function inspectPptx(buffer) {
  const zip = await openZip(buffer);
  const pres = await xml(zip, 'ppt/presentation.xml');
  if (!pres) throw reject('This is not a PowerPoint presentation (ppt/presentation.xml is missing).');
  const size = /<p:sldSz[^>]*cx="(\d+)"[^>]*cy="(\d+)"/.exec(pres);
  const themeName = Object.keys(zip.files).find((n) => /^ppt\/theme\/theme\d+\.xml$/.test(n));
  const theme = themeName ? await xml(zip, themeName) : '';
  const colors = {};
  for (const key of ['dk1', 'lt1', 'dk2', 'lt2', 'accent1', 'accent2', 'accent3', 'accent4', 'accent5', 'accent6']) {
    const block = new RegExp(`<a:${key}>([\\s\\S]*?)</a:${key}>`).exec(theme)?.[1] || '';
    const hex = /<a:srgbClr val="([0-9A-Fa-f]{6})"/.exec(block)?.[1] || /lastClr="([0-9A-Fa-f]{6})"/.exec(block)?.[1];
    if (hex) colors[key] = hex.toUpperCase();
  }
  const majorFont = /<a:majorFont>[\s\S]*?<a:latin typeface="([^"]*)"/.exec(theme)?.[1] || null;
  const minorFont = /<a:minorFont>[\s\S]*?<a:latin typeface="([^"]*)"/.exec(theme)?.[1] || null;
  const slides = Object.keys(zip.files).filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n)).sort((a, b) => Number(/(\d+)\.xml/.exec(a)[1]) - Number(/(\d+)\.xml/.exec(b)[1]));
  const titles = [];
  for (const name of slides.slice(0, 80)) {
    const s = await xml(zip, name);
    const texts = [...s.matchAll(/<a:t>([^<]*)<\/a:t>/g)].map((m) => decodeXml(m[1]).trim()).filter(Boolean);
    titles.push(texts[0]?.slice(0, 160) || '');
  }
  const unsupported = ['Slide master artwork, backgrounds and custom layouts (theme colours and fonts are applied instead)'];
  if (Object.keys(zip.files).some((n) => /^ppt\/media\//.test(n))) unsupported.push('Pictures and logos inside the template (not copied)');
  if (Object.keys(zip.files).some((n) => /^ppt\/(charts|embeddings)\//.test(n))) unsupported.push('Charts and embedded objects');
  const links = await externalLinks(zip);
  if (links) unsupported.push(`${links} external link(s) (ignored, never opened)`);
  return {
    format: 'pptx',
    applied: {
      widescreen: size ? Number(size[1]) / Number(size[2]) > 1.5 : true,
      colors, headingFont: majorFont, bodyFont: minorFont,
      slideTitles: titles,
    },
    unsupported,
    slideCount: slides.length,
  };
}

// ---------- PDF (reference only) ----------
export function inspectPdf(buffer) {
  const head = buffer.subarray(0, Math.min(buffer.length, 2e6)).toString('latin1');
  const unsupported = ['PDF formats are kept as a reference for you only: their layout and headings cannot be read automatically in this version. Upload a .docx template to have your format applied.'];
  if (/\/JavaScript|\/JS\s|\/Launch|\/EmbeddedFile/.test(head)) unsupported.push('The PDF contains scripts or attachments (ignored, never opened)');
  if (/\/Encrypt/.test(head)) unsupported.push('The PDF is password-protected or encrypted');
  return { format: 'pdf', applied: {}, unsupported };
}

// ---------- Plain text / logbook text ----------
export function inspectText(buffer) {
  const text = buffer.toString('utf8').replace(/\r\n?/g, '\n');
  return { format: 'txt', applied: {}, unsupported: [], text: text.slice(0, 200000) };
}

/** Validate an upload for a given kind. Returns { ext, mime, inspection }. */
export async function validateUpload(kind, buffer, filename = '') {
  if (!ALLOWED[kind]) throw reject('Unknown upload type.');
  if (!buffer?.length) throw reject('The file is empty.');
  if (buffer.length > LIMITS.maxBytes[kind]) throw reject(`The file is too large (maximum ${Math.round(LIMITS.maxBytes[kind] / 1e6)} MB).`);
  const sniffed = sniff(buffer);
  if (sniffed === 'ole') throw reject('Old .doc/.ppt files and password-protected documents are not supported. Save as .docx or .pptx (without a password).');
  let ext;
  if (sniffed === 'zip') {
    const zip = await openZip(buffer);
    ext = zip.file('word/document.xml') ? 'docx' : zip.file('ppt/presentation.xml') ? 'pptx' : null;
    if (!ext) throw reject('Only Word (.docx) and PowerPoint (.pptx) documents are accepted.');
  } else if (sniffed === 'pdf') ext = 'pdf';
  else if (sniffed === 'text') ext = 'txt';
  else throw reject('This file type is not supported.');
  if (!ALLOWED[kind].includes(ext)) throw reject(`For this upload, please use: ${ALLOWED[kind].map((e) => '.' + e).join(', ')}.`);
  const named = /\.([a-z0-9]{2,5})$/i.exec(filename)?.[1]?.toLowerCase();
  if (named && named !== ext && !(named === 'text' && ext === 'txt')) throw reject(`The file content (${ext}) does not match its name (.${named}).`);

  const inspection = ext === 'docx' ? await inspectDocx(buffer, { withGuidance: ['report_template', 'reference_template'].includes(kind) }) : ext === 'pptx' ? await inspectPptx(buffer) : ext === 'pdf' ? inspectPdf(buffer) : inspectText(buffer);
  return { ext, mime: MIME[ext], inspection };
}

/** Extract readable text from a logbook/instructions upload (DOCX or TXT). */
export async function extractText(buffer, ext) {
  if (ext === 'txt') return buffer.toString('utf8').replace(/\r\n?/g, '\n');
  const zip = await openZip(buffer);
  const { paragraphs } = await docxParagraphs(zip);
  return paragraphs.map((p) => p.text).join('\n');
}

/** Turn logbook text into draft weeks ("Week 1", "WEEK 2:", "Week Three"...). The student reviews the result. */
const WORD_NUM = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, 'twenty-one': 21, 'twenty-two': 22, 'twenty-three': 23, 'twenty-four': 24 };
export function draftWeeksFromText(text) {
  const weeks = [];
  let current = null;
  for (const raw of String(text).split('\n')) {
    const line = raw.replace(/\s+/g, ' ').trim();
    if (!line) continue;
    const m = /^week\s*(\d{1,2}|[a-z-]+)\b[\s:.\-–)]*(.*)$/i.exec(line);
    const n = m ? (Number(m[1]) || WORD_NUM[m[1].toLowerCase()]) : null;
    if (n) {
      current = { week: n, dates: '', activities: [] };
      weeks.push(current);
      const rest = m[2].trim();
      if (rest && /\d{1,2}(st|nd|rd|th)?\s*[-–/]|\b(19|20)\d{2}\b/.test(rest) && rest.length < 60) current.dates = rest;
      else if (rest.length >= 3) current.activities.push({ text: rest.slice(0, 1000), role: '' });
      continue;
    }
    if (!current) continue;
    const item = line.replace(/^([-•*·▪●]|\d{1,2}[.)]|(mon|tues|wednes|thurs|fri|satur|sun)day\s*[:\-–]?)\s*/i, '').trim();
    if (item.length >= 3 && current.activities.length < 25) current.activities.push({ text: item.slice(0, 1000), role: '' });
  }
  return weeks.filter((w) => w.activities.length).slice(0, 52);
}
