# Arianguard

Serveur **DNS filtrant auto-hébergeable**, dans l'esprit d'AdGuard Home / Pi-hole :
il bloque pubs, traqueurs et domaines malveillants **avant même qu'ils n'atteignent
vos appareils**, et vous donne un dashboard pour tout contrôler.

**Zéro dépendance externe** (Node.js ≥ 20 uniquement) : toute la pile — serveur DNS,
filtrage, dashboard, authentification — tient dans la bibliothèque standard de Node.
Surface d'attaque minimale, audit facile.

## Fonctionnalités

| Domaine | Détail |
|---|---|
| Filtrage DNS | Listes descargées automatiquement (StevenBlack, AdGuard DNS…), formats hosts, AdGuard (`||x^`) et domaines nus |
| Règles fines | Blocklist / allowlist personnalisées, wildcards (`*.x.com`), regex (`/regex/`), règles **par client (IP)** |
| SafeSearch | Redirection CNAME de Google, Bing, DuckDuckGo, YouTube vers leurs versions filtrées |
| Réponses de blocage | `NXDOMAIN` (recommandé), `0.0.0.0`/`::`, ou `REFUSED` |
| Statistiques | Requêtes totales/bloquées, taux de blocage, top domaines/clients, activité horaire, journal des requêtes |
| Confidentialité | Journal optionnel, anonymisation des IP (dernier octet masqué), rétention configurable — **les données restent chez vous** |
| Sécurité | Mot de passe haché en **scrypt**, sessions à jetons (stockés hachés), cookie `HttpOnly`/`SameSite=Strict`, **CSRF** sur chaque mutation, rate-limiting des connexions, en-têtes de sécurité (CSP, nosniff, DENY…), HTTPS optionnel, bind `127.0.0.1` par défaut |

## Application Windows avec fenêtre (Electron)

L'application embarque le serveur DNS **et** le dashboard dans une fenêtre native,
avec icône dans la barre des tâches (clic = rouvrir, menu = quitter proprement) :

```powershell
npm run build:app      # génère app/dist/win-unpacked/Arianguard.exe (~210 Mo)
```

- Lancer `app\dist\win-unpacked\Arianguard.exe` **en administrateur** (port 53)
- Le dashboard s'ouvre automatiquement dans la fenêtre. Au **premier lancement**,
  un mot de passe est généré dans `%APPDATA%\Arianguard\data\credentials.txt`
  (change-le ensuite dans l'onglet Paramètres)
- Une seule instance : relancer l'app réveille la fenêtre existante
- Fermer la fenêtre la réduit en barre des tâches ; le DNS continue de filtrer

> Plus lourd qu'un simple .exe (~210 Mo car Chromium est embarqué). Alternative
> ultra-légère (~5 Mo) : packager avec **Tauri** (nécessite la chaîne Rust).

## Exécutable Windows (.exe autonome, mode console)

Un seul fichier `arianguard.exe` embarque tout (runtime Node + appli + dashboard) :

```powershell
npm run build:exe      # génère dist\arianguard.exe (~90 Mo, Node SEA officiel)
npm run test:exe       # vérifie le .exe de bout en bout
```

```powershell
dist\arianguard.exe                          # lancer (admin requis pour le port 53)
# Test sans admin :  $env:ARIANGUARD_DNS_PORT=15353; dist\arianguard.exe
```

**Démarrage automatique au boot (Windows)** — un `.exe` console ne peut pas être
enregistré directement avec `sc.exe` (erreur 1053), le script utilise donc un
wrapper : **NSSM** s'il est installé (`choco install nssm`), sinon une **tâche
planifiée SYSTEM** intégrée à Windows :

```powershell
# PowerShell administrateur :
.\scripts\install-service.ps1               # installe + démarre
.\scripts\uninstall-service.ps1             # retire
# Vérifier :  Get-Service Arianguard   ou   schtasks /query /tn Arianguard /v
```

Le `.exe` écrit sa config et ses données à côté de lui (`data/`), ou dans le dossier
pointé par la variable `ARIANGUARD_HOME`. Le mot de passe initial est dans
`data\credentials.txt`.

> Note : un .exe auto-généré peut déclencher un avertissement antivirus le temps
> qu'il gagne en réputation ; pour une diffusion large, signez-le avec un
> certificat de signature de code.

## Démarrage rapide (mode source)

```bash
# 1. Lancer (ports par défaut : DNS 53, dashboard 3000)
sudo node src/main.js        # sudo nécessaire pour le port 53

# …ou en non-root pour tester :
ARIANGUARD_DNS_PORT=15353 ARIANGUARD_WEB_PORT=3080 node src/main.js
```

Au **premier démarrage**, un mot de passe admin aléatoire est généré et écrit dans
`data/credentials.txt` (permissions 600) — connectez-vous au dashboard
(`http://127.0.0.1:3000`) avec, puis changez-le dans l'onglet **Paramètres**.

## Configuration

Copiez `config/default.json` en `config/config.json` et adaptez :

```json
{
  "dns": {
    "port": 53,
    "upstreams": ["https://cloudflare-dns.com/dns-query", "1.1.1.1"],
    "blockResponse": "nxdomain",
    "safeSearch": true
  },
  "web": { "port": 3000, "bind": "127.0.0.1", "tls": { "enabled": true, "cert": "data/certs/arianguard.crt", "key": "data/certs/arianguard.key" } },
  "lists": { "updateIntervalHours": 24, "sources": [ { "name": "…", "url": "…", "enabled": true } ] }
}
```

Formats d'upstream acceptés : `1.1.1.1` (UDP 53), `https://…/dns-query` (**DoH**, chiffré),
`tls://9.9.9.9` ou `9.9.9.9:853` (**DoT**, chiffré). Par défaut : DoH Cloudflare + Quad9, repli UDP.

Surcharge possible par variables d'environnement : `ARIANGUARD_CONFIG`,
`ARIANGUARD_DNS_PORT`, `ARIANGUARD_WEB_PORT`, `ARIANGUARD_DATA_DIR`, `LOG_LEVEL`.

### Activer le HTTPS du dashboard

```bash
./scripts/generate-cert.sh        # certificat auto-signé (openssl)
# puis "web.tls.enabled": true dans config/config.json
```

## Utiliser comme serveur DNS

Pointez vos appareils / votre routeur vers l'IP de la machine :

- **Routeur** : définissez l'IP d'Arianguard comme DNS primaire dans le DHCP.
- **Un appareil** : `Paramètres réseau → DNS = <ip-arianguard>`.
- **Test rapide** : `nslookup doubleclick.net <ip-arianguard>` → doit répondre `NXDOMAIN`.

## Déploiement en service (Linux)

```bash
sudo cp -r . /opt/arianguard
sudo cp arianguard.service /etc/systemd/system/
sudo systemctl enable --now arianguard
```

Le service tourne avec un durcissement systemd (`ProtectSystem=strict`,
`NoNewPrivileges`, capacité limitée à `CAP_NET_BIND_SERVICE` pour le port 53).

## 📊 Comparaison avec AdGuard Home (analyse du code : AdguardTeam/AdGuardHome)

AdGuard Home (Go, dnsproxy + urlfilter) reste plus riche sur certains points. Arianguard v1.1.0 intègre les plus utiles :

| Fonctionnalité | AdGuard Home | Arianguard v1.1.0 |
|---|---|---|
| Filtrage DNS + listes | ✅ | ✅ |
| Cache TTL + **serve-stale** (réponse servie même expirée si l'amont est down) | ✅ | ✅ **ajouté** |
| **DNS rewrites** (réponses A/AAAA/CNAME/TXT fixes, ex. `nas.local → 192.168.1.20`) | ✅ | ✅ **ajouté** |
| **Services bloqués prédéfinis** (YouTube, TikTok, Netflix, réseaux sociaux…) globaux ou par client | ✅ | ✅ **ajouté** |
| Réponse de blocage avec **IP personnalisée** | ✅ | ✅ **ajouté** (`dns.blockIp`) |
| Upstream trié par **latence** | ✅ | ✅ **ajouté** |
| Règles par client | ✅ + noms rDNS/DHCP/WHOIS | ✅ par IP + noms rDNS (v1.4.0) |
| DoH / DoT amont chiffrés (RFC 8484 / 7858) | ✅ (DoQ aussi) | ✅ **ajouté v1.3.0** (DoQ en backlog) |
| Upstream trié par latence + health check | ✅ | ✅ |
| **Serveur DHCP intégré** (distribue IP + DNS lui-même, plus besoin de toucher la box) | ✅ | ✅ **ajouté v1.4.0** |
| Noms de clients via **rDNS** (PTR) dans les stats | ✅ | ✅ **ajouté v1.4.0** (`dns.resolveClientNames`) |
| DNSSEC (validation signatures) | ✅ optionnel | ⏳ non faisable proprement en Node natif (crypto OK mais chaîne de confiance lourde) |
| DoQ (QUIC) amont | ✅ | ⏳ pas de QUIC dans la stdlib Node |
| Zéro dépendance, auditable, .exe/app Windows prêts | ❌ (binaire Go) | ✅ |

## Tests & performance

```bash
npm test                 # 33 tests unitaires (codec DNS, listes, moteur, cache, API sécurisée)
node scripts/smoke.mjs   # test de bout en bout : vraies requêtes DNS + API
node scripts/bench.mjs   # benchmark : débit selon le type de requête
```

### Optimisations intégrées (meilleures pratiques)

| Technique | Pourquoi | Gain mesuré |
|---|---|---|
| **Cache DNS respectant les TTL** (bornes min/max configurables, éviction FIFO bornée) | Évite de solliciter l'amont pour les domaines déjà résolus | **~21 000 req/s en cache vs ~400 req/s via l'amont** (~50×) |
| **DNS 0x20** : casse aléatoire du QNAME vers l'amont + validation octet par octet de la réponse | Contre le cache poisoning (usurpation d'ID/question) | Rejet des réponses non conformes |
| **RFC 8482** : réponse minimale vide aux requêtes `ANY` | Anti-amplification DDoS | Supprime le vecteur ANY |
| **Rate-limiting par client** (token bucket, type RRL de BIND) | Limite l'amplification et l'abus | configurable (`dns.rateLimitPerSec`) |
| Regex custom **combinées en une seule passe** | 1 évaluation regex au lieu de N | O(1) regex par requête |
| Listes téléchargées **en parallèle** avec `ETag`/`304` + écriture atomique | Màj rapides et sûres | 274 454 domaines chargés en ~1,3 s ; 2ᵉ passage en 304 |
| scrypt **N=2^16** (compromis OWASP 2^15–2^17), paramètres stockés avec le hash | Hash résistant GPU/ASIC, migration douce des anciens hash | ~64 Mo / ~100 ms par vérif |
| gzip + ETag/304 + HSTS (en TLS) côté web | Dashboard plus rapide et plus sûr | réponses texte compressées |
| Stats bornées en mémoire (top domaines, journal circulaire) | Pas de fuite mémoire en production | bornes configurables |

Décision locale (blocage) : **~15 600 req/s** mesuré en UDP pipeliné sur une machine de test.

### v1.2.0 — comparatif mesuré contre AdGuard Home (même machine, même méthode)

Après optimisation du chemin chaud (cache des réponses de blocage, ring buffer O(1),
parsing DNS en une passe, timestamps en cache) :

| Scénario | Arianguard v1.2.0 | AdGuard Home v0.107.71 (binaire officiel) |
|---|---|---|
| Domaine bloqué (local) | **~23 000 req/s** | ~16 000–26 000 req/s |
| Réponse en cache | **~30 000 req/s** | ~29 000–48 000 req/s |
| Domaine unique (via amont) | ~500 req/s (limité par le réseau) | identique (limité par le réseau) |

L'écart vient surtout de Go (compilé, multi-cœurs natif) vs Node (interprété, 1 thread) ;
`SO_REUSEPORT` n'étant pas disponible sous Windows, le cluster multi-port n'est pas possible.
Sur Raspberry Pi (ARM, 4 cœurs), l'écart se resserre nettement en pratique.

Reproduire : `node scripts/bench.mjs` (Arianguard) et `node scripts/bench-port.mjs <port> <label>`.

## Architecture

```
src/
main.js               point d'entrée, config, planification
dns/
codec.js          encode/décode de paquets DNS (RFC 1035)
upstream.js       relais UDP vers 1.1.1.1 & co (timeout + bascule)
server.js         serveurs UDP + TCP, décision de filtrage
filter/
lists.js          parseurs de listes + téléchargement/màj
engine.js         moteur de décision (allow/block/safesearch)
safesearch.js     table CNAME SafeSearch
web/
http.js           mini-routeur, statiques sûrs, en-têtes de sécurité
api.js            API JSON (auth + CSRF requis)
server.js         HTTP/HTTPS
public/           dashboard (SPA vanilla : aucun build)
auth.js               scrypt, sessions, CSRF, rate-limiting
stats.js              compteurs + journal de requêtes
store.js              persistance JSON atomique
```

## Notes de sécurité

- Le mot de passe n'est **jamais stocké en clair** (scrypt N=2^16, sel aléatoire, comparaison à temps constant).
- **DNS 0x20** côté amont : la casse du nom envoyé est aléatoire et la réponse n'est acceptée que si elle correspond exactement (anti cache poisoning).
- Les jetons de session sont stockés **hachés** côté serveur ; la déconnexion les révoque.
- Toute mutation de l'API exige le jeton **CSRF** lié à la session.
- 5 échecs de connexion → verrouillage temporaire de l'IP (15 min).
- Le dashboard écoute sur `127.0.0.1` par défaut : pour un accès distant, passez par
  un **reverse proxy TLS** (Caddy/Nginx) ou activez le HTTPS interne.
- Les requêtes DNS elles-mêmes restent en clair (UDP 53) côté clients — c'est le
  standard DNS ; pour chiffrer le dernier kilomètre, pointez les clients vers un
  resolver compatibles DoH/DoT en amont, ou déployez Arianguard derrière un tunnel TLS.
