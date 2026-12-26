'use strict';
/**
 * IFPECLASTP - serveur de jeu temps réel.
 * Express (pages statiques + QR) + WebSocket (état de la partie).
 * Tout l'état vit en mémoire, par salle (code à 4 lettres).
 */
const http = require('http');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const QRCode = require('qrcode');
const { WebSocketServer } = require('ws');

const MAX_THEMES = 8;
const MIN_TOURS = 2;
const MAX_TOURS = 10;
const DEFAULT_DURATION = 30;
const STEP = 100; // points par joueur éliminé (cumulé sur le thème)
const MAX_PLAYERS = 16;
const SUDDEN_TOURS = 8; // mort subite : toujours 8 tours, exactement 3 joueurs
const SUDDEN_PLAYERS = 3;
const GRACE_MS = 700; // marge réseau avant de clore un tour
const COLORS = [
  '#ff8c1a', '#ffd60a', '#9be40a', '#12b76a', '#14b8c4', '#38bdf8', '#3b5bff', '#6d3cff',
  '#b44dff', '#e040c8', '#ff6fae', '#9a6b3f', '#8e9aaf', '#f5f5f5', '#86efc8', '#ffc9a3',
];
const PALETTES = ['neon'];
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ';

const rooms = new Map();

/* ---------- utilitaires ---------- */
const clean = (v, n) =>
  String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const norm = (s) =>
  String(s || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
const key = (s) => norm(s) || String(s).toLowerCase();
const rid = (n) => crypto.randomBytes(n).toString('hex');

function newRoom() {
  let code;
  do {
    code = Array.from({ length: 4 }, () => CODE_CHARS[crypto.randomInt(CODE_CHARS.length)]).join('');
  } while (rooms.has(code));
  const room = {
    code, token: rid(12), touched: Date.now(), palette: 'neon',
    phase: 'lobby', // lobby | ready | answering | review | recap | final
    theme: '', themeNo: 0, toursTotal: 3, tourNo: 0, duration: DEFAULT_DURATION,
    endsAt: 0, revealed: false, sudden: false, suddenResult: null, elimCount: 0, usedWords: new Set(), wordLog: [],
    players: new Map(), clients: new Set(), timer: null, bt: null,
  };
  rooms.set(code, room);
  return room;
}

const playersOf = (room) => [...room.players.values()].sort((a, b) => a.joinedAt - b.joinedAt);
const inTheme = (room) => playersOf(room).filter((p) => p.alive && !p.spectator);

function suggestions(room) {
  const act = inTheme(room);
  const counts = new Map();
  act.forEach((p) => { const n = norm(p.answer); if (n) counts.set(n, (counts.get(n) || 0) + 1); });
  const out = new Map();
  act.forEach((p) => {
    const n = norm(p.answer);
    if (!n) out.set(p.id, 'pas de réponse');
    else if (counts.get(n) > 1) out.set(p.id, 'doublon');
    else if (!room.sudden && room.usedWords.has(n)) out.set(p.id, 'déjà dit');
  });
  return out;
}

/* ---------- vue envoyée à chaque client ---------- */
function view(room, role, pid) {
  const sug = role === 'regie' && room.phase === 'review' ? suggestions(room) : null;
  const all = playersOf(room);
  const players = all.map((p) => {
    const seeAnswer = role === 'regie' || (role === 'show' && room.phase === 'review' && room.revealed) || p.id === pid;
    return {
      id: p.id, name: p.name, color: p.color, connected: p.connected, score: p.score,
      alive: p.alive, spectator: p.spectator, answered: !!p.answer,
      answer: seeAnswer ? p.answer : null,
      flagged: role === 'regie' || (role === 'show' && room.revealed) ? p.flagged : false,
      lastGain: p.lastGain, themeGain: p.themeGain,
      sug: sug ? sug.get(p.id) || null : null,
    };
  });
  const scores = all.map((p) => p.score);
  const max = Math.max(0, ...scores), min = Math.min(...scores, 0);
  const rank = all.length >= 2 && max > min && max > 0;
  return {
    t: 'state', now: Date.now(), code: room.code, role, me: pid && room.players.has(pid) ? pid : null,
    palette: room.palette, phase: room.phase, theme: room.theme, themeNo: room.themeNo,
    maxThemes: MAX_THEMES, toursTotal: room.toursTotal, tourNo: room.tourNo, duration: room.duration,
    endsAt: room.endsAt, revealed: room.revealed, sudden: room.sudden, suddenResult: room.suddenResult, suddenTours: SUDDEN_TOURS, elimCount: room.elimCount,
    myHistory: role === 'player' && pid && room.players.has(pid) ? room.players.get(pid).history : undefined,
    wordLog: role === 'regie' ? room.wordLog : undefined, aliveCount: inTheme(room).length, players, colors: COLORS, palettes: PALETTES, step: STEP,
    limits: { minTours: MIN_TOURS, maxTours: MAX_TOURS },
    best: rank ? all.filter((p) => p.score === max).map((p) => p.id) : [],
    worst: rank ? all.filter((p) => p.score === min).map((p) => p.id) : [],
  };
}

function send(c, o) { if (c.ws.readyState === 1) c.ws.send(JSON.stringify(o)); }
function broadcast(room) { for (const c of room.clients) send(c, view(room, c.role, c.pid)); }
function touch(room) {
  room.touched = Date.now();
  if (room.bt) return;
  room.bt = setTimeout(() => { room.bt = null; broadcast(room); }, 30);
}

/* ---------- déroulé ---------- */
function scheduleEnd(room) {
  clearTimeout(room.timer);
  room.timer = setTimeout(() => {
    if (room.phase === 'answering') { endAnswering(room); touch(room); }
  }, Math.max(0, room.endsAt - Date.now()) + GRACE_MS);
}
function endAnswering(room) {
  clearTimeout(room.timer);
  room.phase = 'review';
  room.revealed = false;
}
function resetGame(room) {
  clearTimeout(room.timer);
  Object.assign(room, { phase: 'lobby', theme: '', themeNo: 0, tourNo: 0, sudden: false, suddenResult: null, elimCount: 0, endsAt: 0, revealed: false, usedWords: new Set(), wordLog: [] });
  playersOf(room).forEach((p) => Object.assign(p, {
    score: 0, alive: true, spectator: false, answer: null, flagged: false, used: [], lastGain: 0, themeGain: 0, history: [],
  }));
}
function themeEnd(room) {
  room.phase = room.themeNo >= MAX_THEMES ? 'final' : 'recap';
}

/* Mort subite : dès que 2 joueurs écrivent la même chose, le 3e gagne 100 pts x nombre de tours joués. */
function validateSudden(room) {
  const act = inTheme(room);
  const groups = new Map();
  act.forEach((p) => { const n = norm(p.answer); if (!n) return; groups.set(n, (groups.get(n) || 0) + 1); });
  const matched = (p) => { const n = norm(p.answer); return !!n && groups.get(n) > 1; };
  const anyMatch = act.some(matched);
  const seen = new Map();
  act.forEach((p) => { const n = norm(p.answer); if (!n) return; const e = seen.get(n) || { w: p.answer, n: 0 }; e.n++; seen.set(n, e); });
  room.wordLog.push({ tour: room.tourNo, words: [...seen.values()].sort((a, b) => a.w.localeCompare(b.w, 'fr')) });
  act.forEach((p) => p.history.push({ themeNo: room.themeNo, theme: room.theme, tour: room.tourNo, w: p.answer || '', out: matched(p) }));
  if (anyMatch) {
    const gain = room.tourNo * STEP;
    const winners = act.filter((p) => !matched(p));
    winners.forEach((p) => { p.score += gain; p.themeGain += gain; p.lastGain = gain; });
    room.suddenResult = { tour: room.tourNo, gain, winners: winners.map((p) => p.id), matchers: act.filter(matched).map((p) => p.id) };
    themeEnd(room);
  } else if (room.tourNo >= room.toursTotal) {
    room.suddenResult = { tour: room.tourNo, gain: 0, winners: [], matchers: [] };
    themeEnd(room);
  } else room.phase = 'ready';
}

function validateTour(room) {
  if (room.sudden) return validateSudden(room);
  const act = inTheme(room);
  const out = act.filter((p) => p.flagged);
  const surv = act.filter((p) => !p.flagged);
  act.forEach((p) => { const n = norm(p.answer); if (n) room.usedWords.add(n); }); // mots passés : interdits aux tours suivants
  const seen = new Map();
  act.forEach((p) => { const n = norm(p.answer); if (!n) return; const e = seen.get(n) || { w: p.answer, n: 0 }; e.n++; seen.set(n, e); });
  room.wordLog.push({ tour: room.tourNo, words: [...seen.values()].sort((a, b) => a.w.localeCompare(b.w, 'fr')) });
  // historique personnel : chaque joueur ne voit que ses propres réponses
  act.forEach((p) => p.history.push({ themeNo: room.themeNo, theme: room.theme, tour: room.tourNo, w: p.answer || '', out: p.flagged }));
  room.elimCount += out.length;
  const gain = room.elimCount * STEP;
  surv.forEach((p) => {
    p.score += gain; p.themeGain += gain; p.lastGain = gain;
    const n = norm(p.answer); if (n) p.used.push(n);
  });
  out.forEach((p) => { p.alive = false; p.lastGain = 0; p.flagged = false; });
  if (surv.length <= 1 || room.tourNo >= room.toursTotal) themeEnd(room);
  else room.phase = 'ready';
}

function regieAction(room, c, m) {
  const err = (msg) => send(c, { t: 'err', msg });
  const ps = playersOf(room);
  switch (m.a) {
    case 'palette':
      if (PALETTES.includes(m.v)) room.palette = m.v;
      break;
    case 'showTheme': {
      const editable = room.phase === 'lobby' || room.phase === 'recap' || (room.phase === 'ready' && room.tourNo === 0);
      if (!editable) return err('Impossible à ce stade.');
      const theme = clean(m.theme, 60);
      if (!theme) return err('Écris un thème.');
      if (ps.length < 2) return err('Il faut au moins 2 joueurs.');
      const sudden = m.sudden === true;
      if (sudden && ps.length !== SUDDEN_PLAYERS) return err(`La mort subite se joue à exactement ${SUDDEN_PLAYERS} joueurs (il y en a ${ps.length}).`);
      if (room.phase !== 'ready') room.themeNo += 1;
      room.theme = theme;
      room.sudden = sudden; room.suddenResult = null;
      room.toursTotal = sudden ? SUDDEN_TOURS : clamp(parseInt(m.tours, 10) || 3, MIN_TOURS, MAX_TOURS);
      room.duration = clamp(parseInt(m.duration, 10) || DEFAULT_DURATION, 5, 180);
      room.tourNo = 0; room.elimCount = 0; room.revealed = false; room.usedWords = new Set(); room.wordLog = [];
      ps.forEach((p) => Object.assign(p, {
        alive: true, spectator: false, answer: null, flagged: false, used: [], lastGain: 0, themeGain: 0,
      }));
      room.phase = 'ready';
      break;
    }
    case 'startTour':
      if (room.phase !== 'ready') return;
      if (inTheme(room).length < 2) return err('Moins de 2 joueurs en vie : termine le thème.');
      room.tourNo += 1; room.revealed = false;
      ps.forEach((p) => { p.answer = null; p.flagged = false; p.lastGain = 0; });
      room.endsAt = Date.now() + room.duration * 1000;
      room.phase = 'answering';
      scheduleEnd(room);
      break;
    case 'addTime':
      if (room.phase !== 'answering') return;
      room.endsAt += 10000; scheduleEnd(room);
      break;
    case 'endTour':
      if (room.phase === 'answering') endAnswering(room);
      break;
    case 'reveal':
      if (room.phase === 'review') room.revealed = true;
      break;
    case 'flag': {
      if (room.phase !== 'review') return;
      const p = room.players.get(m.id);
      if (room.sudden) return;
      if (p && p.alive && !p.spectator) p.flagged = typeof m.v === 'boolean' ? m.v : !p.flagged;
      break;
    }
    case 'applySuggestions':
      if (room.phase !== 'review' || room.sudden) return;
      for (const id of suggestions(room).keys()) room.players.get(id).flagged = true;
      break;
    case 'clearFlags':
      if (room.phase === 'review') ps.forEach((p) => { p.flagged = false; });
      break;
    case 'validate':
      if (room.phase === 'review') { room.revealed = true; validateTour(room); }
      break;
    case 'endTheme':
      if (room.phase === 'ready' && room.tourNo > 0) themeEnd(room);
      break;
    case 'finish':
      clearTimeout(room.timer);
      room.phase = 'final';
      break;
    case 'reset':
      resetGame(room);
      break;
    case 'kick': {
      const p = room.players.get(m.id);
      if (!p) return;
      room.players.delete(m.id);
      for (const cl of room.clients) if (cl.pid === m.id) { send(cl, { t: 'kicked' }); cl.pid = null; }
      break;
    }
    default:
      return;
  }
  touch(room);
}

function playerAction(room, c, m) {
  const err = (msg, code) => send(c, { t: 'err', msg, code });
  if (m.a === 'join') {
    if (c.pid) return;
    if (room.phase === 'final') return err('La partie est terminée.', 'closed');
    if (room.players.size >= MAX_PLAYERS) return err('La salle est pleine.');
    const name = clean(m.name, 16);
    if (!name) return err('Choisis un pseudo.', 'name');
    if (playersOf(room).some((p) => key(p.name) === key(name))) return err('Ce pseudo est déjà pris.', 'name');
    if (!COLORS.includes(m.color)) return err('Choisis une couleur.', 'color');
    const taken = new Set(playersOf(room).map((p) => p.color));
    if (taken.has(m.color) && COLORS.some((x) => !taken.has(x))) return err('Cette couleur est déjà prise.', 'color');
    const canPlay = room.phase === 'lobby' || (room.phase === 'ready' && room.tourNo === 0);
    const p = {
      id: rid(6), token: rid(8), name, color: m.color, joinedAt: Date.now(), connected: true, score: 0,
      alive: canPlay, spectator: !canPlay, answer: null, flagged: false, used: [], lastGain: 0, themeGain: 0, history: [],
    };
    room.players.set(p.id, p);
    c.pid = p.id;
    send(c, { t: 'joined', pid: p.id, ptoken: p.token });
    touch(room);
  } else if (m.a === 'answer') {
    const p = room.players.get(c.pid);
    if (!p || room.phase !== 'answering' || !p.alive || p.spectator) return;
    p.answer = clean(m.text, 40) || null;
    touch(room);
  }
}

/* ---------- serveur HTTP + WS ---------- */
function start(port) {
  const app = express();
  app.disable('x-powered-by');
  app.get('/healthz', (_q, r) => r.send('ok'));
  app.post('/api/room', (_q, res) => {
    if (rooms.size >= 300) return res.status(503).json({ error: 'busy' });
    const r = newRoom();
    res.json({ code: r.code, token: r.token });
  });
  app.get('/api/room/:code', (req, res) => res.json({ exists: rooms.has(String(req.params.code).toUpperCase()) }));
  app.get('/api/qr', async (req, res) => {
    const data = String(req.query.data || '').slice(0, 300);
    if (!data) return res.status(400).end();
    try {
      const svg = await QRCode.toString(data, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' });
      res.type('image/svg+xml').set('Cache-Control', 'public, max-age=3600').send(svg);
    } catch (e) { res.status(500).end(); }
  });
  app.use(express.static(path.join(__dirname, 'public'), { extensions: ['html'] }));

  const server = http.createServer(app);
  const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 4096 });

  wss.on('connection', (ws, req) => {
    ws.isAlive = true;
    ws.on('pong', () => { ws.isAlive = true; });
    const q = new URL(req.url, 'http://x').searchParams;
    const room = rooms.get(String(q.get('room') || '').toUpperCase());
    const role = q.get('role');
    const fatal = (code, msg) => { ws.send(JSON.stringify({ t: 'fatal', code, msg })); ws.close(); };
    if (!room) return fatal('noroom', 'Salle introuvable');
    if (!['regie', 'show', 'player'].includes(role)) return fatal('role', 'Rôle invalide');
    if (role === 'regie' && q.get('token') !== room.token) return fatal('token', 'Accès régie refusé');

    const client = { ws, role, pid: null };
    if (role === 'player') {
      const p = room.players.get(q.get('pid'));
      if (p && p.token === q.get('ptoken')) { client.pid = p.id; p.connected = true; }
    }
    room.clients.add(client);
    send(client, view(room, role, client.pid));
    touch(room);

    ws.on('message', (raw) => {
      let m;
      try { m = JSON.parse(raw.toString()); } catch { return; }
      if (!m || typeof m !== 'object') return;
      try {
        if (role === 'regie') regieAction(room, client, m);
        else if (role === 'player') playerAction(room, client, m);
      } catch (e) { console.error(e); }
    });
    ws.on('close', () => {
      room.clients.delete(client);
      if (client.pid) {
        const p = room.players.get(client.pid);
        if (p && ![...room.clients].some((x) => x.pid === client.pid)) p.connected = false;
      }
      touch(room);
    });
  });

  const hb = setInterval(() => {
    wss.clients.forEach((ws) => { if (!ws.isAlive) return ws.terminate(); ws.isAlive = false; ws.ping(); });
  }, 25000);
  const gc = setInterval(() => {
    for (const [code, r] of rooms) if (!r.clients.size && Date.now() - r.touched > 12 * 3600e3) rooms.delete(code);
  }, 600e3);
  hb.unref(); gc.unref();

  server.listen(port);
  return server;
}

if (require.main === module) {
  const port = process.env.PORT || 3000;
  start(port).on('listening', () => console.log(`IFPECLASTP prêt sur http://localhost:${port}`));
}
module.exports = { start };
