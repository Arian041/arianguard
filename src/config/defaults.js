// Configuration par défaut embarquée dans le code (fonctionne aussi bien en
// mode source qu'empaqueté dans le .exe). config/default.json reste fourni à
// titre de documentation ; la config utilisateur est config/config.json.
export default {
  dns: {
    port: 53,
    bind: '0.0.0.0',
    upstreams: ['https://cloudflare-dns.com/dns-query', 'https://dns.quad9.net/dns-query', '1.1.1.1'],
    // Formats acceptés : IP (UDP 53), https://…/dns-query (DoH), tls://IP ou IP:853 (DoT)
    upstreamTimeoutMs: 3000,
    blockResponse: 'nxdomain',
    filteringEnabled: true,
    safeSearch: false,
    cacheTtlOverrideSec: 60,
    cacheMaxEntries: 10000,
    cacheMinTtlSec: 0,
    cacheMaxTtlSec: 86400,
    rateLimitPerSec: 100,
    blockIp: '0.0.0.0',
    blockedServices: [],
    resolveClientNames: false,
    dhcp: {
      enabled: false,
      rangeStart: '192.168.1.100',
      rangeEnd: '192.168.1.250',
      gateway: '192.168.1.1',
      netmask: '255.255.255.0',
      leaseSeconds: 86400,
    },
  },
  web: {
    port: 3000,
    bind: '127.0.0.1',
    tls: {
      enabled: false,
      cert: 'data/certs/arianguard.crt',
      key: 'data/certs/arianguard.key',
    },
  },
  auth: {
    sessionTtlHours: 24,
    maxLoginAttempts: 5,
    lockoutMinutes: 15,
  },
  privacy: {
    logQueries: true,
    queryLogMax: 2000,
    statsRetentionDays: 30,
    statsMaxDomains: 50000,
    anonymizeLastOctet: false,
  },
  lists: {
    updateIntervalHours: 24,
    sources: [
      {
        name: 'StevenBlack (ads + malware)',
        url: 'https://raw.githubusercontent.com/StevenBlack/hosts/master/hosts',
        enabled: true,
        type: 'auto',
      },
      {
        name: 'AdGuard DNS filter',
        url: 'https://adguardteam.github.io/AdGuardSDNSFilter/Filters/filter.txt',
        enabled: true,
        type: 'auto',
      },
    ],
  },
  dataDir: 'data',
};
