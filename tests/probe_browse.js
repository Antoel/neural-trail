(async () => {
  // Look around a long talk: drag, zoom, fling, come back; and keep everything through a restart, a new scene and emoji.
  const W = NT.W, R = NT.R, C = W.cam, wait = (t) => new Promise(r => setTimeout(r, t)), box = document.getElementById('in'), view = document.getElementById('view'), out = [];
  const run = async (s) => { for (let t = 0; t < s; t += 1 / 30) { NT.run(1 / 61); NT.run(1 / 61); await wait(2); } };
  const ok = (name, good, info) => out.push((good ? 'ok    ' : 'FAIL  ') + name + (good ? '' : '  ' + JSON.stringify(info)));
  const point = (type, x, y, o = {}) => view.dispatchEvent(new PointerEvent(type, { clientX: x, clientY: y, pointerId: 1, pointerType: 'mouse', button: 0, bubbles: true, ...o }));
  view.setPointerCapture = () => {};
  const say = async (t) => { NT.type(t); await run(.5); NT.turns().push({ who: 0, text: ' ' }); NT.turns().at(-2).text = ' ' + t; box.value = ''; NT.type(''); await run(.1); };
  const lines = ['The old lighthouse keeper never told anyone what he had seen.', 'Why not, do you think?', 'Nobody asked the marmalade \u{1F600} and it is a pity.', 'It was a long winter, and the bell rang twice before anybody woke.'];
  for (let i = 0; i < 24; i++) await say(lines[i % 4]);
  await run(12); const tipX = () => W.tip.x[W.tip.n], said = () => NT.turns().map(t => t.text).join('');
  ok('old words are laid down, recent ones stay alive', W.trail.length > 150 && W.chain.length >= 75 && W.chain.length < 110, [W.trail.length, W.chain.length]);
  ok('emoji do not shift the words', W.msgText.slice(0, W.committed) === W.msgText.slice(0, W.msgText.length - W.msgPending.length) && W.chain.map(c => c.text).join('').endsWith('anybody woke.'), W.chain.slice(-4).map(c => c.text));

  // drag
  const x0 = C.x, per = C.view / innerHeight; point('pointerdown', 600, 400); point('pointermove', 603, 401); ok('a shaky click is not a drag', !W.free);
  point('pointermove', 800, 450); point('pointermove', 900, 500); ok('dragging moves the picture with the hand', Math.abs((x0 - C.x) * Math.cos(W.yaw) - 300 * per) < 16 * per, [(x0 - C.x) * Math.cos(W.yaw), 300 * per]);
  point('pointerup', 900, 500, {}); await run(.4); ok('and offers the way back', !document.getElementById('back').hidden);
  // far back
  NT.look.drag(60000, 0); await run(.6); ok('you can go right back to the first word, and no further', C.x < 10 && C.x > W.trail[0][0] - 60, C.x);
  const drawn = R.past.chunks.filter(c => c.box[0] < C.x + 15 && c.box[1] > C.x - 15).length; ok('where the old words are still drawn', drawn > 0, drawn);
  const alive = W.map.size; await run(1); ok('without bringing them back to life', W.map.size <= alive + 5);
  // zoom about the pointer (well inside, not pinned against an edge)
  NT.look.drag(-400, 0); C.y = W.trail[12][1]; await run(.3);
  const on = (p) => { const m = W.vp, w = m[3] * p[0] + m[7] * p[1] + m[11] * p[2] + m[15]; return [(.5 + .5 * (m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12]) / w) * innerWidth, (.5 - .5 * (m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13]) / w) * innerHeight]; };
  const word = W.trail.filter(p => p[0] > C.x + 2).sort((a, b) => a[0] - b[0])[0], v0 = C.view, a = on(word);
  for (let i = 0; i < 4; i++) view.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, clientX: a[0], clientY: a[1], cancelable: true })); await run(.35); const b = on(word);
  ok('the wheel zooms in on what is under the pointer', C.view < v0 * .6 && Math.hypot(a[0] - b[0], a[1] - b[1]) < 90, [v0, C.view, a, b]);
  for (let i = 0; i < 60; i++) view.dispatchEvent(new WheelEvent('wheel', { deltaY: 100, clientX: 900, clientY: 500, cancelable: true })); await run(1.5);
  ok('zooming out reaches the whole talk', C.view * innerWidth / innerHeight > (tipX() - 0), [C.view, tipX()]); const all = C.view;
  // someone speaks while you are away
  const here = [C.x, C.y]; NT.turns().at(-1).text = ' '; NT.turns().at(-1).who = 1; NT.W.who = 1; NT.sendNow(); await run(5);
  ok('words that arrive do not drag you back', !!W.free && Math.hypot(C.x - here[0], C.y - here[1]) < 1 && NT.turns().filter(t => t.who === 1).some(t => t.text.length > 8), [C.x, here, said().slice(-60)]);
  // typing
  box.value += 'H'; box.dispatchEvent(new Event('input')); await run(3.5);
  ok('typing brings you back to the line', !W.free && Math.abs(C.x - tipX()) < C.view * 1.2 && C.view < 30, [C.x, tipX(), C.view]); ok('at the normal size', Math.abs(NT.S.zoom - 1) < .01, NT.S.zoom);
  view.dispatchEvent(new WheelEvent('wheel', { deltaY: 100, clientX: 1100, clientY: 500, cancelable: true })); await run(.6); box.value += 'i'; box.dispatchEvent(new Event('input')); await run(.5);
  ok('but a small change of zoom by the line is kept', NT.S.zoom < .95 && NT.S.zoom > .6, NT.S.zoom); NT.S.zoom = 1;
  NT.look.drag(3000, 0); await run(.3); document.getElementById('back').click(); await run(3); ok('the button brings you back', !W.free && Math.abs(C.x - tipX()) < 20 && document.getElementById('back').hidden, [C.x, tipX()]);
  // fling
  point('pointerdown', 900, 500); for (let i = 1; i <= 6; i++) { point('pointermove', 900 + i * 25, 500); await wait(8); } const rel = C.x; point('pointerup', 1050, 500); await run(.25); ok('a flick keeps gliding', rel - C.x > .5, rel - C.x); NT.look.comeBack(); await run(3);

  // nothing may be lost
  const before = { trail: W.trail.length, past: R.past.chunks.length, still: R.still.chunks.length, first: W.trail[0] + '' }; let fades = 0; const watch = setInterval(() => { if (W.fading) fades++; }, 5);
  const sel = document.getElementById('preset'); sel.value = 'The ferry'; sel.dispatchEvent(new Event('change')); await run(1.5);
  ok('a new scene keeps the whole talk', !fades && W.trail.length >= before.trail && W.trail[0] + '' === before.first, [fades, W.trail.length, before]);
  ok('and Qwen guesses on in the new one', W.root.kids.some(k => k.fit && k.grow > .5), W.root.kids.length);
  NT.sever(); await wait(1600); await run(1.5); ok('so does losing the model for a moment', !fades && W.trail.length >= before.trail && W.root.kids.some(k => k.fit), [fades, W.trail.length, W.stale, W.strange]);
  for (let i = 0; i < 3; i++) await say(lines[i]); await run(1); ok('and the talk goes on', !fades && W.chain.map(c => c.text).join('').endsWith('it is a pity.'), [fades, W.chain.slice(-3).map(c => c.text)]);
  clearInterval(watch);
  box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await run(2); ok('Esc clears it all', !W.trail.length && !R.past.chunks.length && W.chain.length === 0 && !W.free, [W.trail.length, R.past.chunks.length]);
  return '\n' + out.join('\n');
})()
