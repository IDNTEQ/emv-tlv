/**
 * Vectors worked by hand from the coding rules in the public EMVCo books.
 * Each test names the book and section whose rule it checks; the expected
 * values follow from that rule, not from the code under test.
 */
import { describe, it, expect } from 'vitest';
import { parseTlv, parseDol, encodeLength, serializeTlv, bytesToHex } from '../src/index.js';
import { emvDictionary } from '../src/tags/index.js';
import { decodeAfl, decodeAip, decodeTvr, decodeCvmResults, decodeTerminalCapabilities } from '../src/decoders/index.js';

const set = (entries: { label: string; set: boolean }[]) => entries.filter((e) => e.set).map((e) => e.label);

describe('EMV 4.4 Book 3 Annex B1: tag field', () => {
  it('b5–b1 = 11111 in the first byte: the tag number continues in the next byte', () => {
    // 9F = 1001 1111: b5–b1 all set, so 9F02 is one two-byte tag.
    expect(parseTlv('9F020100').nodes[0]).toMatchObject({ tag: '9F02', length: 1, valueHex: '00' });
  });
  it('b8 = 1 in a subsequent byte: one more tag byte follows', () => {
    // DF 81 0C: 81 has b8 set, 0C does not, so the tag is three bytes.
    expect(parseTlv('DF810C0102').nodes[0]).toMatchObject({ tag: 'DF810C', length: 1, valueHex: '02' });
  });
  it('b6 of the first byte = 1: constructed data object (its value is BER-TLV)', () => {
    // BF0C: BF = 1011 1111, b6 set. 9F0C: 9F = 1001 1111, b6 clear.
    const r = parseTlv('BF0C039F0100');
    expect(r.nodes[0]).toMatchObject({ tag: 'BF0C', constructed: true });
    expect(r.nodes[0]!.children![0]).toMatchObject({ tag: '9F01', constructed: false, length: 0 });
    expect(parseTlv('9F0C0100').nodes[0]!.constructed).toBe(false);
  });
});

describe('EMV 4.4 Book 3 Annex B2: length field', () => {
  it('0–127: one byte; 128–255: 81 then one byte; 256–65535: 82 then two bytes', () => {
    expect(encodeLength(0)).toBe('00');
    expect(encodeLength(127)).toBe('7F');
    expect(encodeLength(128)).toBe('8180');
    expect(encodeLength(255)).toBe('81FF');
    expect(encodeLength(256)).toBe('820100');
    expect(encodeLength(65535)).toBe('82FFFF');
  });
  it('a 176-byte certificate value (81 B0) and a 256-byte value (82 0100) parse with their full length', () => {
    const cert = parseTlv('9F4681B0' + 'AB'.repeat(176));
    expect(cert.error).toBeUndefined();
    expect(cert.nodes[0]).toMatchObject({ tag: '9F46', length: 176, size: 4 + 176 });
    const big = parseTlv('90820100' + '00'.repeat(256));
    expect(big.nodes[0]).toMatchObject({ tag: '90', length: 256, size: 4 + 256 });
    expect(serializeTlv(big.nodes)).toBe('90820100' + '00'.repeat(256));
  });
});

describe('EMV 4.4 Book 3 Annex B: 00 bytes before, between and after data objects have no meaning', () => {
  it('they are skipped, and trailing filler is reported', () => {
    const r = parseTlv('00005F340101005F2A02097800');
    expect(r.error).toBeUndefined();
    expect(r.nodes.map((n) => [n.tag, n.offset])).toEqual([['5F34', 2], ['5F2A', 7]]);
    expect(r.trailingPadding).toBe('00');
  });
});

describe('EMV 4.4 Book 3 §5.4: Data Object List', () => {
  it('each entry is a tag and a one-byte length, with no value', () => {
    // A CDOL1 asking for amount (6), other amount (6), terminal country (2), TVR (5),
    // currency (2), date (3), type (1), unpredictable number (4): 29 bytes of data.
    const r = parseDol('9F02069F03069F1A0295055F2A029A039C019F3704', { dictionary: emvDictionary });
    expect(r.nodes.reduce((s, n) => s + n.length, 0)).toBe(29);
    expect(r.nodes.map((n) => n.name)).toEqual([
      'Amount, Authorised (Numeric)', 'Amount, Other (Numeric)', 'Terminal Country Code', 'Terminal Verification Results (TVR)',
      'Transaction Currency Code', 'Transaction Date', 'Transaction Type', 'Unpredictable Number (UN)',
    ]);
  });
});

describe('EMV 4.4 Book 1 §11.3.4: FCI returned by SELECT of the PSE', () => {
  it('6F holds 84 (DF name) and A5 (proprietary template) with 88 (SFI of the directory) and 5F2D (language)', () => {
    const r = parseTlv('6F1A840E315041592E5359532E4444463031A5088801025F2D02656E', { dictionary: emvDictionary });
    const fci = r.nodes[0]!;
    expect(fci.children!.map((n) => n.tag)).toEqual(['84', 'A5']);
    expect(fci.children![0]!.valueHex).toBe(bytesToHex(Array.from('1PAY.SYS.DDF01', (c) => c.charCodeAt(0))));
    expect(fci.children![1]!.children!.map((n) => [n.tag, n.valueHex])).toEqual([['88', '02'], ['5F2D', '656E']]);
  });
});

describe('EMV 4.4 Book 3 §6.5.8: GET PROCESSING OPTIONS response', () => {
  it('format 1 (80): AIP then AFL with no tags, so 80 is primitive', () => {
    const r = parseTlv('800E1C00080101001001020118010200');
    const v = r.nodes[0]!.valueHex;
    expect(r.nodes[0]).toMatchObject({ tag: '80', constructed: false, length: 14 });
    // AIP 1C00 per Book 3 Annex C1: b1 bits 5, 4, 3
    expect(set(decodeAip(v.slice(0, 4)))).toEqual([
      'b1 bit5: Cardholder verification is supported',
      'b1 bit4: Terminal risk management is to be performed',
      'b1 bit3: Issuer authentication is supported',
    ]);
    // AFL per Book 3 §10.2: SFI 1 rec 1; SFI 2 rec 1–2 (1 for ODA); SFI 3 rec 1–2
    expect(decodeAfl(v.slice(4)).summary).toBe('3 entries, 5 records to read, 1 used for offline data authentication');
  });
  it('format 2 (77): the same data as tagged objects 82 and 94', () => {
    const r = parseTlv('770E8202190094080801010010010201', { dictionary: emvDictionary });
    const [aip, afl] = r.nodes[0]!.children!;
    expect(aip!.name).toBe('Application Interchange Profile (AIP)');
    expect(afl!.decoded).toBe('2 entries, 3 records to read, 1 used for offline data authentication');
    // 1900: b1 bit5 (cardholder verification), bit4 (terminal risk management), bit1 (CDA)
    expect(set(aip!.bitmap!)).toEqual([
      'b1 bit5: Cardholder verification is supported',
      'b1 bit4: Terminal risk management is to be performed',
      'b1 bit1: CDA supported',
    ]);
  });
});

describe('EMV 4.4 Book 3 Annex C5: Terminal Verification Results', () => {
  it('byte 4 bit 8 is "Transaction exceeds floor limit"; byte 1 bit 8 "Offline data authentication was not performed"', () => {
    expect(set(decodeTvr('8000008000'))).toEqual([
      'b1 bit8: Offline data authentication was not performed',
      'b4 bit8: Transaction exceeds floor limit',
    ]);
  });
});

describe('EMV 4.4 Book 4 Annex A2: Terminal Capabilities', () => {
  it('E0 08 C8: manual, stripe and chip; no CVM required; SDA, DDA, CDA', () => {
    expect(set(decodeTerminalCapabilities('E008C8'))).toEqual([
      'b1 bit8: Card data input: manual key entry',
      'b1 bit7: Card data input: magnetic stripe',
      'b1 bit6: Card data input: IC with contacts',
      'b2 bit4: CVM: no CVM required',
      'b3 bit8: Security: SDA',
      'b3 bit7: Security: DDA',
      'b3 bit4: Security: CDA',
    ]);
  });
});

describe('EMV 4.4 Book 4 Annex A4 with Book 3 Annex C3: CVM Results', () => {
  it('1E 03 00: signature, if the terminal supports the CVM, result unknown', () => {
    expect(decodeCvmResults('1E0300').details).toEqual([
      'CVM performed (1E): Signature (paper)',
      'Condition (03): if the terminal supports the CVM',
      'Result (00): unknown (for example online PIN: the issuer decides)',
    ]);
  });
});
