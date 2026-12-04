// Arianguard — point d'entrée CLI.
// Charge la configuration, démarre le serveur DNS filtrant et le dashboard,
// planifie les mises à jour des listes de blocage.
import { startArianguard } from './core.js';

const arianguard = await startArianguard();

const shutdown = async (signal) => {
  await arianguard.stop();
  process.exit(0);
};
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
