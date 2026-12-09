'use strict';
// Démo locale : 14 faux joueurs ; avance par étapes via http://localhost:3112/step?n=K
const WebSocket = require('ws'); const http = require('http');
const { start } = require('../server.js');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
start(3111);
const mk = (q) => { const c = { st: null }; c.ws = new WebSocket('ws://localhost:3111/ws?' + new URLSearchParams(q)); c.ws.on('message', (d) => { const m = JSON.parse(d); if (m.t === 'state') c.st = m; }); c.send = (o) => c.ws.send(JSON.stringify(o)); c.ready = new Promise((r) => c.ws.on('open', r)); return c; };
(async () => {
  await wait(300);
  const { code, token } = await (await fetch('http://localhost:3111/api/room', { method: 'POST' })).json();
  require('fs').writeFileSync('/tmp/room.json', JSON.stringify({ code, token }));
  const regie = mk({ room: code, role: 'regie', token }); await regie.ready;
  const names = ['Léa', 'Tom', 'Camille', 'Hugo', 'Zoé', 'Nathan', 'Inès', 'Lucas', 'Manon', 'Théo', 'Sarah', 'Maxime', 'Alice', 'Bob'];
  const ans = ['Harry', 'Harry', 'Hermione', 'Ron', 'Dumbledore', 'Rogue', 'Hagrid', 'Drago Malefoy', 'Luna', 'Neville', 'Hermione', 'Sirius Black', 'Dobby', 'Fred'];
  const P = [];
  for (let i = 0; i < names.length; i++) { const p = mk({ room: code, role: 'player' }); await p.ready; p.send({ a: 'join', name: names[i], color: regie.st.colors[i] }); P.push(p); await wait(20); }
  const bots = () => regie.st.players.filter((p) => p.alive && !p.spectator && names.includes(p.name));
  const steps = [
    async () => {},
    async () => { regie.send({ a: 'showTheme', theme: 'Personnages de Harry Potter', tours: 3, duration: 30 }); },
    async () => { regie.send({ a: 'startTour' }); await wait(200); P.forEach((p, i) => i % 3 && p.send({ a: 'answer', text: ans[i] })); },
    async () => { P.forEach((p, i) => p.send({ a: 'answer', text: ans[i] })); await wait(150); regie.send({ a: 'endTour' }); await wait(100); regie.send({ a: 'reveal' }); await wait(100); regie.send({ a: 'applySuggestions' }); },
    async () => { regie.send({ a: 'validate' }); },
    async () => { for (let k = 0; k < 2; k++) { regie.send({ a: 'startTour' }); await wait(80); regie.send({ a: 'endTour' }); await wait(80); bots().slice(0, 3).forEach((p) => regie.send({ a: 'flag', id: p.id })); await wait(80); regie.send({ a: 'validate' }); await wait(150); } },
    async () => { regie.send({ a: 'finish' }); },
  ];
  http.createServer(async (q, r) => { const n = +new URL(q.url, 'http://x').searchParams.get('n'); await steps[n](); await wait(300); r.end('ok'); }).listen(3112);
  console.log('ready');
})();
