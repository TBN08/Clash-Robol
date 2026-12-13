'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const { Server } = require('socket.io');
const { createGameServer } = require('./game-server');

const page = path.join(__dirname, 'index.html');
const FILES = {
  '/manifest.webmanifest': ['application/manifest+json', 'manifest.webmanifest', 'no-cache'],
  '/sw.js': ['text/javascript', 'sw.js', 'no-cache'],
  '/icon-192.png': ['image/png', 'icon-192.png'], '/icon-512.png': ['image/png', 'icon-512.png'],
  '/icon-maskable.png': ['image/png', 'icon-maskable.png'], '/apple-touch-icon.png': ['image/png', 'apple-touch-icon.png'],
  '/loading.jpg': ['image/jpeg', 'loading.jpg'],
  '/loading2.jpg': ['image/jpeg', 'loading2.jpg'],
};
function serveAudio(req, res, name) {
  const fp = path.join(__dirname, name);
  fs.stat(fp, (e, st) => {
    if (e) { res.writeHead(404); return res.end(); }
    const size = st.size, h = { 'Content-Type': 'audio/mpeg', 'Accept-Ranges': 'bytes', 'Cache-Control': 'public, max-age=86400' };
    const m = req.headers.range && /bytes=(\d*)-(\d*)/.exec(req.headers.range);
    if (m) {
      const s0 = m[1] ? parseInt(m[1], 10) : 0; let en = m[2] ? parseInt(m[2], 10) : size - 1; if (en >= size) en = size - 1;
      if (s0 > en) { res.writeHead(416, { 'Content-Range': 'bytes */' + size }); return res.end(); }
      res.writeHead(206, { ...h, 'Content-Range': 'bytes ' + s0 + '-' + en + '/' + size, 'Content-Length': en - s0 + 1 });
      return fs.createReadStream(fp, { start: s0, end: en }).pipe(res);
    }
    res.writeHead(200, { ...h, 'Content-Length': size });
    fs.createReadStream(fp).pipe(res);
  });
}
const server = http.createServer((req, res) => {
  const url = req.url.split('?')[0];
  if (url === '/galaxy.mp3') return serveAudio(req, res, 'galaxy.mp3');
  if (url === '/volcano.mp3') return serveAudio(req, res, 'volcano.mp3');
  if (url === '/health') { res.writeHead(200); return res.end('ok'); }
  if (url === '/' || url === '/index.html') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return fs.createReadStream(page).pipe(res);
  }
  const f = FILES[url];
  if (f) {
    res.writeHead(200, { 'Content-Type': f[0], 'Cache-Control': f[2] || 'public, max-age=86400' });
    return fs.createReadStream(path.join(__dirname, f[1])).pipe(res);
  }
  res.writeHead(404); res.end('Not found');
});
const io = new Server(server, { cors: { origin: process.env.CORS_ORIGIN || '*' }, maxHttpBufferSize: 1e4 });
createGameServer(io, { dataFile: process.env.DATA_FILE || path.join(__dirname, 'users.json') });
const port = process.env.PORT || 3000;
server.listen(port, () => console.log('Clash Robol server v0.9.0 di port ' + port));
