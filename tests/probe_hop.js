(async () => {
  const W = NT.W, log = []; let prev = null;
  const snap = () => ({ root: W.root.text, n: W.chain.length, len: W.tip.len, pend: NT.turns().map(t => t.text).join('').slice(W.skip).slice(W.committed), x: W.tip.x[W.tip.n], y: W.tip.y[W.tip.n], rx: W.root.endX, ry: W.root.endY, grow: W.chain.slice(-3).map(c => c.text + ' g' + c.grow.toFixed(2) + ' L' + c.L.toFixed(2)), opens: W.opens });
  const frame = async () => { await new Promise(requestAnimationFrame); await new Promise(requestAnimationFrame); NT.run(1 / 61);
    const s = snap(); if (prev) { const d = Math.hypot(s.x - prev.x, s.y - prev.y); if (d > .3) log.push({ d, before: prev, after: s }); } prev = s; };
  const box = document.getElementById('in');
  for (const line of ["It's late and we're tired.", "That's what she'd say, isn't it?", "They've said we'll see, haven't they?", "I'd say you're wrong. He's not."]) {
    for (const ch of line) { NT.type(box.value + ch); for (let f = 0; f < 4; f++) await frame(); }
    NT.enter(); for (let f = 0; f < 700 && NT.turns().at(-1).who; f++) await frame(); if (NT.turns().at(-1).who) NT.enter();
  }
  return JSON.stringify({ hops: log.length, said: NT.turns().map(t => t.text), log: log.slice(0, 4) }, (k, v) => typeof v === 'number' ? +v.toFixed(2) : v, 1);
})()
