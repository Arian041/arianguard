// Arianguard — application Windows (Electron).
// Le processus principal démarre le cœur Arianguard (serveur DNS + dashboard
// web sur 127.0.0.1) puis affiche le dashboard dans une fenêtre native,
// avec une icône dans la barre des tâches.
const { app, BrowserWindow, Tray, Menu, dialog, shell } = require('electron');
const path = require('path');
const fs = require('fs');

// Nom propre pour le dossier de données : %APPDATA%\Arianguard
app.setName('Arianguard');

// Migration : conserve les données de l'ancien dossier "arianguard-app"
(function migrateUserData() {
  const roaming = app.getPath('appData');
  const oldDir = path.join(roaming, 'arianguard-app');
  const newDir = app.getPath('userData');
  try {
    if (oldDir !== newDir && fs.existsSync(path.join(oldDir, 'data')) && !fs.existsSync(path.join(newDir, 'data'))) {
      fs.cpSync(oldDir, newDir, { recursive: true });
    }
  } catch { /* migration best-effort */ }
})();

// Une seule instance : un second lancement réactive la fenêtre existante
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });
  main();
}

let mainWindow = null;
let tray = null;
let core = null;
let quitting = false;

async function main() {
  // Dossier de données writable (standard Windows : AppData/Roaming/Arianguard)
  process.env.ARIANGUARD_HOME = app.getPath('userData');
  // En mode packagé, le cœur est embarqué : racine = dossier de l'app
  const corePath = path.join(__dirname, 'src/core.js');
  const { startArianguard, VERSION } = await import('file://' + corePath.replace(/\\/g, '/'));

  const url = `http://127.0.0.1:${process.env.ARIANGUARD_WEB_PORT || 3000}/`;

  app.whenReady().then(async () => {
    // Fenêtre créée IMMÉDIATEMENT avec un écran d'attente, pour toujours
    // donner un retour visuel même si le démarrage du cœur est long.
    mainWindow = new BrowserWindow({
      width: 1180,
      height: 820,
      minWidth: 900,
      minHeight: 600,
      title: 'Arianguard — démarrage…',
      icon: path.join(__dirname, 'icon.png'),
      autoHideMenuBar: true,
      backgroundColor: '#0f141b',
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
      },
    });
    mainWindow.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(
      '<body style="background:#0f141b;color:#e6edf3;font-family:sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0"><div style="text-align:center"><div style="font-size:48px">🛡️</div><h1>Arianguard démarre…</h1><p style="color:#8b98a9">Chargement des listes de filtrage, merci de patienter.</p></div></body>'
    ));

    // Démarre le cœur UNE FOIS l'app prête : la boîte d'erreur pourra s'afficher
    try {
      core = await startArianguard();
    } catch (err) {
      console.error('[Arianguard] Erreur de démarrage :', err);
      dialog.showErrorBox('Arianguard — erreur de démarrage',
        `Impossible de démarrer le serveur DNS :\n\n${err.message}\n\nVérifiez que le port ${process.env.ARIANGUARD_DNS_PORT || 53} est libre et que l'application est lancée EN ADMINISTRATEUR (clic droit → Exécuter en tant qu'administrateur).`);
      app.quit();
      return;
    }
    core.logger.info('Application Electron prête', { url, version: VERSION });
    mainWindow.setTitle('Arianguard');
    mainWindow.loadURL(`http://127.0.0.1:${core.config.web.port}/`);
    mainWindow.webContents.setWindowOpenHandler(({ url: u }) => {
      shell.openExternal(u);
      return { action: 'deny' };
    });

    // Fermeture → réduction dans la barre des tâches (pas de quit)
    mainWindow.on('close', (e) => {
      if (!quitting) {
        e.preventDefault();
        mainWindow.hide();
      }
    });

    createTray();
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) mainWindow.show();
      else mainWindow.show();
    });
  });

  app.on('before-quit', async (e) => {
    if (!quitting && core) {
      e.preventDefault();
      quitting = true;
      try { await core.stop(); } catch { /* ignore */ }
      app.quit();
    }
  });
}

function createTray() {
  const iconPath = path.join(__dirname, 'icon.png');
  tray = new Tray(iconPath);
  const menu = Menu.buildFromTemplate([
    { label: '🛡️ Ouvrir le dashboard', click: () => { mainWindow.show(); mainWindow.focus(); } },
    { type: 'separator' },
    {
      label: 'Quitter Arianguard',
      click: () => {
        quitting = true;
        app.quit();
      },
    },
  ]);
  tray.setToolTip('Arianguard — DNS filtrant actif');
  tray.setContextMenu(menu);
  tray.on('click', () => { mainWindow.show(); mainWindow.focus(); });
}
