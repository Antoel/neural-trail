(async () => {
  // Real time, real rendering: how long from a key press to the first tree that includes it?
  NT.manual = false; NT.type(''); await new Promise(r => setTimeout(r, 1500));
  const W = NT.W, text = "One theory says I'm a simulator. Nobody asked the marmalade, though it was listening.", waits = [], slow = [];
  let frames = 0, on = true; const t0 = performance.now(); (function f() { frames++; if (on) requestAnimationFrame(f); })();
  for (let i = 1; i <= text.length; i++) {
    const t = performance.now(); NT.type(text.slice(0, i)); let got = 0;
    while (performance.now() - t < 115) { await new Promise(r => setTimeout(r, 1)); if (!got && W.msgText.length >= i) got = performance.now() - t; }
    waits.push(got || 999); if (!got || got > 60) slow.push(i + text[i-1] + ':' + Math.round(got || 999));
  }
  on = false; const fps = frames / ((performance.now() - t0) / 1000); waits.sort((a, b) => a - b);
  NT.manual = true;
  return JSON.stringify({ median: waits[waits.length >> 1], p90: waits[Math.floor(waits.length * .9)], slow, fps });
})()
