// Services bloqués prédéfinis (équivalent de la fonction "Blocked services"
// d'AdGuard Home) : chaque service = ensemble de domaines à bloquer.
export const SERVICES = {
  youtube: ['youtube.com', 'youtu.be', 'googlevideo.com', 'ytimg.com', 'youtubei.googleapis.com'],
  facebook: ['facebook.com', 'fb.com', 'fbcdn.net', 'messenger.com'],
  instagram: ['instagram.com', 'cdninstagram.com'],
  tiktok: ['tiktok.com', 'tiktokcdn.com', 'musical.ly', 'byteoversea.com'],
  twitter: ['twitter.com', 'x.com', 't.co', 'adsymptotic.com'],
  snapchat: ['snapchat.com', 'sc-asset.net'],
  twitch: ['twitch.tv', 'ttvnw.net', 'jtvnw.net'],
  netflix: ['netflix.com', 'nflxvideo.net', 'nflximg.net'],
  spotify: ['spotify.com', 'scdn.co', 'pscdn.co'],
  telegram: ['telegram.org', 't.me', 'tdesktop.com'],
  whatsapp: ['whatsapp.com', 'whatsapp.net', 'wa.me'],
  reddit: ['reddit.com', 'redd.it', 'redditmedia.com'],
  gambling: ['bet365.com', 'pokerstars.com', 'unibet.com', 'bwin.com'],
  dating: ['tinder.com', 'bumble.com', 'hinge.co', 'match.com'],
  adult: ['pornhub.com', 'xvideos.com', 'xhamster.com', 'xnxx.com'],
};

export function serviceMatch(domain, enabledServices, services = SERVICES) {
  const d = domain.toLowerCase().replace(/\.$/, '');
  for (const svc of enabledServices) {
    const domains = services[svc];
    if (!domains) continue;
    for (const sd of domains) {
      if (d === sd || d.endsWith('.' + sd)) return svc;
    }
  }
  return null;
}
