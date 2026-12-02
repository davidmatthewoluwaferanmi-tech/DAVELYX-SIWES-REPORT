import { describe, expect, it } from 'vitest';
import { identityChanged, validateOrder } from '../../server/order.js';
import { VALID_ORDER } from './fixtures.js';


describe('order validation', () => {
  it('accepts a complete order and normalises it', () => {
    const { order, warnings } = validateOrder(VALID_ORDER, { product: 'report' });
    expect(order.weeks.map((w) => w.week)).toEqual([1, 2]);
    expect(order.weeks[0].activities[1]).toEqual({ id: 'w1a2', text: 'Crimped and tested Cat6 cables', role: 'performed' });
    expect(warnings).toEqual([]);
  });

  it('requires consent, identity, dates and at least one real activity', () => {
    try {
      validateOrder({ consent: false, weeks: [] }, { product: 'report' });
      throw new Error('should fail');
    } catch (error) {
      expect(error.status).toBe(422);
      const fields = error.details.map((d) => d.field);
      for (const f of ['full_name', 'matric_no', 'institution', 'department', 'organisation', 'location', 'start_date', 'end_date', 'weeks', 'consent']) expect(fields).toContain(f);
    }
  });

  it('requires each activity to state performed / assisted / observed / learned', () => {
    const bad = structuredClone(VALID_ORDER);
    bad.weeks[0].activities[0].role = 'did it';
    expect(() => validateOrder(bad, { product: 'report' })).toThrow(/correct/);
  });

  it('rejects duplicate weeks and an end date before the start', () => {
    const bad = structuredClone(VALID_ORDER);
    bad.weeks[1].week = 1;
    bad.training.end_date = '2026-05-01';
    try { validateOrder(bad, { product: 'report' }); } catch (e) {
      expect(e.details.map((d) => d.message).join(' ')).toMatch(/appears twice/);
      expect(e.details.map((d) => d.field)).toContain('end_date');
    }
  });

  it('warns about possible patient/confidential data and about missing references', () => {
    const o = structuredClone(VALID_ORDER);
    o.weeks[0].activities.push({ text: 'Recorded vitals for patient name Mrs. Bisi, hospital no: 44521', role: 'assisted' });
    o.references = [];
    const { warnings } = validateOrder(o, { product: 'report' });
    expect(warnings.join(' ')).toMatch(/patient or client/);
    expect(warnings.join(' ')).toMatch(/hospital\/case number/);
    expect(warnings.join(' ')).toMatch(/will not invent any/);
  });

  it('strips control characters and caps lengths', () => {
    const o = structuredClone(VALID_ORDER);
    o.student.full_name = 'Ada\u0000eze\u0007 Okafor' + 'x'.repeat(500);
    const { order } = validateOrder(o, { product: 'slides' });
    expect(order.student.full_name.startsWith('Adaeze Okafor')).toBe(true);
    expect(order.student.full_name.length).toBe(120);
  });

  it('detects identity changes (ignoring case and spacing)', () => {
    const a = VALID_ORDER.student;
    expect(identityChanged(a, { ...a, full_name: ' adaeze  OKAFOR ' })).toBe(false);
    expect(identityChanged(a, { ...a, matric_no: 'CSC/2021/046' })).toBe(true);
  });
});
