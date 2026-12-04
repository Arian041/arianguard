// Génère les payloads JSON pour pousser le code sur GitHub (via push_files).
const fs = require('fs');
fs.mkdirSync('C:/Arianguard/.payloads', { recursive: true });
const path = require('path');
const ROOT = path.resolve(__dirname, '..');

const groups = {
  'payload1.json': ['src', 'config', 'lists', 'package.json', '.gitignore', 'arianguard.service'],
  'payload2.json': ['test', 'scripts/make-push-payloads.cjs', 'scripts/bench.mjs', 'scripts/build-app.mjs', 'scripts/build-exe.mjs', 'scripts/generate-cert.sh', 'scripts/install-service.ps1', 'scripts/make-icon.mjs', 'scripts/smoke.mjs', 'scripts/test-exe.mjs', 'scripts/uninstall-service.ps1'],
  'payload3.json': ['app/main.cjs', 'app/package.json', 'README.md'],
};

const EXCL = (rel) =>
  rel.includes('node_modules') || rel.includes('/dist/') || rel.includes('/release/') ||
  rel.startsWith('data') || rel.endsWith('icon.png') || rel.endsWith('package-lock.json') ||
  rel.includes('app/src') || rel.includes('scripts/make-push-payloads.cjs') && !groups['payload2.json'].includes('scripts/make-push-payloads.cjs');

function walk(dir, out) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    const rel = path.relative(ROOT, full).split(path.sep).join('/');
    if (e.isDirectory()) { if (!EXCL(rel)) walk(full, out); }
    else if (!EXCL(rel)) out.push({ path: rel, content: fs.readFileSync(full, 'utf8') });
  }
}

for (const [file, entries] of Object.entries(groups)) {
  const files = [];
  for (const ent of entries) {
    const full = path.join(ROOT, ent);
    if (fs.statSync(full).isDirectory()) walk(full, files);
    else files.push({ path: ent.split(path.sep).join('/'), content: fs.readFileSync(full, 'utf8') });
  }
  fs.writeFileSync('C:/Arianguard/.payloads/' + file, JSON.stringify(files));
  console.log(file, files.length, 'fichiers,', fs.statSync('C:/Arianguard/.payloads/' + file).size, 'octets');
}
