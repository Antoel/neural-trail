(async () => {
  // Real time, real rendering, in conversation: frame rate and key-to-tree delay while you type and while Qwen speaks.
  NT.manual = false; const W = NT.W, box = document.getElementById('in'), wait = (t) => new Promise(r => setTimeout(r, t)); await wait(1200);
  let n = 0, worst = 0, prev = performance.now(), on = true; (function f() { const t = performance.now(); worst = Math.max(worst, t - prev); prev = t; n++; if (on) requestAnimationFrame(f); })();
  const waits = [], t0 = performance.now();
  for (const line of ["One theory says I'm a simulator.", 'Then who is telling the story?', 'Nobody asked the marmalade.']) {
    for (const ch of line) { const t = performance.now(); NT.type(box.value + ch); const want = NT.turns().map(t => t.text).join(''); let got = 0;
      while (performance.now() - t < 110) { await wait(1); if (!got && W.msgText === want) got = performance.now() - t; } waits.push(got || 999); }
    NT.enter(); while (NT.turns().at(-1).who) await wait(20); await wait(500);
  }
  on = false; waits.sort((a, b) => a - b);
  return JSON.stringify({ fps: Math.round(n / ((performance.now() - t0) / 1000)), longestFrameMs: Math.round(worst), keyToTreeMedianMs: Math.round(waits[waits.length >> 1]), p90: Math.round(waits[Math.floor(waits.length * .9)]), worst: Math.round(waits.at(-1)), size: [NT.R.w, NT.R.h], said: NT.turns().map(t => t.text.trim()) }, null, 1);
})()
