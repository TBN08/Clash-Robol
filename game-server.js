'use strict';
const crypto = require('crypto');
const RULES = 'cr-arena-1';

function createGameServer(io, opt = {}) {
  const cfg = { prepMs: 60000, countdownMs: 3000, tickMs: 100, maxTicks: 1800, graceMs: 30000, resultWaitMs: 60000, ...opt };
  const rooms = new Map();
  const queues = { pvp1: [], coop: [] };

  const int = (v, min, max) => Number.isInteger(v) && v >= min && v <= max;
  const roomOf = s => rooms.get(s.data.room);
  const send = (room, ev, data) => room.members.forEach(m => m.socket.emit(ev, data));
  const view = r => ({ code: r.code, mode: r.mode, players: r.members.length, capacity: 2,
    status: r.match ? r.match.phase : 'menunggu', members: r.members.map(m => ({ name: m.name, ready: !!m.loadout })) });
  const sync = r => send(r, 'room:state', view(r));

  function cleanLoadout(l) {
    if (!l || !Array.isArray(l.robol) || l.robol.length !== 5) return null;
    if (new Set(l.robol).size !== 5 || !l.robol.every(i => int(i, 0, 16))) return null;
    if (!int(l.mecha, 0, 6) || !int(l.mechaLevel, 1, 10)) return null;
    return { robol: [...l.robol], mecha: l.mecha, mechaLevel: l.mechaLevel, skin: l.skin === 'arSS' && l.mecha === 1 ? 'arSS' : '' };
  }
  function cleanLayout(l) {
    if (!l || !Array.isArray(l.robol) || l.robol.length !== 5) return null;
    const all = [l.mecha, ...l.robol];
    if (!all.every(i => int(i, 0, 19)) || new Set(all).size !== 6) return null;
    return { mecha: l.mecha, robol: [...l.robol] };
  }
  const defaultLayout = () => ({ mecha: 17, robol: [5, 6, 7, 8, 9] });

  function endMatch(room) {
    if (!room.match) return;
    clearTimeout(room.match.timer);
    room.match = null;
    room.members.forEach(m => { m.loadout = null; });
    sync(room);
  }
  function abort(room, message) {
    const id = room.match && room.match.id;
    if (!id) return;
    send(room, 'battle:aborted', { matchId: id, message });
    endMatch(room);
  }
  function finish(room, verified, winnerSlot, message) {
    send(room, 'battle:over', { matchId: room.match.id, verified, winnerSlot, message });
    endMatch(room);
  }

  function startArena(room) {
    const match = room.match = { id: crypto.randomUUID(), phase: 'arena',
      players: room.members.map(m => ({ name: m.name, loadout: m.loadout, layout: defaultLayout(), locked: false })),
      checks: new Map(), results: [null, null] };
    const deadline = Date.now() + cfg.prepMs;
    const loadouts = match.players.map(p => ({ name: p.name, loadout: p.loadout }));
    send(room, 'battle:started', { matchId: match.id, loadouts, protocol: RULES });
    room.members.forEach((m, slot) => m.socket.emit('arena:start', {
      matchId: match.id, slot, deadline, serverNow: Date.now(),
      players: match.players.map(p => ({ name: p.name, loadout: p.loadout, layout: p.layout })) }));
    match.timer = setTimeout(() => beginBattle(room), cfg.prepMs);
    sync(room);
  }

  function beginBattle(room) {
    const match = room.match;
    if (!match || match.phase !== 'arena') return;
    clearTimeout(match.timer);
    match.phase = 'battle';
    const now = Date.now();
    send(room, 'battle:begin', { matchId: match.id, seed: crypto.randomBytes(4).readUInt32BE(0),
      serverNow: now, startAt: now + cfg.countdownMs, tickMs: cfg.tickMs,
      players: match.players.map(p => ({ name: p.name, loadout: p.loadout, layout: p.layout })) });
    match.startAt = now + cfg.countdownMs;
    match.timer = setTimeout(() => abort(room, 'Waktu verifikasi habis. Pertandingan dibatalkan.'),
      cfg.countdownMs + cfg.maxTicks * cfg.tickMs + cfg.graceMs);
    sync(room);
  }

  function arenaChange(socket, data, lock) {
    const room = roomOf(socket), match = room && room.match;
    if (!match || match.phase !== 'arena' || !data || data.matchId !== match.id) return;
    const slot = room.members.findIndex(m => m.socket === socket);
    const me = match.players[slot];
    const layout = cleanLayout(data.layout);
    if (!me) return;
    if (!layout || me.locked) {
      socket.emit('arena:self', { matchId: match.id, layout: me.layout, locked: me.locked });
      if (!layout) socket.emit('battle:error', { message: 'Susunan arena tidak valid.' });
      return;
    }
    me.layout = layout;
    me.locked = !!lock;
    room.members[1 - slot].socket.emit('arena:opponent', { matchId: match.id, layout, locked: me.locked });
    if (match.players.every(p => p.locked)) beginBattle(room);
  }

  /* pesan battle hanya diterima dari anggota match yang sedang bertarung, dan tidak lebih cepat dari jam server */
  function battleContext(socket, data) {
    const room = roomOf(socket), match = room && room.match;
    if (!match || match.phase !== 'battle' || !data || data.matchId !== match.id) return null;
    if (!int(data.tick, 1, cfg.maxTicks) || typeof data.hash !== 'string' || data.hash.length > 16) return null;
    if (Date.now() + 2000 < match.startAt + data.tick * cfg.tickMs) return null;
    return { room, match, slot: room.members.findIndex(m => m.socket === socket) };
  }
  const DESYNC = 'Simulasi kedua perangkat berbeda (desync). Pertandingan tidak dihitung.';

  function leave(socket, notify = true) {
    for (const q of Object.values(queues)) { const i = q.indexOf(socket); if (i >= 0) q.splice(i, 1); }
    const room = roomOf(socket);
    socket.data.room = null;
    if (!room) return;
    room.members = room.members.filter(m => m.socket !== socket);
    if (room.match) abort(room, 'Lawan keluar dari pertandingan.');
    if (!room.members.length) rooms.delete(room.code);
    else if (notify) sync(room);
  }
  function newCode() {
    let c;
    do c = crypto.randomBytes(3).toString('hex').toUpperCase(); while (rooms.has(c));
    return c;
  }
  function createRoom(mode) {
    const r = { code: newCode(), mode, members: [], match: null };
    rooms.set(r.code, r);
    return r;
  }
  function join(socket, room) {
    socket.data.room = room.code;
    room.members.push({ socket, name: socket.data.name, loadout: null });
    socket.emit('room:joined', view(room));
    sync(room);
  }
  const modeOf = d => (d && d.mode === 'coop' ? 'coop' : 'pvp1');

  io.on('connection', socket => {
    const guest = String((socket.handshake.auth || {}).guestId || socket.id);
    socket.data.name = 'Pemain-' + crypto.createHash('sha1').update(guest).digest('hex').slice(0, 4).toUpperCase();
    socket.data.room = null;

    socket.on('room:create', d => { leave(socket); join(socket, createRoom(modeOf(d))); });
    socket.on('room:join', d => {
      const room = rooms.get(String((d && d.code) || '').toUpperCase());
      if (!room) return socket.emit('room:error', { message: 'Room tidak ditemukan.' });
      if (room.members.some(m => m.socket === socket)) return;
      if (room.members.length >= 2) return socket.emit('room:error', { message: 'Room sudah penuh.' });
      leave(socket); join(socket, room);
    });
    socket.on('room:leave', () => leave(socket));
    socket.on('queue:join', d => {
      const mode = modeOf(d);
      leave(socket);
      const other = queues[mode].shift();
      if (!other) { queues[mode].push(socket); return socket.emit('queue:status', { message: 'Mencari pemain…' }); }
      const room = createRoom(mode);
      join(other, room); join(socket, room);
      send(room, 'match:found', { room: view(room), message: 'Lawan ditemukan. Tekan Siap bertanding.' });
    });
    socket.on('queue:leave', () => {
      for (const q of Object.values(queues)) { const i = q.indexOf(socket); if (i >= 0) q.splice(i, 1); }
      socket.emit('queue:status', { message: 'Pencarian dibatalkan.' });
    });

    socket.on('battle:ready', d => {
      const room = roomOf(socket);
      if (!room) return socket.emit('battle:error', { message: 'Masuk room terlebih dahulu.' });
      if (room.match) return;
      if (room.mode !== 'pvp1') return socket.emit('battle:error', { message: 'Pertarungan Co-op Boss tersedia di v0.8.' });
      if (!d || !d.loadout || d.loadout.rules !== RULES) return socket.emit('battle:error', { message: 'Versi game tidak cocok. Pakai file v0.6.' });
      const loadout = cleanLoadout(d.loadout);
      if (!loadout) return socket.emit('battle:error', { message: 'Susunan tim tidak valid.' });
      room.members.find(m => m.socket === socket).loadout = loadout;
      sync(room);
      if (room.members.length === 2 && room.members.every(m => m.loadout)) startArena(room);
    });

    socket.on('arena:update', d => arenaChange(socket, d, false));
    socket.on('arena:lock', d => arenaChange(socket, d, true));

    socket.on('battle:checkpoint', d => {
      const c = battleContext(socket, d);
      if (!c) return;
      const pair = c.match.checks.get(d.tick) || [null, null];
      pair[c.slot] = d.hash;
      c.match.checks.set(d.tick, pair);
      if (pair[0] && pair[1] && pair[0] !== pair[1]) finish(c.room, false, null, DESYNC);
    });
    socket.on('battle:result', d => {
      const c = battleContext(socket, d);
      if (!c || !int(d.winnerSlot, 0, 1) || c.match.results[c.slot]) return;
      c.match.results[c.slot] = { tick: d.tick, hash: d.hash, winnerSlot: d.winnerSlot };
      const [a, b] = c.match.results;
      if (!a || !b) {
        clearTimeout(c.match.timer);
        c.match.timer = setTimeout(() => abort(c.room, 'Lawan tidak mengirim hasil. Pertandingan dibatalkan.'), cfg.resultWaitMs);
        return;
      }
      if (a.tick !== b.tick || a.hash !== b.hash || a.winnerSlot !== b.winnerSlot) return finish(c.room, false, null, DESYNC);
      finish(c.room, true, a.winnerSlot, 'Hasil terverifikasi: kedua perangkat menghitung pertarungan yang sama.');
    });

    socket.on('disconnect', () => leave(socket));
  });
  return { rooms, queues };
}
module.exports = { createGameServer, RULES };
