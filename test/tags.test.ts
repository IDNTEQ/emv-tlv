/**
 * The EMV dictionary (`emv-tlv/tags`): names, field rules, value decoding and
 * bitmaps. Ported from the hosted tool's test suite; test names keep the
 * review finding IDs they were written for.
 *
 * Expected readings are worked out by hand from the cited tables (EMV 4.4
 * Book 3 §10.2, Annex A, Annex C1–C6, Table 15; Book 4 Annex A2–A4; EMV
 * Contactless Book C-3 Annex A.2), never taken from the code under test.
 */
import { describe, it, expect } from 'vitest';
import { parseTlv, tlvIsClean, tlvToText, TLV_SAMPLE, type TlvNode } from '../src/index.js';
import { emvDictionary, EMV_TAGS, UNIQUE_TAGS, lookupTag, decodeTagValue, decodeBitmap, type TagDef } from '../src/tags/index.js';

const parse = (hex: string) => parseTlv(hex, { dictionary: emvDictionary });
const all = (nodes: TlvNode<TagDef>[]): TlvNode<TagDef>[] => nodes.flatMap((n) => [n, ...all(n.children ?? [])]);
const one = (hex: string, tag: string) => all(parse(hex).nodes).find((n) => n.tag === tag)!;
const find = (nodes: TlvNode<TagDef>[], tag: string) => all(nodes).find((n) => n.tag === tag);
const setBits = (n: TlvNode) => (n.bitmap ?? []).filter((b) => b.set).map((b) => b.label);

// ---------- H03 ----------
describe('H03: EMV field rules are checked, separately from BER validity', () => {
  it('dictionary length ranges are enforced (4F0101)', () => {
    const n = one('4F0101', '4F');
    expect(n.warning).toMatch(/Length 1 is not valid for tag 4F \(expected 5 to 16 bytes\)/);
    expect(tlvIsClean(parse('4F0101'))).toBe(true); // BER is fine
    expect(one('4F05A000000003', '4F').warning).toBeUndefined();
    expect(one('5F2D09656E70746573646566', '5F2D').warning).toMatch(/expected 2 to 8 bytes/);
  });
  it('empty values are checked (9500)', () => {
    expect(one('9500', '95').warning).toMatch(/Empty value: tag 95 needs 5 bytes/);
    expect(one('9400', '94').warning).toMatch(/Empty value: tag 94 cannot be empty/);
    expect(one('8300', '83').warning).toBeUndefined(); // GPO with an empty PDOL is normal
  });
  it('numeric codes need a leading 0 digit before lookup (5F2A 1986)', () => {
    const r = parse('5F2A0219869F0206000000002550');
    const cur = r.nodes[0]!;
    expect(cur.warning).toMatch(/Not a valid 3-digit currency code: 1986/);
    expect(cur.decoded).toBeUndefined();
    // no currency is applied to the amount
    expect(r.nodes[1]!.decoded).toBe('2550 minor units (decimal places depend on the currency)');
    expect(one('5F2A020986', '5F2A').decoded).toBe('986 (BRL)');
    expect(one('9F1A020076', '9F1A').decoded).toBe('076 (Brazil)');
    expect(one('5F28021076', '5F28').warning).toMatch(/country code/);
    expect(one('5F2802099A', '5F28').warning).toMatch(/Not a valid numeric \(BCD\) country code/);
    expect(one('5F2A020999', '5F2A').decoded).toBe("999 (not in this tool's code list)");
    // the valid currency formats the amount
    expect(parse('5F2A0209869F0206000000002550').nodes[1]!.decoded).toBe('25.50 BRL (minor units: 2550)');
  });
  it('PAN: at most 19 digits, F padding only at the end', () => {
    expect(one('5A0A1234567890123456789F', '5A').decoded).toBe('1234567890123456789');
    expect(one('5A0A12345678901234567890', '5A').warning).toMatch(/20 digits; at most 19/);
    expect(one('5A0412F45678', '5A').warning).toMatch(/digits, then F padding only/);
  });
  it('Track 2 expiry month and times are validated', () => {
    expect(one('570C4000000000000002D2813201', '57').warning).toMatch(/month 13, not 01–12/);
    expect(one('570C4000000000000002D2812201', '57').decoded).toBe('PAN 4000000000000002 · expiry 2812 · service 201');
    expect(one('9F2103235959', '9F21').decoded).toBe('23:59:59');
    expect(one('9F2103246000', '9F21').warning).toMatch(/Not a valid HHMMSS time/);
  });
  it('AFL entries follow Book 3 §10.2', () => {
    const ok = one('940C080101001001020118010200', '94');
    expect(ok.warning).toBeUndefined();
    expect(ok.decoded).toBe('3 entries, 5 records to read, 1 used for offline data authentication');
    expect(ok.details).toEqual([
      'Entry 1: SFI 1, record 1, 0 for offline data authentication',
      'Entry 2: SFI 2, records 1–2, 1 for offline data authentication',
      'Entry 3: SFI 3, records 1–2, 0 for offline data authentication',
    ]);
    expect(one('940410020101', '94').warning).toMatch(/last record 1 is before first record 2/);
    expect(one('940408010102', '94').warning).toMatch(/2 records for offline data authentication, but the range has only 1/);
    expect(one('940400010100', '94').warning).toMatch(/SFI 0 is outside 1–30/);
    expect(one('9404F8010100', '94').warning).toMatch(/SFI 31 is outside 1–30/);
    expect(one('940409010100', '94').warning).toMatch(/low bits are 001/);
    expect(one('940408000000', '94').warning).toMatch(/first record 0/);
    expect(one('9403080101', '94').warning).toMatch(/not a multiple of 4/);
  });
  it('CVM List structure: amounts, then whole 2-byte rules', () => {
    expect(one('8E0400000000', '8E').warning).toMatch(/needs at least Amount X and Amount Y/);
    expect(one('8E09000000000000000042', '8E').warning).toMatch(/1 bytes of rules, not a whole number/);
    expect(one('8E0A00000000000000008203', '8E').warning).toMatch(/Rule 1: byte 1 bit 8 is set; it is RFU/);
    expect(one('8E0800000000000000000', '8E')).toBeUndefined(); // odd hex: the whole input is refused
  });
});

describe('value decoding', () => {
  it('I22: dates are range-checked; the century is asserted only for YY < 50', () => {
    expect(parse('9A03251231').nodes[0]!.decoded).toBe('2025-12-31');
    expect(parse('9A03240229').nodes[0]!.decoded).toBe('2024-02-29');
    const bad = parse('9A03991332').nodes[0]!;
    expect(bad.decoded).toBeUndefined();
    expect(bad.warning).toMatch(/Not a valid YYMMDD date/);
    expect(parse('9A03250230').nodes[0]!.warning).toMatch(/Not a valid YYMMDD date/);
    expect(parse('9A03991231').nodes[0]!.decoded).toBe('99-12-31 (YY-MM-DD; the century is not encoded)');
  });
  it('I22: an amount has no decimal point unless the currency is known', () => {
    expect(parse('9F0206000000000100').nodes[0]!.decoded).toBe('100 minor units (decimal places depend on the currency)');
    const jpy = parse('9F02060000000001005F2A020392');
    expect(jpy.nodes[0]!.decoded).toBe('100 JPY (minor units: 100)');
    const usd = parse('9F02060000000012345F2A020840');
    expect(usd.nodes[0]!.decoded).toBe('12.34 USD (minor units: 1234)');
    expect(parse('9F02060000000000055F2A020986').nodes[0]!.decoded).toBe('0.05 BRL (minor units: 5)');
    // two different currencies in one input: do not guess
    expect(parse('9F02060000000012345F2A0208405F2A020978').nodes[0]!.decoded).toMatch(/^1234 minor units/);
  });
  it('renders currency and country codes', () => {
    expect(tlvToText(parse('5F2A020840').nodes)).toContain('840 (USD)');
    expect(parse('9F1A020076').nodes[0]!.decoded).toBe('076 (Brazil)');
  });
  it('transaction type 9C uses the ISO 8583 processing-code list', () => {
    expect(parse('9C0100').nodes[0]!.decoded).toBe('00 (goods and services)');
    expect(parse('9C0150').nodes[0]!.decoded).toBe('50 (not in this list; network-specific)');
  });
  it('I-C3: invalid BCD and malformed fields get a warning, not a value', () => {
    const amt = parse('9F0206000000001A00').nodes[0]!;
    expect(amt.decoded).toBeUndefined();
    expect(amt.warning).toMatch(/numeric \(BCD\) amount/);
    const country = parse('5F2802084A').nodes[0]!;
    expect(country.decoded).toBeUndefined();
    expect(country.warning).toMatch(/country code/);
    const pan = parse('5A021A2F').nodes[0]!;
    expect(pan.decoded).toBeUndefined();
    expect(pan.warning).toMatch(/compressed-numeric PAN/);
    expect(parse('5A084000000000000002').nodes[0]!.decoded).toBe('4000000000000002');
    expect(parse('5A0840000000000002FF').nodes[0]!.decoded).toBe('40000000000002');
    const t2 = parse('570212D3').nodes[0]!;
    expect(t2.decoded).toBeUndefined();
    expect(t2.warning).toMatch(/Track 2 data is incomplete/);
    expect(parse('57134000000000000002D25122011234567890123F').nodes[0]!.decoded).toBe('PAN 4000000000000002 · expiry 2512 · service 201 · discretionary 1234567890123');
  });
  it('I-C3: a fixed-length tag with the wrong length is flagged', () => {
    const tvr = parse('950180').nodes[0]!;
    expect(tvr.warning).toMatch(/Length 1 is not valid for tag 95 \(expected 5 bytes\)/);
    expect(parse('95050000000000').nodes[0]!.warning).toBeUndefined();
  });
  it('I-C20: public-key exponents are 1 or 3 bytes, not a 1–3 range', () => {
    expect(lookupTag('9F32')!.length).toBe('1 or 3');
    expect(lookupTag('9F47')!.length).toBe('1 or 3');
    expect(parse('9F320103').nodes[0]!.warning).toBeUndefined();
    expect(parse('9F3203010001').nodes[0]!.warning).toBeUndefined();
    expect(parse('9F32020101').nodes[0]!.warning).toMatch(/expected 1 or 3 bytes/);
  });
  it('I-C17: Application Preferred Name uses the Issuer Code Table Index when present', () => {
    expect(find(parse('9F1101019F1201E9').nodes, '9F12')!.decoded).toBe('é (ISO/IEC 8859-1, from tag 9F11)');
    const alone = parse('9F1201E9').nodes[0]!;
    expect(alone.decoded).toBe('.');
    expect(alone.warning).toMatch(/non-ASCII/);
    const ascii = parse('9F120443415244').nodes[0]!;
    expect(ascii.decoded).toBe('CARD');
    expect(ascii.warning).toBeUndefined();
  });
  it('Issuer Application Data (9F10) is shown raw: its layout is proprietary', () => {
    const n = one('9F100706010A03A00002', '9F10');
    expect(n.name).toBe('Issuer Application Data (IAD)');
    expect(n.decoded).toBeUndefined();
    expect(n.details).toBeUndefined();
    expect(n.warning).toBeUndefined();
    expect(one('9F1021' + '00'.repeat(33), '9F10').warning).toMatch(/expected 1 to 32 bytes/);
  });
  it('annotated text export includes the detail lines', () => {
    expect(tlvToText(parse('940408010100').nodes)).toContain('    - Entry 1: SFI 1, record 1, 0 for offline data authentication');
  });
});

describe('bitmaps (EMV 4.4 Book 3)', () => {
  it('I5: CID per Table 15: type b8-b7, advice b4, reason code b3-b1', () => {
    const labels = (hex: string) => setBits(parse('9F2701' + hex).nodes[0]!);
    expect(labels('80')).toEqual(['b1 Cryptogram type (b8-b7): ARQC', 'b1 Reason/advice code (b3-b1): No information given']);
    expect(labels('40')[0]).toBe('b1 Cryptogram type (b8-b7): TC');
    expect(labels('00')[0]).toBe('b1 Cryptogram type (b8-b7): AAC');
    expect(labels('C0')[0]).toBe('b1 Cryptogram type (b8-b7): RFU');
    expect(labels('08')).toContain('b1 bit4: Advice required');
    expect(labels('88')).toEqual(expect.arrayContaining(['b1 Cryptogram type (b8-b7): ARQC', 'b1 bit4: Advice required']));
    // bit 5 is payment-system-specific, not "advice required"
    expect(labels('90').some((l) => /Advice required/.test(l))).toBe(false);
    expect(labels('90')).toContain('b1 bit5: Payment System-specific cryptogram (b5)');
    expect(labels('01')[1]).toBe('b1 Reason/advice code (b3-b1): Service not allowed');
    expect(labels('02')[1]).toBe('b1 Reason/advice code (b3-b1): PIN Try Limit exceeded');
    expect(labels('03')[1]).toBe('b1 Reason/advice code (b3-b1): Issuer authentication failed');
    expect(labels('05')[1]).toBe('b1 Reason/advice code (b3-b1): RFU');
  });
  it('I21: TVR includes the bits added up to EMV 4.4', () => {
    const labels = (hex: string) => setBits(parse('9505' + hex).nodes[0]!);
    expect(labels('0200000000')).toEqual(['b1 bit2: SDA selected']);
    expect(labels('0100000000')).toEqual(['b1 bit1: XDA selected']);
    expect(labels('0000000100')).toEqual(['b4 bit1: XDA signature verification failed']);
    expect(labels('0000000004')).toEqual(['b5 bit3: CA ECC key missing']);
    expect(labels('0000000002')).toEqual(['b5 bit2: ECC key recovery failed']);
    expect(labels('0002000000')).toEqual(['b2 bit2: Biometric performed and successful']);
    expect(labels('8000000000')).toEqual(['b1 bit8: Offline data authentication was not performed']);
    expect(labels('0000008000')).toEqual(['b4 bit8: Transaction exceeds floor limit']);
    expect(labels('0000000040')).toEqual(['b5 bit7: Issuer authentication failed']);
    // every one of the 40 TVR bits is either named or RFU-reported: none is silently dropped
    expect(labels('FFFFFFFFFF')).toHaveLength(40);
    expect(labels('0004000000')[0]).toMatch(/b2 bit3: set, but not named/); // RFU in Book 3
  });
  it('I-C12: AIP has XDA; contactless-reserved bits are labelled kernel-dependent', () => {
    const labels = (hex: string) => setBits(parse('8202' + hex).nodes[0]!);
    expect(labels('8000')).toEqual(['b1 bit8: XDA supported']);
    expect(labels('4000')).toEqual(['b1 bit7: SDA supported']);
    expect(labels('0100')).toEqual(['b1 bit1: CDA supported']);
    expect(labels('5C00')).toEqual(['b1 bit7: SDA supported', 'b1 bit5: Cardholder verification is supported', 'b1 bit4: Terminal risk management is to be performed', 'b1 bit3: Issuer authentication is supported']);
    expect(labels('0200')).toEqual(['b1 bit2: Reserved for the EMV Contactless Specifications (kernel-dependent)']);
    expect(labels('0080')).toEqual(['b2 bit8: Reserved for the EMV Contactless Specifications (kernel-dependent)']);
  });
  it('I-C11: TTQ bits that are not in the dictionary are reported, not dropped', () => {
    const labels = setBits(parse('9F66040000C000').nodes[0]!);
    expect(labels).toHaveLength(2);
    expect(labels[0]).toMatch(/^b3 bit8: set, but not named/);
    expect(labels[1]).toMatch(/^b3 bit7: set, but not named/);
    expect(setBits(parse('9F660480000000').nodes[0]!)).toEqual(['b1 bit8: Mag-stripe mode supported']);
    expect(setBits(parse('9F660400200000').nodes[0]!)).toEqual(['b2 bit6: (Contact chip) Offline PIN supported']);
  });
  it('decodeBitmap reads a bare value by tag', () => {
    expect(decodeBitmap('9B', 'E800')!.filter((b) => b.set).map((b) => b.label)).toEqual([
      'b1 bit8: Offline data authentication was performed',
      'b1 bit7: Cardholder verification was performed',
      'b1 bit6: Card risk management was performed',
      'b1 bit4: Terminal risk management was performed',
    ]);
    expect(decodeBitmap('9F02', '000000000100')).toBeUndefined();
  });
});

describe('M04: capability bitmaps (Book 4 Annex A2/A3), CTQ (Book C-3 A.2)', () => {
  const one9 = (hex: string, tag: string) => setBits(one(hex, tag));
  it('9F33 E0F8C8', () => {
    expect(one9('9F3303E0F8C8', '9F33')).toEqual([
      'b1 bit8: Card data input: manual key entry',
      'b1 bit7: Card data input: magnetic stripe',
      'b1 bit6: Card data input: IC with contacts',
      'b2 bit8: CVM: plaintext PIN for ICC verification',
      'b2 bit7: CVM: enciphered PIN for online verification',
      'b2 bit6: CVM: signature (paper)',
      'b2 bit5: CVM: enciphered PIN for offline verification (RSA; before EMV 4.4 simply "enciphered PIN for offline verification")',
      'b2 bit4: CVM: no CVM required',
      'b3 bit8: Security: SDA',
      'b3 bit7: Security: DDA',
      'b3 bit4: Security: CDA',
    ]);
  });
  it('9F40 6000F0A001: attendant print and display only', () => {
    expect(one9('9F40056000F0A001', '9F40')).toEqual([
      'b1 bit7: Transaction type: goods',
      'b1 bit6: Transaction type: services',
      'b3 bit8: Data input: numeric keys',
      'b3 bit7: Data input: alphabetic and special characters keys',
      'b3 bit6: Data input: command keys',
      'b3 bit5: Data input: function keys',
      'b4 bit8: Data output: print or electronic, attendant',
      'b4 bit6: Data output: display, attendant',
      'b5 bit1: Code table 1',
    ]);
    expect(lookupTag('9F40')!.length).toBe('5');
  });
  it('9F6C CTQ, labelled with the kernels it applies to', () => {
    expect(one9('9F6C028000', '9F6C')).toEqual(['b1 bit8: Online PIN required (Book C-3 / C-7)']);
    expect(one9('9F6C020080', '9F6C')).toEqual(['b2 bit8: Consumer device CVM performed (Book C-3 / C-7)']);
    expect(one9('9F6C020100', '9F6C')[0]).toMatch(/^b1 bit1: set, but not named/);
    expect(lookupTag('9F6C')!.description).toMatch(/other kernels and schemes do not use this tag the same way/);
  });
});

describe('M04: CVM List (8E) and CVM Results (9F34), Book 3 Annex C3 / Book 4 Annex A4', () => {
  it('a CVM List: online PIN, then signature, then no CVM, each "if the terminal supports the CVM"', () => {
    const n = one('8E0E000000000000000042031E031F03', '8E');
    expect(n.warning).toBeUndefined();
    expect(n.decoded).toBe('3 CV Rules, X = 0, Y = 0');
    expect(n.details).toEqual([
      'Amount X: 0 (minor units of the application currency, 9F42)',
      'Amount Y: 0 (minor units of the application currency, 9F42)',
      'Rule 1 (4203): Enciphered PIN verified online; if the terminal supports the CVM; if unsuccessful, apply the next rule',
      'Rule 2 (1E03): Signature (paper); if the terminal supports the CVM; if unsuccessful, cardholder verification fails',
      'Rule 3 (1F03): No CVM required; if the terminal supports the CVM; if unsuccessful, cardholder verification fails',
    ]);
  });
  it('amounts X and Y use the application currency when 9F42 is present', () => {
    // X = 0x1388 = 5000, Y = 0x2710 = 10000; 9F42 = 986 (BRL, 2 decimals)
    const r = parse('70159F420209868E0E00001388000027100106410702 08');
    const n = all(r.nodes).find((x) => x.tag === '8E')!;
    expect(n.details!.slice(0, 2)).toEqual(['Amount X: 50.00 BRL (from 9F42)', 'Amount Y: 100.00 BRL (from 9F42)']);
    expect(n.details![2]).toBe('Rule 1 (0106): Plaintext PIN verification performed by ICC; if the transaction is in the application currency and under X; if unsuccessful, cardholder verification fails');
    expect(n.details![3]).toBe('Rule 2 (4107): Plaintext PIN verification performed by ICC; if the transaction is in the application currency and over X; if unsuccessful, apply the next rule');
    expect(n.details![4]).toBe('Rule 3 (0208): Enciphered PIN verified online; if the transaction is in the application currency and under Y; if unsuccessful, cardholder verification fails');
  });
  it('codes outside the named range are reported by their range, not guessed', () => {
    const d = one('8E0E0000000000000000250A35801003', '8E').details!;
    expect(d[2]).toMatch(/CVM 25: reserved for use by the individual payment system.*condition 0A: RFU/);
    expect(d[3]).toMatch(/CVM 35: reserved for use by the issuer.*condition 80: reserved for use by the individual payment system/);
    expect(d[4]).toMatch(/CVM 10: RFU/);
  });
  it('9F34: performed CVM, condition and result', () => {
    expect(one('9F3403420300', '9F34').details).toEqual([
      'CVM performed (42): Enciphered PIN verified online (rule had "apply the next rule if unsuccessful" set)',
      'Condition (03): if the terminal supports the CVM',
      'Result (00): unknown (for example online PIN: the issuer decides)',
    ]);
    expect(one('9F34031F0002', '9F34').decoded).toBe('No CVM required, result successful');
    expect(one('9F34033F0000', '9F34').decoded).toBe('No CVM performed, result unknown');
    expect(one('9F3403010001', '9F34').decoded).toBe('Plaintext PIN verification performed by ICC, result failed');
    expect(one('9F3403010003', '9F34').warning).toMatch(/CVM result 03 is not 00, 01 or 02/);
  });
});

describe('tag-page value decoder (I14, I-C22)', () => {
  it('decodes a bare value', () => {
    expect(decodeTagValue('5F2A', '0840')!.node!.decoded).toBe('840 (USD)');
    expect(decodeTagValue('82', '')).toBeNull();
  });
  it('I14: odd-length or invalid input is an error', () => {
    expect(decodeTagValue('5A', '1')).toEqual({ error: expect.stringMatching(/odd number/) });
    expect(decodeTagValue('5A', '12ZZ')).toEqual({ error: expect.stringMatching(/not a hex digit/) });
    expect(decodeTagValue('9F10', '06010A03A0000x02')!.error).toMatch(/0x is only allowed/);
  });
  it('I-C22: a 129-byte value keeps its length; a 0x prefix is not part of the value', () => {
    const cert = decodeTagValue('90', '00'.repeat(129))!;
    expect(cert.error).toBeUndefined();
    expect(cert.node!.length).toBe(129);
    const aip = decodeTagValue('82', '0x8400')!.node!;
    expect(aip.valueHex).toBe('8400');
    expect(setBits(aip)).toEqual(['b1 bit8: XDA supported', 'b1 bit3: Issuer authentication is supported']);
  });
  it('reads the same rules as the parser', () => {
    expect(decodeTagValue('94', '10020101')!.node!.warning).toMatch(/last record 1 is before first record 2/);
    expect(decodeTagValue('9F10', '0x06 0x01 0x0A 0x03 0xA0 0x00 0x02')!.node!.valueHex).toBe('06010A03A00002');
  });
});

describe('issuer response tags (Book 3 Annex A1)', () => {
  const expected: [string, string, string | undefined][] = [
    ['71', 'Issuer Script Template 1', 'var'], ['72', 'Issuer Script Template 2', 'var'],
    ['86', 'Issuer Script Command', 'up to 261'], ['8A', 'Authorisation Response Code (ARC)', '2'],
    ['91', 'Issuer Authentication Data', '8-16'], ['9F18', 'Issuer Script Identifier', '4'],
  ];
  for (const [tag, name, length] of expected) {
    it(`${tag} ${name}`, () => {
      const d = lookupTag(tag)!;
      expect(d.name).toBe(name);
      expect(d.length).toBe(length);
      expect(d.source).toBe('Book 3');
    });
  }
  it('an issuer response is named by the dictionary: 91, 8A and a script template with 9F18 and 86', () => {
    const r = parse('910A1122334455667788303072119F180400000001860884240000040A0B0C8A023030');
    expect(r.error).toBeUndefined();
    expect(r.nodes.map((n) => n.name)).toEqual(['Issuer Authentication Data', 'Issuer Script Template 2', 'Authorisation Response Code (ARC)']);
    expect(r.nodes[1]!.children!.map((n) => n.name)).toEqual(['Issuer Script Identifier', 'Issuer Script Command']);
    expect(r.nodes[2]!.decoded).toMatch(/00/);
  });
});

// ---------- N01 ----------
describe('N01: one canonical definition per tag', () => {
  it('no tag is defined twice', () => {
    const seen = new Map<string, number>();
    for (const t of EMV_TAGS) seen.set(t.tag.toUpperCase(), (seen.get(t.tag.toUpperCase()) ?? 0) + 1);
    expect([...seen].filter(([, c]) => c > 1).map(([t]) => t)).toEqual([]);
    expect(UNIQUE_TAGS).toHaveLength(EMV_TAGS.length);
  });
  it('bit definitions stay inside the declared length and are not duplicated', () => {
    for (const t of EMV_TAGS) {
      const len = t.length && /^\d+$/.test(t.length) ? Number(t.length) : undefined;
      const keys = new Set<string>();
      for (const b of t.bits ?? []) {
        if (len !== undefined) expect(b.byte, `${t.tag} b${b.byte}`).toBeLessThanOrEqual(len);
        expect(b.bit >= 1 && b.bit <= 8, `${t.tag} bit ${b.bit}`).toBe(true);
        expect(keys.has(`${b.byte}.${b.bit}`), `${t.tag} b${b.byte} bit${b.bit} twice`).toBe(false);
        keys.add(`${b.byte}.${b.bit}`);
      }
    }
  });
  it('every entry cites a public EMVCo book', () => {
    for (const t of EMV_TAGS) expect(t.source, t.tag).toMatch(/^Book (1|2|3|4|(A|C(-\d+)?) \(contactless\))$/);
  });
  it('9F26 and 9F34 keep their full descriptions', () => {
    expect(lookupTag('9F26')!.description).toMatch(/Type is indicated by the CID/);
    expect(lookupTag('9F34')!.render).toBe('cvm_results');
  });
  it('lookupTag is case-insensitive', () => {
    expect(lookupTag('9f27')!.tag).toBe('9F27');
    expect(lookupTag('DF7F')).toBeUndefined();
  });
});

describe('shipped example has no BER errors and no field warnings', () => {
  it('TLV_SAMPLE', () => {
    const r = parse(TLV_SAMPLE);
    expect(tlvIsClean(r)).toBe(true);
    for (const n of all(r.nodes)) {
      expect(n.error, n.tag).toBeUndefined();
      expect(n.warning, n.tag).toBeUndefined();
    }
    expect(r.nodes.map((n) => n.name)).toEqual(['File Control Information (FCI) Template']);
  });
});
