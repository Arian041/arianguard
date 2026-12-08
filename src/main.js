// Arianguard — point d'entrée CLI.
// Charge la configuration, démarre le serveur DNS filtrant et le dashboard,
// planifie les mises à jour des listes de blocage.
// (Pas de top-level await : le bundle SEA exige du CJS sans TLA.)
import { startArianguard } from './core.js';

startArianguard()
  .then((arianguard) => {
    const shutdown = async () => {
      await arianguard.stop();
      process.exit(0);
    };
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
  })
  .catch((err) => {
    console.error('Échec du démarrage :', err);
    process.exit(1);
  });
