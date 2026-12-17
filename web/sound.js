// Neural Trail - the music.
//
// Strings hold a chord underneath.  The chord belongs to whoever is speaking, and moves when the speaker does.
// The piano plays one note for every finished word, choosing from what suits the chord: small steps for words that
// were expected, a leap to a more colourful note for a surprise, and a phrase that settles, lifts or waits as the
// sentence does.  Chimes answer the brightest new branches as they open: high for those that climb, low for those that fall.
//
// `Music` is the player: it only knows notes and time, so it can also play into a file.  `Sound` is the page's side of it.
const clamp = (x, a = 0, b = 1) => x < a ? a : x > b ? b : x;
const pick = (a) => a[Math.floor(Math.random() * a.length)];

// Everything is in D flat major, so nothing can clash.  strings: the voicing.  rest: where a melody can settle.
// colour: notes that shine over this chord.  (MIDI numbers; pitch classes 0-11, where 1 = D flat.)
export const CHORDS = {
  'Db6/9': { strings: [37, 44, 53, 58, 63], rest: [1, 5, 8], colour: [3, 10, 0] },
  'Db/F': { strings: [41, 49, 56, 63], rest: [5, 8, 1], colour: [3, 10] },
  'Gbmaj9': { strings: [42, 49, 58, 65, 68], rest: [10, 1, 5], colour: [8, 3] },
  'Ebm7': { strings: [39, 46, 54, 61, 63], rest: [3, 10, 6], colour: [5, 1, 8] },
  'Bbm9': { strings: [34, 46, 53, 56, 61], rest: [10, 1, 5], colour: [8, 0, 3] },
  'Ab9sus': { strings: [44, 51, 54, 58, 61], rest: [8, 3, 1], colour: [10, 5] },
};
// Each speaker has a place in the key, and goes back and forth between two chords there as the talk moves on.
const VOICES = [
  { chords: ['Db6/9', 'Db/F'], centre: 68 },                // 0 you: home
  { chords: ['Gbmaj9', 'Ebm7'], centre: 73 },                // 1 Qwen: afloat, a little higher
  { chords: ['Bbm9', 'Ab9sus'], centre: 64 },                // 2 an agent: deeper and warmer
];
const ALONE = ['Db6/9', 'Bbm9', 'Gbmaj9', 'Ab9sus', 'Db/F', 'Ebm7'];        // writing by yourself: a new chord for each sentence
const KEY = [0, 1, 3, 5, 6, 8, 10], within = (lo, hi, set) => { const a = []; for (let m = lo; m <= hi; m++) if (set.includes(m % 12)) a.push(m); return a; };
const PIANO = within(53, 87, KEY), CHIMES = within(80, 101, [1, 3, 5, 8, 10]), STRINGS = [...new Set(Object.values(CHORDS).flatMap(c => c.strings))].sort((a, b) => a - b);

// Notes of a chord's own colours, minus any that would rub against a string (a semitone away, or a semitone past the octave).
const clean = (c, notes) => notes.filter(m => (c.rest.includes(m % 12) || c.colour.includes(m % 12)) && !c.strings.some(s => Math.abs(m - s) === 1 || m - s === 13));
export const ORDERS = (rate) => [['room', rate], ...CHORDS['Db6/9'].strings.map(m => ['strings', m]), ...PIANO.map(m => ['piano', m]), ...CHIMES.map(m => ['chime', m]),
  ...STRINGS.filter(m => !CHORDS['Db6/9'].strings.includes(m)).map(m => ['strings', m])];

// ------------------------------------------------------------------------ player
export class Music {
  constructor(ctx, bank) {
    this.ctx = ctx; this.bank = bank; this.at = null;        // `at`: the time to play at; null = now
    const gain = (v, to) => { const g = ctx.createGain(); g.gain.value = v; if (to) g.connect(to); return g; };
    const filter = (type, f, to, q = .5, db = 0) => { const n = ctx.createBiquadFilter(); n.type = type; n.frequency.value = f; n.Q.value = q; n.gain.value = db; n.connect(to); return n; };
    this.out = gain(0, ctx.destination);
    const guard = ctx.createDynamicsCompressor(); guard.threshold.value = -9; guard.ratio.value = 8; guard.knee.value = 8; guard.attack.value = .006; guard.release.value = .25; guard.connect(this.out);
    this.bus = filter('highshelf', 3600, guard, .5, -4);      // mellow: the top is held back
    this.wet = gain(1, this.bus); this.echo = ctx.createConvolver(); this.echo.connect(this.wet);
    this.parts = {};
    for (const [name, dry, wet] of [['strings', .4, .3], ['piano', .95, .42], ['chimes', .5, .75]]) { const g = gain(1); g.connect(gain(dry, this.bus)); g.connect(gain(wet, this.echo)); this.parts[name] = g; }
    this.swell = gain(0, this.parts.strings); this.bow = filter('lowpass', 1000, this.swell, .3);       // the strings breathe in and out
    for (const [f, depth, param] of [[.061, 170, this.bow.frequency], [.087, .07, this.swell.gain]]) { const o = ctx.createOscillator(), g = gain(depth * (param === this.swell.gain ? .3 : 1)); o.frequency.value = f; o.connect(g); g.connect(param); o.start(); }
    this.held = new Map(); this.ringing = []; this.turnsOf = [0, 0, 0]; this.who = -1; this.chord = null; this.lone = 0;
    this.note = 0; this.motif = []; this.phrase = []; this.lately = []; this.free = 0; this.lastChime = 0; this.saved = 4; this.savedAt = 0; this.chimed = 0;
    this.mix = { strings: 1, piano: 1, chimes: 1 };
  }
  now() { return this.at ?? this.ctx.currentTime; }
  go(param, to, tau, t = this.now()) { param.cancelScheduledValues(t); param.setTargetAtTime(to, t, tau); }
  levels(volume, mix = this.mix) {
    this.mix = mix; this.go(this.out.gain, volume * volume * 1.35, .08);
    this.go(this.parts.strings.gain, mix.strings, .1); this.go(this.parts.piano.gain, mix.piano, .1); this.go(this.parts.chimes.gain, mix.chimes, .1);
  }
  play(kind, m, t, to) { const b = this.bank[kind][m]; if (!b) return null; const s = this.ctx.createBufferSource(); s.buffer = b; s.connect(to); s.start(t); return s; }

  // ---- strings
  speaker(who) {                                             // somebody begins to speak: the harmony moves to them
    if (who === this.who) { if (this.awake !== 1) this.wake(); return; }
    this.who = who; this.note = 0;                           // and the melody to where they like to sing
    const v = VOICES[who]; this.change(v.chords[this.turnsOf[who]++ % v.chords.length]);
  }
  sentence() { this.change(ALONE[++this.lone % ALONE.length]); }                // alone: the harmony moves between sentences
  change(name) {
    const t = this.now(), c = CHORDS[name]; this.chord = name; this.motif = this.phrase.length > 2 ? this.phrase : this.motif; this.phrase = [];
    for (const [m, v] of this.held) if (!c.strings.includes(m)) { this.go(v.g.gain, 0, .75, t); v.s.stop(t + 5); this.held.delete(m); }
    this.fill(); this.chimed = 0;
    for (const r of this.ringing) this.go(r.g.gain, 0, t - r.t < .35 ? 1.6 : .7, t);       // the piano's pedal is lifted with the old chord
    this.ringing = this.ringing.filter(r => t - r.t < 6);
    this.wake(1.25);
  }
  fill() {                                                   // start the notes of this chord that aren't sounding yet; those the last one shared are simply held
    const t = this.now(); if (this.chord) CHORDS[this.chord].strings.forEach((m, i) => {
      if (this.held.has(m)) return; const g = this.ctx.createGain(); g.gain.value = 0; g.gain.setValueAtTime(0, t); g.connect(this.bow);
      const s = this.play('strings', m, t, g); if (!s) return; s.loop = true;
      g.gain.setTargetAtTime([1, .8, .62, .5, .42][i] ?? .4, t + i * .05, .7); this.held.set(m, { s, g });
    });
  }
  wake(push = 1) { const t = this.now(); this.go(this.swell.gain, .3 * push, push > 1 ? .9 : 1.4, t); if (push > 1) this.swell.gain.setTargetAtTime(.3, t + 2.6, 2.5); this.awake = 1; }
  rest(to) { if (this.awake === to) return; this.awake = to; this.go(this.swell.gain, .3 * to, to ? 4 : 6); }      // nobody has said anything for a while
  clear() {                                                  // a clean page: let everything die away
    const t = this.now(); this.go(this.swell.gain, 0, 1.1, t); for (const [, v] of this.held) v.s.stop(t + 8); this.held.clear(); this.who = -1; this.chord = null; this.turnsOf = [0, 0, 0]; this.lone = 0; this.phrase = []; this.motif = []; this.lately = []; this.note = 0; this.awake = 0;
  }

  // ---- piano
  // A finished word.  bits: how surprising it was.  end: the mark that follows it.  letters: how long it is.
  word({ bits = 5, end = '', letters = 4 }) {
    if (!this.chord) return null;
    const c = CHORDS[this.chord], mid = VOICES[Math.max(0, this.who)].centre, pool = clean(c, PIANO.filter(m => m >= mid - 11 && m <= mid + 12)), calm = (m) => c.rest.includes(m % 12);
    const n = this.phrase.length, odd = clamp((bits - 5) / 9), here = pool.reduce((k, m, i) => Math.abs(m - (this.note || mid)) < Math.abs(pool[k] - (this.note || mid)) ? i : k, 0);
    const again = this.motif[n] !== undefined && Math.random() < .6;                           // remember how the last phrase went
    const step = !this.note ? 0 : odd > .45 ? (pool[here] > mid + 4 || Math.random() < .25 ? -1 : 1) * (2 + Math.round(odd * 2)) : again ? this.motif[n] : pick([-2, -1, -1, 1, 1, 2]);
    const arch = mid + 4.5 * Math.sin(Math.PI * Math.min(1, n / 9)) - 1.5;                       // a phrase climbs a little and comes down again
    let want = here + step, rest = odd > .45 ? -.9 : letters > 4 || n % 2 === 0 ? .9 : .2, only = () => true;
    if (/[.!]/.test(end)) { only = calm; want = pool.findIndex(m => m >= mid - 4); rest = 0; } else if (end === '?') { only = (m) => !calm(m); want = pool.findIndex(m => m >= mid + 4); } else if (/[,;:]/.test(end)) only = calm;
    let m = 0, best = -1e9; pool.forEach((x, i) => {
      if (!only(x)) return; const ago = this.lately.indexOf(x);
      const score = -Math.abs(i - want) - ((x - arch) / 8) ** 2 * .9 + (calm(x) ? rest : 0) - (ago < 0 ? 0 : [2.6, .9, .5][ago]) + Math.random() * .7; if (score > best) { best = score; m = x; }
    });
    this.phrase.push(clamp(pool.indexOf(m) - here, -4, 4)); this.note = m; this.lately = [m, ...this.lately].slice(0, 3);
    const loud = clamp(.5 + .045 * Math.min(letters, 8) + .2 * odd + (end ? .04 : 0) - (n === 0 ? 0 : .05) + (Math.random() - .5) * .1, .35, 1.05);
    const t = this.free = Math.max(this.now(), Math.min(this.free + .13, this.now() + .5));      // words that land together are spread into a little run
    this.strike(m, loud, t); if (/[.!?]/.test(end)) { this.motif = this.phrase; this.phrase = []; }
    return { m, loud, t, odd };
  }
  strike(m, loud, t) {
    const x = this.ctx, g = x.createGain(), f = x.createBiquadFilter(), p = x.createStereoPanner();
    f.type = 'lowpass'; f.Q.value = .3; f.frequency.value = 500 + 2300 * loud * loud + 440 * 2 ** ((m - 69) / 12); p.pan.value = clamp((m - 69) / 55, -.35, .35); g.gain.value = loud * loud * 1.05;
    f.connect(p).connect(g).connect(this.parts.piano); if (!this.play('piano', m, t, f)) return;
    this.ringing.push({ m, t, g }); while (this.ringing.length > 12) this.go(this.ringing.shift().g.gain, 0, .5, t);
  }

  // ---- chimes
  fresh() { this.chimed = 0; }                               // a word is finished: a new fan of branches is on its way
  // A branch has begun to open.  level: how bright it will be.  angle: which way it bends, up or down.  hop: how far ahead it is.
  branch({ level, angle, hop }) {
    const t = this.now(); if (!this.chord || level < .2) return null;
    this.saved = Math.min(4, this.saved + (t - this.savedAt) * 2); this.savedAt = t;       // never a barrage: about five at once, then two or three a second
    if (this.chimed >= (hop ? 6 : 4) || t - this.lastChime < (hop ? .24 : .15) || this.saved < 1) return null;
    this.chimed++; this.saved--; const c = CHORDS[this.chord], pool = clean(c, CHIMES);
    let i = Math.round(clamp(.5 + angle * .42 + (Math.random() - .5) * .16) * (pool.length - 1)); if (pool[i] === this.rung) i += i ? -1 : 1;
    const m = this.rung = pool[i], soft = (hop ? .5 : 1) * (.35 + .65 * clamp(level)) * .34, x = this.ctx, g = x.createGain(), p = x.createStereoPanner();
    g.gain.value = soft; p.pan.value = clamp(.12 + angle * .3 + (Math.random() - .5) * .5, -.6, .7); p.connect(g).connect(this.parts.chimes);
    this.lastChime = t; return this.play('chime', m, t, p) ? { m, t, soft } : null;
  }
}

// ---------------------------------------------------------------------- the page
const empty = () => ({ piano: {}, strings: {}, chime: {}, room: null });
export const bank = empty();
let ready; export const tuned = new Promise(r => { ready = r; });
function build(rate, got) {                                  // have the instruments made, away from the drawing
  const w = new Worker(new URL('./instruments.js', import.meta.url), { type: 'module' });
  w.onmessage = ({ data: d }) => {
    if (d.done) { w.terminate(); ready(); return; }
    const b = new AudioBuffer({ length: d.L.length, numberOfChannels: 2, sampleRate: d.rate }); b.copyToChannel(d.L, 0); b.copyToChannel(d.R, 1);
    if (d.kind === 'room') bank.room = b; else bank[d.kind][d.m] = b; got(d.kind);
  };
  w.postMessage(ORDERS(rate));
}

export class Sound {
  constructor(settings) {
    this.S = settings; this.ctx = this.music = null; this.still = 0; this.tape = null; this.alone = false; this.rate = 48000; this.turnOver = false; this.warming = false; this.begun = () => {};
    const start = () => this.start(); for (const e of ['pointerdown', 'keydown']) addEventListener(e, start, true);        // browsers allow no sound before this
    document.addEventListener('visibilitychange', () => this.mix());
    setInterval(() => { this.still++; if (this.music && this.music.chord) this.music.rest(this.still > 90 ? 0 : this.still > 25 ? .5 : 1); }, 1000);
    build(this.rate, (kind) => { if (!this.music) return; if (kind === 'room') this.music.echo.buffer = bank.room; else if (kind === 'strings') this.music.fill(); });
  }
  start() {
    if (this.S.mute) return;
    if (this.ctx) { if (this.ctx.state === 'suspended') this.ctx.resume(); return; }
    if (this.warming) return; this.warming = true;
    // A sound device takes a moment to wake, and whatever is sent to it meanwhile queues up and stays late for good: 200 ms
    // here, against 40 for a sound that starts once it is awake.  So wake it with silence, wait until the queue has stopped
    // growing, and play through a second output.
    const opt = { sampleRate: this.rate, latencyHint: 'interactive' }, first = new AudioContext(opt), hush = first.createGain(), hum = first.createOscillator();
    hush.gain.value = 0; hum.connect(hush); hush.connect(first.destination); hum.start(); first.resume().catch(() => {});
    const begin = () => {
      this.ctx = new AudioContext(opt); this.ctx.resume(); this.music = new Music(this.ctx, bank); if (bank.room) this.music.echo.buffer = bank.room; this.mix(); this.begun();
      setTimeout(() => first.close(), 600);
    };
    let was = -1, since = performance.now(); const born = since, look = setInterval(() => {
      const t = performance.now(), late = first.outputLatency || 0; if (late !== was) { was = late; since = t; }
      if ((late && t - since > 110) || t - born > 1500) { clearInterval(look); if (first.state === 'running') begin(); else { this.warming = false; first.close(); } }       // not allowed yet: the next key or click will do
    }, 15);
  }
  mix() {
    if (!this.music) return; const S = this.S;
    this.music.levels(S.mute || document.hidden ? 0 : S.volume, { strings: S.strings, piano: S.piano, chimes: S.chimes });
  }
  tell(what, ...args) {                                      // every musical event passes through here, so that a test can tape it
    this.still = 0; if (this.tape) { this.tape.push([this.clock(), what, ...args]); return null; }
    return this.music && this.ctx.state === 'running' && !this.S.mute ? this.music[what](...args) : null;
  }
  speaker(who) { this.tell('speaker', who); }
  word(w) {
    if (this.turnOver) { this.turnOver = false; if (this.alone) this.tell('sentence'); }
    this.tell('word', w); this.tell('fresh'); if (/[.!?]/.test(w.end)) this.turnOver = true;
  }
  branch(b) { if (this.tape || this.music) { const s = this.still; this.tell('branch', b); this.still = s; } }
  clear() { this.turnOver = false; this.tell('clear'); }
}

// Play a tape into a buffer, as fast as the machine can.  `only` leaves one instrument sounding.
export async function record(tape, seconds, mix = {}, volume = .7) {
  await tuned; const ctx = new OfflineAudioContext(2, Math.ceil(seconds * 48000), 48000), music = new Music(ctx, bank), log = []; music.echo.buffer = bank.room;
  music.out.gain.value = volume * volume * 1.35; for (const k of ['strings', 'piano', 'chimes']) music.parts[k].gain.value = mix[k] ?? 1;
  for (const [t, what, ...args] of tape) { music.at = t; const r = music[what](...args); log.push([+t.toFixed(3), what, what === 'word' || what === 'branch' ? r : args[0], music.chord]); }
  return { audio: await ctx.startRendering(), log };
}
