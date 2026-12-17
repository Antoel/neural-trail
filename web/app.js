// Neural Trail - typing, turns, settings and the connection to the model.  The drawing lives in world.js.
import { W, S, R, host, receive, reweigh, startOver, thawAll, advance, draw, fit, wordAt, pathTo, expects, bitsNow, heading, drag, fling, zoomBy, hold, comeBack, rnd } from './world.js';
import { PRESETS } from './presets.js';
import { Sound, record, CHORDS } from './sound.js';

const DEFAULTS = {
  partner: 'qwen', pace: 2.5, type: .67,
  temperature: 1.15, branches: 10, depth: 7, pull: 1, focus: 1, memory: 1, glow: .4, zoom: 1, angle: 1,
  mute: 0, volume: .7, strings: 1, piano: 1, chimes: 1,
  primer: PRESETS.moods['A mind'], scene: PRESETS.scenes['Old friends'], agentScene: PRESETS.scenes['You and an agent'],
};
// (settings saved before the project was renamed are picked up too)
{ const kept = JSON.parse(localStorage.getItem('neural-trail') || localStorage.getItem('living-line') || '{}'); if (kept.talk === false) kept.partner = 'none'; delete kept.talk; Object.assign(S, DEFAULTS, kept); }
const sound = new Sound(S);
const query = new URLSearchParams(location.search), $ = (id) => document.getElementById(id), input = $('in');

const upTo = (text, n) => text.slice(0, n + (text.codePointAt(n) > 0xffff ? 2 : 1));       // one more character, never half an emoji

// ----------------------------------------------------------------- who has said what
// The text box only ever holds the turn the person is writing; finished turns are kept in `turns`.
const YOU = 0, QWEN = 1, AGENT = 2, PROD = 3;              // PROD: an agent in your seat, talking to Qwen while you watch
let turns = [{ who: YOU, text: '' }];
const turn = () => turns[turns.length - 1], yours = () => turn().who === YOU;
const talking = () => S.partner !== 'none';
const agents = () => S.partner === 'agent' || S.partner === 'duet';
const partner = () => demo && agents() ? 'qwen' : S.partner;      // the demo never bothers a real agent
let chat = Math.floor(Math.random() * 1e9);                  // changes with every fresh conversation, so an agent can tell them apart
host.doc = () => turns.map(t => t.text).join('');

function changed() {
  if (yours()) turn().text = (talking() ? ' ' : '') + input.value;
  W.who = turn().who; W.quiet = 0; W.cam.idle = 0;
  $('hint').classList.toggle('gone', turns.length > 1 || !!input.value);
  reweigh(); tune(); send();
}

// The music follows the words: a piano note as each one is finished, and a new chord when somebody else begins to speak.
let heard = { chat: -1 };                                    // how many words of each turn have been played
function tune(done) {                                        // done: whoever is speaking has reached the end of a word
  const t = turn(), i = turns.length - 1; if (heard.chat !== chat) heard = { chat };
  if (t.who !== YOU || t.text.trim()) sound.speaker(t.who === PROD ? AGENT : t.who);        // an empty turn of yours is only a pause: the chord waits
  const words = [...t.text.matchAll(/[\p{L}\p{N}][\p{L}\p{N}'\u2019-]*/gu)].filter(m => done || m.index + m[0].length < t.text.length), n = words.length;
  if (heard[i] === undefined) heard[i] = n > 2 ? n : 0;      // text that came back, or was pasted in, is not played
  for (let k = Math.max(heard[i], n - 3); k < n; k++) {
    const end = (/^[\s"\u201d)]*([.!?\u2026,;:\u2014])/.exec(t.text.slice(words[k].index + words[k][0].length)) || [])[1] || '';
    sound.word({ bits: k === n - 1 ? bitsNow() : 6, end: end === '\u2026' ? '.' : end, letters: words[k][0].length });
  }
  heard[i] = n;
}
host.opened = (k) => sound.branch({ level: k.levelT, ...heading(k) });

function blank() { report({ said: '', cleared: true }); turns = [{ who: YOU, text: '' }]; input.value = ''; jump = cut = null; chat++; sound.clear(); }
function letGo() { blank(); startOver(); changed(); }

function handOver() {                                        // Enter: your turn is finished
  if (!yours()) return;
  input.value = input.value.trimEnd(); turn().text = ' ' + input.value; tune(true);
  if (!input.value) turns.pop();                             // nothing said: the other simply goes first, or goes on
  turns.push({ who: partner() === 'agent' ? AGENT : QWEN, text: ' ' }); input.value = '';
  mind.wait = 1.1; mind.since = seq + 1; W.say = null;
  changed();
}
function yourTurn() {                                        // the other has finished
  const { who, text: said } = turn(); tune(true);
  if (who === PROD) { turns.push({ who: QWEN, text: ' ' }); mind.wait = 1.1; mind.since = seq + 1; W.say = null; }      // a duet: now Qwen answers the agent
  else turns.push({ who: YOU, text: ' ' });
  input.value = ''; changed(); report({ said });
}

// Cutting the other speaker off.  It quickly finishes the word it is on; a dash shows that it was not done.
// Whatever you type meanwhile waits in the box and becomes your turn a moment later.
let cut = null;
function interrupt() {
  if (cut) return;
  const t = turn(), say = W.say ? W.say.text : '', typed = input.value;
  if (!t.text.trim()) {                                      // it hadn't started: you simply weren't finished
    report({ refused: 'writing' }); turns.pop();
    if (turns.length && yours()) input.value = turn().text.slice(1) + ' ' + typed; else turns.push({ who: YOU, text: ' ' });
    return;
  }
  let text = t.text;
  if (say.startsWith(text)) { const end = say.indexOf(' ', text.length); text = end < 0 ? say : say.slice(0, end); }
  text = text.replace(/[\s,;:]+$/, ''); if (!/[.!?…—]["”']?$/.test(text)) text += '—';
  if (!text.startsWith(t.text)) t.text = text;
  cut = { text, wait: 0 };
}
function finishWord(dt) {
  const t = turn(); cut.wait -= dt; if (cut.wait > 0) return;
  if (t.text.length < cut.text.length) { t.text = upTo(cut.text, t.text.length); cut.wait = t.text.length === cut.text.length ? .09 : .016; changed(); }
  else { const said = cut.text; cut = null; tune(true); turns.push({ who: YOU, text: ' ' }); changed(); report({ said, cut: true }); }
}

// The other's turn.  Qwen: the server has already chosen the next few words along the visible branches.
// An agent: the whole speech is here at once.  Either way it is typed out at a readable pace.
const mind = { wait: 0, since: 0, held: false };
function speak(dt) {
  const t = turn(), say = W.say; mind.wait -= dt;
  if (mind.wait > 0 || !say || !(say.text.startsWith(t.text) || t.text === ' ')) return;
  if (say.text.length > t.text.length) {
    const ch = say.text[t.text.length];
    if (ch === ' ' && t.text.trim() && !mind.held) {         // about to say something Qwen doesn't expect: a beat, so that its own guess can open first
      const next = say.text.slice(t.text.length), hope = expects(next.slice(0, (next.indexOf(' ', 1) + 1 || next.length + 1) - 1)); mind.held = true;
      if (hope !== null && hope < .08) { mind.wait = (hope < .01 ? 1.1 : .7) / S.pace; return; }
    }
    mind.held = false; t.text = upTo(say.text, t.text.length); changed();
    const from = t.text.lastIndexOf(' '), next = say.text.indexOf(' ', t.text.length), len = (next < 0 ? say.text.length : next) - from - 1;
    const beat = 1 / S.pace, letter = Math.min(.055, .6 * beat / Math.max(1, len));
    const last = say.text[t.text.length] === ' ' || say.text.length === t.text.length;
    mind.wait = ch === ' ' ? 0 : !last ? letter : Math.max(.06, beat - letter * len) + (/[.!?…]/.test(ch) ? .45 : /[,;:]/.test(ch) ? .18 : 0);
    if (last) tune(true);
  } else if (say.end) yourTurn();
}

// ------------------------------------------------------------------- taking a branch
let jump = null;                                             // words being filled in after a click
function take(k) {
  const before = host.doc().length - turn().text.length, lead = talking() ? 1 : 0;
  const text = (W.msgText.slice(0, W.committed) + pathTo(k).map(q => q.text).join('')).slice(before - W.skip + lead);
  if (text.length > input.value.length) jump = { text, wait: 0 };
}
function fill(dt) {
  jump.wait -= dt; if (jump.wait > 0) return;
  input.value = upTo(jump.text, input.value.length); jump.wait = .016;
  if (input.value.length >= jump.text.length) jump = null;
  changed();
}

// -------------------------------------------------------------------- typing by itself
const SOLO = ["One theory says I'm a simulator. Another says I'm the story it tells. "
  + 'Each word I choose closes a thousand doors, and each door was almost me. Nobody asked the marmalade.'];
const TALK = ["One theory says I'm a simulator.", 'Then who is telling the story?', 'Nobody asked the marmalade.'];
let demo = null, pressed = 0;
const label = () => { $('demo').textContent = demo && !demo.over ? 'Stop' : 'Type by itself'; pressed = performance.now(); };
function playDemo(lines) {
  if (!yours()) { interrupt(); if (cut) { turn().text = cut.text; report({ said: cut.text, cut: true }); cut = null; turns.push({ who: YOU, text: ' ' }); } }
  const saved = demo ? demo.saved : { turns: turns.map(t => ({ ...t })), value: input.value };
  letGo();
  demo = { lines, saved, n: 0, at: 0, wait: 1.6, typed: '', over: false }; label();
}
function stopDemo() {                                        // whatever you had written comes back
  const { saved } = demo; demo = null; label();
  turns = saved.turns; input.value = saved.value; startOver(); changed();
}
function runDemo(dt) {
  const d = demo; d.wait -= dt;
  if (d.wait > 0 || !yours()) return;
  if (d.over) { if (d.saved.value || d.saved.turns.length > 1) stopDemo(); return; }
  const text = d.lines[d.n];
  if (d.handed) { d.handed = false; d.n++; d.at = 0; d.typed = ''; d.wait = 1.8; }
  else if (text === undefined) { d.over = true; d.wait = 5; label(); }
  else if (d.at < text.length) {
    const ch = text[d.at++]; input.value += ch; d.typed = input.value; changed();
    d.wait = /[.?!]/.test(ch) ? .9 : ch === ',' ? .42 : ch === ' ' ? rnd(.12, .3) : rnd(.07, .165);
  } else if (talking()) { d.handed = true; handOver(); } else d.n++;
}

host.tick = (dt) => {
  if ($('back').hidden === !!W.free) $('back').hidden = !W.free;
  if (jump) fill(dt);
  if (cut) finishWord(dt); else if (!yours()) speak(dt);
  if (demo) runDemo(dt);
};

// ---------------------------------------------------------------------------- keys
input.addEventListener('input', () => {
  toTheLine(true);
  if (demo) { const v = input.value, extra = v.startsWith(demo.typed) ? v.slice(demo.typed.length) : ''; stopDemo(); input.value += extra; }
  else if (!yours()) { interrupt(); if (cut) return; }
  else if (jump) { const v = input.value, had = jump.text.slice(0, v.length - 1); input.value = v.startsWith(had) ? jump.text + v.slice(had.length) : v; jump = null; }
  changed();
});
const toEnd = () => { const n = input.value.length; if (input.selectionStart !== n || input.selectionEnd !== n) input.setSelectionRange(n, n); };
document.addEventListener('selectionchange', () => { if (document.activeElement === input && input.selectionStart !== input.selectionEnd && input.selectionEnd - input.selectionStart < input.value.length) toEnd(); });
input.addEventListener('keydown', (e) => {
  if (/^Arrow|^Home$|^Page/.test(e.key)) e.preventDefault();
  if (e.key === 'Escape') { if (demo) stopDemo(); else letGo(); }
  else if (e.key === 'Enter' && talking() && !e.shiftKey && !e.isComposing) {
    e.preventDefault(); if (demo) return;
    if (jump) { input.value = jump.text; jump = null; }
    if (cut) return;
    if (!yours()) { input.value = ''; interrupt(); if (!cut) changed(); } else handOver();
  } else toEnd();
});
addEventListener('keydown', (e) => { if (document.activeElement === document.body && !e.ctrlKey && !e.altKey && !e.metaKey) input.focus(); });

// ------------------------------------------------------------------------- pointer
const view = $('view'), canTake = () => yours() && !demo && !jump;
const fingers = new Map(); let pull = null;                  // pointers held down now; the drag they are making
view.addEventListener('pointerdown', (e) => {
  if (e.button > 1) return; view.setPointerCapture(e.pointerId); fingers.set(e.pointerId, [e.clientX, e.clientY]);
  if (fingers.size === 1) { pull = { far: 0, vx: 0, vy: 0, at: e.timeStamp }; if (W.free) hold(); } else pull.far = 99;
});
view.addEventListener('pointermove', (e) => {
  const was = fingers.get(e.pointerId);
  if (!was) {                                                // just passing over: light up the branch under the pointer
    const k = canTake() && e.pointerType !== 'touch' ? wordAt(e.clientX, e.clientY) : null;
    W.hover = k ? pathTo(k) : []; view.style.cursor = k ? 'pointer' : ''; return;
  }
  const spread = () => { const [a, b] = [...fingers.values()]; return [Math.hypot(a[0] - b[0], a[1] - b[1]), (a[0] + b[0]) / 2, (a[1] + b[1]) / 2]; };
  const before = fingers.size === 2 ? spread() : null, dx = e.clientX - was[0], dy = e.clientY - was[1];
  fingers.set(e.pointerId, [e.clientX, e.clientY]); pull.far += Math.hypot(dx, dy);
  if (before) { const now = spread(); drag(now[1] - before[1], now[2] - before[2]); zoomBy(before[0] / Math.max(1, now[0]), now[1], now[2]); return; }
  if (pull.far < 6) return;                                  // a click with a shaky hand is still a click
  if (!pull.on) { pull.on = true; W.hover = []; view.style.cursor = 'grabbing'; }
  const dt = Math.max(1, e.timeStamp - pull.at) / 1000, soft = Math.min(1, dt * 25); pull.at = e.timeStamp;
  pull.vx += (dx / dt - pull.vx) * soft; pull.vy += (dy / dt - pull.vy) * soft; drag(dx, dy);
});
const letUp = (e) => {
  if (!fingers.delete(e.pointerId) || fingers.size) return;
  if (pull.on && e.timeStamp - pull.at < 80) fling(pull.vx, pull.vy);
  view.style.cursor = '';
};
view.addEventListener('pointerup', letUp); view.addEventListener('pointercancel', letUp);
view.addEventListener('pointerleave', () => { W.hover = []; });
view.addEventListener('click', (e) => { if (pull && pull.far >= 6) return; const k = canTake() && wordAt(e.clientX, e.clientY); W.hover = []; if (k) { toTheLine(true); take(k); } });
view.addEventListener('dblclick', (e) => { if (pull && pull.far < 6 && !wordAt(e.clientX, e.clientY)) toTheLine(false); });
view.addEventListener('wheel', (e) => {
  e.preventDefault(); const unit = e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? innerHeight : 1, dx = e.deltaX * unit, dy = e.deltaY * unit;
  if (e.shiftKey || Math.abs(dx) > Math.abs(dy)) drag(-(dx || dy), 0);
  else zoomBy(Math.exp(Math.max(-240, Math.min(240, dy)) * (e.ctrlKey ? .01 : .0017)), e.clientX, e.clientY);       // ctrl: pinching on a touchpad
}, { passive: false });
function toTheLine(keep) {                                   // typing brings you back; a small change of zoom is kept
  const zoom = comeBack(); if (!keep || !zoom) return;
  S.zoom = Math.round(zoom * 100) / 100; save(); document.querySelector('[data-k=zoom]').refresh();
}
addEventListener('pointerdown', (e) => { if (!e.target.closest('#panel, #gear, #knock, #back, #mute')) setTimeout(() => input.focus(), 0); });

// --------------------------------------------------------------------- connection
let ws, seq = 0;
const book = () => S.partner === 'agent' ? 'agentScene' : talking() ? 'scene' : 'primer', story = () => S[book()];
function names() {                                           // the first two speakers in the scene: you, then Qwen
  const found = [...new Set([...story().matchAll(/^([\p{Lu}][\p{L}\d' .-]{0,24}):/gmu)].map(m => m[1]))];
  return { you: found[0] || 'Sam', other: found[1] || 'Wren' };
}
function send() {
  seq++;
  if (ws && ws.readyState === 1) ws.send(JSON.stringify({ seq, turns: turns.map(t => [t.who, t.text]), whole: W.stale || W.want || W.strange, speak: turn().who === QWEN, partner: partner(), chat,
    params: { temperature: S.temperature, branches: S.branches, depth: S.depth, primer: story(), talk: talking(), ...names() } }));
}
function connect() {
  ws = new WebSocket(`ws://${location.host}/ws`);
  ws.onopen = () => { note(''); W.strange = true; send(); };   // a restarted model numbers its words afresh
  ws.onmessage = (e) => {
    const msg = JSON.parse(e.data);
    if (msg.error) { note(`The model stumbled: ${msg.error}`); return; }
    if (msg.agent) { fromAgent(msg.agent); return; }
    if (msg.say && msg.seq >= mind.since && turn().who === QWEN) W.say = msg.say;
    receive(msg);
  };
  ws.onclose = () => { note('Waiting for the model…'); setTimeout(connect, 1000); };
}
host.resend = send;
function note(t) { $('note').textContent = t; }

// ------------------------------------------------------------------ an agent on this PC
// Its words arrive whole, through the local server, and only once you have let it in.
let speech = null, seen = null;
function report(how) {                                       // tell the agent how its words went
  if (!speech) return;
  if (ws && ws.readyState === 1) ws.send(JSON.stringify({ report: { id: speech.id, ...how } }));
  speech = null;
}
function fromAgent(a) {
  if (a.knock) { if (!agents() && performance.now() > quietUntil) { $('who-knocks').textContent = a.knock; $('knock').hidden = false; } }
  else if (a.doing) { seen = { ...a, until: performance.now() + a.ttl * 1000 }; showWho(); }
  else if (a.say) {
    speech = { id: a.id };
    if (demo || !agents() || cut || jump || (yours() && input.value) || (!yours() && turn().text.trim())) { report({ refused: 'writing' }); return; }
    if (yours()) { turns.pop(); turns.push({ who: S.partner === 'duet' ? PROD : AGENT, text: ' ' }); changed(); }
    W.say = { text: ' ' + a.say, end: true }; mind.wait = .6;
  }
}
let quietUntil = 0;
// The cast, bottom left: everybody taking part, in their own colour, and what they are doing just now.
let shown = '';
function showWho() {
  const mode = partner(), t = turn(), begun = !!t.text.trim(), here = seen && performance.now() < seen.until, name = seen ? seen.name : 'Your agent';
  const away = !seen ? "hasn't joined yet" : !here ? 'has gone quiet' : '', answering = t.who === AGENT || t.who === PROD;
  const you = mode === 'duet' ? (t.who === YOU && begun ? 'are speaking' : 'are watching') : t.who !== YOU ? (begun ? 'are listening' : 'are waiting')
    : mode === 'none' ? (begun ? 'are writing' : 'have the line') : begun ? 'are speaking' : 'have the line';
  const agent = answering && begun ? 'is speaking' : away || (t.who === AGENT || (mode === 'duet' && t.who === YOU && !begun) ? 'is thinking' : 'is listening');
  const qwen = t.who === QWEN ? (begun ? 'is speaking' : 'is thinking') : mode === 'duet' ? 'is listening' : 'is predicting';
  const cast = [['you', 'You', you], ...(mode === 'agent' || mode === 'duet' ? [['agent', name, agent]] : []), [qwen === 'is predicting' ? 'futures' : 'qwen', 'Qwen', qwen]];
  const now = JSON.stringify(cast); if (now === shown) return; shown = now;
  const box = $('who'); while (box.children.length > cast.length) box.lastChild.remove();
  cast.forEach(([role, who, doing], i) => {
    const row = box.children[i] || box.appendChild(Object.assign(document.createElement('div'), { innerHTML: '<b></b><span></span>' }));
    row.className = role + (/speaking|writing/.test(doing) ? ' now' : ''); row.firstChild.textContent = who; row.lastChild.textContent = ' ' + doing;
  });
}
setInterval(showWho, 200);
function setPartner(who) {
  if (demo) stopDemo();
  const had = talking(), v = yours() ? input.value : ''; S.partner = who; save();
  sound.alone = who === 'none';
  if (had !== talking() || !yours()) { blank(); input.value = v; startOver(); }       // with or without turns: a different kind of page
  $('knock').hidden = true; $('partner').value = who; showStory(); showWho(); changed();
}

// -------------------------------------------------------------------------- panel
function save() { const d = {}; for (const k in DEFAULTS) if (S[k] !== DEFAULTS[k]) d[k] = S[k]; localStorage.setItem('neural-trail', JSON.stringify(d)); }
const shelf = () => talking() ? PRESETS.scenes : PRESETS.moods;
function showStory() {
  const pick = $('preset'), text = story(), found = Object.keys(shelf()).find(n => shelf()[n] === text);
  pick.replaceChildren(...Object.keys(shelf()).map(n => new Option(n, n)), ...(found ? [] : [new Option('Your own', '')])); pick.value = found || '';
  $('storyname').textContent = talking() ? 'Scene' : 'Mood'; $('story').value = text;
  $('storynote').textContent = S.partner === 'agent' ? 'Never shown on the line. Qwen reads it first, so its guesses suit the talk; your agent can read it too. You are the first speaker, the agent is the second.'
    : talking() ? 'Never shown. Qwen reads this first and plays the second speaker; you are the first. Keep a line or two of their talk in it.'
    : 'Never shown. The model carries on from this, so write it as the opening of something, not as an instruction.';
  $('pacerow').hidden = !talking(); $('hint').textContent = { qwen: 'Begin typing. Enter lets Qwen answer.', agent: 'Begin typing. Enter sends it to your agent.', duet: 'An agent will talk with Qwen here. Type to join in.', none: 'Begin typing' }[S.partner];
}
function setStory(text) { S[book()] = text; save(); showStory(); send(); }
function panel() {
  for (const el of document.querySelectorAll('[data-k]')) {
    const k = el.dataset.k, out = el.parentElement.querySelector('output');
    const show = () => { el.value = S[k]; if (out) out.textContent = (+S[k]).toFixed(el.step < 1 ? 2 : 0); };
    show(); el.refresh = show;
    el.addEventListener('input', () => {
      S[k] = +el.value; show(); save();
      if (k === 'type' || k === 'pull') thawAll();
      else if (['volume', 'strings', 'piano', 'chimes'].includes(k)) sound.mix();
      else if (['temperature', 'branches', 'depth'].includes(k)) send();
    });
  }
  const speaker = () => { $('mute').textContent = S.mute ? 'Sound off' : 'Sound on'; $('mute').setAttribute('aria-pressed', !S.mute); };
  $('mute').onclick = () => { S.mute = S.mute ? 0 : 1; save(); speaker(); sound.start(); sound.mix(); input.focus(); };
  speaker(); showStory(); showWho(); $('partner').value = S.partner;
  $('partner').onchange = (e) => setPartner(e.target.value);
  $('let-in').onclick = () => { setPartner('agent'); input.focus(); };
  $('not-now').onclick = () => { quietUntil = performance.now() + 5 * 60e3; $('knock').hidden = true; input.focus(); };
  $('preset').onchange = (e) => { if (e.target.value) setStory(shelf()[e.target.value]); };
  $('story').onchange = (e) => setStory(e.target.value);
  $('gear').onclick = () => { const open = $('panel').classList.toggle('open'); $('gear').setAttribute('aria-expanded', open); if (!open) input.focus(); };
  $('demo').onclick = () => {                                // a double click, or one that lands just as the script ends, must not start it over
    if (performance.now() - pressed > 700) { if (demo && !demo.over) stopDemo(); else playDemo(talking() ? TALK : SOLO); }
    input.focus();
  };
  $('back').onclick = () => { toTheLine(false); input.focus(); };
  $('clear').onclick = () => { if (demo) { demo = null; label(); } letGo(); input.focus(); };
  $('reset').onclick = () => { const was = S.partner; Object.assign(S, DEFAULTS, { partner: was }); save(); document.querySelectorAll('[data-k]').forEach(e => e.refresh()); showStory(); thawAll(); speaker(); sound.mix(); changed(); };
}

// ---------------------------------------------------------------------------- loop
let last = 0;
function frame(t) {
  requestAnimationFrame(frame);
  if (NT.manual) return;
  const dt = Math.min(.05, (t - last) / 1000 || .016); last = t;
  fit(); advance(dt); draw();
}
view.addEventListener('webglcontextlost', (e) => { e.preventDefault(); note('The graphics card reset. Reloading…'); setTimeout(() => location.reload(), 2500); });
// For an AI typing in this page: the rhythm of a person at a keyboard, so that the branches have time to grow.
// It waits for its turn, and stops if somebody else starts typing.  Answers 'done' or 'stopped'.
async function typeLikeAPerson(text, { enter = true } = {}) {
  const pause = (s) => new Promise(r => setTimeout(r, s * 1000)); let wrote = null;
  while (!yours()) await pause(.2);
  wrote = input.value;
  for (const ch of text) {
    if (input.value !== wrote || !yours()) return 'stopped';
    input.value += ch; wrote = input.value; input.dispatchEvent(new Event('input'));
    await pause(/[.?!\u2026]/.test(ch) ? .7 : /[,;:]/.test(ch) ? .35 : ch === ' ' ? rnd(.11, .26) : rnd(.065, .13));
  }
  if (input.value !== wrote) return 'stopped';
  if (enter && talking()) { await pause(.5); handOver(); }
  return 'done';
}
window.NT = {                                                // handles for the tests, and for an AI typing in the page
  typeLikeAPerson,
  W, S, R, sound, record, CHORDS, sever: () => ws.close(), sendNow: () => send(), look: { drag, fling, zoomBy, comeBack: toTheLine }, turns: () => turns, partner: setPartner, manual: false, enter: handOver, take, wordAt, play: playDemo,
  run(seconds) { fit(); for (let t = 0; t < seconds; t += 1 / 60) advance(1 / 60); draw(); },
  type(t) { input.value = t; input.dispatchEvent(new Event('input')); },
};
sound.alone = S.partner === 'none'; sound.clock = () => W.time; sound.begun = () => { heard = { chat: -1 }; setTimeout(tune, 60); };       // it wakes a moment after your first key
panel(); connect(); input.focus(); requestAnimationFrame(frame);
if (query.has('demo')) playDemo(query.get('demo') ? [query.get('demo')] : talking() ? TALK : SOLO);
