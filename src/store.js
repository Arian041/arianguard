// Persistance JSON simple et sûre : écriture atomique (tmp + rename),
// sauvegarde différée (debounce) pour éviter d'user le disque.
import fs from 'node:fs';
import path from 'node:path';

export class Store {
  constructor(file, defaults = {}) {
    this.file = file;
    this.data = { ...defaults };
    this._timer = null;
    this.load();
  }

  load() {
    try {
      if (fs.existsSync(this.file)) {
        const parsed = JSON.parse(fs.readFileSync(this.file, 'utf8'));
        this.data = { ...this.data, ...parsed };
      }
    } catch (err) {
      // Fichier corrompu : on repart des défauts plutôt que de planter.
      fs.renameSync(this.file, this.file + '.corrupt-' + Date.now());
    }
  }

  get() { return this.data; }

  set(patch) {
    this.data = { ...this.data, ...patch };
    this.saveSoon();
  }

  saveSoon(delayMs = 250) {
    if (this._timer) return;
    this._timer = setTimeout(() => { this._timer = null; this.saveNow(); }, delayMs);
    if (this._timer.unref) this._timer.unref();
  }

  saveNow() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, this.file);
  }
}
