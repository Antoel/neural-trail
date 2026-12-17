(async () => {
  // How far do the branches of a word reach, when words come slowly and when they come fast?
  const W = NT.W, box = document.getElementById('in'), wait = (t) => new Promise(r => setTimeout(r, t)), out = {};
  const text = 'The old lighthouse keeper never told anyone what he had seen that night out on the water. ';
  for (const [name, gap] of [['slow', .3], ['normal', .13], ['fast', .06], ['very fast', .03]]) {
    box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await wait(400); NT.run(2);
    const cost = []; let peak = 0;
    for (let i = 1; i <= text.length; i++) { NT.type(text.slice(0, i)); for (let t = 0; t < gap; t += 1 / 60) { await new Promise(requestAnimationFrame); const a = performance.now(); NT.run(1 / 61); cost.push(performance.now() - a); } peak = Math.max(peak, W.map.size); }
    for (let t = 0; t < 9; t += 1 / 60) { if (t % .1 < 1 / 60) await wait(1); const a = performance.now(); NT.run(1 / 61); cost.push(performance.now() - a); }
    const reach = [], count = [], hops = [];
    for (const c of W.chain.slice(2, -2)) { let n = 0; for (const k of c.kids) if (!k.said && k.ghost > 0) { n++; let d = 0, h = 0; (function go(q, l, e) { const L = l + q.n * q.ds; if (L > d) { d = L; h = e; } q.kids.forEach(x => x.ghost > 0 && go(x, L, e + 1)); })(k, 0, 1); reach.push(d); hops.push(h); } count.push(n); }
    const mean = (a) => +(a.reduce((x, y) => x + y, 0) / Math.max(1, a.length)).toFixed(1); cost.sort((a, b) => a - b);
    out[name] = { branchesPerWord: mean(count), reachEm: mean(reach), wordsLong: mean(hops), strands: W.map.size, frozen: [...W.map.values()].filter(k => k.frozen).length, frameMs: +cost[cost.length >> 1].toFixed(2), p99: +cost[Math.floor(cost.length * .99)].toFixed(1) };
  }
  return '\n' + Object.entries(out).map(([k, v]) => k.padEnd(10) + JSON.stringify(v)).join('\n');
})()
