'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const { Server } = require('socket.io');
const { createGameServer } = require('./game-server');

const page = path.join(__dirname, 'index.html');
const server = http.createServer((req, res) => {
  const url = req.url.split('?')[0];
  if (url === '/health') { res.writeHead(200); return res.end('ok'); }
  if (url === '/' || url === '/index.html') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return fs.createReadStream(page).pipe(res);
  }
  res.writeHead(404); res.end('Not found');
});
const io = new Server(server, { cors: { origin: process.env.CORS_ORIGIN || '*' }, maxHttpBufferSize: 1e4 });
createGameServer(io);
const port = process.env.PORT || 3000;
server.listen(port, () => console.log('Clash Robol server v0.6 di port ' + port));
