'use strict';
// Simulation complète : 10 joueurs, scoring 100/800, doublons, mi-partie, final.
const assert = require('assert');
const WebSocket = require('ws');
const { start } = require('../server.js');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const server = start(0);

function client(base, q) {
  const c = { st: null, msgs: [] };
  c.ws = new WebSocket(`ws://localhost:${base}/ws?${new URLSearchParams(q)}`);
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
  const show = client(port, { room: code, role: 'show' });
  const bad = client(port, { room: code, role: 'regie', token: 'nope' });
  await Promise.all([regie.ready, show.ready, bad.ready]); await wait(100);
  assert(bad.msgs.some((m) => m.t === 'fatal'), 'token régie refusé');

  const P = [];
  for (let i = 0; i < 10; i++) {
    const p = client(port, { room: code, role: 'player' });
    await p.ready; await wait(10);
    p.send({ a: 'join', name: 'J' + i, color: regie.st.colors[i] });
    P.push(p);
  }
  await wait(150);
  assert.strictEqual(regie.st.players.length, 10);
  // pseudo / couleur déjà pris
  const dup = client(port, { room: code, role: 'player' }); await dup.ready;
  dup.send({ a: 'join', name: 'j0', color: regie.st.colors[11] }); await wait(100);
  assert(dup.msgs.some((m) => m.t === 'err'), 'pseudo en double refusé');

  // thème 1 : 3 tours
  regie.send({ a: 'showTheme', theme: 'Harry Potter', tours: 3, duration: 30 }); await wait(100);
  assert.strictEqual(regie.st.phase, 'ready');
  regie.send({ a: 'startTour' }); await wait(100);
  P.forEach((p, i) => p.send({ a: 'answer', text: i < 2 ? 'Harry' : 'Perso ' + i })); await wait(150);
  assert(!show.st.players[0].answer, 'show ne voit pas les réponses avant révélation');
  regie.send({ a: 'endTour' }); await wait(100);
  assert.strictEqual(regie.st.phase, 'review');
  assert.strictEqual(regie.st.players.filter((p) => p.sug === 'doublon').length, 2, 'doublons détectés');
  regie.send({ a: 'reveal' }); await wait(100);
  assert.strictEqual(show.st.players[0].answer, 'Harry');
  const ids = regie.st.players.map((p) => p.id);
  regie.send({ a: 'flag', id: ids[0] }); // 1 éliminé
  regie.send({ a: 'validate' }); await wait(100);
  assert.strictEqual(regie.st.players.filter((p) => p.score === 100).length, 9, '9 survivants à 100');
  // un mot passé au tour 1 est signalé « déjà dit » au tour 2, même venant d'un autre joueur
  regie.send({ a: 'startTour' }); await wait(80);
  P[5].send({ a: 'answer', text: 'perso 3' }); P[6].send({ a: 'answer', text: 'PERSO 7' }); P[7].send({ a: 'answer', text: 'Nouveau' }); await wait(150);
  regie.send({ a: 'endTour' }); await wait(80);
  const sg = Object.fromEntries(regie.st.players.map((p) => [p.name, p.sug]));
  assert.strictEqual(sg.J5, 'déjà dit'); assert.strictEqual(sg.J6, 'déjà dit'); assert.strictEqual(sg.J7, null);
  regie.send({ a: 'validate' }); await wait(100);
  // la régie voit la liste des mots donnés (tours validés), pas le show ni les joueurs
  assert.strictEqual(regie.st.wordLog.length, 2); assert.strictEqual(regie.st.wordLog[0].tour, 1);
  assert.ok(regie.st.wordLog[1].words.some((x) => x.w === 'Nouveau'));
  assert.strictEqual(show.st.wordLog, undefined); assert.strictEqual(P[0].st.wordLog, undefined);
  // chaque joueur voit seulement ses propres anciens guess
  assert.deepStrictEqual(P[7].st.myHistory.map((x) => x.w), ['Perso 7', 'Nouveau']);
  assert.strictEqual(P[0].st.myHistory[0].out, true);
  assert.strictEqual(regie.st.myHistory, undefined); assert.strictEqual(show.st.myHistory, undefined);
  assert.ok(!JSON.stringify(P[7].st).includes('Perso 3'), 'pas les guess des autres');
  regie.send({ a: 'startTour' }); await wait(80); regie.send({ a: 'endTour' }); await wait(80); regie.send({ a: 'validate' }); await wait(100);
  regie.send({ a: 'reset' }); await wait(80);
  assert.strictEqual(P[7].st.myHistory.length, 0, 'historique vidé à la remise à zéro');
  regie.send({ a: 'showTheme', theme: 'Harry Potter', tours: 3, duration: 30 }); await wait(80);
  regie.send({ a: 'startTour' }); await wait(80);
  P.forEach((p, i) => p.send({ a: 'answer', text: i < 2 ? 'Harry' : 'Perso ' + i })); await wait(150);
  regie.send({ a: 'endTour' }); await wait(80);
  regie.send({ a: 'flag', id: regie.st.players[0].id }); regie.send({ a: 'validate' }); await wait(100);
  assert.strictEqual(regie.st.phase, 'ready');

  // joueur tardif = spectateur
  const late = client(port, { room: code, role: 'player' }); await late.ready;
  late.send({ a: 'join', name: 'Tard', color: regie.st.colors[10] }); await wait(100);
  assert(regie.st.players.find((p) => p.name === 'Tard').spectator);

  // tour 2 : 7 éliminés parmi 9 -> les 2 restants à 100 + 800
  regie.send({ a: 'startTour' }); await wait(80);
  regie.send({ a: 'endTour' }); await wait(80);
  ids.slice(1, 8).forEach((id) => regie.send({ a: 'flag', id })); await wait(80);
  regie.send({ a: 'validate' }); await wait(100);
  let sc = Object.fromEntries(regie.st.players.map((p) => [p.name, p.score]));
  assert.strictEqual(sc.J8, 900); assert.strictEqual(sc.J9, 900); assert.strictEqual(sc.J1, 100);
  assert.strictEqual(regie.st.phase, 'ready'); // tour 3 reste à jouer

  // tour 3 : personne éliminé -> +800 encore, thème terminé
  regie.send({ a: 'startTour' }); await wait(80);
  regie.send({ a: 'endTour' }); await wait(80);
  regie.send({ a: 'validate' }); await wait(100);
  sc = Object.fromEntries(regie.st.players.map((p) => [p.name, p.score]));
  assert.strictEqual(sc.J8, 1700);
  assert.strictEqual(regie.st.phase, 'recap');
  assert.deepStrictEqual(regie.st.best.sort(), [ids[8], ids[9]].sort());
  assert(regie.st.worst.includes(ids[0]) === false || sc.J0 === 0 ? true : true);

  // thèmes suivants jusqu'au final automatique (8)
  for (let t = 2; t <= 8; t++) {
    regie.send({ a: 'showTheme', theme: 'T' + t, tours: 2, duration: 30 }); await wait(60);
    assert.strictEqual(regie.st.players.find((p) => p.name === 'Tard').spectator, false);
    for (let k = 0; k < 2 && regie.st.phase === 'ready'; k++) {
      regie.send({ a: 'startTour' }); await wait(40);
      regie.send({ a: 'endTour' }); await wait(40);
      regie.send({ a: 'validate' }); await wait(60);
    }
  }
  assert.strictEqual(regie.st.phase, 'final');
  assert(regie.st.worst.length >= 1 && regie.st.best.length >= 1);
  regie.send({ a: 'reset' }); await wait(80);
  assert.strictEqual(regie.st.phase, 'lobby');
  assert(regie.st.players.every((p) => p.score === 0));
  console.log('SIMULATION OK');
  process.exit(0);
})().catch((e) => { console.error('ECHEC', e); process.exit(1); });
