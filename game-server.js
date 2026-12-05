'use strict';
const crypto = require('crypto');
const RULES = 'cr-full-1';
const EQUIP = ['rage', 'winter', 'immortal', 'invis', 'clone', 'heal', 'vampire'];
const SYNERGY = ['tanker', 'fight', 'angry', 'true', 'titan', 'dark', 'boss', 'spectre'];

function createGameServer(io, opt = {}) {
  const cfg = { prepMs: 45000, lockGraceMs: 5000, pauseMs: 7000, riftMs: 20000, countdownMs: 3000, tickMs: 100, maxTicks: 1800, graceMs: 30000, resultWaitMs: 60000, ...opt };
  const rooms = new Map();
  const queues = { pvp1: [], coop: [] };

  const int = (v, min, max) => Number.isInteger(v) && v >= min && v <= max;
  const roomOf = s => rooms.get(s.data.room);
  const send = (room, ev, data) => room.members.forEach(m => m.socket.emit(ev, data));
  const view = r => ({ code: r.code, mode: r.mode, players: r.members.length, capacity: 2,
    status: r.match ? 'bertanding' : 'menunggu', members: r.members.map(m => ({ name: m.name, ready: !!m.loadout })) });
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
    send(room, 'match:over', { matchId: room.match.id, verified, winnerSlot, message });
    endMatch(room);
  }
  const hps = match => match.players.map(p => ({ hp: p.hp }));
  const later = (match, fn, ms) => { clearTimeout(match.timer); match.timer = setTimeout(fn, ms); };
  const pickOne = a => a[crypto.randomInt(a.length)];
  const shuffle = a => { for (let i = a.length - 1; i > 0; i--) { const j = crypto.randomInt(i + 1); [a[i], a[j]] = [a[j], a[i]]; } return a; };
  const emptyBoard = () => ({ bd: Array(20).fill(null), mp: 17, sy: [] });

  function cleanBoard(b) {
    if (!b || !Array.isArray(b.bd) || b.bd.length !== 20 || !int(b.mp, 0, 19) || b.bd[b.mp]) return null;
    if (!Array.isArray(b.sy) || !b.sy.every(k => SYNERGY.includes(k)) || new Set(b.sy).size !== b.sy.length) return null;
    const bd = [];
    for (const u of b.bd) {
      if (u === null) { bd.push(null); continue; }
      if (!u || !int(u.id, 0, 16) || !int(u.t, 1, 4) || !(u.q === null || EQUIP.includes(u.q))) return null;
      bd.push({ id: u.id, t: u.t, q: u.q });
    }
    if (bd.filter(Boolean).length > 10) return null;
    return { bd, mp: b.mp, sy: [...b.sy] };
  }

  function startMatch(room) {
    const match = room.match = { id: crypto.randomUUID(), phase: 'wait', round: 0,
      players: room.members.map(m => ({ name: m.name, loadout: m.loadout, hp: 100, mcLast: null, board: emptyBoard(), locked: false })) };
    room.members.forEach((m, slot) => m.socket.emit('match:start', {
      matchId: match.id, slot, players: match.players.map(p => ({ name: p.name, loadout: p.loadout })) }));
    nextRound(room);
    sync(room);
  }

  function nextRound(room) {
    const match = room.match;
    if (!match) return;
    match.round++;
    if (match.round % 6 === 0) return startRift(room);
    match.phase = 'prep';
    match.players.forEach(p => { p.locked = false; });
    const now = Date.now();
    send(room, 'round:start', { matchId: match.id, round: match.round, serverNow: now, deadline: now + cfg.prepMs, players: hps(match) });
    later(match, () => beginBattle(room), cfg.prepMs + cfg.lockGraceMs);
  }

  function boardChange(socket, d, lock) {
    const room = roomOf(socket), match = room && room.match;
    if (!match || match.phase !== 'prep' || !d || d.matchId !== match.id || d.round !== match.round) return;
    const me = match.players[room.members.findIndex(m => m.socket === socket)];
    if (!me || me.locked) return;
    const board = cleanBoard(d.board);
    if (board) me.board = board;
    else socket.emit('battle:error', { message: 'Susunan arena tidak valid.' });
    if (lock) me.locked = true;
    if (match.players.every(p => p.locked)) beginBattle(room);
  }

  function beginBattle(room) {
    const match = room.match;
    if (!match || match.phase !== 'prep') return;
    match.phase = 'battle';
    match.checks = new Map();
    match.results = [null, null];
    const now = Date.now();
    match.startAt = now + cfg.countdownMs;
    send(room, 'battle:begin', { matchId: match.id, round: match.round, seed: crypto.randomBytes(4).readUInt32BE(0),
      serverNow: now, startAt: match.startAt,
      players: match.players.map(p => ({ name: p.name, loadout: p.loadout, board: p.board, mcLast: p.mcLast, hp: p.hp })) });
    later(match, () => abort(room, 'Waktu verifikasi habis. Pertandingan dibatalkan.'),
      cfg.countdownMs + cfg.maxTicks * cfg.tickMs + cfg.graceMs);
  }

  function roundDone(room, result) {
    const match = room.match, loser = 1 - result.winnerSlot;
    const damage = 2 * Math.min(match.round, 20);
    match.players[loser].hp = Math.max(0, match.players[loser].hp - damage);
    match.players.forEach((p, i) => { p.mcLast = result.mcLast[i]; });
    match.phase = 'between';
    send(room, 'round:result', { matchId: match.id, round: match.round, winnerSlot: result.winnerSlot, damage, players: hps(match) });
    if (match.players[loser].hp <= 0) return finish(room, true, result.winnerSlot, 'Base HP lawan habis pada ronde ' + match.round + '.');
    later(match, () => nextRound(room), cfg.pauseMs);
  }

  function startRift(room) {
    const match = room.match;
    const blocks = [];
    for (let i = 0; i < 4; i++) blocks.push({ k: 'e', v: pickOne(EQUIP) });
    for (let i = 0; i < 4; i++) blocks.push({ k: 'u', v: crypto.randomInt(17), t: crypto.randomInt(10) < 3 ? 3 : 2 });
    shuffle([...SYNERGY]).slice(0, 4).forEach(v => blocks.push({ k: 's', v }));
    shuffle(blocks).forEach(b => { b.p = null; });
    const order = shuffle([0, 1]).sort((a, b) => match.players[b].hp - match.players[a].hp);
    match.phase = 'rift';
    match.rift = { blocks, order, turn: 0 };
    riftTurn(room);
  }
  function riftTurn(room) {
    const match = room.match, r = match.rift;
    send(room, 'rift:state', { matchId: match.id, round: match.round, blocks: r.blocks, order: r.order, turn: r.turn, players: hps(match) });
    if (r.turn >= r.order.length) { match.phase = 'between'; return later(match, () => nextRound(room), cfg.pauseMs); }
    later(match, () => riftTake(room, r.blocks.indexOf(pickOne(r.blocks.filter(b => b.p === null)))), cfg.riftMs);
  }
  function riftTake(room, index) {
    const r = room.match.rift;
    r.blocks[index].p = r.order[r.turn];
    r.turn++;
    riftTurn(room);
  }

  function battleContext(socket, d) {
    const room = roomOf(socket), match = room && room.match;
    if (!match || match.phase !== 'battle' || !d || d.matchId !== match.id || d.round !== match.round) return null;
    if (!int(d.tick, 1, cfg.maxTicks) || typeof d.hash !== 'string' || d.hash.length > 16) return null;
    if (Date.now() + 2000 < match.startAt + d.tick * cfg.tickMs) return null;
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
      if (!d || !d.loadout || d.loadout.rules !== RULES) return socket.emit('battle:error', { message: 'Versi game tidak cocok. Muat ulang halaman untuk memakai v0.7.' });
      const loadout = cleanLoadout(d.loadout);
      if (!loadout) return socket.emit('battle:error', { message: 'Susunan tim tidak valid.' });
      room.members.find(m => m.socket === socket).loadout = loadout;
      sync(room);
      if (room.members.length === 2 && room.members.every(m => m.loadout)) startMatch(room);
    });

    socket.on('round:board', d => boardChange(socket, d, false));
    socket.on('round:lock', d => boardChange(socket, d, true));
    socket.on('rift:pick', d => {
      const room = roomOf(socket), match = room && room.match;
      if (!match || match.phase !== 'rift' || !d || d.matchId !== match.id || d.round !== match.round) return;
      const r = match.rift;
      if (r.order[r.turn] !== room.members.findIndex(m => m.socket === socket)) return;
      if (!int(d.index, 0, r.blocks.length - 1) || r.blocks[d.index].p !== null) return;
      riftTake(room, d.index);
    });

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
      if (!Array.isArray(d.mcLast) || d.mcLast.length !== 2 || !d.mcLast.every(v => v === null || int(v, 1, 999))) return;
      c.match.results[c.slot] = { tick: d.tick, hash: d.hash, winnerSlot: d.winnerSlot, mcLast: [...d.mcLast] };
      const [a, b] = c.match.results;
      if (!a || !b) return later(c.match, () => abort(c.room, 'Lawan tidak mengirim hasil. Pertandingan dibatalkan.'), cfg.resultWaitMs);
      if (JSON.stringify(a) !== JSON.stringify(b)) return finish(c.room, false, null, DESYNC);
      roundDone(c.room, a);
    });

    socket.on('disconnect', () => leave(socket));
  });
  return { rooms, queues };
}
module.exports = { createGameServer, RULES };
