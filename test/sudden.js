'use strict';
// Mort subite : 3 joueurs, 8 tours, le 3e gagne 100 x tours quand 2 réponses sont pareilles.
const assert = require('assert');
const WebSocket = require('ws');
const { start } = require('../server.js');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const server = start(0);
function client(port, q) {
  const c = { st: null, msgs: [] };
  c.ws = new WebSocket(`ws://localhost:${port}/ws?${new URLSearchParams(q)}`);
  c.ws.on('message', (d) => { const m = JSON.parse(d); c.msgs.push(m); if (m.t === 'state') c.st = m; });
  c.send = (o) => c.ws.send(JSON.stringify(o));
  c.ready = new Promise((r) => c.ws.on('open', r));
  return c;
}
(async () => {
  await wait(100);
  const port = server.address().port;
  const { code, token } = await (await fetch(`http://localhost:${port}/api/room`, { method: 'POST' })).json();
  const regie = client(port, { room: code, role: 'regie', token });
  await regie.ready;
  const P = [];
  for (let i = 0; i < 3; i++) { const p = client(port, { room: code, role: 'player' }); await p.ready; p.send({ a: 'join', name: 'J' + i, color: regie.st.colors[i] }); P.push(p); }
  await wait(150);
  const round = async (answers) => {
    regie.send({ a: 'startTour' }); await wait(80);
    answers.forEach((w, i) => w && P[i].send({ a: 'answer', text: w })); await wait(80);
    regie.send({ a: 'endTour' }); await wait(60);
    regie.send({ a: 'validate' }); await wait(80);
  };
  const score = (i) => regie.st.players[i].score;
  // refus à 4 joueurs
  const extra = client(port, { room: code, role: 'player' }); await extra.ready;
  extra.send({ a: 'join', name: 'X', color: regie.st.colors[5] }); await wait(100);
  regie.send({ a: 'showTheme', theme: 'T', sudden: true }); await wait(80);
  assert(regie.msgs.some((m) => m.t === 'err'), 'refusé à 4 joueurs');
  regie.send({ a: 'kick', id: regie.st.players[3].id }); await wait(80);

  // match au tour 3 : J0 et J1 pareils (accents/casse ignorés), J2 gagne 300
  regie.send({ a: 'showTheme', theme: 'T', tours: 2, sudden: true }); await wait(80);
  assert.strictEqual(regie.st.toursTotal, 8);
  await round(['a', 'b', 'c']); assert.strictEqual(regie.st.phase, 'ready');
  await round(['a', 'b', 'c']); assert.strictEqual(regie.st.phase, 'ready'); // mots répétés permis
  await round(['Été', 'ete', 'zzz']);
  assert.strictEqual(regie.st.phase, 'recap');
  assert.deepStrictEqual([score(0), score(1), score(2)], [0, 0, 300]);
  // 3 identiques : personne
  regie.send({ a: 'showTheme', theme: 'U', sudden: true }); await wait(80);
  await round(['x', 'x', 'X']);
  assert.strictEqual(regie.st.phase, 'recap'); assert.strictEqual(score(2), 300);
  // 8 tours sans match : fin sans points
  regie.send({ a: 'showTheme', theme: 'V', sudden: true }); await wait(80);
  for (let t = 1; t <= 8; t++) { await round(['a' + t, 'b' + t, null]); if (t < 8) assert.strictEqual(regie.st.phase, 'ready'); }
  assert.strictEqual(regie.st.phase, 'recap'); assert.strictEqual(score(2), 300);
  // un vide + deux pareils : le vide gagne
  regie.send({ a: 'showTheme', theme: 'W', sudden: true }); await wait(80);
  await round(['k', 'k', null]);
  assert.strictEqual(score(2), 400);
  console.log('mort subite OK'); process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
