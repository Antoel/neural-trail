(async () => {
  // Type far past the 60 tokens a message lists, and check that nothing already said ever moves.
  const W = NT.W, wait = (t) => new Promise(r => setTimeout(r, t)), text = ('The river went on talking long after we had stopped, and somebody on the other bank was still answering it. ').repeat(6);
  NT.type(''); await wait(300); NT.run(2); const where = new Map(); let worst = [0], drift = [0], checked = 0;
  for (let i = 4; i <= text.length; i += 4) {
    NT.type(text.slice(0, i)); await wait(30); NT.run(.22);
    for (const c of W.chain) { if (c.calm > .25 || !c.n) continue; const p = [c.px[0], c.py[0], c.pz[0]], o = where.get(c.id); checked++;
      if (o) { const d = Math.hypot(p[0] - o[0], p[1] - o[1], p[2] - o[2]); if (d > worst[0]) worst = [d, c.text, i]; } where.set(c.id, p); }
    for (const k of W.map.values()) if (k.frozen && k.parent.said && k.parent.n) { const q = k.parent, d = Math.hypot(k.px[0] - q.endX, k.py[0] - q.endY, k.pz[0] - q.endZ); if (d > drift[0]) drift = [d, q.text + '>' + k.text, i]; }
  }
  return JSON.stringify({ tokensSaid: W.chain.length, checked, worstMoveOfSettledWord: worst, worstGapToAfterimage: drift, strands: W.map.size, frozen: [...W.map.values()].filter(k => k.frozen).length });
})()
