(async () => {
  // A very long conversation: nothing said may move, vanish or restart the picture, and it must stay quick to draw.
  const W = NT.W, R = NT.R, wait = (t) => new Promise(r => setTimeout(r, t)), box = document.getElementById('in'), out = {};
  const lines = ["The old lighthouse keeper never told anyone what he had seen.", "Why not, do you think?", "Nobody asked the marmalade, and it's a pity.", "It was a long winter, and the bell rang twice (maybe three times) before anybody woke."];
  let fades = 0, turns = 0, words = 0; const cost = [];
  const run = async (s) => { for (let t = 0; t < s; t += 1 / 30) { const a = performance.now(); NT.run(1 / 61); NT.run(1 / 61); cost.push((performance.now() - a) / 2); if (W.fading) fades++; await wait(0); } };
  await wait(300); await run(1); fades = 0;
  for (let n = 0; n < 150; n++) {
    const line = lines[n % 4] + ' ' + n; words += line.split(' ').length;
    for (let i = 6; i < line.length + 6; i += 6) { NT.type(line.slice(0, i)); await run(.1); }
    NT.turns().push({ who: n % 2 ? 1 : 0, text: ' ' }); NT.turns().at(-2).text = ' ' + line; turns++;      // both sides typed by the test
    NT.turns().at(-1).who = 0; box.value = ''; NT.type(''); await run(.15);
  }
  await run(8); cost.sort((a, b) => a - b);
  const text = NT.turns().map(t => t.text).join('');
  Object.assign(out, { turns, words, characters: text.length, pictureRestarts: fades, modelForgot: W.skip, stillAlive: W.map.size, laidDown: W.trail.length, inLine: W.chain.length,
    chunks: [R.past.chunks.length, R.still.chunks.length], sealed: R.still.chunks.filter(c => c.sealed).length, frameMs: +cost[cost.length >> 1].toFixed(2), p99: +cost[Math.floor(cost.length * .99)].toFixed(1), worst: +cost.at(-1).toFixed(0) });
  return JSON.stringify(out);
})()
