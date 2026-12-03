/**
 * `emv-tlv/decoders` used on its own, without the parser or the dictionary.
 * Rules: EMV 4.4 Book 3 §10.2 (AFL), §10.5 and Annex C3 (CVM List), Annex C1,
 * C2, C5, C6 and Table 15 (bitmaps); Book 4 Annex A2–A4.
 */
import { describe, it, expect } from 'vitest';
import {
  decodeAfl, decodeCvmList, decodeCvmResults, cvmMethod, cvmCondition, decodeBits,
  decodeAip, decodeAuc, decodeTvr, decodeTsi, decodeCid, decodeTerminalCapabilities, decodeAdditionalTerminalCapabilities,
  AIP_BITS, AUC_BITS, TVR_BITS, TSI_BITS, TERMINAL_CAPABILITIES_BITS, ADDITIONAL_TERMINAL_CAPABILITIES_BITS,
} from '../src/decoders/index.js';

const set = (entries: { label: string; set: boolean }[]) => entries.filter((e) => e.set).map((e) => e.label);

describe('structured decoders accept hex or bytes', () => {
  it('AFL', () => {
    expect(decodeAfl('08010100').summary).toBe('1 entry, 1 record to read, 0 used for offline data authentication');
    expect(decodeAfl(new Uint8Array([0x08, 0x01, 0x01, 0x00])).details).toEqual(['Entry 1: SFI 1, record 1, 0 for offline data authentication']);
    expect(decodeAfl('').problems[0]).toMatch(/Empty AFL/);
    expect(() => decodeAfl('080')).toThrow(/odd number of digits/);
  });
  it('CVM List exposes the amounts', () => {
    const r = decodeCvmList('000013880000271042031F03');
    expect(r.amountX).toBe(5000);
    expect(r.amountY).toBe(10000);
    expect(r.summary).toBe('2 CV Rules, X = 5000, Y = 10000');
    expect(decodeCvmList('0000000000000000').summary).toBe('No CV Rules (amounts only)');
    expect(decodeCvmList('00000000000000003F00').problems).toEqual(['Rule 1: CVM code 3F is not allowed in a CV Rule']);
  });
  it('CVM Results length', () => {
    expect(decodeCvmResults('1F00').problems).toEqual(['CVM Results are 3 bytes; got 2']);
  });
  it('cvmMethod ignores bits 8 and 7; cvmCondition names Table 44 codes', () => {
    expect(cvmMethod(0x42)).toBe('Enciphered PIN verified online');
    expect(cvmMethod(0x5e)).toBe('Signature (paper)');
    expect(cvmMethod(0x3f)).toBe('CVM 3F: not available for use in a CV Rule');
    expect(cvmCondition(0x00)).toBe('always');
    expect(cvmCondition(0x09)).toBe('if the transaction is in the application currency and over Y');
    expect(cvmCondition(0x10)).toBe('condition 10: RFU');
  });
});

describe('bitmap decoders', () => {
  it('each named decoder lists every named bit with its state', () => {
    expect(decodeAip('0000')).toHaveLength(AIP_BITS.length);
    expect(decodeAuc('0000')).toHaveLength(AUC_BITS.length);
    expect(decodeTvr('0000000000')).toHaveLength(TVR_BITS.length);
    expect(decodeTsi('0000')).toHaveLength(TSI_BITS.length);
    expect(decodeTerminalCapabilities('000000')).toHaveLength(TERMINAL_CAPABILITIES_BITS.length);
    expect(decodeAdditionalTerminalCapabilities('0000000000')).toHaveLength(ADDITIONAL_TERMINAL_CAPABILITIES_BITS.length);
    expect(decodeTvr('0000000000').every((e) => !e.set)).toBe(true);
  });
  it('AUC FF00: valid everywhere, no cashback', () => {
    expect(set(decodeAuc('FF00'))).toHaveLength(8);
    expect(set(decodeAuc('FFC0'))).toContain('b2 bit7: International cashback allowed');
  });
  it('TSI E800 (Book 3 Annex C6)', () => {
    expect(set(decodeTsi('E800'))).toEqual([
      'b1 bit8: Offline data authentication was performed',
      'b1 bit7: Cardholder verification was performed',
      'b1 bit6: Card risk management was performed',
      'b1 bit4: Terminal risk management was performed',
    ]);
  });
  it('CID 80: ARQC (Book 3 Table 15)', () => {
    expect(set(decodeCid('80'))).toEqual(['b1 Cryptogram type (b8-b7): ARQC', 'b1 Reason/advice code (b3-b1): No information given']);
  });
  it('a shorter value than the map only reads the bytes present', () => {
    expect(decodeTvr('80')).toHaveLength(8);
  });
  it('decodeBits works with a caller-supplied map and reports unnamed set bits', () => {
    const map = { bits: [{ byte: 1, bit: 8, meaning: 'first' }] };
    expect(set(decodeBits('C0', map))).toEqual([
      'b1 bit8: first',
      'b1 bit7: set, but not named in this dictionary (RFU, proprietary or kernel-specific)',
    ]);
  });
});
