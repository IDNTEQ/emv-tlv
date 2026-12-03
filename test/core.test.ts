/**
 * Core parser: BER-TLV structure, DOL parsing, limits and hex input. Ported
 * from the test suite of the hosted tool (https://idnteq.net/tools/tlv-parser/);
 * test names keep the review finding IDs they were written for.
 *
 * Coding rules: EMV 4.4 Book 3 Annex B (BER-TLV) and §5.4 (DOL); ISO/IEC 8825-1.
 * Expected values are worked out by hand from those rules, never taken from
 * the code under test.
 */
import { describe, it, expect } from 'vitest';
import {
  parseTlv, parseDol, serializeTlv, tlvToText, tlvIsClean, encodeLength,
  MAX_TLV_DEPTH, MAX_TLV_NODES, MAX_TLV_BYTES, TLV_SAMPLE, type TlvNode,
} from '../src/index.js';
import { emvDictionary, CONSTRUCTED_TAGS } from '../src/tags/index.js';

const dictionary = emvDictionary;
const find = (nodes: TlvNode[], tag: string): TlvNode | undefined => {
  for (const n of nodes) { if (n.tag === tag) return n; const c = n.children && find(n.children, tag); if (c) return c; }
  return undefined;
};

describe('TLV parser', () => {
  it('parses a real FCI response', () => {
    const r = parseTlv('6F1A840E315041592E5359532E4444463031A5088801025F2D02656E', { dictionary });
    expect(r.error).toBeUndefined();
    expect(r.nodes[0]!.tag).toBe('6F');
    const dfName = r.nodes[0]!.children![0]!;
    expect(dfName.tag).toBe('84');
    expect(dfName.valueHex).toBe('315041592E5359532E4444463031'); // "1PAY.SYS.DDF01"
    expect(find(r.nodes, '5F2D')!.decoded).toBe('en');
  });
  it('without a dictionary, nodes are structural only', () => {
    const r = parseTlv(TLV_SAMPLE);
    expect(tlvIsClean(r)).toBe(true);
    expect(r.nodes[0]!.name).toBe('Constructed (unknown template)');
    expect(find(r.nodes, '5F2D')).toMatchObject({ name: 'Unknown tag', valueHex: '656E' });
    expect(find(r.nodes, '5F2D')!.decoded).toBeUndefined();
    expect(find(r.nodes, '5F2D')!.def).toBeUndefined();
  });
  it('round-trips parse -> serialize, including long lengths', () => {
    const hex = '9F02060000000012349F03060000000000009505' + '0000000000';
    expect(serializeTlv(parseTlv(hex).nodes)).toBe(hex);
    const long = '9081' + '81' + 'AB'.repeat(129);
    expect(serializeTlv(parseTlv(long).nodes)).toBe(long);
    expect(encodeLength(127)).toBe('7F');
    expect(encodeLength(128)).toBe('8180');
    expect(encodeLength(256)).toBe('820100');
  });
  it('flags truncated values gracefully', () => {
    const r = parseTlv('9F2608AABBCC'); // declares 8 bytes, only 3
    expect(r.error).toMatch(/declared 8 bytes, only 3 present/);
    expect(r.nodes[0]!.tag).toBe('9F26');
  });
  it('I4: tags 80 and 83 are primitive (Book 3: Format 1 data has no tags)', () => {
    expect(CONSTRUCTED_TAGS.has('80')).toBe(false);
    expect(CONSTRUCTED_TAGS.has('83')).toBe(false);
    expect(CONSTRUCTED_TAGS.has('7F')).toBe(false);
    const gpo = parseTlv('800A5C000801010010010301');
    expect(gpo.nodes).toHaveLength(1);
    expect(gpo.nodes[0]).toMatchObject({ tag: '80', constructed: false, length: 10, valueHex: '5C000801010010010301' });
    expect(gpo.nodes[0]!.children).toBeUndefined();
    const cmd = parseTlv('83020000');
    expect(cmd.nodes[0]).toMatchObject({ tag: '83', constructed: false, valueHex: '0000' });
    expect(serializeTlv(cmd.nodes)).toBe('83020000');
  });
  it('every tag in CONSTRUCTED_TAGS has the constructed bit set', () => {
    for (const t of CONSTRUCTED_TAGS) expect(parseInt(t.slice(0, 2), 16) & 0x20).toBe(0x20);
  });
  it('I-C2: a child header is never read past its parent', () => {
    const r = parseTlv('E1019F020100');
    const e1 = r.nodes[0]!;
    expect(e1.tag).toBe('E1');
    expect(e1.children).toHaveLength(0);
    expect(e1.error).toMatch(/Truncated tag at byte 2/);
    expect(JSON.stringify(r)).not.toMatch(/-\d+ present/);
  });
  it('I16: a 4-byte length does not wrap; 5-byte lengths are refused', () => {
    const r = parseTlv('5A84FFFFFFFF00');
    expect(r.nodes[0]!.length).toBe(4294967295);
    expect(r.error).toMatch(/declared 4294967295 bytes, only 1 present/);
    const five = parseTlv('5A850100000000');
    expect(five.nodes).toHaveLength(0);
    expect(five.error).toMatch(/Length field of 5 bytes/);
    // 81 and 82 forms still work
    expect(parseTlv('5A8102' + '1234').nodes[0]!.length).toBe(2);
  });
  it('I-C16: indefinite length and a zero-valued tag continuation are rejected', () => {
    const indef = parseTlv('5A8012340000');
    expect(indef.nodes).toHaveLength(0);
    expect(indef.error).toMatch(/Indefinite length/);
    const badTag = parseTlv('9F80010100');
    expect(badTag.nodes).toHaveLength(0);
    expect(badTag.error).toMatch(/Invalid tag/);
    // a legitimate 3-byte tag still parses
    expect(parseTlv('DF810C0102').nodes[0]).toMatchObject({ tag: 'DF810C', length: 1, valueHex: '02' });
  });
  it('I15: 00 between objects is skipped; trailing 00 / FF filler is reported, not parsed', () => {
    const r = parseTlv('005A0112FF');
    expect(r.nodes).toHaveLength(1);
    expect(r.nodes[0]).toMatchObject({ tag: '5A', valueHex: '12', offset: 1 });
    expect(r.trailingPadding).toBe('FF');
    expect(r.error).toBeUndefined();
    const mid = parseTlv('5A011200005F340101');
    expect(mid.nodes.map((n) => n.tag)).toEqual(['5A', '5F34']);
    expect(parseTlv('5A01120000').trailingPadding).toBe('0000');
  });
  it('FF filler inside a template is a warning on the template', () => {
    const r = parseTlv('70045A0112FF');
    expect(r.error).toBeUndefined();
    expect(r.nodes[0]!.warning).toMatch(/Trailing filler bytes inside the template ignored: FF/);
  });
  it('I6: bad hex is an error, not a shifted parse', () => {
    expect(parseTlv('5A0112G').error).toMatch(/not a hex digit/);
    expect(parseTlv('5A011').error).toMatch(/odd number of digits/);
    expect(parseTlv('5A011').nodes).toHaveLength(0);
  });
  it('tlvIsClean is false for empty input and for any node error', () => {
    expect(tlvIsClean(parseTlv(''))).toBe(false);
    expect(tlvIsClean(parseTlv('E1019F020100'))).toBe(false);
    expect(tlvIsClean(parseTlv('5A0112'))).toBe(true);
  });
  it('tlvToText indents children and marks errors', () => {
    expect(tlvToText(parseTlv('70035A0112').nodes)).toBe('70 (03) Constructed (unknown template)\n  5A (01) Unknown tag: 12\n');
    expect(tlvToText(parseTlv('9F2608AABBCC').nodes)).toContain('    ! Value truncated: declared 8 bytes, only 3 present');
  });
});

describe('DOL mode (I-C1, I17)', () => {
  it('parses a CDOL as tag + one-byte length', () => {
    const r = parseDol('9F02069F03069F1A0295055F2A029A039C019F3704');
    expect(r.error).toBeUndefined();
    expect(r.nodes.map((n) => [n.tag, n.length])).toEqual([['9F02', 6], ['9F03', 6], ['9F1A', 2], ['95', 5], ['5F2A', 2], ['9A', 3], ['9C', 1], ['9F37', 4]]);
    expect(r.nodes.every((n) => n.isDol)).toBe(true);
  });
  it('names DOL entries with a dictionary', () => {
    const r = parseDol('9F02069F3704', { dictionary });
    expect(r.nodes.map((n) => n.name)).toEqual(['Amount, Authorised (Numeric)', 'Unpredictable Number (UN)']);
    expect(tlvToText(r.nodes)).toBe('9F02 [len 6] Amount, Authorised (Numeric)\n9F37 [len 4] Unpredictable Number (UN)\n');
  });
  it('I-C1: lengths of 128 and above are single bytes, not BER', () => {
    expect(parseDol('9F0280').nodes.map((n) => [n.tag, n.length])).toEqual([['9F02', 128]]);
    expect(parseDol('9F02819F0306').nodes.map((n) => [n.tag, n.length])).toEqual([['9F02', 129], ['9F03', 6]]);
    expect(parseTlv('9F02FF', { dol: true }).nodes[0]!.length).toBe(255);
  });
  it('I17: bad hex or a truncated entry returns an error instead of throwing', () => {
    expect(parseDol('9F02G6').error).toMatch(/not a hex digit/);
    expect(parseDol('9F020').error).toMatch(/odd number/);
    const t = parseDol('9F02069F03');
    expect(t.nodes).toHaveLength(1);
    expect(t.error).toMatch(/Truncated length/);
  });
});

// ---------- H05 ----------
describe('H05: input size, nesting depth and node count are bounded', () => {
  const ber = (n: number) => (n < 128 ? n.toString(16).padStart(2, '0') : n < 256 ? '81' + n.toString(16).padStart(2, '0') : '82' + n.toString(16).padStart(4, '0'));
  const nest = (levels: number) => { let h = '5A0101'; for (let i = 0; i < levels; i++) h = 'E1' + ber(h.length / 2) + h; return h; };
  it('5000 nested E1 templates return an error, not a RangeError', () => {
    const hex = nest(5000);
    let r: ReturnType<typeof parseTlv> | undefined;
    expect(() => { r = parseTlv(hex); }).not.toThrow();
    expect(r!.error).toMatch(new RegExp(`nested more than ${MAX_TLV_DEPTH} deep`));
    expect(r!.errorOffset).toBeGreaterThan(0);
    expect(tlvIsClean(r!)).toBe(false);
    expect(() => tlvToText(r!.nodes)).not.toThrow();
    // the partial tree is kept, MAX_TLV_DEPTH templates deep
    let depth = 0, n: TlvNode | undefined = r!.nodes[0];
    while (n) { depth++; n = n.children?.[0]; }
    expect(depth).toBe(MAX_TLV_DEPTH + 1);
  });
  it('nesting at the limit still parses', () => {
    const r = parseTlv(nest(MAX_TLV_DEPTH));
    expect(r.error).toBeUndefined();
    expect(tlvIsClean(r)).toBe(true);
  });
  it('the error offset is the value start of the template that is too deep', () => {
    // each E1 level adds a 1-byte tag and a 1-, 2- or 3-byte length; find the 33rd template's value start independently
    const hex = nest(40);
    const b = Buffer.from(hex, 'hex');
    let i = 0;
    for (let level = 0; level < MAX_TLV_DEPTH + 1; level++) { i++; const l = b[i]!; i += l < 0x80 ? 1 : 1 + (l & 0x7f); }
    expect(parseTlv(hex).errorOffset).toBe(i);
  });
  it('too many data objects', () => {
    const r = parseTlv('5F340100'.repeat(MAX_TLV_NODES + 10));
    expect(r.error).toMatch(new RegExp(`More than ${MAX_TLV_NODES} data objects: parsing stopped at byte ${MAX_TLV_NODES * 4}`));
    expect(r.nodes).toHaveLength(MAX_TLV_NODES);
    expect(parseDol('9F0201'.repeat(MAX_TLV_NODES + 1)).error).toMatch(/More than 5000 DOL entries/);
  });
  it('input over the size limit', () => {
    expect(parseTlv('00'.repeat(MAX_TLV_BYTES + 1)).error).toMatch(/Input is 65537 bytes; this parser reads at most 65536/);
  });
});
