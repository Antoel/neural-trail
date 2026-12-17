(async () => {
  // Type at a human rhythm, stepping 1/60 s, and record how far anything already visible jumps between two frames.
  const W = NT.W, text = "One theory says I'm a simulator. Nobody asked the marmalade, though it was listening.";
  NT.type(''); await new Promise(r => setTimeout(r, 300)); NT.run(2.5);
  let worstSaid = [0], worstTip = [0], worstLive = [0], cost = [], jumps = 0;
  const pos = new Map(); let tip = null, was = null; const snap = () => ({ root: W.root.text, n: W.chain.length, len: +W.tip.len.toFixed(2), end: [+W.root.endX.toFixed(2), +W.root.endY.toFixed(2), +W.root.endTh.toFixed(2)], th: +W.tip.th[W.tip.n].toFixed(2), m: W.root.kids.filter(k => !k.said && k.match > .02).map(k => k.text + ':' + k.match.toFixed(2) + '@' + k.thT.toFixed(2)) });
  const look = (tag) => {
    for (const k of W.map.values()) {
      if (k.isLead) continue;
      if (!k.n || k.grow <= .02) { pos.delete(k.id); continue; }      // not open yet: nothing to see
      const e = [k.px[0], k.py[0], k.pz[0]], o = pos.get(k.id);
      if (o && k.level > .3) { const d = Math.hypot(e[0]-o[0], e[1]-o[1], e[2]-o[2]);
        if (k.said) { if (d > worstSaid[0]) worstSaid = [d, tag, k.text]; } else if (d > worstLive[0]) worstLive = [d, tag, k.text];
        if (d > .5) jumps++; }
      pos.set(k.id, e);
    }
    const T = W.tip, t = [T.x[T.n], T.y[T.n]]; if (tip) { const d = Math.hypot(t[0]-tip[0], t[1]-tip[1]); if (d > worstTip[0]) worstTip = [d, tag, was, snap()]; } tip = t; was = snap();
  };
  const frame = async (tag) => {
    await new Promise(requestAnimationFrame); await new Promise(requestAnimationFrame);   // real speed, so the model gets its share of the card
    const a = performance.now(); NT.run(1/61); cost.push(performance.now() - a); look(tag);
  };
  for (let i = 1; i <= text.length; i++) {
    const frames = text[i-1] === ' ' ? 13 : text[i-1] === '.' ? 45 : 7;
    NT.type(text.slice(0, i));
    for (let f = 0; f < frames; f++) {
      await frame(i + text[i-1]);
    }
  }
  if (NT.S.partner !== 'none') {                                           // hand over, listen, cut in, and go again
    NT.enter(); for (let f = 0; f < 1500 && NT.turns().at(-1).who; f++) await frame('Qwen');
    for (const ch of 'And you?') { NT.type(document.getElementById('in').value + ch); for (let f = 0; f < 8; f++) await frame('you again'); }
    NT.enter(); for (let f = 0; f < 260; f++) await frame('Qwen 2'); NT.type('N'); for (let f = 0; f < 60; f++) await frame('cut in');
  }
  cost.sort((a, b) => a - b);
  return JSON.stringify({ said: NT.turns().map(t => t.text), frozen: [...W.map.values()].filter(k => k.frozen).length, worstSaid, worstTip, worstLive, jumps, frames: cost.length, medianMs: cost[cost.length >> 1], p99: cost[Math.floor(cost.length * .99)], strands: W.map.size });
})()