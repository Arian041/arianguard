// Dashboard Arianguard — SPA vanilla, aucune dépendance.
const app = document.getElementById('app');
let CSRF = null;
let currentTab = 'overview';

const TABS = [
  ['overview', 'Vue d\'ensemble'],
  ['queries', 'Requêtes'],
  ['filters', 'Filtres'],
  ['clients', 'Clients'],
  ['settings', 'Paramètres'],
];

async function api(path, { method = 'GET', body } = {}) {
  const headers = {};
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    headers['X-CSRF-Token'] = CSRF;
  }
  const res = await fetch(path, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
  if (res.status === 401 && path !== '/api/login') { renderLogin(); throw new Error('Non authentifié'); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Erreur HTTP ${res.status}`);
  return data;
}

async function init() {
  try {
    const data = await api('/api/csrf');
    CSRF = data.csrf;
    renderShell();
    await renderTab();
  } catch {
    renderLogin();
  }
}

function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/* ---------------- Login ---------------- */
function renderLogin() {
  app.innerHTML = `
    <div class="login-wrap">
      <form class="login-card" id="login-form">
        <h1>Arianguard</h1>
        <p>DNS filtrant auto-hébergé — accès administration</p>
        <label for="pwd">Mot de passe</label>
        <input type="password" id="pwd" autocomplete="current-password" required autofocus>
        <div style="margin-top:1rem"><button class="btn" style="width:100%">Se connecter</button></div>
        <div class="error-text" id="login-error"></div>
      </form>
    </div>`;
  document.getElementById('login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errBox = document.getElementById('login-error');
    errBox.textContent = '';
    try {
      const res = await fetch('/api/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: document.getElementById('pwd').value }),
      });
      const data = await res.json();
      if (!res.ok) { errBox.textContent = data.error || 'Échec'; return; }
      CSRF = data.csrf;
      renderShell();
      await renderTab();
    } catch (err) { errBox.textContent = err.message; }
  });
}

/* ---------------- Coquille ---------------- */
function renderShell() {
  app.innerHTML = `
    <header class="topbar">
      <div class="logo"><svg viewBox="0 0 24 24" width="20" height="20" style="vertical-align:-3px" fill="currentColor" aria-hidden="true"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg> Arian<span>guard</span></div>
      <div class="spacer"></div>
      <button class="btn secondary small" id="refresh">↻ Actualiser</button>
      <button class="btn secondary small" id="logout">Déconnexion</button>
    </header>
    <nav class="tabs" id="tabs"></nav>
    <main id="content"></main>
    <footer>Arianguard — vos requêtes DNS restent chez vous.</footer>`;
  const tabs = document.getElementById('tabs');
  for (const [id, label] of TABS) {
    const b = document.createElement('button');
    b.textContent = label;
    b.dataset.tab = id;
    if (id === currentTab) b.classList.add('active');
    b.addEventListener('click', () => { currentTab = id; renderShell(); renderTab(); });
    tabs.appendChild(b);
  }
  document.getElementById('refresh').addEventListener('click', renderTab);
  document.getElementById('logout').addEventListener('click', async () => {
    await api('/api/logout', { method: 'POST', body: {} });
    CSRF = null;
    renderLogin();
  });
}

async function renderTab() {
  const content = document.getElementById('content');
  const views = { overview: viewOverview, queries: viewQueries, filters: viewFilters, clients: viewClients, settings: viewSettings };
  content.innerHTML = '<p class="muted">Chargement…</p>';
  try {
    await views[currentTab](content);
  } catch (err) {
    content.innerHTML = `<p class="error-text">${esc(err.message)}</p>`;
  }
}

/* ---------------- Vues ---------------- */
async function viewOverview(el) {
  const [ov, status, topD, topC] = await Promise.all([
    api('/api/overview'), api('/api/status'), api('/api/top/domains?limit=5'), api('/api/top/clients?limit=5'),
  ]);
  el.innerHTML = `
    <div class="cards">
      <div class="card"><div class="value">${ov.total.toLocaleString('fr-FR')}</div><div class="label">Requêtes totales</div></div>
      <div class="card blocked"><div class="value">${ov.blocked.toLocaleString('fr-FR')}</div><div class="label">Bloquées</div></div>
      <div class="card allowed"><div class="value">${ov.blockedPercent} %</div><div class="label">Taux de blocage</div></div>
      <div class="card"><div class="value">${ov.uniqueClients}</div><div class="label">Clients</div></div>
      <div class="card"><div class="value">${status.filterCounts.listBlocked.toLocaleString('fr-FR')}</div><div class="label">Domaines bloqués (listes)</div></div>
    </div>
    <div class="panel" style="margin-top:1.25rem">
      <h2>Activité par heure (24 h)</h2>
      <canvas class="chart" id="hourly"></canvas>
    </div>
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:1.25rem" class="grid2">
      <div class="panel"><h2>Top domaines</h2>${topTable(topD.items, 'domain')}</div>
      <div class="panel"><h2>Top clients</h2>${topTable(topC.items, 'client')}</div>
    </div>`;
  drawHourly(document.getElementById('hourly'), ov.hourly);
}

function topTable(items, key) {
  if (!items.length) return '<p class="muted">Aucune donnée.</p>';
  return `<table><tr><th>${key === 'domain' ? 'Domaine' : 'Client'}</th><th>Total</th><th>Bloquées</th></tr>` +
    items.map((i) => `<tr><td class="mono">${esc(i[key])}</td><td>${i.total}</td><td>${i.blocked}</td></tr>`).join('') + '</table>';
}

function drawHourly(canvas, hourly) {
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth, h = canvas.clientHeight;
  canvas.width = w * dpr; canvas.height = h * dpr;
  const ctx = canvas.getContext('2d');
  ctx.scale(dpr, dpr);
  const max = Math.max(1, ...hourly);
  const bw = w / 24;
  ctx.fillStyle = '#4f8cff';
  hourly.forEach((v, i) => {
    const bh = (v / max) * (h - 20);
    ctx.fillRect(i * bw + 2, h - bh, bw - 4, bh);
  });
}

async function viewQueries(el) {
  const data = await api('/api/queries?limit=200');
  el.innerHTML = `
    <div class="panel">
      <h2>Requêtes récentes</h2>
      <div class="row" style="margin-bottom:.75rem">
        <div><label>Filtrer (domaine, client, action)</label><input type="text" id="qfilter" placeholder="ex. ads, 192.168, block"></div>
        <div style="flex:0"><button class="btn secondary" id="qapply">Appliquer</button></div>
      </div>
      <table><tr><th>Heure</th><th>Client</th><th>Domaine</th><th>Type</th><th>Résultat</th></tr>
      ${data.queries.map((q) => `<tr>
        <td class="muted">${esc(new Date(q.ts).toLocaleTimeString('fr-FR'))}</td>
        <td class="mono">${esc(q.client)}</td>
        <td class="mono">${esc(q.domain)}</td>
        <td>${esc(q.qtype)}</td>
        <td><span class="badge ${q.action === 'block' ? 'block' : 'allow'}">${q.action === 'block' ? 'bloquée' : 'autorisée'}</span></td>
      </tr>`).join('') || '<tr><td colspan="5" class="muted">Aucune requête journalisée.</td></tr>'}
      </table>
    </div>`;
  document.getElementById('qapply').addEventListener('click', async () => {
    const f = document.getElementById('qfilter').value;
    const d = await api('/api/queries?limit=200' + (f ? `&filter=${encodeURIComponent(f)}` : ''));
    renderQueriesRows(el, d.queries);
  });
}

function renderQueriesRows(el, queries) {
  const tbody = el.querySelector('table');
  tbody.innerHTML = '<tr><th>Heure</th><th>Client</th><th>Domaine</th><th>Type</th><th>Résultat</th></tr>' +
    queries.map((q) => `<tr>
      <td class="muted">${esc(new Date(q.ts).toLocaleTimeString('fr-FR'))}</td>
      <td class="mono">${esc(q.client)}</td>
      <td class="mono">${esc(q.domain)}</td>
      <td>${esc(q.qtype)}</td>
      <td><span class="badge ${q.action === 'block' ? 'block' : 'allow'}">${q.action === 'block' ? 'bloquée' : 'autorisée'}</span></td>
    </tr>`).join('');
}

async function viewFilters(el) {
  const [rules, lists, services] = await Promise.all([api('/api/rules'), api('/api/lists'), api('/api/services')]);
  const activeServices = rules.blockedServices || [];
  el.innerHTML = `
    <div class="panel">
      <h2>Services bloqués (style AdGuard Home)</h2>
      <p class="muted">Bloque d'un coup les domaines de services connus (YouTube, réseaux sociaux, streaming…).</p>
      <div style="display:flex;flex-wrap:wrap;gap:.5rem 1.25rem">
        ${services.services.map((s) => `<label class="toggle" style="flex:0 0 auto"><input type="checkbox" class="svc" data-svc="${s}" ${activeServices.includes(s) ? 'checked' : ''}> ${s}</label>`).join('')}
      </div>
      <div style="margin-top:.75rem"><button class="btn" id="save-services">Enregistrer</button> <span id="svc-msg" class="ok-text"></span></div>
    </div>
    <div class="panel">
      <h2>DNS rewrites (réponses fixes A/AAAA/CNAME/TXT)</h2>
      <div class="row">
        <div><label>Domaine</label><input type="text" id="rw-domain" placeholder="nas.local"></div>
        <div style="flex:0"><select id="rw-type" style="width:auto"><option>A</option><option>AAAA</option><option>CNAME</option><option>TXT</option></select></div>
        <div><label>Valeur</label><input type="text" id="rw-value" placeholder="192.168.1.20"></div>
        <div style="flex:0"><button class="btn" id="add-rw">Ajouter</button></div>
      </div>
      <h3>Rewrites actifs (${(rules.rewrites || []).length})</h3>
      <ul class="rules">${(rules.rewrites || []).map((r) => `<li><span class="pattern mono">${esc(r.domain)} → ${esc(r.type)} ${esc(r.value)}</span><button class="btn danger small" data-rwdel="${esc(r.id)}">Supprimer</button></li>`).join('') || '<li class="muted">Aucun</li>'}</ul>
    </div>
    <div class="panel">
      <h2>Listes de filtrage</h2>
    <div class="panel">
      <h2>Listes de filtrage</h2>
      <table><tr><th>Nom</th><th>Domaines</th><th>Mise à jour</th><th>État</th></tr>
      ${lists.lists.map((l) => `<tr>
        <td>${esc(l.name)}<br><span class="muted mono" style="font-size:.75rem">${esc(l.url)}</span></td>
        <td>${(l.domains || 0).toLocaleString('fr-FR')}</td>
        <td class="muted">${l.updatedAt ? esc(new Date(l.updatedAt).toLocaleString('fr-FR')) : '—'}</td>
        <td>${l.error ? `<span class="badge block">${esc(l.error)}</span>` : (l.enabled ? '<span class="badge allow">active</span>' : '<span class="badge block">désactivée</span>')}</td>
      </tr>`).join('')}</table>
      <div style="margin-top:.75rem"><button class="btn" id="update-lists">Mettre à jour les listes</button> <span id="update-msg" class="muted"></span></div>
    </div>
    <div class="panel">
      <h2>Règles personnalisées</h2>
      <div class="row">
        <div><label>Nouveau motif (domaine, *.wildcard ou /regex/)</label><input type="text" id="new-rule" placeholder="ex. tracker.example.com"></div>
        <div style="flex:0"><select id="new-rule-type" style="width:auto"><option value="block">Bloquer</option><option value="allow">Autoriser</option></select></div>
        <div style="flex:0"><button class="btn" id="add-rule">Ajouter</button></div>
      </div>
      <h3>Blocage personnalisé (${rules.blocked.length})</h3>
      <ul class="rules">${rules.blocked.map((r) => ruleRow(r)).join('') || '<li class="muted">Aucune</li>'}</ul>
      <h3>Autorisations personnalisées (${rules.allowed.length})</h3>
      <ul class="rules">${rules.allowed.map((r) => ruleRow(r)).join('') || '<li class="muted">Aucune</li>'}</ul>
    </div>`;
  document.getElementById('save-services').addEventListener('click', async () => {
    const services = [...el.querySelectorAll('.svc:checked')].map((c) => c.dataset.svc);
    try {
      await api('/api/settings', { method: 'PUT', body: { dns: { blockedServices: services } } });
      document.getElementById('svc-msg').textContent = 'Enregistré ✔';
    } catch (err) { alert(err.message); }
  });
  document.getElementById('add-rw').addEventListener('click', async () => {
    const domain = document.getElementById('rw-domain').value.trim();
    const value = document.getElementById('rw-value').value.trim();
    const type = document.getElementById('rw-type').value;
    if (!domain || !value) return;
    try { await api('/api/rewrites', { method: 'POST', body: { domain, type, value } }); await renderTab(); }
    catch (err) { alert(err.message); }
  });
  el.querySelectorAll('[data-rwdel]').forEach((b) => b.addEventListener('click', async () => {
    try { await api(`/api/rewrites/${b.dataset.rwdel}`, { method: 'DELETE' }); await renderTab(); }
    catch (err) { alert(err.message); }
  }));
  document.getElementById('update-lists').addEventListener('click', async (e) => {
    e.target.disabled = true;
    document.getElementById('update-msg').textContent = 'Téléchargement…';
    try {
      const res = await api('/api/lists/update', { method: 'POST', body: {} });
      document.getElementById('update-msg').textContent = res.results.map((r) => r.ok ? `OK — ${r.name}` : `ÉCHEC — ${r.name}`).join(' — ');
    } catch (err) { document.getElementById('update-msg').textContent = err.message; }
    e.target.disabled = false;
  });
  document.getElementById('add-rule').addEventListener('click', async () => {
    const pattern = document.getElementById('new-rule').value.trim();
    const type = document.getElementById('new-rule-type').value;
    if (!pattern) return;
    try { await api('/api/rules', { method: 'POST', body: { pattern, type } }); await renderTab(); }
    catch (err) { alert(err.message); }
  });
  el.querySelectorAll('[data-del]').forEach((b) => b.addEventListener('click', async () => {
    try { await api(`/api/rules/${b.dataset.del}`, { method: 'DELETE' }); await renderTab(); }
    catch (err) { alert(err.message); }
  }));
}

function ruleRow(r) {
  return `<li><span class="pattern mono">${esc(r.pattern ?? r)}</span><button class="btn danger small" data-del="${esc(r.id)}">Supprimer</button></li>`;
}

async function viewClients(el) {
  const rules = await api('/api/rules');
  el.innerHTML = `
    <div class="panel">
      <h2>Clients et règles par appareil</h2>
      <p class="muted">Associez une IP à un nom et à des règles spécifiques (ex. bloquer les réseaux sociaux sur l'IP d'un appareil).</p>
      <div class="row">
        <div><label>Adresse IP</label><input type="text" id="c-ip" placeholder="192.168.1.50"></div>
        <div><label>Nom</label><input type="text" id="c-name" placeholder="TV salon"></div>
        <div><label>Domaines bloqués (séparés par des virgules)</label><input type="text" id="c-blocked" placeholder="tiktok.com, instagram.com"></div>
        <div style="flex:0"><button class="btn" id="add-client">Enregistrer</button></div>
      </div>
      <h3>Appareils enregistrés (${rules.clients.length})</h3>
      <ul class="rules">${rules.clients.map((c) => `<li>
        <span class="pattern"><strong>${esc(c.name)}</strong> <span class="mono muted">${esc(c.ip)}</span>
        ${c.blocked?.length ? `<br><span class="muted">bloqués : ${esc(c.blocked.join(', '))}</span>` : ''}</span>
        <button class="btn danger small" data-cdel="${esc(c.ip)}">Supprimer</button></li>`).join('') || '<li class="muted">Aucun</li>'}</ul>
    </div>`;
  document.getElementById('add-client').addEventListener('click', async () => {
    try {
      await api('/api/clients', { method: 'POST', body: {
        ip: document.getElementById('c-ip').value.trim(),
        name: document.getElementById('c-name').value.trim(),
        blocked: document.getElementById('c-blocked').value.split(',').map((s) => s.trim()).filter(Boolean),
      } });
      await renderTab();
    } catch (err) { alert(err.message); }
  });
  el.querySelectorAll('[data-cdel]').forEach((b) => b.addEventListener('click', async () => {
    try { await api(`/api/clients/${encodeURIComponent(b.dataset.cdel)}`, { method: 'DELETE' }); await renderTab(); }
    catch (err) { alert(err.message); }
  }));
}

async function viewSettings(el) {
  const [s, status, dhcp] = await Promise.all([api('/api/settings'), api('/api/status'), api('/api/dhcp').catch(() => ({ enabled: false }))]);
  el.innerHTML = `
    <div class="panel">
      <h2>Serveur DHCP (optionnel)</h2>
      ${dhcp.enabled ? `<p>✅ Actif — Arianguard distribue les IP (<span class="mono">${esc(dhcp.range)}</span>) et annonce son DNS (<span class="mono">${esc(dhcp.dns?.[0] || '')}</span>). Baux actifs : ${dhcp.leases.length}</p>
      <table><tr><th>MAC</th><th>IP</th><th>Nom</th><th>Expiration</th></tr>
      ${dhcp.leases.map((l) => `<tr><td class="mono">${esc(l.mac)}</td><td class="mono">${esc(l.ip)}</td><td>${esc(l.hostname || '—')}</td><td class="muted">${esc(new Date(l.expiresAt).toLocaleString('fr-FR'))}</td></tr>`).join('') || '<tr><td colspan="4" class="muted">Aucun bail</td></tr>'}</table>
      <p class="muted" style="margin-top:.5rem">À activer dans config.json → dns.dhcp.enabled=true (redémarrage requis).</p>`
      : '<p class="muted">Inactif. Pour que le Pi distribue lui-même les IP + son DNS : <code>"dhcp": {"enabled": true, ...}</code> dans config.json, puis redémarrer. Plus besoin de toucher la box !</p>'}
    </div>
    <div class="panel">
      <h2>Filtrage DNS</h2>
      <label class="toggle"><input type="checkbox" id="s-enabled" ${s.dns.filteringEnabled ? 'checked' : ''}> Activer le filtrage</label>
      <div class="row" style="margin-top:.75rem">
        <div><label>Réponse de blocage</label>
          <select id="s-blockmode">
            <option value="nxdomain" ${s.dns.blockResponse === 'nxdomain' ? 'selected' : ''}>NXDOMAIN (recommandé)</option>
            <option value="zero" ${s.dns.blockResponse === 'zero' ? 'selected' : ''}>0.0.0.0 / ::</option>
            <option value="refused" ${s.dns.blockResponse === 'refused' ? 'selected' : ''}>REFUSED</option>
          </select></div>
        <div><label>Serveurs DNS amont</label><input type="text" id="s-upstreams" value="${esc(s.dns.upstreams.join(', '))}"></div>
        <div style="flex:0;align-self:end"><label class="toggle"><input type="checkbox" id="s-safesearch" ${s.dns.safeSearch ? 'checked' : ''}> SafeSearch</label></div>
      </div>
      <div style="margin-top:1rem"><button class="btn" id="save-dns">Enregistrer</button> <span id="save-msg" class="ok-text"></span></div>
    </div>
    <div class="panel">
      <h2>Confidentialité</h2>
      <label class="toggle"><input type="checkbox" id="p-log" ${s.privacy.logQueries ? 'checked' : ''}> Journaliser les requêtes (domaines)</label>
      <div style="margin-top:.5rem"><label class="toggle"><input type="checkbox" id="p-anon" ${s.privacy.anonymizeLastOctet ? 'checked' : ''}> Anonymiser les IP clients (dernier octet masqué)</label></div>
      <div style="margin-top:1rem"><button class="btn" id="save-privacy">Enregistrer</button></div>
    </div>
    <div class="panel">
      <h2>Sécurité du compte</h2>
      <div class="row">
        <div><label>Nouveau mot de passe (12 caractères min.)</label><input type="password" id="new-pwd" autocomplete="new-password"></div>
        <div style="flex:0"><button class="btn" id="change-pwd">Changer le mot de passe</button></div>
      </div>
    </div>
    <div class="panel">
      <h2>État du système</h2>
      <table>
        <tr><td>Version</td><td class="mono">${esc(status.version)}</td></tr>
        <tr><td>Uptime</td><td>${Math.floor(status.uptimeSec / 60)} min</td></tr>
        <tr><td>Upstreams</td><td>${Object.entries(status.upstreams).map(([ip, h]) => `<span class="mono">${ip} ${h.ok ? '<span class="badge allow">ok</span>' : '<span class="badge block">down</span>'}</span>`).join(' ')}</td></tr>
        <tr><td>Listes chargées</td><td>${status.filterCounts.listBlocked.toLocaleString('fr-FR')} domaines bloqués, ${status.filterCounts.listAllowed.toLocaleString('fr-FR')} autorisés</td></tr>
      </table>
    </div>`;
  document.getElementById('save-dns').addEventListener('click', async () => {
    try {
      await api('/api/settings', { method: 'PUT', body: { dns: {
        filteringEnabled: document.getElementById('s-enabled').checked,
        blockResponse: document.getElementById('s-blockmode').value,
        upstreams: document.getElementById('s-upstreams').value.split(',').map((s) => s.trim()).filter(Boolean),
        safeSearch: document.getElementById('s-safesearch').checked,
      } } });
      document.getElementById('save-msg').textContent = 'Enregistré';
    } catch (err) { alert(err.message); }
  });
  document.getElementById('save-privacy').addEventListener('click', async () => {
    try {
      await api('/api/settings', { method: 'PUT', body: { privacy: {
        logQueries: document.getElementById('p-log').checked,
        anonymizeLastOctet: document.getElementById('p-anon').checked,
      } } });
      alert('Enregistré');
    } catch (err) { alert(err.message); }
  });
  document.getElementById('change-pwd').addEventListener('click', async () => {
    try {
      await api('/api/password', { method: 'POST', body: { newPassword: document.getElementById('new-pwd').value } });
      alert('Mot de passe changé (les autres sessions sont révoquées)');
    } catch (err) { alert(err.message); }
  });
}

init();
