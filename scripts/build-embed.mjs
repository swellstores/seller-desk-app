// Bundles the seller area (seller-area/) into the one file storefronts load: frontend/public/embed.js.
//   node scripts/build-embed.mjs [--watch]
import { build, context } from 'esbuild';
import { gzipSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const at = (p) => fileURLToPath(new URL(`../${p}`, import.meta.url));
export const OUT = at('frontend/public/embed.js');
export const options = {
  entryPoints: [at('seller-area/main.tsx')], outfile: OUT, bundle: true, minify: true, format: 'iife', target: ['es2022', 'safari16.4'], charset: 'utf8', legalComments: 'none',
  jsx: 'automatic', jsxImportSource: 'preact', tsconfig: at('seller-area/tsconfig.json'),
  plugins: [{ name: 'css-text', setup(b) {
    b.onLoad({ filter: /\.css$/ }, async (a) => ({ contents: (await build({ entryPoints: [a.path], minify: true, write: false, target: ['chrome120', 'safari16.4', 'firefox120'] })).outputFiles[0].text, loader: 'text', watchFiles: [a.path] }));
  } }],
};
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv.includes('--watch')) await (await context(options)).watch();
  else {
    await build(options);
    const bytes = readFileSync(OUT);
    console.log(`embed.js ${(bytes.length / 1024).toFixed(0)} KB, ${(gzipSync(bytes).length / 1024).toFixed(1)} KB sent`);
  }
}
