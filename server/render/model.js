// One document model for both the DOCX and the PDF, so the two files always say the same thing.
// Preliminary pages follow the DAVELYX default (official template): cover page, certification,
// acknowledgements, executive summary, table of contents, list of tables / abbreviations.
// Everything here is built from the student's own details and validated content only.

const NUMBER_WORDS = ['ONE', 'TWO', 'THREE', 'FOUR', 'FIVE', 'SIX', 'SEVEN', 'EIGHT', 'NINE', 'TEN', 'ELEVEN', 'TWELVE'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export const ROLE_TEXT = { performed: 'Did it myself', assisted: 'Helped', observed: 'Watched', learned: 'Learned about it' };

export function longDate(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ''));
  return m ? `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]} ${m[1]}` : String(iso || '');
}
const monthYear = (iso) => { const m = /^(\d{4})-(\d{2})/.exec(String(iso || '')); return m ? `${MONTHS[Number(m[2]) - 1].toUpperCase()}, ${m[1]}` : String(iso || '').toUpperCase(); };
const upper = (s) => String(s || '').toUpperCase();
const stripNumber = (s) => String(s).replace(/^\d+(\.\d+)*\.?\s+/, '');

// Abbreviations listed only when they appear in the report and are known for certain.
const ABBREVIATIONS = {
  SIWES: 'Student Industrial Work Experience Scheme', ITF: 'Industrial Training Fund', ND: 'National Diploma', HND: 'Higher National Diploma',
  ICT: 'Information and Communication Technology', IT: 'Information Technology', PPE: 'Personal Protective Equipment', LAN: 'Local Area Network',
  WAN: 'Wide Area Network', VLAN: 'Virtual Local Area Network', CPU: 'Central Processing Unit', RAM: 'Random Access Memory', ROM: 'Read-Only Memory',
  HTML: 'HyperText Markup Language', CSS: 'Cascading Style Sheets', PC: 'Personal Computer', UPS: 'Uninterruptible Power Supply', OS: 'Operating System',
  IP: 'Internet Protocol', ISP: 'Internet Service Provider', USB: 'Universal Serial Bus', PDF: 'Portable Document Format', SQL: 'Structured Query Language',
  CAD: 'Computer-Aided Design', AC: 'Alternating Current', DC: 'Direct Current', PLC: 'Programmable Logic Controller', GPS: 'Global Positioning System',
  HSE: 'Health, Safety and Environment', QC: 'Quality Control', QA: 'Quality Assurance', SOP: 'Standard Operating Procedure', NEPA: 'National Electric Power Authority',
  PHCN: 'Power Holding Company of Nigeria', ECG: 'Electrocardiogram', PCV: 'Packed Cell Volume', FBC: 'Full Blood Count', HB: 'Haemoglobin',
};

/** Chapter heading parts from a title like "CHAPTER ONE: INTRODUCTION". */
function chapterParts(title, index) {
  const m = /^chapter\s+([a-z]+|\d+)\s*[:.\-–]?\s*(.*)$/i.exec(String(title).trim());
  const label = m ? `CHAPTER ${upper(m[1])}` : `CHAPTER ${NUMBER_WORDS[index] || index + 1}`;
  const name = upper(m ? m[2] : title).trim();
  return { label, name, heading: name ? `${label}: ${name}` : label };
}

const facultyLine = (student) => {
  const f = String(student.faculty || '').trim();
  if (!f) return '';
  if (/^(school|faculty|college|institute)\b/i.test(f)) return upper(f);
  return `${/polytechnic|college|monotechnic/i.test(student.institution || '') ? 'SCHOOL' : 'FACULTY'} OF ${upper(f)}`;
};

/**
 * Build the report document model.
 * report: assembleReport() output. order: the saved order row (student, training, weeks).
 */
export function reportModel(report, order) {
  const s = order.student || {};
  const t = order.training || {};
  const programme = t.type === 'SIWES' || !t.type ? 'STUDENT INDUSTRIAL WORK EXPERIENCE SCHEME (SIWES)' : upper(t.type);
  const period = `${longDate(t.start_date)} to ${longDate(t.end_date)}`;
  const weeksCount = (report.logbook || []).length;
  const tables = [];
  const addTable = (number, caption, columns, rows, widths) => { const tb = { type: 'table', number, caption, columns, rows, widths }; tables.push({ number, caption }); return tb; };

  const cover = [
    { text: upper(s.institution), size: 16, bold: true },
    { text: programme, size: 14, bold: true, gap: 2 },
    { text: 'INDUSTRIAL TRAINING REPORT', size: 14, bold: true, gap: 2 },
    { text: 'UNDERTAKEN AT', size: 12, gap: 3 },
    { text: upper(t.organisation), size: 14, bold: true },
    { text: t.location, size: 12 },
    { text: 'BY', size: 12, gap: 3 },
    { text: upper(s.full_name), size: 14, bold: true },
    { text: `MATRICULATION NUMBER: ${s.matric_no}`, size: 12 },
    { text: `DEPARTMENT OF ${upper(s.department)}`, size: 12, gap: 2 },
    { text: facultyLine(s), size: 12 },
    { text: monthYear(t.end_date), size: 12, bold: true, gap: 3 },
  ].filter((l) => l.text);

  const certification = {
    paragraphs: [`This is to certify that ${s.full_name} (${s.matric_no}) of the Department of ${s.department}, ${s.institution}, completed the prescribed SIWES placement at ${t.organisation}, ${t.location}, from ${period}, and submitted this report for review.`],
    signatures: ["Student's Name", 'Departmental SIWES Coordinator', 'Institutional Supervisor', 'Head of Department'].map((role) => ({ role, name: role === "Student's Name" ? s.full_name : '' })),
  };

  const acknowledgements = [
    { kind: 'general', text: `I am grateful to the management and staff of ${t.organisation} for accepting me for my industrial training${t.unit ? ` in the ${t.unit} unit` : ''}.${t.supervisor_name ? ` I thank my industry-based supervisor, ${t.supervisor_name}${t.supervisor_position ? ` (${t.supervisor_position})` : ''}, for supervising my work.` : ''}` },
    { kind: 'general', text: `I also thank the Department of ${s.department} and the SIWES unit of ${s.institution} for arranging this training.` },
    { kind: 'placeholder', text: 'Needs your input: add the names of any other people you want to thank, such as your parents, lecturers or colleagues.' },
  ];

  const chapters = (report.chapters || []).map((ch, ci) => {
    const parts = chapterParts(ch.title, ci);
    let tableNo = 0;
    const sections = ch.sections.map((sec, si) => {
      const number = `${ci + 1}.${si + 1}`;
      const blocks = [];
      if (sec.subsections) {
        tableNo += 1;
        const tn = `${ci + 1}.${tableNo}`;
        blocks.push({ type: 'p', kind: 'general', text: `Table ${tn} gives a short summary of my training activities for each week. The weeks are described one by one after the table.` });
        blocks.push(addTable(tn, 'Summary of my weekly activities', ['Week', 'Main activities', 'Number of tasks'],
          (report.logbook || []).map((w) => [`Week ${w.week}${w.dates ? `\n${w.dates}` : ''}`, w.rows.slice(0, 3).map((r) => r.text).join('; ') + (w.rows.length > 3 ? '; and others' : ''), String(w.rows.length)]),
          [18, 64, 18]));
        sec.subsections.forEach((sub, k) => {
          blocks.push({ type: 'h3', number: `${number}.${k + 1}`, title: sub.title });
          for (const p of sub.paragraphs) blocks.push({ type: 'p', kind: p.kind, text: p.text });
          if (!sub.paragraphs.length) blocks.push({ type: 'p', kind: 'placeholder', text: `Needs your input: no activities were recorded for ${sub.title}.` });
        });
      }
      for (const p of sec.paragraphs || []) blocks.push({ type: 'p', kind: p.kind, text: p.text });
      if (!blocks.length) blocks.push({ type: 'p', kind: 'placeholder', text: `Needs your input: add the content for "${stripNumber(sec.title)}".` });
      return { number, title: stripNumber(sec.title), blocks };
    });
    return { ...parts, number: ci + 1, sections };
  });

  const appendixTable = addTable('A.1', 'Weekly activity schedule', ['Week', 'Activity', 'My role'],
    (report.logbook || []).flatMap((w) => w.rows.map((r, i) => [i === 0 ? `Week ${w.week}${w.dates ? `\n${w.dates}` : ''}` : '', r.text, ROLE_TEXT[r.role] || r.role])),
    [18, 60, 22]);

  const allText = [
    ...chapters.flatMap((c) => c.sections.flatMap((x) => x.blocks.filter((b) => b.type === 'p').map((b) => b.text))),
    ...(report.abstract || []).map((p) => p.text), ...(report.logbook || []).flatMap((w) => w.rows.map((r) => r.text)), programme,
  ].join(' ');
  const abbreviations = Object.entries(ABBREVIATIONS).filter(([k]) => new RegExp(`\\b${k}\\b`).test(allText)).sort(([a], [b]) => a.localeCompare(b));

  return {
    meta: { title: `SIWES Report - ${s.full_name}`, author: s.full_name, organisation: t.organisation, period, weeksCount },
    cover,
    certification,
    acknowledgements,
    executiveSummary: (report.abstract || []).map((p) => ({ kind: p.kind, text: p.text })),
    chapters,
    tables,
    abbreviations,
    references: report.references || [],
    appendix: { title: 'Appendix A: Weekly Activity Schedule', table: appendixTable },
  };
}
