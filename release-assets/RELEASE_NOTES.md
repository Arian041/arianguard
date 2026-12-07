# 🛡️ Arianguard v1.0.3

Serveur **DNS filtrant auto-hébergé** (style AdGuard Home / Pi-hole) — bloque pubs, traqueurs et malware au niveau DNS, pour tout le réseau. **100 % Node.js, zéro dépendance externe.**

## 📦 Contenu de la release

| Asset | Contenu | Taille |
|---|---|---|
| `Arianguard-1.0.3-windows-x64-app.zip` | **Application avec fenêtre** (Electron) : serveur DNS + dashboard intégré + icône barre des tâches | ~130 Mo |
| `Arianguard-1.0.3-windows-x64-console.zip` | `.exe` console autonome (Node SEA), plus léger | ~33 Mo |

## ▶️ Installation (autre PC)

1. Télécharger et **débloquer** le zip (clic droit → Propriétés → « Débloquer ») puis extraire
2. Lancer **`Arianguard.exe` EN ADMINISTRATEUR** (clic droit → « Exécuter en tant qu'administrateur ») — obligatoire pour le port 53
3. Le dashboard s'ouvre dans la fenêtre ; au premier lancement, le mot de passe est dans `%APPDATA%\Arianguard\data\credentials.txt`
4. Dans la box Internet (DHCP), mettre **DNS principal = IP du PC** où tourne Arianguard → tout le réseau est filtré

## ✨ Fonctionnalités

- Filtrage DNS UDP/TCP : **274 454 domaines** (StevenBlack + AdGuard DNS), allowlist, wildcards, regex, règles par appareil, SafeSearch
- **Cache DNS TTL** (~21 000 req/s en cache vs ~400 via l'amont), **DNS 0x20** anti cache-poisoning, **RFC 8482** anti-amplification, rate-limiting par client
- Dashboard sécurisé : mot de passe **scrypt**, sessions hachées, **CSRF**, rate-limiting des connexions, gzip/ETag, CSP/HSTS
- Statistiques temps réel : requêtes, taux de blocage, top domaines/clients, journal
- Mises à jour des listes automatiques (ETag/304)

## 🐛 Correctif v1.0.3

Fix : la fenêtre « Démarrage… » s'affiche immédiatement (plus d'écran noir au premier lancement) + boîte d'erreur claire si pas admin.

## 🧪 Qualité

33 tests unitaires + smoke test de bout en bout + benchmark — voir le repo (`npm test`).

## ⚠️ Note

Exécutable non signé : Windows Defender/SmartScreen peut afficher un avertissement au premier lancement → « Informations complémentaires → Exécuter quand même ». Pour une diffusion large, une signature de code est recommandée.
