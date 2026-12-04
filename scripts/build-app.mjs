// Build de l'application Windows (Electron) :
//   1. copie le cœur (src/) dans app/ pour un paquet autonome
//   2. génère l'icône
//   3. electron-builder : produit app/release/win-unpacked/Arianguard.exe
// Usage : node scripts/build-app.mjs
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const APP = path.join(ROOT, 'app');

console.log('1/3  Préparation du paquet Electron…');
fs.rmSync(path.join(APP, 'src'), { recursive: true, force: true });
fs.cpSync(path.join(ROOT, 'src'), path.join(APP, 'src'), { recursive: true });
execFileSync(process.execPath, [path.join(ROOT, 'scripts/make-icon.mjs')], { stdio: 'inherit' });

console.log('2/3  Installation des dépendances Electron…');
execFileSync('npm', ['install', '--no-audit', '--no-fund'], { cwd: APP, stdio: 'inherit', shell: true });

console.log('3/3  Build de l\'application Windows…');
execFileSync('npx', ['electron-builder', '--win', 'dir'], { cwd: APP, stdio: 'inherit', shell: true });

const exe = path.join(APP, 'dist/win-unpacked/Arianguard.exe');
if (fs.existsSync(exe)) {
  const mb = (fs.statSync(exe).size / 1024 / 1024).toFixed(1);
  console.log(`\n✅ Application générée : ${exe} (${mb} Mo)`);
  console.log('   Le dossier app/release/win-unpacked/ est distribuable tel quel.');
} else {
  console.log('\n⚠️ Build terminé, vérifiez app/dist/');
}
