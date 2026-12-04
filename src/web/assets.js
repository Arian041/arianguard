// En mode source : lit les fichiers du dashboard depuis le disque.
// En mode .exe (SEA) : le script de build remplace ce module par un module
// virtuel contenant le contenu embarqué (voir scripts/build-exe.mjs).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'public');
export const ASSETS = Object.fromEntries(
  ['index.html', 'app.js', 'style.css'].map((f) => ['/' + f, fs.readFileSync(path.join(dir, f), 'utf8')]),
);
