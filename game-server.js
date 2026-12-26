'use strict';
const crypto = require('crypto');
const fs = require('fs');
const { loadEngine } = require('./engine');
const RULES = 'cr-v118';
const dgx = p => (p && p.sy && p.sy.diamond) ? 5 : 0;
const AS_LIST = ['', 'snow', 'pirate', 'sakura', 'galaxy', 'volcano'];
const SIZE = { pvp1: 2, coop: 2, ffa8: 8 };

function createGameServer(io, opt = {}) {
  const cfg = { searchMs: 30000, prepMs: 45000, lockGraceMs: 4000, pauseMs: 7000, riftMs: 45000, aiPickMs: 800,
    countdownMs: 3000, raidSearchMs: 30000, raidPickMs: 30000, tickMs: 100, coopHp: 40000, coopRounds: 12, ...opt };
  cfg.roomSearchMs = cfg.roomSearchMs == null ? cfg.searchMs : cfg.roomSearchMs;
  const E = loadEngine(cfg.gameFile);
  const queues = {}, rooms = new Map(), matches = new Set();

  const int = (v, a, b) => Number.isInteger(v) && v >= a && v <= b;
  const rand = n => crypto.randomInt(n);
  const shuffle = a => { a = [...a]; for (let i = a.length - 1; i > 0; i--) { const j = rand(i + 1); [a[i], a[j]] = [a[j], a[i]]; } return a; };
  const rng32 = seed => { let a = seed >>> 0; return n => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ t >>> 15, t | 1); t ^= t + Math.imul(t ^ t >>> 7, t | 61); return Math.floor(((t ^ t >>> 14) >>> 0) / 4294967296 * n); }; };
  const cleanName = v => String(v || '').replace(/[<>&"'`\\\u0000-\u001f]/g, '').trim().slice(0, 14);
  const fail = (s, message) => s.emit('err', { message });

  function cleanLoadout(l) {
    if (!l || !Array.isArray(l.robol) || l.robol.length !== 5) return null;
    if (new Set(l.robol).size !== 5 || !l.robol.every(i => int(i, 0, E.R.length - 1))) return null;
    if (!int(l.mecha, 0, E.MC.length - 1) || !int(l.mechaLevel, 1, 10)) return null;
    return { robol: [...l.robol], mecha: l.mecha, mechaLevel: l.mechaLevel, skin: (l.skin === 'arSS' && l.mecha === 1) || (l.skin === 'foSS' && l.mecha === 6) ? l.skin : '' };
  }
  const ci = (v, a, b) => Number.isInteger(v) && v >= a && v <= b;
  function cleanPf(p) {
    if (!p || typeof p !== 'object') return null;
    const o = { st: {} }, st = p.st || {};
    ['m', 'w', 'p2', 'p3', 'kr', 'km', 'dmg', 'rd'].forEach(k => { const v = Math.round(Number(st[k])); o.st[k] = ci(v, 0, 1e12) ? v : 0; });
    o.top = (Array.isArray(p.top) ? p.top : []).slice(0, 3).filter(t => Array.isArray(t) && ci(t[0], 0, E.MC.length - 1) && ci(t[1], 0, 1e6)).map(t => [t[0], t[1]]);
    o.mo = ci(p.mo, 0, 99) ? p.mo : 0; o.ro = ci(p.ro, 0, 99) ? p.ro : 0;
    o.hist = (Array.isArray(p.hist) ? p.hist : []).slice(0, 15).map(h => h && ({ mode: String(h.mode || '').replace(/[<>]/g, '').slice(0, 24), mc: ci(h.mc, 0, E.MC.length - 1) ? h.mc : 0, pre: (Array.isArray(h.pre) ? h.pre : []).slice(0, 5).filter(i => ci(i, 0, E.R.length - 1)), pl: ci(h.pl, 0, 8) ? h.pl : 0, pts: h.pts == null ? null : (ci(h.pts, -10000, 10000) ? h.pts : null) })).filter(Boolean);
    o.mown = (Array.isArray(p.mown) ? p.mown : []).filter(i => ci(i, 0, E.MC.length - 1)).slice(0, 20);
    o.mst = {}; o.mown.forEach(i => { const t = p.mst && p.mst[i]; if (t && ci(t.m, 0, 1e6) && ci(t.w, 0, 1e6)) o.mst[i] = { m: t.m, w: t.w }; });
    o.dsk = (p.dsk === 'arSS' || p.dsk === 'foSS') ? p.dsk : '';
    o.drp = ci(p.drp, 0, 1e7) ? p.drp : 0; o.drpMax = ci(p.drpMax, 0, 1e7) ? p.drpMax : 0;
    o.ask = /^[a-z]{3,12}$/.test(p.ask || '') ? p.ask : '';
    return o;
  }
  function cleanBoard(b, max) {
    if (!b || !Array.isArray(b.bd) || b.bd.length !== 21 || !int(b.mp, 0, 20) || b.bd[b.mp]) return null;
    const sys = Object.keys(E.SY), eqs = Object.keys(E.EQ);
    if (!Array.isArray(b.sy) || new Set(b.sy).size !== b.sy.length || !b.sy.every(k => sys.includes(k))) return null;
    const bd = [];
    for (const u of b.bd) {
      if (u === null) { bd.push(null); continue; }
      if (!u || !int(u.id, 0, E.R.length - 1) || !int(u.t, 1, 4) || !(u.q === null || eqs.includes(u.q))) return null;
      bd.push({ id: u.id, t: u.t, q: u.q, s3: Number.isInteger(u.s3) && u.s3 > 0 && u.s3 < 1e6 ? u.s3 : 0 });
    }
    return bd.filter(Boolean).length > max ? null : { bd, mp: b.mp, sy: [...b.sy] };
  }

  /* ---------- antrean & room ---------- */
  function noTicket(socket, kind, d) {
    if (kind !== 'coop' || d.ticket === true) return false;
    fail(socket, 'Butuh 1 Ticket Boss. Klaim gratis setiap hari di Shop.');
    return true;
  }
  function playerInfo(socket, d) {
    const loadout = cleanLoadout(d && d.loadout);
    if (!d || !d.loadout || d.loadout.rules !== RULES) { fail(socket, 'Versi game tidak cocok. Muat ulang halaman.'); return null; }
    if (!loadout) { fail(socket, 'Susunan tim tidak valid.'); return null; }
    socket.data.name = cleanName(d.name) || 'Pemain-' + rand(9000);
    socket.data.rp = int(d.rp, 0, 1e6) ? d.rp : 0;
    { const uu = users.get(socket.data.uid); if (uu) { uu.name = socket.data.name; uu.rp = socket.data.rp; } }
    socket.data.as = AS_LIST.includes(d.ask) ? d.ask : '';
    socket.data.loadout = loadout;
    return loadout;
  }

  /* ---------- akun ringan: teman, follow, kehadiran ---------- */
  const users = new Map(), online = new Map();
  if (opt.dataFile) { try { JSON.parse(fs.readFileSync(opt.dataFile, 'utf8')).forEach(u => users.set(u.id, { ...u, follows: new Set(u.follows) })); } catch (e) { /* belum ada */ } }
  let saveT = null;
  const save = () => { if (!opt.dataFile || saveT) return; saveT = setTimeout(() => { saveT = null; try { fs.writeFileSync(opt.dataFile, JSON.stringify([...users.values()].map(u => ({ ...u, follows: [...u.follows] })))); } catch (e) { /* abaikan */ } }, 2000); };
  const pub = u => ({ id: u.id, name: u.name, rp: u.rp, rpMax: u.rpMax, av: u.av || 0, dm: u.dm || 0, tg: u.tg || '', dsk: (u.pf && u.pf.dsk) || '', lk: (u.lk || []).length, online: online.has(u.id), st: !online.has(u.id) ? 'offline' : online.get(u.id).data.match ? 'battle' : 'online' });
  const touch = socket => { const u = users.get(socket.data.uid); if (u) { pushFriends(u); presence(u); } };
  const friendsOf = u => [...u.follows].map(id => users.get(id)).filter(v => v && v.follows.has(u.id)).map(pub);
  const pushFriends = u => { const s = online.get(u.id); if (s) s.emit('friends', friendsOf(u)); };
  const presence = u => friendsOf(u).forEach(f => { const v = users.get(f.id); if (v) pushFriends(v); });
  const flags = (me, v) => ({ ...pub(v), following: me.follows.has(v.id), followsMe: v.follows.has(me.id), liked: (v.lk || []).includes(me.id) });
  function lobbyState(L) {
    const members = L.members.map(m => ({ id: m.data.uid, name: m.data.name, rp: m.data.rp || 0, av: (users.get(m.data.uid) || {}).av || 0, tg: (users.get(m.data.uid) || {}).tg || '', mc: m.data.loadout ? m.data.loadout.mecha : 0 }));
    L.members.forEach((s, i) => s.emit('lobby:state', { kind: L.kind, code: L.code, need: SIZE[L.kind],
      names: L.members.map(m => m.data.name), members, deadline: L.deadline, serverNow: Date.now(), host: !!L.code && i === 0, searching: !!L.searching }));
  }
  function leaveLobby(socket) {
    const L = socket.data.lobby;
    socket.data.lobby = null;
    if (!L) return;
    L.members = L.members.filter(s => s !== socket);
    if (L.members.length) return lobbyState(L);
    clearTimeout(L.timer);
    if (L.code) rooms.delete(L.code); else if (queues[L.qk || L.kind] === L) delete queues[L.qk || L.kind];
  }
  const TIER_END = [3, 6, 9, 12, 17, 22, 27];
  const tierOf = rp => { const i = TIER_END.findIndex(e => Math.floor((rp || 0) / 500) < e); return i < 0 ? 7 : i; };
  function enterLobby(socket, L) {
    L.members.push(socket);
    socket.data.lobby = L;
    if (L.members.length >= SIZE[L.kind]) return launch(L);
    lobbyState(L);
  }
  function launch(L) {
    clearTimeout(L.timer);
    if (L.code) rooms.delete(L.code); else if (queues[L.qk || L.kind] === L) delete queues[L.qk || L.kind];
    L.members.forEach(s => { s.data.lobby = null; });
    if (L.members.length) startMatch(L.kind, L.members, !!L.code);
  }


  /* ---------- RAID MECHA (server-authoritative, 4 pemain) ---------- */
  const RD = E.RD, raids = new Map();
  const raidHumans = r => r.m.filter(x => !x.bot && x.sock);
  const raidDiff = r => { const h = r.m.filter(x => !x.bot); return Math.max(0, Math.min(9, h.length ? Math.min(...h.map(x => x.c)) : 0)); };
  const raidCap = r => (r.duel ? 5 : 4);
  function raidState(r) {
    const members = r.m.map(x => ({ id: x.id, name: x.name, bot: !!x.bot, mi: x.mi, c: x.c, av: x.av, rdy: !!x.rdy, tm: x.tm || 0 }));
    raidHumans(r).forEach(x => x.sock.emit('raid:state', { code: r.code, phase: r.phase, diff: raidDiff(r), duel: r.duel || 0, rk: r.rk || 0, hm: raidHumans(r).length, members, me: x.id, deadline: r.deadline || 0, serverNow: Date.now(), host: x.id === r.host }));
  }
  function raidDrop(r) {
    clearTimeout(r.timer); clearInterval(r.iv); raids.delete(r.code);
  }
  function raidFill(r) {
    const names = shuffle(E.AN); let n = 0;
    const add = tm => { const nm = names[n % names.length]; r.m.push({ id: 'ai' + n + '_' + r.code, bot: true, name: nm, c: 0, av: 0, mi: rand(10), rdy: true, tm, inp: {} }); n++; };
    if (!r.duel) { while (r.m.length < 4) add(0); return; }
    [0, 1].forEach(tm => { while (r.m.filter(x => (x.tm || 0) === tm).length < 5) add(tm); });
    r.m.sort((a, b) => (a.tm || 0) - (b.tm || 0));
  }
  /* Duel Mecha: dua room yang sedang mencari (jenis sama) digabung jadi tim biru vs merah */
  function raidPair(r) {
    const o = [...raids.values()].find(q => q !== r && q.duel && q.phase === 'search' && q.rk === r.rk);
    if (!o) return false;
    clearTimeout(o.timer); raids.delete(o.code);
    r.m.forEach(x => { x.tm = 1; }); o.m.forEach(x => { x.tm = 0; });
    r.m.forEach(x => { if (x.sock) x.sock.data.raid = o; }); o.m.push(...r.m);
    clearTimeout(r.timer); raids.delete(r.code); raids.set(o.code, o);
    raidToPick(o); return true;
  }
  function raidToPick(r) {
    if (r.phase !== 'wait' && r.phase !== 'search') return;
    clearTimeout(r.timer); raidFill(r);
    r.phase = 'pick'; r.deadline = Date.now() + cfg.raidPickMs;
    r.timer = setTimeout(() => raidFight(r), cfg.raidPickMs);
    raidState(r);
  }
  function raidSnap(r) {
    const R = r.R, q2 = v => Math.round(v * 100) / 100;
    const b = R.boss;
    return {
      t: q2(R.t), over: R.over, tl: R.tl, sc: R.score, w: R.win, dm: Math.round(R.dmgTotal),
      ps: R.ps.map(p => ({ x: q2(p.x), z: q2(p.z), face: q2(p.face), hp: Math.round(p.hp), mh: Math.round(p.mh), dead: p.dead ? 1 : 0, resp: q2(p.resp), cd: p.cd.map(q2), act: p.act.map(q2), sh: Math.round(p.sh), air: p.air ? 1 : 0, y: q2(p.y || 0), pt: q2(p.pitch || 0), mk: p.mk | 0, jc: q2(p.jcd || 0), ch: p.chg, k: p.kills | 0, de: p.deaths | 0, as: p.assists | 0, tk: Math.round(p.taken || 0), cast: q2(p.cast), vx: q2(p.vx), vz: q2(p.vz), dd: Math.round(p.dmgDone), fx: Object.fromEntries(Object.entries(p.fx).map(([k, v]) => [k, q2(v)]).filter(e => e[1])) })),
      b: { mk: b.mk | 0, x: q2(b.x), z: q2(b.z), y: q2(b.y || 0), face: q2(b.face), hp: Math.round(b.hp), mh: b.mh, phase: b.phase, stun: q2(b.stun), walk: b.walk ? 1 : 0, dead: b.dead ? 1 : 0, deadT: q2(b.deadT), spin: q2(b.spin), cast: b.cast ? { k: b.cast.k, t: q2(b.cast.t), T: q2(b.cast.T) } : null },
      pr: R.proj.map(q => ({ id: q.id, x: q2(q.x), z: q2(q.z), y: q2(q.y || 0), dx: q2(q.dx), dz: q2(q.dz), dy: q2(q.dy || 0), sp: q.sp, k: q.k, w: q.w, o: q.own.id, hm: q.hm, ba: q.ba ? 1 : 0, r: q.r })),
      tl2: R.tel.map(q => ({ id: q.id, k: q.k, x: q2(q.x), z: q2(q.z), r: q.r, dx: q.dx && q2(q.dx), dz: q.dz && q2(q.dz), w: q.w, len: q.len, t: q2(q.t), T: q2(q.T), name: q.name })),
      mn: R.mn.map(m => ({ id: m.id, x: q2(m.x), z: q2(m.z), face: q2(m.face), hp: Math.round(m.hp), mh: m.mh, r: m.r, dead: m.dead ? 1 : 0, wind: q2(m.wind) }))
    };
  }
  function raidFight(r) {
    if (r.phase !== 'pick') return;
    clearTimeout(r.timer); raidFill(r);
    r.phase = 'fight'; r.deadline = 0;
    const diff = raidDiff(r), team = r.m.map(x => x.mi), seed = crypto.randomInt(1, 2 ** 31 - 1), hs = raidHumans(r);
    const avg = Math.round(hs.reduce((a, x) => a + (x.lv || 1), 0) / Math.max(1, hs.length));
    const lvs = r.m.map(x => x.bot ? (r.duel ? avg : Math.min(10, 3 + diff)) : x.lv || 1);
    r.R = r.duel ? RD.dlNew(E.MC, { team, lvs, seed }) : RD.rdNew(E.MC, team[0], { team, lvs, diff, seed }); r.tn = 0; r.overT = 0;
    r.m.forEach(x => { x.inp = {}; });
    raidHumans(r).forEach(x => x.sock.emit('raid:go', { team: r.m.map((y, i) => ({ mi: y.mi, name: y.name, bot: !!y.bot, lv: r.R.ps[i].lv })), me: r.m.indexOf(x), diff, seed, duel: r.duel || 0, rk: r.rk || 0 }));
    raidState(r);
    r.acc = 0; r.last = Date.now(); r.iv = setInterval(() => raidTick(r), 16);
  }
  const R2ev = r => r.R.ev.splice(0);
  function raidTick(r) {
    const now = Date.now();
    r.acc = Math.min(300, (r.acc || 0) + (now - (r.last || now))); r.last = now;
    let n = 0, fin = false;
    while (r.acc >= 33.3 && n < 9 && !fin) { r.acc -= 33.3; n++; fin = raidStep1(r); }
    if (!n) return;
    const ev = R2ev(r); if (ev.length) raidHumans(r).forEach(x => x.sock.emit('raid:ev', ev));
    if (!fin && now - (r.ls || 0) < 45) return; // snapshot ~20x/detik (simulasi tetap 30x)
    r.ls = now; const s = raidSnap(r);
    raidHumans(r).forEach(x => (fin || r.R.over ? x.sock : x.sock.volatile || x.sock).emit('raid:snap', s)); // volatile: paket lama dibuang bila jaringan tersendat
    if (fin) raidEnd(r);
  }
  function raidStep1(r) {
    const R = r.R, dt = 0.0333;
    const inps = r.m.map((x, i) => {
      if (x.bot) return RD.rdBot(R, R.ps[i], dt);
      const o = x.inp || {}, v = { mx: o.mx || 0, mz: o.mz || 0, atk: o.atk || o.tap ? 1 : 0, s1: o.s1 ? 1 : 0, s2: o.s2 ? 1 : 0, s3: o.s3 ? 1 : 0 };
      if (typeof o.yaw === 'number') v.yaw = o.yaw;
      v.pitch = o.pitch || 0; v.ad = o.ad || 0; v.jump = o.jump ? 1 : 0;
      o.s1 = o.s2 = o.s3 = o.tap = o.jump = 0; return v;
    });
    RD.rdStep(R, dt, inps); r.tn++;
    if (R.over) r.overT += dt;
    return !!(R.over && r.overT > (R.over === 'win' ? 5 : 3));
  }
  function raidEnd(r) {
    clearInterval(r.iv); r.iv = null; r.R = null;
    r.m = r.m.filter(x => !x.bot && x.sock); r.m.forEach(x => { x.rdy = false; });
    if (r.duel) { // pisahkan lagi dua tim yang tadi digabung
      const b = r.m.filter(x => x.tm === 1), a = r.m.filter(x => x.tm !== 1); r.m.forEach(x => { x.tm = 0; });
      if (a.length && b.length) {
        r.m = a; let code; do code = crypto.randomBytes(3).toString('hex').toUpperCase(); while (raids.has(code));
        const o = { code, m: b, host: b[0].id, phase: 'wait', deadline: 0, timer: null, iv: null, duel: 1, rk: r.rk };
        raids.set(code, o); b.forEach(x => { x.sock.data.raid = o; }); raidState(o);
      }
    }
    if (!r.m.length) return raidDrop(r);
    if (!r.m.some(x => x.id === r.host)) r.host = r.m[0].id;
    r.phase = 'wait'; r.deadline = 0; raidState(r);
  }
  function leaveRaid(socket) {
    const r = socket.data.raid; socket.data.raid = null;
    if (!r) return;
    const x = r.m.find(y => y.sock === socket); if (!x) return;
    if (r.phase === 'fight') { x.bot = true; x.sock = null; x.inp = {}; x.name = x.name; }
    else r.m = r.m.filter(y => y !== x);
    if (!raidHumans(r).length) return raidDrop(r);
    if (r.host === x.id) r.host = raidHumans(r)[0].id;
    raidState(r);
  }
  function raidMember(socket, d) {
    if (!d || d.v !== RD.RDV) { fail(socket, 'Versi Raid tidak cocok. Muat ulang halaman.'); return null; }
    if (!int(d.c, 0, 9)) { fail(socket, 'Raid minggu ini sudah selesai (reset Senin).'); return null; }
    return { id: socket.data.uid, sock: socket, name: cleanName(d.name) || 'Pemain', c: d.c, av: int(d.av, 0, 99) ? d.av : 0, mi: int(d.mi, 0, 9) ? d.mi : 0, lv: int(d.lv, 1, 10) ? d.lv : 1, rdy: false, inp: {} };
  }

  /* ---------- pertandingan ---------- */
  const rkLv = rp => Math.max(1, Math.min(10, 1 + Math.round(9 * Math.min(1, Math.floor((rp || 0) / 500) / 27))));
  function startMatch(kind, sockets, isRoom) {
    const n = SIZE[kind];
    const avg = Math.round(sockets.reduce((a, s) => a + s.data.loadout.mechaLevel, 0) / sockets.length);
    const names = shuffle(E.AN), mechas = shuffle(E.MC.map((_, i) => i)), levels = shuffle([1, 2, 3, 4, 5, 6, 7, 8]);
    const aiLv = rkLv(sockets.length ? sockets.reduce((a, s) => a + (s.data.rp || 0), 0) / sockets.length : 0);
    const used = new Set();
    const unique = x => { let y = x, i = 2; while (used.has(y)) y = x.slice(0, 12) + ' ' + i++; used.add(y); return y; };
    const seats = [];
    for (let i = 0; i < n; i++) {
      const socket = sockets[i] || null, p = E.np(unique(socket ? socket.data.name : '🤖 ' + names[i % names.length]), 0);
      if (socket) {
        const l = socket.data.loadout;
        p.mc = { id: l.mecha, lv: l.mechaLevel }; p.pl = [...l.robol]; p.skin = l.skin;
      } else {
        p.mc = { id: mechas[i % mechas.length], lv: aiLv };
        p.pl = shuffle([...Array(E.R.length).keys()]).slice(0, 5); p.skin = '';
      }
      p.al = 1;
      if (kind === 'coop') p.dia = 15;
      seats.push({ socket, p, locked: false, uid: socket ? socket.data.uid : null });
    }
    const m = { id: crypto.randomUUID(), kind, seats, round: 0, phase: 'wait', timer: null, subs: new Set() };
    if (kind === 'coop') m.boss = { hp: cfg.coopHp, max: cfg.coopHp, dmg: 0, tier: 1, minions: 3 };
    matches.add(m);
    seats.forEach((s, slot) => {
      if (!s.socket) return;
      s.socket.data.match = m;
      s.gf = !!(isRoom && s.uid && seats.some(o => o !== s && o.uid && ((users.get(s.uid) || {}).follows || new Set()).has(o.uid) && ((users.get(o.uid) || {}).follows || new Set()).has(s.uid)));
      touch(s.socket);
      s.socket.emit('match:start', { matchId: m.id, kind, slot, gf: s.gf ? 1 : 0, players: seats.map(x => ({ name: x.p.n, tg: x.socket ? ((users.get(x.socket.data.uid) || {}).tg || '') : '', as: x.socket ? (x.socket.data.as || '') : AS_LIST[rand(AS_LIST.length)], mc: { id: x.p.mc.id, lv: x.p.mc.lv } })) });
    });
    nextRound(m);
  }
  const humans = m => m.seats.filter(s => s.socket);
  const state = m => ({ players: m.seats.map(s => ({ name: s.p.n, hp: Math.max(0, Math.round(s.p.hp)), al: !!s.p.al, en: (s.p.mc && s.p.mc.en) || 0, last: (s.p.mc && s.p.mc.last != null) ? s.p.mc.last : null, sy: Object.keys(s.p.sy || {}) })),
    boss: m.boss ? { hp: m.boss.hp, max: m.boss.max } : null });
  const later = (m, fn, ms) => { clearTimeout(m.timer); m.timer = setTimeout(() => { if (matches.has(m)) fn(); }, ms); };
  function endMatch(m) { clearTimeout(m.timer); matches.delete(m); const hs = humans(m).map(s => s.socket); hs.forEach(k => { k.data.match = null; }); m.seats.forEach(s => { s.socket = null; }); hs.forEach(touch); }

  function rewardOf(kind, win, rank, round) {
    if (kind === 'pvp1') return win ? { coins: 100, xp: 40 } : { coins: 10, xp: 15 };
    if (kind === 'coop') return win ? { coins: 250, xp: 60 } : { coins: 50, xp: 20 };
    return { coins: rank === 1 ? 400 : (9 - rank) * 20, xp: 30 + (9 - rank) * 10 };
  }
  function dismiss(m, seat, win, rank, message) {
    const s = seat.socket;
    if (!s) return;
    s.emit('match:over', { matchId: m.id, win, rank, message, reward: rewardOf(m.kind, win, rank, m.round) });
    s.data.match = null;
    seat.socket = null;
  }

  function nextRound(m) {
    if (!humans(m).length && !(m.kind !== 'pvp1' && m.seats.some(s => s.away && Date.now() - s.away.at < 120000))) return endMatch(m);
    m.round++;
    if (m.round % 6 === 0) return startRift(m);
    m.phase = 'prep';
    E.setRound(m.round, m.kind);
    const alive = m.seats.filter(s => s.p.al);
    alive.forEach(s => {
      s.locked = false;
      if (s.socket) return;
      E.ai(s.p);
      if (m.kind === 'coop') { const on = s.p.bd.map((u, i) => (u ? i : -1)).filter(i => i >= 0); on.slice(9).forEach(i => { s.p.bd[i] = null; }); }
    });
    if (m.kind === 'coop') {
      m.pairs = [];
      Object.assign(m.boss, { dmg: 70 + 25 * m.round, tier: m.round >= 8 ? 3 : m.round >= 4 ? 2 : 1, minions: Math.min(6, 2 + Math.ceil(m.round / 2)) });
    } else {
      const order = [...shuffle(alive.filter(s => s.p.lw)), ...shuffle(alive.filter(s => !s.p.lw))].map(s => m.seats.indexOf(s));
      m.pairs = [];
      for (let i = 0; i < order.length; i += 2) m.pairs.push([order[i], i + 1 < order.length ? order[i + 1] : -1]);
    }
    const now = Date.now();
    m.deadline = now + cfg.prepMs;
    m.seats.forEach((s, i) => {
      if (!s.socket) return;
      const pair = m.pairs.find(p => p.includes(i));
      s.socket.emit('round:start', { matchId: m.id, round: m.round, serverNow: now, deadline: now + cfg.prepMs,
        opp: pair ? pair[0] === i ? pair[1] : pair[0] : -1, ...state(m) });
    });
    later(m, () => fight(m), cfg.prepMs + cfg.lockGraceMs);
  }

  const spec = s => ({ name: s.p.n, mc: { id: s.p.mc.id, lv: s.p.mc.lv, last: s.p.mc.last, en: s.p.mc.en || 0 }, bd: s.p.bd.map(u => (u ? { id: u.id, t: u.t, q: u.q || null, s3: u.s3 || 0 } : null)),
    mp: s.p.mp, sy: Object.keys(s.p.sy), skin: s.p.skin });

  /* server menghitung semua pertarungan; HP pemain hanya memutar ulang dengan seed yang sama */
  function fight(m) {
    if (m.phase !== 'prep') return;
    m.phase = 'battle';
    E.setRound(m.round, m.kind);
    const you = m.seats.map(() => ({ win: false, bye: false, damage: 0, dia: 0, cleared: false }));
    const startAt = Date.now() + cfg.countdownMs;
    let longest = 0;
    const runs = [], byes = [];
    const run = (idx, boss) => {
      const list = idx.map(i => spec(m.seats[i])), seed = crypto.randomBytes(4).readUInt32BE(0);
      const bossNow = boss ? { ...boss } : null;
      const r = E.crRun(m.kind, JSON.parse(JSON.stringify(list)), bossNow, m.round, rng32(seed));
      runs.push({ idx, list, seed, r });
      idx.forEach((i, j) => {
        m.seats[i].p.mc.last = r.mcLast[j] === null ? undefined : r.mcLast[j];
        m.seats[i].p.mc.en = (r.mcEn && r.mcEn[j]) || 0;
        const s = m.seats[i].socket;
        if (!s) return;
        longest = Math.max(longest, r.ticks);
        s.emit('battle:begin', { matchId: m.id, round: m.round, seed, serverNow: Date.now(), startAt, list, boss: bossNow, flip: m.kind !== 'coop' && j === 1 });
      });
      return r;
    };
    const damage = E.DMG[Math.min(m.round - 1, 19)];
    const apply = [];
    if (m.kind === 'coop') {
      const r = run([0, 1], m.boss);
      const dead = r.bossHp <= 0, cleared = r.win === 1;
      apply.push(() => {
        m.boss.hp = Math.ceil(r.bossHp);
        m.seats.forEach((s, i) => {
          const lost = dead || cleared ? 0 : 20;
          s.p.hp = Math.max(0, s.p.hp - lost); s.p.dia += 10 + dgx(s.p);
          Object.assign(you[i], { win: dead, cleared, damage: lost, dia: 10 + dgx(s.p) });
        });
      });
    } else {
      m.pairs.forEach(([a, b]) => {
        if (b < 0) return byes.push(a), apply.push(() => { m.seats[a].p.dia += 10 + dgx(m.seats[a].p); m.seats[a].p.lw = 1; Object.assign(you[a], { win: true, bye: true, dia: 10 + dgx(m.seats[a].p) }); });
        const r = run([a, b]);
        const w = r.win === 1 ? a : b, l = w === a ? b : a;
        apply.push(() => {
          const W = m.seats[w].p, L = m.seats[l].p;
          W.dia += 10 + dgx(W); W.lw = 1; L.dia += 5 + dgx(L); L.lw = 0; L.hp = Math.max(0, L.hp - damage);
          Object.assign(you[w], { win: true, dia: 10 + dgx(W) }); Object.assign(you[l], { damage, dia: 5 + dgx(L) });
        });
      });
    }
    if (byes.length && runs.length && m.kind !== 'coop') {
      const rank = m.seats.map((s, i) => i).filter(i => m.seats[i].p.al).sort((x, y) => m.seats[y].p.hp - m.seats[x].p.hp);
      let best = null;
      runs.forEach(u => { const sc = Math.min(...u.idx.map(i => rank.indexOf(i))); if (!best || sc < best.sc) best = { u, sc }; });
      const top = best.u.idx.slice().sort((x, y) => rank.indexOf(x) - rank.indexOf(y))[0];
      byes.forEach(a => {
        const s = m.seats[a].socket; if (!s) return;
        longest = Math.max(longest, best.u.r.ticks);
        s.emit('battle:begin', { matchId: m.id, round: m.round, seed: best.u.seed, serverNow: Date.now(), startAt, list: best.u.list, boss: null, flip: false, spectate: true, specName: m.seats[top].p.n });
      });
    }
    m.resolve = () => { m.resolve = null; apply.forEach(f => f()); conclude(m, you); };
    later(m, () => m.resolve(), cfg.countdownMs + longest * cfg.tickMs + 600);
  }

  function conclude(m, you) {
    m.phase = 'between';
    const before = m.seats.filter(s => s.p.al);
    before.forEach(s => { if (m.kind !== 'coop' && s.p.hp <= 0) s.p.al = 0; });
    const alive = m.seats.filter(s => s.p.al).length;
    m.seats.forEach((s, i) => { if (s.socket && before.includes(s)) s.socket.emit('round:result', { matchId: m.id, round: m.round, you: you[i], ...state(m) }); });

    if (m.kind === 'coop') {
      const win = m.boss.hp <= 0;
      if (win || m.seats[0].p.hp <= 0 || m.round >= cfg.coopRounds) {
        const msg = win ? 'Titan-Prime dikalahkan pada ronde ' + m.round + '!' : m.seats[0].p.hp <= 0 ? 'HP tim habis.' : 'Batas ' + cfg.coopRounds + ' ronde tercapai.';
        humans(m).forEach(s => dismiss(m, s, win, win ? 1 : 2, msg));
        return endMatch(m);
      }
    } else {
      before.filter(s => !s.p.al).forEach(s => dismiss(m, s, false, alive + 1, 'Base HP habis pada ronde ' + m.round + '.'));
      if (alive <= 1) {
        humans(m).forEach(s => dismiss(m, s, true, 1, 'Kamu pemain terakhir yang bertahan.'));
        return endMatch(m);
      }
    }
    if (!humans(m).length && !(m.kind !== 'pvp1' && m.seats.some(s => s.away && Date.now() - s.away.at < 120000))) return endMatch(m);
    later(m, () => nextRound(m), cfg.pauseMs);
  }

  /* ---------- Dimensi Rift ---------- */
  function startRift(m) {
    const eqs = Object.keys(E.EQ), blocks = [];
    for (let i = 0; i < 4; i++) blocks.push({ k: 'e', v: eqs[rand(eqs.length)] });
    for (let i = 0; i < 4; i++) blocks.push({ k: 'u', v: rand(E.R.length), t: rand(10) < 3 ? 3 : 2 });
    shuffle(Object.keys(E.SY)).slice(0, 4).forEach(v => blocks.push({ k: 's', v }));
    const order = shuffle(m.seats.map((s, i) => i).filter(i => m.seats[i].p.al)).sort((a, b) => m.seats[b].p.hp - m.seats[a].p.hp);
    m.phase = 'rift';
    m.rift = { blocks: shuffle(blocks).map(b => ({ ...b, p: null })), order, turn: 0 };
    riftTurn(m);
  }
  function riftTurn(m) {
    const r = m.rift;
    const picker = m.seats[r.order[r.turn]], now = Date.now();
    const deadline = picker && picker.socket ? now + cfg.riftMs : null;
    humans(m).filter(s => s.p.al).forEach(s => s.socket.emit('rift:state', { matchId: m.id, round: m.round, blocks: r.blocks, order: r.order, turn: r.turn, serverNow: now, deadline, ...state(m) }));
    if (r.turn >= r.order.length) { m.phase = 'between'; return later(m, () => nextRound(m), cfg.pauseMs); }
    const seat = m.seats[r.order[r.turn]];
    later(m, () => {
      const free = r.blocks.map((b, i) => i).filter(i => r.blocks[i].p === null);
      let pick = free[rand(free.length)];
      if (!seat.socket) {
        const score = i => { const b = r.blocks[i]; return (b.k === 's' ? (seat.p.sy[b.v] ? 1 : 5) : b.k === 'u' ? (b.t === 3 ? 6 : 4) : 2) + Math.random() * 4; };
        pick = free.map(i => [i, score(i)]).sort((a, b) => b[1] - a[1])[0][0];
      }
      riftTake(m, pick);
    }, seat.socket ? cfg.riftMs : cfg.aiPickMs);
  }
  function riftTake(m, index) {
    const r = m.rift, i = r.order[r.turn], seat = m.seats[i];
    r.blocks[index].p = i;
    r.turn++;
    E.setRound(m.round, m.kind);
    if (!seat.socket) E.gain(seat.p, r.blocks[index]);
    else if (r.blocks[index].k === 's') seat.p.sy[r.blocks[index].v] = 1;
    riftTurn(m);
  }

  /* pemain keluar: kursinya diambil alih AI; di 1 vs 1 lawan langsung menang */
  function leaveMatch(socket, drop) {
    const m = socket.data.match;
    socket.data.match = null;
    touch(socket);
    if (!m || !matches.has(m)) return;
    const seat = m.seats.find(s => s.socket === socket);
    if (!seat) return;
    const pn = seat.p.n;
    seat.socket = null;
    const keep = drop && m.kind !== 'pvp1' && seat.p.al && seat.uid;
    if (keep) seat.away = { uid: seat.uid, n: pn, at: Date.now() };
    if (!humans(m).length && !keep) return endMatch(m);
    if (m.kind === 'pvp1') { humans(m).forEach(s => dismiss(m, s, true, 1, seat.p.n + ' keluar dari pertandingan.')); return endMatch(m); }
    seat.p.n = '🤖 ' + seat.p.n.slice(0, 11);
    seat.p.dia = Math.max(seat.p.dia, 10);
    if (m.phase === 'prep' && humans(m).filter(s => s.p.al).every(s => s.locked)) fight(m);
    else if (m.phase === 'rift' && m.rift.order[m.rift.turn] === m.seats.indexOf(seat)) riftTurn(m);
  }

  /* tersambung lagi setelah terputus saat bertanding: tawarkan lanjut */
  function findAway(uid) {
    for (const m of matches) {
      if (!matches.has(m)) continue;
      const seat = m.seats.find(s => s.away && s.away.uid === uid && !s.socket && s.p.al && Date.now() - s.away.at < 600000);
      if (seat) return { m, seat };
    }
    return null;
  }
  function offerRejoin(socket) {
    if (socket.data.match) return;
    const f = findAway(socket.data.uid);
    if (f) socket.emit('rejoin:offer', { matchId: f.m.id, kind: f.m.kind, round: f.m.round });
  }
  function acceptRejoin(socket, d) {
    if (socket.data.match || !d) return;
    const f = findAway(socket.data.uid);
    if (!f || f.m.id !== d.matchId) return socket.emit('rejoin:gone', {});
    const { m, seat } = f, slot = m.seats.indexOf(seat);
    seat.socket = socket; seat.p.n = seat.away.n; delete seat.away; seat.locked = false;
    socket.data.match = m; touch(socket);
    socket.emit('match:start', { matchId: m.id, kind: m.kind, slot, rejoin: true, gf: seat.gf ? 1 : 0, players: m.seats.map(x => ({ name: x.p.n, tg: x.socket ? ((users.get(x.socket.data.uid) || {}).tg || '') : '', as: x.socket ? (x.socket.data.as || '') : '', mc: { id: x.p.mc.id, lv: x.p.mc.lv } })) });
    const p = seat.p;
    socket.emit('rejoin:state', { matchId: m.id, p: { bd: p.bd, bn: p.bn, dia: p.dia, inv: p.inv, mp: p.mp, lw: p.lw, hp: p.hp, sy: Object.keys(p.sy || {}) } });
    if (m.phase === 'prep') socket.emit('round:start', { matchId: m.id, round: m.round, serverNow: Date.now(), deadline: m.deadline || Date.now() + 15000, opp: (() => { const pr = (m.pairs || []).find(q => q.includes(slot)); return pr ? (pr[0] === slot ? pr[1] : pr[0]) : -1; })(), ...state(m) });
  }
  function declineRejoin(socket) { const f = findAway(socket.data.uid); if (f) delete f.seat.away; }

  function boardChange(socket, d, lock) {
    const m = socket.data.match;
    if (!m || m.phase !== 'prep' || !d || d.matchId !== m.id || d.round !== m.round) return;
    const seat = m.seats.find(s => s.socket === socket);
    if (!seat || !seat.p.al || seat.locked) return;
    const b = cleanBoard(d.board, m.kind === 'coop' ? 9 : 10);
    if (b) { seat.p.bd = b.bd; seat.p.mp = b.mp; seat.p.sy = Object.fromEntries(b.sy.map(k => [k, 1])); }
    else fail(socket, 'Susunan arena tidak valid.');
    if (lock) seat.locked = true;
    if (humans(m).filter(s => s.p.al).every(s => s.locked)) fight(m);
  }

  io.on('connection', socket => {
    socket.data.lobby = null;
    socket.data.match = null;
    const gid = String((socket.handshake && socket.handshake.auth && socket.handshake.auth.guestId) || '').slice(0, 80) || 'anon_' + crypto.randomUUID();
    socket.data.uid = gid;
    let me = users.get(gid);
    if (!me) users.set(gid, me = { id: gid, name: 'Pemain', rp: 0, rpMax: 0, follows: new Set() });
    const prev = online.get(gid); online.set(gid, socket);
    if (prev && prev !== socket) { try { prev.disconnect(); } catch (e) { /* abaikan */ } }
    pushFriends(me); presence(me); socket.emit('me', { lk: (me.lk || []).length });
    const free = () => !socket.data.match;

    socket.on('find', d => {
      const kind = d && SIZE[d.kind] ? d.kind : 'pvp1';
      if (!free() || !playerInfo(socket, d) || noTicket(socket, kind, d)) return;
      leaveLobby(socket);
      const qk = kind + '|' + tierOf(socket.data.rp);
      let L = queues[qk];
      if (!L) {
        L = queues[qk] = { kind, qk, code: null, members: [], deadline: Date.now() + cfg.searchMs };
        L.timer = setTimeout(() => launch(L), cfg.searchMs);
      }
      enterLobby(socket, L);
    });
    socket.on('room:create', d => {
      if (!free() || !playerInfo(socket, d) || noTicket(socket, d.kind, d)) return;
      leaveLobby(socket);
      let code;
      do code = crypto.randomBytes(3).toString('hex').toUpperCase(); while (rooms.has(code));
      const L = { kind: SIZE[d.kind] ? d.kind : 'pvp1', code, members: [], deadline: null, timer: null };
      rooms.set(code, L);
      enterLobby(socket, L);
    });
    socket.on('room:join', d => {
      if (!free() || !playerInfo(socket, d)) return;
      const L = rooms.get(String(d.code || '').toUpperCase());
      if (!L) return fail(socket, 'Room tidak ditemukan atau sudah mulai.');
      if (L === socket.data.lobby || noTicket(socket, L.kind, d)) return;
      leaveLobby(socket);
      enterLobby(socket, L);
    });
    socket.on('room:start', () => {
      const L = socket.data.lobby;
      if (!L || !L.code || L.members[0] !== socket || L.searching) return;
      if (L.members.length >= SIZE[L.kind]) return launch(L);
      L.searching = true; L.deadline = Date.now() + cfg.roomSearchMs;
      L.timer = setTimeout(() => launch(L), cfg.roomSearchMs);
      lobbyState(L);
    });
    socket.on('room:kick', d => {
      const L = socket.data.lobby;
      if (!L || !L.code || L.members[0] !== socket) return;
      const t = L.members.find(s => s.data.uid === String((d && d.id) || ''));
      if (!t || t === socket) return;
      t.data.lobby = null; L.members = L.members.filter(s => s !== t);
      t.emit('room:kicked', {}); lobbyState(L); touch(t);
    });
    socket.on('room:chat', d => {
      const L = socket.data.lobby; const text = String((d && d.text) || '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 120);
      if (!L || !L.code || !text) return;
      L.members.forEach(s => s.emit('room:chat', { name: socket.data.name, text }));
    });
    socket.on('room:invite', d => {
      const L = socket.data.lobby, me = users.get(socket.data.uid), v = d && users.get(String(d.id));
      if (!L || !L.code || !me || !v || !me.follows.has(v.id) || !v.follows.has(me.id)) return;
      const t = online.get(v.id); if (t && !t.data.match) t.emit('room:invited', { from: socket.data.name, code: L.code, kind: L.kind });
    });

    socket.on('raid:create', d => {
      if (socket.data.match) return;
      const x = raidMember(socket, d); if (!x) return;
      leaveLobby(socket); leaveRaid(socket);
      let code; do code = crypto.randomBytes(3).toString('hex').toUpperCase(); while (raids.has(code));
      const r = { code, m: [x], host: x.id, phase: 'wait', deadline: 0, timer: null, iv: null, duel: d.duel ? 1 : 0, rk: d.duel && d.rk ? 1 : 0 };
      raids.set(code, r); socket.data.raid = r; raidState(r);
    });
    socket.on('raid:join', d => {
      if (socket.data.match) return;
      const r = raids.get(String((d && d.code) || '').toUpperCase());
      if (!r || (r.phase !== 'wait' && r.phase !== 'search')) return fail(socket, 'Room Raid tidak ditemukan atau sudah mulai.');
      if (r.m.length >= raidCap(r)) return fail(socket, 'Room penuh.');
      if (r.m.some(y => y.sock === socket)) return;
      const x = raidMember(socket, d); if (!x) return;
      leaveLobby(socket); leaveRaid(socket);
      r.m.push(x); socket.data.raid = r; raidState(r);
      if (r.phase === 'search' && !r.duel && r.m.length >= 4) raidToPick(r);
    });
    socket.on('raid:invite', d => {
      const r = socket.data.raid, me = users.get(socket.data.uid), v = d && users.get(String(d.id));
      if (!r || r.phase !== 'wait' || r.m.length >= raidCap(r) || !me || !v || !me.follows.has(v.id) || !v.follows.has(me.id)) return;
      const t = online.get(v.id); if (t && !t.data.match && !t.data.raid) t.emit('raid:invited', { from: socket.data.name || me.name, code: r.code, duel: r.duel || 0, rk: r.rk || 0 });
    });
    socket.on('raid:start', () => {
      const r = socket.data.raid; if (!r || r.phase !== 'wait' || r.host !== socket.data.uid) return;
      if (!r.duel && r.m.length >= 4) return raidToPick(r);
      r.phase = 'search'; r.deadline = Date.now() + cfg.raidSearchMs;
      r.timer = setTimeout(() => raidToPick(r), cfg.raidSearchMs);
      if (r.duel && raidPair(r)) return;
      raidState(r);
    });
    socket.on('raid:fill', () => { const r = socket.data.raid; if (r && r.phase === 'search' && r.host === socket.data.uid) raidToPick(r); });
    socket.on('raid:kick', d => {
      const r = socket.data.raid; if (!r || r.phase !== 'wait' || r.host !== socket.data.uid) return;
      const x = r.m.find(y => y.id === String((d && d.id) || '') && y.sock && y.sock !== socket); if (!x) return;
      r.m = r.m.filter(y => y !== x); x.sock.data.raid = null; x.sock.emit('raid:kicked', {}); raidState(r);
    });
    socket.on('raid:pick', d => {
      const r = socket.data.raid; if (!r || r.phase !== 'pick' || !d) return;
      const x = r.m.find(y => y.sock === socket); if (!x) return;
      if (int(d.mi, 0, 9)) x.mi = d.mi; x.lv = int(d.lv, 1, 10) ? d.lv : 1; x.rdy = !!d.rdy; raidState(r);
      if (raidHumans(r).every(y => y.rdy)) raidFight(r);
    });
    socket.on('raid:in', d => {
      const r = socket.data.raid; if (!r || r.phase !== 'fight' || !d) return;
      const x = r.m.find(y => y.sock === socket); if (!x) return;
      const n = v => (typeof v === 'number' && isFinite(v) ? Math.max(-1, Math.min(1, v)) : 0);
      if (typeof d.yaw === 'number' && isFinite(d.yaw)) x.inp.yaw = d.yaw;
      if (typeof d.pitch === 'number' && isFinite(d.pitch)) x.inp.pitch = Math.max(-1.3, Math.min(1.3, d.pitch));
      if (d.jump) x.inp.jump = 1;
      if (typeof d.ad === 'number' && isFinite(d.ad)) x.inp.ad = Math.max(0, Math.min(40, d.ad));
      x.inp.mx = n(d.mx); x.inp.mz = n(d.mz); x.inp.atk = d.atk ? 1 : 0; if (d.tap) x.inp.tap = 1;
      if (d.s1) x.inp.s1 = 1; if (d.s2) x.inp.s2 = 1; if (d.s3) x.inp.s3 = 1;
    });
    socket.on('raid:c', d => { const r = socket.data.raid, x = r && r.m.find(y => y.sock === socket); if (x && d && int(d.c, 0, 10)) x.c = Math.min(9, d.c); });
    socket.on('raid:leave', () => leaveRaid(socket));
    socket.on('raid:ping', cb => { if (typeof cb === 'function') cb(); });
    socket.on('hello', d => {
      const u = users.get(socket.data.uid); if (!u || !d) return;
      u.name = cleanName(d.name) || u.name;
      if (int(d.rp, 0, 1e6)) u.rp = d.rp;
      if (int(d.rpMax, 0, 1e6)) u.rpMax = d.rpMax;
      if (int(d.av, 0, 99)) u.av = d.av;
      if (int(d.dm, 0, E.MC.length - 1)) u.dm = d.dm;
      u.tg = /^S\d{1,2}:[3-7]$/.test(String(d.tg || '')) ? d.tg : '';
      { const pf = cleanPf(d.pf); if (pf) u.pf = pf; }
      socket.emit('me', { lk: (u.lk || []).length });
      if (Array.isArray(d.follows)) d.follows.slice(0, 200).forEach(id => { id = String(id).slice(0, 80); if (id && id !== u.id && u.follows.size < 200) u.follows.add(id); });
      save(); pushFriends(u); presence(u);
      offerRejoin(socket);
    });
    socket.on('friend:search', (d, cb) => {
      const me = users.get(socket.data.uid), q = String((d && d.q) || '').trim().toLowerCase().slice(0, 14);
      if (typeof cb !== 'function') return;
      if (!me) return cb([]);
      cb([...users.values()].filter(v => v.id !== me.id && (q ? (v.name.toLowerCase().includes(q) || v.id.toLowerCase().startsWith(q)) : online.has(v.id))).slice(0, 15).map(v => flags(me, v)));
    });
    socket.on('profile:get', (d, cb) => {
      const me = users.get(socket.data.uid), v = d && users.get(String(d.id));
      if (typeof cb !== 'function') return;
      if (!v) return cb(null);
      cb({ ...flags(me || v, v), pf: v.pf || null });
    });
    socket.on('profile:like', (d, cb) => {
      const me = users.get(socket.data.uid), v = d && users.get(String(d.id));
      if (typeof cb !== 'function') return;
      if (!me || !v || v === me) return cb(null);
      v.lk = v.lk || [];
      if (!v.lk.includes(me.id) && v.lk.length < 100000) v.lk.push(me.id);
      save(); const t = online.get(v.id); if (t) t.emit('me', { lk: v.lk.length });
      cb(flags(me, v));
    });
    socket.on('friend:follow', (d, cb) => {
      const me = users.get(socket.data.uid), v = d && users.get(String(d.id));
      if (typeof cb !== 'function') return;
      if (!me || !v || v === me) return cb(null);
      if (d.on) { if (me.follows.size >= 200) return cb(null); me.follows.add(v.id); } else me.follows.delete(v.id);
      save(); pushFriends(me); pushFriends(v); cb(flags(me, v));
    });
    socket.on('rejoin:accept', d => acceptRejoin(socket, d));
    socket.on('rejoin:decline', () => declineRejoin(socket));
    socket.on('cancel', () => leaveLobby(socket));
    socket.on('match:leave', () => leaveMatch(socket));
    socket.on('round:board', d => boardChange(socket, d, false));
    socket.on('round:lock', d => boardChange(socket, d, true));
    socket.on('rift:pick', d => {
      const m = socket.data.match;
      if (!m || m.phase !== 'rift' || !d || d.matchId !== m.id || d.round !== m.round) return;
      const r = m.rift, seat = m.seats[r.order[r.turn]];
      if (!seat || seat.socket !== socket || !int(d.index, 0, r.blocks.length - 1) || r.blocks[d.index].p !== null) return;
      riftTake(m, d.index);
    });
    socket.on('disconnect', () => { leaveLobby(socket); leaveRaid(socket); leaveMatch(socket, true); if (online.get(gid) === socket) { online.delete(gid); presence(me); } });
  });
  return { queues, rooms, raids, matches, engine: E };
}
module.exports = { createGameServer, RULES };
