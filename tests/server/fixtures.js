// Real Office files built in memory for tests, plus deliberately hostile ones.
import { Document, HeadingLevel, Packer, Paragraph } from 'docx';
import JSZip from 'jszip';
import PptxGenJS from 'pptxgenjs';

export async function makeDocx(lines = []) {
  const children = lines.map((l) => (typeof l === 'string'
    ? new Paragraph({ text: l })
    : new Paragraph({ text: l.text, heading: l.heading === 1 ? HeadingLevel.HEADING_1 : HeadingLevel.HEADING_2 })));
  return Packer.toBuffer(new Document({ sections: [{ children }] }));
}

export async function makePptx(titles = ['Title slide']) {
  const pres = new PptxGenJS();
  pres.layout = 'LAYOUT_WIDE';
  for (const t of titles) pres.addSlide().addText(t, { x: 0.5, y: 0.5, w: 8, h: 1 });
  return pres.write({ outputType: 'nodebuffer' });
}

export async function docxWithMacro() {
  const zip = await JSZip.loadAsync(await makeDocx(['hi']));
  zip.file('word/vbaProject.bin', Buffer.from('fake macro'));
  return zip.generateAsync({ type: 'nodebuffer' });
}

export async function docxWithDoctype() {
  const zip = await JSZip.loadAsync(await makeDocx(['hi']));
  const doc = await zip.file('word/document.xml').async('string');
  zip.file('word/document.xml', doc.replace('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>', '<?xml version="1.0"?><!DOCTYPE x [<!ENTITY e SYSTEM "file:///etc/passwd">]>'));
  return zip.generateAsync({ type: 'nodebuffer' });
}

export async function zipBomb() {
  const zip = new JSZip();
  zip.file('word/document.xml', '<w:document/>');
  zip.file('word/padding.xml', 'A'.repeat(160e6));
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 9 } });
}

export const oleFile = () => Buffer.concat([Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), Buffer.alloc(600)]);
export const exeFile = () => Buffer.concat([Buffer.from('MZ\x90\x00\x03\x00\x00\x00', 'latin1'), Buffer.alloc(600, 0)]);
export const pdfFile = () => Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\ntrailer << >>\n%%EOF\n', 'latin1');

// A complete, valid student submission used across tests.
export const VALID_ORDER = {
  student: { full_name: 'Adaeze Okafor', matric_no: 'CSC/2021/045', institution: 'University of Ibadan', faculty: 'Science', department: 'Computer Science', level: '300' },
  training: { type: 'SIWES', organisation: 'Bluefield Networks Ltd', location: 'Ikeja, Lagos', unit: 'Network Operations', supervisor_name: 'Mr. T. Bello', start_date: '2026-06-01', end_date: '2026-08-21' },
  weeks: [
    { week: 1, activities: [{ text: 'Orientation and safety briefing', role: 'observed' }, { text: 'Crimped and tested Cat6 cables', role: 'performed' }] },
    { week: 2, activities: [{ text: 'Configured VLANs on a Cisco switch with the supervisor', role: 'assisted' }] },
  ],
  references: ['Cisco Networking Academy (2020). CCNA 1: Introduction to Networks. Cisco Press.'],
  instructions: '',
  consent: true,
};

// An example report written by ANOTHER student: its style may be used, its facts never.
export const EXAMPLE_REPORT = [
  'CHAPTER ONE',
  'During my training at Zenith Pipeline Services in Port Harcourt, I worked under Engr. Musa Bello in the integrity unit, where I assisted with the hydrostatic testing of 12 pipeline spools.',
  'Hydrostatic testing is a non-destructive procedure in which a pressure vessel or pipeline is filled with water and pressurised beyond its operating pressure to confirm structural integrity. The test medium is incompressible, therefore any leakage is revealed by a measurable pressure drop, and the stored energy released by a failure is considerably smaller than with pneumatic testing.',
  'Cathodic protection is an electrochemical technique used to control the corrosion of a metal surface by making it the cathode of an electrochemical cell. Sacrificial anodes, usually made of zinc or magnesium, corrode preferentially and therefore protect the structural steel, while impressed current systems use an external direct current source for larger installations.',
  'Table 1: Results of the pressure tests carried out in week 4 showed that 11 of the 12 spools passed at 150 bar.',
  'Contact the unit on 08031234567 or musa.bello@zenithpipeline.ng for details.',
].join('\n');
