/* IFPECLASTP - utilitaires communs aux 3 pages */
window.IF = (function () {
  let offset = 0;
  const serverNow = () => Date.now() + offset;

  function h(tag, attrs, ...kids) {
    const e = document.createElement(tag);
    for (const k in attrs || {}) {
      const v = attrs[k];
      if (v == null || v === false) continue;
      if (k === 'class') e.className = v;
      else if (k === 'style') e.style.cssText = v;
      else if (k === 'text') e.textContent = v;
      else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
      else e.setAttribute(k, v === true ? '' : v);
    }
    kids.flat().forEach((c) => { if (c != null && c !== false) e.append(c.nodeType ? c : document.createTextNode(c)); });
    return e;
  }

  // Connexion WebSocket avec reconnexion automatique.
  function connect(o) {
    let ws, closed = false, tries = 0;
    function open() {
      const q = new URLSearchParams({ room: o.room, role: o.role });
      if (o.token) q.set('token', o.token);
      if (o.pid) { q.set('pid', o.pid); q.set('ptoken', o.ptoken || ''); }
      ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws?${q}`);
      ws.onopen = () => { tries = 0; o.onStatus && o.onStatus('open'); };
      ws.onmessage = (e) => {
        let m; try { m = JSON.parse(e.data); } catch { return; }
        if (m.t === 'state') { offset = m.now - Date.now(); o.onState && o.onState(m); }
        else if (m.t === 'fatal') { closed = true; o.onFatal && o.onFatal(m); }
        else o.onMsg && o.onMsg(m);
      };
      ws.onclose = () => {
        o.onStatus && o.onStatus('closed');
        if (!closed) setTimeout(open, Math.min(5000, 500 * 2 ** tries++));
      };
    }
    open();
    return {
      send(m) { if (ws && ws.readyState === 1) ws.send(JSON.stringify(m)); },
      identity(pid, ptoken) { o.pid = pid; o.ptoken = ptoken; },
    };
  }

  // Texte lisible (noir/blanc) sur une couleur de fond.
  function ink(hex) {
    const n = parseInt(hex.slice(1), 16), r = n >> 16, g = (n >> 8) & 255, b = n & 255;
    return (r * 299 + g * 587 + b * 114) / 1000 > 150 ? '#111' : '#fff';
  }
  const pts = (n) => Number(n).toLocaleString('fr-FR') + ' pts';
  const qrSrc = (text) => '/api/qr?data=' + encodeURIComponent(text);
  const secs = (st) => Math.max(0, Math.ceil((st.endsAt - serverNow()) / 1000));

  // Classement avec ex æquo.
  function ranking(players) {
    const s = [...players].sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
    let r = 0, last = null;
    return s.map((p, i) => { if (p.score !== last) { r = i + 1; last = p.score; } return { p, rank: r }; });
  }
  return { h, connect, ink, pts, qrSrc, secs, serverNow, ranking };
})();
// Logo en tuiles : enveloppe chaque lettre d'IFPECLASTP (les deux P sont barrés).
document.addEventListener('DOMContentLoaded', () => {
  document.querySelectorAll('[data-brand]').forEach((el) => {
    el.innerHTML = el.innerHTML.replace('IFPECLASTP', '<span class="brand" aria-label="IFPECLASTP">' + [...'IFPECLASTP'].map((c, i) => '<span' + (i === 2 || i === 9 ? ' class="dup"' : '') + ' aria-hidden="true">' + c + '</span>').join('') + '</span>');
  });
});
