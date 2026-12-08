/**
 * @jest-environment node
 *
 * THE NOTE'S ORDER NUMBER (undo-fulfilment plan, U-8; the Note nudge, K-4).
 *
 * `orderNumberInNote` decides the {n} in the Adjust dialog's "Is {n} the order
 * number?" — and whether it is asked at all. The table is the plan's (UF-OC-16,
 * as amended by UF-G1-10 and UF-OCR-12): exactly ONE standalone run of 3 to 20
 * ASCII digits, where a run touching a letter, a digit or `_` is no run, a run
 * with a `.` or `,` separator is a number but not an order number, and runs of
 * 1-2 or 21+ digits neither nudge nor count toward "two". FR4-5 (UF-QA-3): a
 * run joined to another digit run by `-` or `/` (a date) neither nudges nor
 * counts either.
 */

import { orderNumberInNote } from '@/lib/inventory/order-number-in-note';

const TWENTY = '12345678901234567890';
const TWENTY_ONE = '123456789012345678901';

describe('orderNumberInNote — the plan table (UF-OC-16)', () => {
  it.each<[string, string | null]>([
    ['1041', '1041'],
    ['#1041', '1041'],
    ['order #1041', '1041'],
    // "x2" is attached to a letter, so it is not a token.
    ['x2 1041', '1041'],
    ['1041.', '1041'],
    ['TIRZ 30mg 1041', '1041'],
    ['1 damaged 1041', '1041'],
    ['1041 and 1042', null],
    ['1 damaged', null],
    ['12', null],
    ['100.00', null],
    [`a ${TWENTY_ONE} run`, null],
    ['', null],
    // It touches a letter.
    ['order1041', null],
  ])('%j → %j', (note, expected) => {
    expect(orderNumberInNote(note)).toBe(expected);
  });
});

describe('orderNumberInNote — the length bar (UF-OCR-12)', () => {
  it('a 20-digit run is a candidate', () => {
    expect(TWENTY).toHaveLength(20);
    expect(orderNumberInNote(TWENTY)).toBe(TWENTY);
    expect(orderNumberInNote(`order #${TWENTY}`)).toBe(TWENTY);
  });

  it('a 21-digit run is not, and does not count toward "two"', () => {
    expect(TWENTY_ONE).toHaveLength(21);
    expect(orderNumberInNote(TWENTY_ONE)).toBeNull();
    expect(orderNumberInNote(`${TWENTY_ONE} 1041`)).toBe('1041');
  });

  it('three digits are the floor; 1-2 digit runs do not count toward "two"', () => {
    expect(orderNumberInNote('104')).toBe('104');
    expect(orderNumberInNote('12 104')).toBe('104');
    expect(orderNumberInNote('1 12 1041')).toBe('1041');
  });
});

describe('orderNumberInNote — the boundaries', () => {
  it.each<[string, string | null]>([
    // A digit, a letter or `_` attached on either side: no token.
    ['1041a', null],
    ['1041_', null],
    ['_1041', null],
    ['SKU12345 1041', '1041'],
    // Anything else is a boundary.
    ['(1041)', '1041'],
    // A `/` or `-` with no digit across it is a boundary too (FR4-5: with one, a compound, below).
    ['1041/', '1041'],
    ['a/1041', '1041'],
    ['SKU-1041', '1041'],
    ['order:1041!', '1041'],
    ['é1041', '1041'],
    ['  1041  ', '1041'],
    // A separator followed by digits makes one token, never an order number.
    ['1,041', null],
    ['1.041 and 2042', '2042'],
    ['TIRZ 2.5mg 1041', '1041'],
    // Two plausible numbers: no guess.
    ['#1041 #1041', null],
  ])('%j → %j', (note, expected) => {
    expect(orderNumberInNote(note)).toBe(expected);
  });
});

describe('orderNumberInNote — a list of numbers in one token (FR1-7, UF-CR-6a)', () => {
  it.each<[string, string | null]>([
    // Every part 3+ digits: a list, so two or more on its own.
    ['1041,1042', null],
    ['1041,1042 1043', null],
    ['1043 1041,1042', null],
    ['1041.1042', null],
    ['#1041,1042,1043', null],
    ['100,000 for 1041', null],
    // Any part under 3 digits: one number with a separator, not counted.
    ['100.00 1043', '1043'],
    ['1,041 1043', '1043'],
    ['1041.5 1043', '1043'],
    // Attached to a letter: no token at all, so not a list either.
    ['x1041,1042 1043', '1043'],
  ])('%j → %j', (note, expected) => {
    expect(orderNumberInNote(note)).toBe(expected);
  });
});

describe('orderNumberInNote — a compound joined by `-` or `/` (FR4-5, UF-QA-3)', () => {
  it.each<[string, string | null]>([
    // A date: every part is joined to a digit run, so none is a candidate.
    ['damaged 2026-12-07', null],
    ['dropped 12/07/2026', null],
    ['2026-12-07', null],
    // ... and none counts toward "two": the one order number beside it still nudges.
    ['2026-12-07 order 1041', '1041'],
    ['order 1041 on 12/07/2026', '1041'],
    // A compound of two runs is a compound too. `1041/2` nudged 1041 before FR4-5.
    ['1041-2', null],
    ['1041/2', null],
    ['1041-2 1043', '1043'],
    // A bare 4-digit year is NOT excluded: real order numbers reach #2026.
    ['2026', '2026'],
    ['recount 2026', '2026'],
    // A joiner with a space across it joins nothing.
    ['1041 - 2', '1041'],
    ['1041 / 2026', null],
  ])('%j → %j', (note, expected) => {
    expect(orderNumberInNote(note)).toBe(expected);
  });
});
