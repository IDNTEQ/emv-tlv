# @idnteq/emv-tlv

Dependency-free TypeScript parser for BER-TLV as used in EMV chip-card data: FCI, GET PROCESSING OPTIONS responses, records, ISO 8583 DE 55, and Data Object Lists (PDOL, CDOL1, CDOL2). An optional EMV tag dictionary and value decoders come as separate entry points, so the core stays small.

- Multi-byte tags and 1–3 byte lengths (`81`, `82`)
- Constructed templates parsed recursively, with depth, size and node limits
- DOL parsing (tag + one-byte length, no values)
- Reports lengths that do not add up instead of throwing away the rest of the data
- Serializer to rebuild TLV from nodes
- Accepts messy hex: spaces, newlines, `0x` prefixes, mixed case
- ESM with type definitions, no runtime dependencies, Node 20+ and browsers

## Install

```sh
npm install @idnteq/emv-tlv
```

## Use

```ts
import { parseTlv, parseDol } from '@idnteq/emv-tlv';

const r = parseTlv('6F1A840E315041592E5359532E4444463031A5088801025F2D02656E');
r.nodes[0].tag; // => '6F'
r.nodes[0].children.map((n) => n.tag); // => ['84', 'A5']
r.nodes[0].children[0].valueHex; // => '315041592E5359532E4444463031'

const dol = parseDol('9F02069F03069F1A0295055F2A029A039C019F3704');
dol.nodes.map((n) => [n.tag, n.length]); // => [['9F02', 6], ['9F03', 6], ['9F1A', 2], ['95', 5], ['5F2A', 2], ['9A', 3], ['9C', 1], ['9F37', 4]]
```

The parser never throws. Bad hex, a value longer than the data, or a limit that is hit comes back as `error` with the byte offset, together with the nodes read up to that point:

```ts
import { parseTlv, tlvIsClean } from '@idnteq/emv-tlv';

const r = parseTlv('9F2608AABBCC');
r.error; // => 'Value truncated: declared 8 bytes, only 3 present'
r.errorOffset; // => 3
r.nodes[0].valueHex; // => 'AABBCC'
tlvIsClean(r); // => false
```

Rebuild TLV from nodes. Lengths of constructed templates are recomputed from their children:

```ts
import { serializeTlv, encodeLength } from '@idnteq/emv-tlv';

serializeTlv([{ tag: '70', constructed: true, valueHex: '', children: [
  { tag: '5F34', constructed: false, valueHex: '01' },
] }]); // => '70045F340101'
encodeLength(200); // => '81C8'
```

Hex helpers:

```ts
import { normalizeHex, hexToBytes, bytesToHex, hexInputError } from '@idnteq/emv-tlv';

normalizeHex('0x9f 02:06'); // => '9f0206'
bytesToHex(hexToBytes('9f 02 06')); // => '9F0206'
hexInputError('9F0'); // => 'Invalid hex: odd number of digits (3). A digit is missing or extra.'
```

## Tag names and value decoding: `@idnteq/emv-tlv/tags`

Pass the EMV dictionary to name the tags, decode values (dates, amounts with their currency, country and currency codes, PAN, Track 2, AFL, CVM List, CVM Results, bitmaps) and get a `warning` on values that break the rules of their tag:

```ts
import { parseTlv, tlvToText } from '@idnteq/emv-tlv';
import { emvDictionary, lookupTag, decodeBitmap } from '@idnteq/emv-tlv/tags';

const r = parseTlv('9F02060000000012345F2A0208409A03251231', { dictionary: emvDictionary });
r.nodes[0].name; // => 'Amount, Authorised (Numeric)'
r.nodes[0].decoded; // => '12.34 USD (minor units: 1234)'
r.nodes[2].decoded; // => '2025-12-31'

parseTlv('950180', { dictionary: emvDictionary }).nodes[0].warning; // => 'Length 1 is not valid for tag 95 (expected 5 bytes)'

lookupTag('9F27').name; // => 'Cryptogram Information Data (CID)'
decodeBitmap('95', '8000048000').filter((b) => b.set).map((b) => b.label); // => ['b1 bit8: Offline data authentication was not performed', 'b3 bit3: Online CVM captured (called Online PIN entered before EMV 4.4)', 'b4 bit8: Transaction exceeds floor limit']

tlvToText(parseTlv('9F3403420300', { dictionary: emvDictionary }).nodes); // => '9F34 (03) Cardholder Verification Method (CVM) Results: 420300  = Enciphered PIN verified online, result unknown\n    - CVM performed (42): Enciphered PIN verified online (rule had "apply the next rule if unsuccessful" set)\n    - Condition (03): if the terminal supports the CVM\n    - Result (00): unknown (for example online PIN: the issuer decides)\n'
```

The dictionary holds 89 tags from EMV 4.4 Books 1–4 and the EMV Contactless Books, each with name, format, length, source book and, for bitmap tags, the bit meanings. Bits reserved for the contactless kernels are labelled kernel-dependent. Payment-system-specific layouts (for example the contents of Issuer Application Data, 9F10) are not included; such values are shown raw.

Any object with a `lookup(tag)` method works as a dictionary, so you can add your own tags:

```ts
import { parseTlv } from '@idnteq/emv-tlv';
import { emvDictionary, type TagDef } from '@idnteq/emv-tlv/tags';

const mine = {
  ...emvDictionary,
  lookup: (tag: string): TagDef | undefined => (tag === 'C1' ? { tag, name: 'Terminal-specific setting' } : emvDictionary.lookup(tag)),
};
parseTlv('C101015F340101', { dictionary: mine }).nodes.map((n) => n.name); // => ['Terminal-specific setting', 'Application PAN Sequence Number (PSN)']
```

## Value decoders: `@idnteq/emv-tlv/decoders`

The decoders also work on their own, on a bare value (hex or bytes):

```ts
import { decodeAfl, decodeCvmList, decodeTvr, decodeTerminalCapabilities } from '@idnteq/emv-tlv/decoders';

decodeAfl('0801010010010201').details; // => ['Entry 1: SFI 1, record 1, 0 for offline data authentication', 'Entry 2: SFI 2, records 1–2, 1 for offline data authentication']
decodeCvmList('000000000000000042031F03').summary; // => '2 CV Rules, X = 0, Y = 0'
decodeTvr('0000008000').filter((b) => b.set).map((b) => b.label); // => ['b4 bit8: Transaction exceeds floor limit']
decodeTerminalCapabilities('E0F8C8').filter((b) => b.set).length; // => 11
```

| Decoder | Tag | Reference |
|---|---|---|
| `decodeAfl` | 94 | EMV 4.4 Book 3 §10.2 |
| `decodeCvmList`, `cvmMethod`, `cvmCondition` | 8E | Book 3 §10.5, Annex C3 |
| `decodeCvmResults` | 9F34 | Book 4 Annex A4 |
| `decodeAip` | 82 | Book 3 Annex C1 |
| `decodeAuc` | 9F07 | Book 3 Annex C2 |
| `decodeTvr` | 95 | Book 3 Annex C5 |
| `decodeTsi` | 9B | Book 3 Annex C6 |
| `decodeCid` | 9F27 | Book 3 Table 15 |
| `decodeTerminalCapabilities` | 9F33 | Book 4 Annex A2 |
| `decodeAdditionalTerminalCapabilities` | 9F40 | Book 4 Annex A3 |
| `decodeBits` | any | your own bit map |

## Entry points

| Import | Contents |
|---|---|
| `@idnteq/emv-tlv` | `parseTlv`, `parseDol`, `tlvIsClean`, `tlvToText`, `serializeTlv`, `encodeLength`, limits, hex helpers, `EmvError` |
| `@idnteq/emv-tlv/tags` | `emvDictionary`, `EMV_TAGS`, `lookupTag`, `decodeTagValue`, `decodeBitmap`, ISO country and currency code lookups |
| `@idnteq/emv-tlv/decoders` | the decoders above and their bit maps |

Limits: `MAX_TLV_BYTES` (65536 bytes of input), `MAX_TLV_DEPTH` (32 nested templates), `MAX_TLV_NODES` (5000 data objects). Beyond a limit, parsing stops with an error naming the byte offset.

## Online version

The free [EMV TLV parser](https://idnteq.net/tools/tlv-parser/) at idnteq.net uses the same code and adds a tree view, tag pages and a builder. It runs in the browser; nothing you paste is sent anywhere.

## Specifications

- EMV 4.4 Book 3, Annex B (BER-TLV coding) and §5.4 (Data Object Lists); ISO/IEC 8825-1
- EMV 4.4 Books 1–4 and the EMV Contactless Books for the tag dictionary and decoders, as published by EMVCo
- ISO 3166-1 and ISO 4217 numeric codes (common subset) for country and currency names

## Licence

MIT © IDNTEQ
