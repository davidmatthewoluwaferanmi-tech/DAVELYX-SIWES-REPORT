-- More private file kinds:
--   reference_template    administrator's official default report template (structure only)
--   student_instructions  a lecturer/department instruction document uploaded by the student
--   supporting_document   the student's own notes, organisation details or existing report
alter table siwes.files drop constraint if exists files_kind_check;
alter table siwes.files add constraint files_kind_check check (kind in (
  'logbook', 'report_template', 'slides_template', 'student_instructions', 'supporting_document',
  'reference_report', 'reference_slides', 'reference_instructions', 'reference_template',
  'output_docx', 'output_pdf', 'output_pptx'));
