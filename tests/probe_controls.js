(async () => {
  const W = NT.W, box = document.getElementById('in'), demo = document.getElementById('demo'), out = [], wait = (t) => new Promise(r => setTimeout(r, t));
  const run = async (s) => { for (let t = 0; t < s; t += .05) { NT.run(.05); await wait(6); } };
  const ok = (name, good, info = '') => out.push((good ? 'ok    ' : 'FAIL  ') + name + (good && !info ? '' : '  ' + JSON.stringify(info)));
  const key = (k, o = {}) => box.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...o }));
  const type = async (t) => { for (const ch of t) { box.value += ch; box.dispatchEvent(new Event('input')); await run(.1); } };
  const said = () => NT.turns().map(t => (t.who ? 'Q:' : 'Y:') + t.text.trim());
  const setTalk = async (on) => { NT.partner(on ? 'qwen' : 'none'); key('Escape'); await run(1); };

  // --- Stop and restore, solo
  await setTalk(false); await type('My own words');
  demo.click(); await run(3); const mid = box.value; ok('demo replaces the text while it plays', mid && mid !== 'My own words' && 'One theory'.startsWith(mid.slice(0, 5)), mid);
  await wait(750); demo.click(); await run(1.2); ok('Stop brings the text back', box.value === 'My own words' && demo.textContent === 'Type by itself', box.value);
  await run(3); ok('and it stays stopped', box.value === 'My own words');
  await wait(750); demo.click(); await run(2.5); await wait(750); demo.click(); demo.click(); await run(3); ok('double click on Stop only stops', box.value === 'My own words', box.value);
  await wait(750); demo.click(); await run(2.5); box.value += '!'; box.dispatchEvent(new Event('input')); await run(.5); ok('typing during the demo returns to your text', box.value === 'My own words!', box.value);
  await wait(750); demo.click(); await run(2); key('Escape'); await run(.5); ok('Esc stops the demo without losing your text', box.value === 'My own words!', box.value);

  // --- clicking a branch
  const pick = async () => {
    await run(2.2); const live = [...W.map.values()].filter(k => k.fit && k.level > .2 && k.grow >= 1 && !k.parent.said && k.text.startsWith(' ') && k.text.length > 3); let tried = 0;
    for (const k of live) { const vp = W.vp, j = Math.floor(k.n * .6), p = [k.px[j], k.py[j], k.pz[j]], w = vp[3]*p[0]+vp[7]*p[1]+vp[11]*p[2]+vp[15];
      const x = (.5 + .5 * (vp[0]*p[0]+vp[4]*p[1]+vp[8]*p[2]+vp[12]) / w) * innerWidth, y = (.5 - .5 * (vp[1]*p[0]+vp[5]*p[1]+vp[9]*p[2]+vp[13]) / w) * innerHeight;
      if (x < 5 || y < 5 || x > innerWidth - 5 || y > innerHeight - 5) continue; const hit = NT.wordAt(x, y); tried++;
      if (hit) { const words = []; for (let q = hit; !q.said; q = q.parent) words.unshift(q.text);
        document.getElementById('view').dispatchEvent(new PointerEvent('pointermove', { clientX: x, clientY: y, pointerType: 'mouse' })); const glow = W.hover.length;
        document.getElementById('view').dispatchEvent(new MouseEvent('click', { clientX: x, clientY: y, bubbles: true })); return { words: words.join(''), glow }; } }
    return { none: live.length, tried };
  };
  key('Escape'); await run(1); await type('The old '); let a = await pick(); await run(1.5);
  ok('clicking a branch writes its words', a.words && (' ' + box.value).includes(a.words.trimEnd()) && box.value.startsWith('The old'), { clicked: a, text: box.value });
  await type(' and t'); a = await pick(); await run(1.5); ok('clicking halfway through a word completes it', a.words && box.value.endsWith(a.words.trim()) , { clicked: a, text: box.value });
  await run(1); ok('and new branches grow from there', W.root.kids.some(k => k.fit) || W.chain.length > 3);

  // --- conversation
  await setTalk(true); await type('Tell me about the river.'); key('Enter'); await run(.4);
  box.value = 'wait'; box.dispatchEvent(new Event('input')); await run(.3); ok('typing before Qwen starts carries on your own turn', said().length === 1 && said()[0] === 'Y:Tell me about the river. wait', said());
  key('Enter'); await run(3.5); const q = said(); ok('Enter hands over and Qwen speaks', q.length === 2 && q[1].length > 4, q);
  box.value = 'N'; box.dispatchEvent(new Event('input')); await run(.3); const r = said();
  ok('typing cuts Qwen off at a whole word', r.length === 3 && /[.!?—]$/.test(r[1]) && r[2] === 'Y:N' && r[1].replace('—', '').startsWith(q[1].slice(0, -8)), r);
  await type('ever mind.'); key('Enter'); for (let t = 0; t < 70 && NT.turns().at(-1).who; t++) await run(1); ok('Qwen finishes and hands back', said().length === 5 && said()[4] === 'Y:', said().slice(2));
  const text = NT.turns().map(t => t.text).join(''); await run(.5); ok('the line spells the conversation', text.startsWith(W.msgText.slice(0, W.committed)) && W.committed > 20);
  const who = W.chain.map(c => c.who).join(''); ok('two colours, in turns', who.replace(/(.)\1+/g, '$1').length >= 2 && who.replace(/(.)\1+/g, '$1').length <= 4, who);
  key('Enter'); await run(1.8); ok('Enter on an empty turn lets Qwen go on', NT.turns().at(-1).who === 1 && said().length === 5, said().slice(3)); key('Enter'); await run(.5); ok('Enter while it speaks stops it', NT.turns().at(-1).who === 0);
  await type('Line one'); key('Enter', { shiftKey: true }); ok('Shift+Enter does not hand over', NT.turns().at(-1).who === 0);
  const keep = said().join('|'); await wait(750); demo.click(); await run(9); const during = said(); await wait(750); demo.click(); await run(1); ok('the demo gives a whole conversation back', said().join('|') === keep && during.join('|') !== keep, during);
  key('Escape'); await run(1.5); ok('Esc clears', said().join('') === 'Y:' && W.chain.length === 0);
  box.value = ''; key('Enter'); await run(3); ok('Qwen can open the conversation', said().length === 1 && said()[0].startsWith('Q:') && said()[0].length > 3, said());
  return '\n' + out.join('\n');
})()
