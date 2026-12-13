const C='cr-pwa-32';
self.addEventListener('install',e=>{e.waitUntil(caches.open(C).then(c=>c.addAll(['/loading2.jpg','/icon-192.png','/icon-512.png'])).then(()=>self.skipWaiting()).catch(()=>self.skipWaiting()))});
self.addEventListener('activate',e=>e.waitUntil(self.clients.claim()));
self.addEventListener('fetch',e=>{const u=new URL(e.request.url);if(e.request.method!=='GET'||u.origin!==location.origin||u.pathname.startsWith('/socket.io')||/\.mp3$/.test(u.pathname))return;
if(/\.(jpg|png)$/.test(u.pathname)){e.respondWith(caches.match(e.request).then(r=>r||fetch(e.request).then(x=>{const y=x.clone();caches.open(C).then(c=>c.put(e.request,y));return x})));return}
e.respondWith(fetch(e.request).then(x=>{if(u.pathname==='/'&&x.ok){const y=x.clone();caches.open(C).then(c=>c.put('/',y))}return x}).catch(()=>caches.match(e.request).then(r=>r||caches.match('/'))))});
