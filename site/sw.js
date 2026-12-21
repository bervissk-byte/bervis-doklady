// Minimálny service worker: umožní "Pridať na plochu". Dáta sa necachujú.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', () => {});
