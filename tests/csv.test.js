import { describe, expect, it } from 'vitest';
import { codesToCsv, csvField } from '../assets/js/siwes-csv.js';

describe('code CSV export', () => {
  it('produces a quoted CSV with a header row and product names', () => {
    const csv = codesToCsv([{ code: 'RPT-AAAAA-BBBBB-CCCCC-DDDDD', product: 'report', reportCredits: 1, slidesCredits: 0 }], 'Launch');
    const lines = csv.replace('﻿', '').trim().split('\r\n');
    expect(lines[0]).toBe('"Access code","Product","Report credits","Slide credits","Batch"');
    expect(lines[1]).toBe('"RPT-AAAAA-BBBBB-CCCCC-DDDDD","Technical Report","1","0","Launch"');
  });
  it('neutralises spreadsheet formula injection and escapes quotes', () => {
    expect(csvField('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`);
    expect(csvField('@cmd')).toBe(`"'@cmd"`);
    expect(csvField('-1+1')).toBe(`"'-1+1"`);
  });
});
