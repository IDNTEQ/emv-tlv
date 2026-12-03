/**
 * Hex input handling, ported from the hosted tool's tests (findings I6 and C06).
 */
import { describe, it, expect } from 'vitest';
import { hexToBytes, bytesToHex, normalizeHex, isValidHex, cleanHexOrThrow, hexInputError, spaceBytes, EmvError } from '../src/index.js';

const rejects = (f: () => unknown) => { try { f(); return false; } catch { return true; } };

describe('hex input (I6)', () => {
  it('accepts separators, 0x prefixes and mixed case', () => {
    expect(bytesToHex(hexToBytes('0x9f 02:06,00-00_00\n00 12 34'))).toBe('9F0206000000001234');
    expect(normalizeHex('0x5A0112')).toBe('5A0112');
  });
  it('rejects a non-hex character instead of reading "1G" as 01', () => {
    expect(() => hexToBytes('1G')).toThrow(/not a hex digit/);
    expect(() => hexToBytes('ZZ')).toThrow(/not a hex digit/);
  });
  it('rejects an odd number of digits instead of left-padding', () => {
    expect(() => hexToBytes('ABC')).toThrow(/odd number of digits/);
  });
  it('throws EmvError', () => {
    expect(() => hexToBytes('ABC')).toThrow(EmvError);
    expect(() => cleanHexOrThrow('')).toThrow(EmvError);
  });
  it('empty input is an empty array', () => {
    expect(hexToBytes('').length).toBe(0);
  });
});

describe('C06: 0x is a token prefix only', () => {
  it('embedded or repeated prefixes are rejected, not repaired', () => {
    for (const bad of ['10x0', 'A0xB', '0x0xAB', 'AB0x', '0x', '12 0x', 'AB 0x0xCD']) {
      expect(rejects(() => hexToBytes(bad)), bad).toBe(true);
      expect(isValidHex(bad), bad).toBe(false);
      expect(rejects(() => cleanHexOrThrow(bad)), bad).toBe(true);
      expect(/^[0-9A-Fa-f]*$/.test(normalizeHex(bad)), `normalizeHex(${bad}) must not look valid`).toBe(false);
    }
    expect(hexInputError('A0xB')).toMatch(/0x is only allowed at the start/);
  });
  it('a prefixed token must be whole bytes (0xA 0xB is two values, not the byte AB)', () => {
    expect(rejects(() => hexToBytes('0xA 0xB'))).toBe(true);
    expect(hexInputError('0xA 0xB')).toMatch(/odd number of digits after 0x/);
  });
  it('valid prefixes and the supported separators still work', () => {
    expect(bytesToHex(hexToBytes('0x00 0x11'))).toBe('0011');
    expect(bytesToHex(hexToBytes('0X9F02 06'))).toBe('9F0206');
    expect(bytesToHex(hexToBytes('9f:02,06_00-01\n02\t03'))).toBe('9F020600010203');
    expect(bytesToHex(hexToBytes('0x0A,0x0B'))).toBe('0A0B');
    expect(bytesToHex(hexToBytes(''))).toBe('');
    // unprefixed groups may still split a byte ("ABC DEF" is ABCDEF)
    expect(bytesToHex(hexToBytes('ABC DEF'))).toBe('ABCDEF');
  });
});

describe('helpers', () => {
  it('hexInputError is null for valid or empty input', () => {
    expect(hexInputError('9F 02')).toBeNull();
    expect(hexInputError('')).toBeNull();
    expect(hexInputError('ABC')).toMatch(/odd number of digits \(3\)/);
  });
  it('cleanHexOrThrow returns upper case and names the value', () => {
    expect(cleanHexOrThrow('0x9f02 06')).toBe('9F0206');
    expect(() => cleanHexOrThrow('', 'PDOL')).toThrow(/PDOL is empty/);
    expect(() => cleanHexOrThrow('ABC', 'PDOL')).toThrow(/PDOL has an odd number of hex digits/);
  });
  it('spaceBytes', () => {
    expect(spaceBytes('9f0206')).toBe('9F 02 06');
    expect(spaceBytes('0x9F 02')).toBe('9F 02');
  });
  it('bytesToHex accepts number arrays and masks to a byte', () => {
    expect(bytesToHex([0x9f, 0x102])).toBe('9F02');
  });
});
