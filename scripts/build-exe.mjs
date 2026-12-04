// Build du .exe Windows autonome (Node SEA) :
//   1. esbuild : bundle CJS de toute l'app + assets web embarqués
//   2. node --experimental-sea-config : génère le blob
//   3. copie de node.exe + injection du blob avec postject
// Usage : node scripts/build-exe.mjs   →  dist/arianguard.exe
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist');
const PUBLIC_DIR = path.join(ROOT, 'src/web/public');
const ENTRY = path.join(ROOT, 'src/main.js');
const BUNDLE = path.join(DIST, 'arianguard.cjs');
const BLOB = path.join(DIST, 'sea-prep.blob');
const EXE = path.join(DIST, 'arianguard.exe');

fs.rmSync(DIST, { recursive: true, force: true });
fs.mkdirSync(DIST, { recursive: true });

// Remplace src/web/assets.js par un module virtuel embarquant le dashboard
const embedAssetsPlugin = {
  name: 'embed-assets',
  setup(b) {
    b.onResolve({ filter: /[\\/]assets\.js$/ }, () => ({ path: 'embedded-assets', namespace: 'embed' }));
    b.onLoad({ filter: /.*/, namespace: 'embed' }, () => {
      const files = ['index.html', 'app.js', 'style.css'];
      const assets = Object.fromEntries(files.map((f) => ['/' + f, fs.readFileSync(path.join(PUBLIC_DIR, f), 'utf8')]));
      return { contents: `export const ASSETS = ${JSON.stringify(assets)};`, loader: 'js' };
    });
  },
};

console.log('1/4  Bundle de l\'application…');
await build({
  entryPoints: [ENTRY],
  bundle: true,
  platform: 'node',
  target: 'node24',
  format: 'cjs',
  outfile: BUNDLE,
  plugins: [embedAssetsPlugin],
  logLevel: 'warning',
});

console.log('2/4  Génération du blob SEA…');
const seaConfig = { main: BUNDLE, output: BLOB, disableExperimentalSEAWarning: true, useCodeCache: true };
fs.writeFileSync(path.join(DIST, 'sea-config.json'), JSON.stringify(seaConfig));
execFileSync(process.execPath, ['--experimental-sea-config', path.join(DIST, 'sea-config.json')], { stdio: 'inherit' });

console.log('3/4  Copie du runtime Node…');
const nodeExe = path.join(path.dirname(process.execPath), 'node.exe');
if (!fs.existsSync(nodeExe)) throw new Error(`node.exe introuvable : ${nodeExe}`);
fs.copyFileSync(nodeExe, EXE);

console.log('4/4  Injection du blob dans l\'.exe…');
const postject = path.join(ROOT, 'node_modules/postject/dist/cli.js');
execFileSync(process.execPath, [
  postject, EXE, 'NODE_SEA_BLOB', BLOB,
  '--sentinel-fuse', 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2',
], { stdio: 'inherit' });

const sizeMb = (fs.statSync(EXE).size / 1024 / 1024).toFixed(1);
console.log(`\n✅ ${EXE} généré (${sizeMb} Mo)`);
console.log('   Lancer :  dist\\arianguard.exe   (ou définir ARIANGUARD_DNS_PORT=15353 pour tester sans admin)');
