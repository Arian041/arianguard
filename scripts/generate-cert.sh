#!/usr/bin/env bash
# Génère un certificat auto-signé pour activer le HTTPS du dashboard.
# Usage : ./scripts/generate-cert.sh
set -euo pipefail
DIR="$(cd "$(dirname "$0")/.." && pwd)/data/certs"
mkdir -p "$DIR"
openssl req -x509 -newkey rsa:2048 -nodes \
  -keyout "$DIR/arianguard.key" \
  -out "$DIR/arianguard.crt" \
  -days 825 -subj "/CN=arianguard.local" \
  -addext "subjectAltName=DNS:arianguard.local,DNS:localhost,IP:127.0.0.1"
chmod 600 "$DIR/arianguard.key"
echo "Certificat créé dans $DIR (validité 825 jours)."
echo "Activez ensuite web.tls.enabled=true dans config/config.json"
