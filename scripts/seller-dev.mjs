// The seller area on this computer, on made-up shops: the real block and the app's real server code, no store and no
// network.   node scripts/seller-dev.mjs   then http://localhost:4177/seller?as=maker&look=boardwalk
// as: guest new review declined setup checking stuck maker away suspended   look: boardwalk soft dark
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import { options } from './build-embed.mjs';

const at = (p) => fileURLToPath(new URL(`../${p}`, import.meta.url));
process.chdir(at('.'));
await build(options);
const out = at('test/seller-dev/.built/server.mjs');
await build({
  entryPoints: [at('test/seller-dev/server.ts')], outfile: out, bundle: true, platform: 'node', format: 'esm', target: 'node22', logLevel: 'warning', nodePaths: [at('node_modules'), at('frontend/node_modules')],
  banner: { js: "import{createRequire}from'node:module';const require=createRequire(import.meta.url);" },
  plugins: [{ name: 'made-up-store', setup(b) {
    b.onResolve({ filter: /^vitest$/ }, () => ({ path: at('test/seller-dev/vitest.ts') }));
    b.onResolve({ filter: /mock-request$/ }, () => ({ path: 'none', namespace: 'none' }));
    b.onLoad({ filter: /.*/, namespace: 'none' }, () => ({ contents: 'export const createMockRequest = () => null;' }));
    b.onResolve({ filter: /^\.\/swell$/ }, (a) => (a.importer.endsWith('frontend/lib/seller-area.ts') ? { path: at('test/seller-dev/swell.ts') } : null));
  } }],
});
await import(out);
