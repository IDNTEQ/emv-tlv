// Bundle each entry point from dist/ with esbuild (minified, ESM) and print raw,
// minified and min+gzip sizes. Run after `pnpm run build`.
import { build } from 'esbuild';
import { gzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const entries = [
  ['@idnteq/emv-tlv', `export * from './dist/index.js';`],
  ['@idnteq/emv-tlv/tags', `export * from './dist/tags/index.js';`],
  ['@idnteq/emv-tlv/decoders', `export * from './dist/decoders/index.js';`],
  ['parseTlv only (tree-shaken)', `export { parseTlv } from './dist/index.js';`],
  ['parseTlv + emvDictionary', `export { parseTlv } from './dist/index.js'; export { emvDictionary } from './dist/tags/index.js';`],
];

const kb = (n) => `${(n / 1024).toFixed(2)} kB`;
console.log('entry'.padEnd(30), 'min'.padStart(10), 'min+gz'.padStart(10));
for (const [name, contents] of entries) {
  const r = await build({
    stdin: { contents, resolveDir: root, loader: 'js' },
    bundle: true, minify: true, format: 'esm', platform: 'neutral', write: false, treeShaking: true,
  });
  const code = r.outputFiles[0].contents;
  console.log(name.padEnd(30), kb(code.length).padStart(10), kb(gzipSync(code, { level: 9 }).length).padStart(10));
}
