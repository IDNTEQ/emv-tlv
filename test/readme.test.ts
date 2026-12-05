/**
 * Every ```ts example in README.md runs here. A line ending in `// => value`
 * is an assertion: the expression before it must equal `value`. Imports of
 * '@idnteq/emv-tlv', '@idnteq/emv-tlv/tags' and '@idnteq/emv-tlv/decoders' are pointed at src/.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { pathToFileURL, fileURLToPath } from 'node:url';

const root = new URL('..', import.meta.url);
const readme = readFileSync(new URL('README.md', root), 'utf8').replace(/\r\n/g, '\n');
const blocks = [...readme.matchAll(/```ts\n([\s\S]*?)```/g)].map((m) => m[1]!);
const outDir = new URL('test/.readme/', root);

const ENTRY: Record<string, string> = {
  '@idnteq/emv-tlv': '../../src/index.js',
  '@idnteq/emv-tlv/tags': '../../src/tags/index.js',
  '@idnteq/emv-tlv/decoders': '../../src/decoders/index.js',
};

function balance(s: string): number {
  let n = 0;
  for (const c of s.replace(/'(?:[^'\\]|\\.)*'/g, '')) { if ('([{'.includes(c)) n++; else if (')]}'.includes(c)) n--; }
  return n;
}

/** Turn a README block into a module: imports on top, the rest in run(check). */
function compile(block: string): { source: string; checks: number } {
  const imports: string[] = [];
  const body: string[] = [];
  let pending: string[] = [];
  let checks = 0;
  for (const line of block.split('\n')) {
    const imp = line.match(/^import (.*) from '([^']+)';$/);
    if (imp && !pending.length) {
      const target = ENTRY[imp[2]!];
      if (!target) throw new Error(`README imports an unknown module: ${imp[2]}`);
      imports.push(`import ${imp[1]} from '${target}';`);
      continue;
    }
    const at = line.lastIndexOf(' // => ');
    if (at >= 0) {
      const expr = [...pending, line.slice(0, at)].join('\n').trim().replace(/;$/, '');
      const expected = line.slice(at + 7);
      body.push(`check(${expr}, ${expected}, ${JSON.stringify(expr)});`);
      pending = [];
      checks++;
      continue;
    }
    if (!line.trim() && !pending.length) continue;
    pending.push(line);
    const text = pending.join('\n');
    if (balance(text) === 0 && /;\s*$/.test(line)) { body.push(text); pending = []; }
  }
  if (pending.length) body.push(pending.join('\n'));
  const source = `${imports.join('\n')}\nexport default function run(check: (actual: unknown, expected: unknown, src: string) => void): void {\n${body.join('\n')}\n}\n`;
  return { source, checks };
}

describe('README examples', () => {
  mkdirSync(outDir, { recursive: true });
  it('has examples', () => {
    expect(blocks.length).toBeGreaterThanOrEqual(6);
  });
  it('every "// =>" line in the README is checked', () => {
    const inBlocks = blocks.reduce((s, b) => s + compile(b).checks, 0);
    expect(inBlocks).toBe((readme.match(/ \/\/ => /g) ?? []).length);
  });
  blocks.forEach((block, i) => {
    it(`example ${i + 1}: ${block.split('\n').find((l) => !l.startsWith('import') && l.trim())!.slice(0, 60)}`, async () => {
      const { source, checks } = compile(block);
      expect(checks, 'each example asserts something').toBeGreaterThan(0);
      const file = new URL(`example-${i + 1}.ts`, outDir);
      writeFileSync(file, source);
      const mod = (await import(/* @vite-ignore */ pathToFileURL(fileURLToPath(file)).href)) as { default: (check: (a: unknown, e: unknown, src: string) => void) => void };
      let ran = 0;
      mod.default((actual, expected, src) => { ran++; expect(actual, src).toEqual(expected); });
      expect(ran).toBe(checks);
    });
  });
});
