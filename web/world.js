// Neural Trail - the line itself: motion and drawing.
//
// Every token is a Strand: a curve that starts where its parent ends.  A strand stores a *rest* turn
// (how far off-axis it wants to grow) and sprung values that chase their targets, so every change -
// matching, committing, backspacing - is the same objects moving, never a redraw from scratch.
//
//   level  0..1  likelihood made visible: brightness, sharpness, thickness, legibility
//   match  0..1  how sure we are that this is the word being typed: pulls the strand towards the said line,
//                pulls the said line towards the strand, and scales the label up to full size
//   gold   0..1  it has been said (gold for the person, rose for Qwen, green for an agent)
//   still  0..1  it will never happen: the colour drains out, then the strand freezes into the `still` layer
//
// Words said long ago, with their afterimages, are laid down for good (`layDown`) and stop being strands at all;
// that is what lets a whole conversation stay on the page to wander through.
import { Renderer, viewProjection, project } from './gl.js';

const FONT = '"EB Garamond", "Cormorant Garamond", "Palatino Linotype", Constantia, Georgia, serif';
const LEAD = 46, HOME = .05, FOV = 34 * Math.PI / 180, FOCAL = 1 / Math.tan(FOV / 2), VIEW = 15.5;
const TIP_AT = .13;              // the tip sits this far right of the middle (fraction of the width)
const ANGLE = .62, ABOVE = .15;  // how far round behind the words the camera stands, and how far above them (radians, at S.angle = 1)
const SHARP = 3.2;               // what is this much nearer than the present is still in focus
const OPEN_GAP = .085;           // seconds between one new branch opening and the next
const AFTERIMAGES = 4;           // branches kept per word once the word is settled
const RECENT = 75;               // tokens that stay alive; must be more than the 60 the server lists
export const clamp = (x, a = 0, b = 1) => x < a ? a : x > b ? b : x;
export const lerp = (a, b, t) => a + (b - a) * t;
export const smooth = (x) => { x = clamp(x); return x * x * (3 - 2 * x); };
export const rnd = (a, b) => a + Math.random() * (b - a);
const sign = () => Math.random() < .5 ? -1 : 1;
const mix3 = (a, b, t) => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
const turnLength = () => 1.1 + 2.7 * S.type;                 // how gently the said line bends, in step with its letters

export const S = {};                                         // settings, filled in by app.js
export const host = { doc: () => '', tick() {}, resend() {}, opened() {} };     // what has been typed so far, all turns together; ask for the whole line; a branch begins to grow
export const R = new Renderer(document.getElementById('view'), FONT);

// ---------------------------------------------------------------------- strands
class Strand {
  constructor(id, parent, text, p, opens = 0) {
    this.id = id; this.parent = parent; this.text = text; this.p = Math.max(p, 1e-9);
    this.bits = -Math.log2(this.p); this.kids = []; this.who = 0;
    this.opens = opens; this.pad = opens ? 3 : 0;            // a new speaker starts after a wider gap
    this.m = R.atlas.measure(' '.repeat(this.pad) + text.replace(/\s/g, ' '));
    this.joined = !/^\s/.test(text) && !!parent && !parent.isLead && !/\s$/.test(parent.text);   // finishes a word, or punctuation
    this.seed = rnd(0, 1000); this.index = parent ? parent.index + 1 : 0;
    this.home = HOME + .11 * Math.sin(this.index * .31);
    this.lead = this.joined ? 0 : rnd(1.1, 3.4); this.curl = 0; this.a = this.b = 0;
    this.offA = this.offB = this.velA = this.velB = 0; this.sx = this.sy = this.sz = this.bx = this.by = this.bz = 0;   // leftover displacement of its end (s) and of its branches' start (b)
    this.level = 0; this.levelT = 0; this.match = 0; this.velM = 0; this.matchT = 0; this.gold = 0; this.hom = .12;
    this.grow = 0; this.flash = 0; this.lw = -20; this.w = 0; this.fit = false; this.cov = 0; this.calm = 1;
    this.openAt = -1; this.nextOpen = 0;                     // when this strand starts to grow; when its next branch may
    this.said = false; this.stamp = -1; this.ghost = 0; this.ghostAge = 0; this.peak = 0; this.still = 0;
    this.frozen = this.baked = false;
    this.px = new Float32Array(26); this.py = new Float32Array(26); this.pz = new Float32Array(26);
    this.slack = 1;                                          // 1 = wanders freely, 0 = drawn straight by the words
    this.g0 = !parent || parent.said ? 1.4 : parent.g1; this.g1 = this.g0 * (!parent || parent.said ? .74 : .84);      // thick at the root, finer as it goes; each piece begins as wide as the last one ended
    this.n = 0; this.ds = 0; this.L = 0; this.turn = 1; this.th0 = this.ps0 = this.thT = this.psT = 0;
    if (parent) { this.place(); parent.kids.push(this); W.map.set(id, this); }
  }
  // Choose the rest direction: the less likely, the further off-axis; siblings keep apart.
  place() {
    const all = this.parent.kids.filter(k => !k.said), sib = all.filter(k => !k.ghost && k.opens === this.opens);
    if (this.joined) { this.a = rnd(-.04, .04); this.b = rnd(-.03, .03); return; }
    if (this.parent.said) {
      const top = Math.max(this.p, ...sib.map(k => k.p)), rel = Math.log2(top / this.p);
      const reach = (.24 + 1.12 * (1 - Math.exp(-rel / 2.6))) * rnd(.88, 1.12);
      this.lead = 1.4 + 3.8 * ((sib.length * .618 + .2) % 1);     // stagger the first words so they don't pile up
      let best = -1;
      for (let i = 0; i < 18; i++) {
        const f = rnd(0, 6.2832), a = reach * Math.cos(f), b = reach * 1.1 * Math.sin(f);
        let near = 1.2;
        for (const k of all) near = Math.min(near, Math.hypot(k.a - a, (k.b - b) * .6));
        const score = near * (.55 + .45 * Math.abs(Math.cos(f)));
        if (score > best) { best = score; this.a = a; this.b = b; }
      }
      this.curl = rnd(-.05, .05) + this.a * .035;
    } else {
      const forks = sib.filter(k => !k.joined), prev = forks[forks.length - 1];
      const way = prev ? -Math.sign(prev.a || 1) : (Math.random() < .68 ? Math.sign(this.parent.a || 1) : sign());
      this.a = way * (forks.length ? rnd(.5, .98) : rnd(.08, .4)); this.b = sign() * (forks.length ? rnd(.15, .75) : rnd(0, .45));      // a fork is a decision
      this.curl = way * rnd(0, .11); this.lead += forks.length * 1.5;
    }
  }
  get size() { return lerp(.29 + .17 * this.level, S.type, smooth(this.match)); }
  // Work out the curve for this frame from where the parent ended.
  shape(th0, ps0) {
    const m = this.match;
    this.th0 = th0; this.ps0 = ps0;
    this.thT = th0 + this.hom * (this.home - th0) + this.offA;
    this.psT = ps0 + Math.max(this.hom, m * .7) * (0 - ps0) + this.offB;
    this.L = this.isLead ? LEAD : Math.max(.02, this.m.width * this.size + this.lead * (1 - m));
    this.turn = lerp(Math.min(this.parent && this.parent.said ? 2.4 : 3.4, Math.max(this.L, 1.5)), turnLength(), m);
  }
  theta(s) {
    const loose = 1 - Math.max(this.gold, this.match), sway = (loose * .07 * S.pull + .004 * this.calm) * (1 - this.still);
    return this.th0 + (this.thT - this.th0) * smooth(s / this.turn) + this.curl * s * loose
      + sway * Math.sin(W.time * .42 + this.seed + s * .55) * (s / (1.2 + s)) + this.slack * this.feel(s, this.seed);
  }
  psi(s) { return this.ps0 + (this.psT - this.ps0) * smooth(s / this.turn) + this.slack * this.feel(s, this.seed * 1.7 + 2); }
  feel(s, at) { return .15 * (Math.sin(s * 1.05 + at) + .7 * Math.sin(s * 2.2 + at * 2.3)) * (s / (.8 + s)); }      // it feels its way, as a nerve does
}

// ------------------------------------------------------------------------ world
const line = () => new Float32Array(64);
export const W = {
  map: new Map(), origin: null, start: [-LEAD, 0, 0, HOME, 0], root: null, chain: [],
  time: 0, fade: 1, fading: false, stale: true, strange: false, want: false, held: null, later: null, msgText: '', skip: 0, committed: 0, msgPending: '', stamp: 0,
  who: 0, ink: null, opens: 0, hover: [], loose: [], packed: 0, tick: 0, trail: [], free: null, lit: 0, box: [0, 0, 0, 0],
  tip: { len: 0, n: 0, ds: 0, th: line(), ps: line(), x: line(), y: line(), z: line() },
  cam: { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, view: VIEW, idle: 9 }, yaw: 0, pitch: 0, near: 1, quiet: 0, vp: null,
};

function pending() {                                         // letters typed beyond the committed line
  const t = host.doc().slice(W.skip), c = W.msgText.slice(0, W.committed);
  return t.startsWith(c) ? t.slice(c.length) : '';
}
const tipText = () => (W.opens ? '   ' : '') + pending().replace(/\s/g, ' ');

function rebuild(msg) {                                      // start a fresh world from a server state
  W.map.clear(); W.chain = []; W.tip.len = 0; W.tip.n = 0; W.stale = W.strange = W.want = false; W.hover = []; W.loose = []; W.trail = []; W.free = null;
  R.still.wipe(); R.past.wipe();
  const lead = new Strand(msg.chain.length ? msg.chain[0][1] : msg.root, null, '', 1);
  lead.isLead = true; lead.said = true; lead.gold = lead.match = lead.level = lead.grow = 1; lead.hom = 0; lead.slack = 0;
  lead.who = msg.chain.length ? msg.chain[0][4] : W.who;
  W.map.set(lead.id, lead); W.origin = W.root = lead; W.start = [-LEAD, -1.2, 0, HOME * .3, 0];
  W.fresh = true;
}

export function startOver() { W.stale = true; W.held = W.later = null; if (W.origin) W.fading = true; }

// The model has renumbered its words (it restarted, changed scene, or forgot the start of a long talk), but the
// line still says the same.  Give the strands their new numbers, so that nothing on the page has to change.
let olds = 0;
function adopt(msg) {
  if (!W.origin) return false;
  const line = W.origin.isLead || W.chain[0] === W.origin ? W.chain : [W.origin, ...W.chain], list = msg.chain;
  const mine = W.skip + W.committed; let end = msg.skip + msg.committed, d = 0;       // where in the text each of us has got to
  while (d < list.length && end > mine) end -= list[list.length - ++d][2].length;     // (the model may be some words ahead)
  if (end !== mine) return false;
  const n = Math.min(line.length, list.length - d), from = list.length - d - n;      // the last n words here against list[from...]
  if ((!n && from) || (n < line.length && from === 0 && !msg.skip)) return false;
  if (!line.slice(line.length - n).every((c, i) => c.text === list[from + i][2] && c.who === list[from + i][4])) return false;
  const ids = new Map(); for (let i = 0; i < n; i++) ids.set(line[line.length - n + i], list[from + i][0]);
  const before = n < line.length ? line[line.length - n - 1] : W.origin.isLead ? W.origin : null;
  if (before) ids.set(before, list.length ? list[from][1] : msg.root);
  for (const k of W.root.kids) if (!k.said && !k.ghost) dissolve(k);
  const map = new Map(); for (const k of W.map.values()) { k.id = ids.get(k) ?? `old${olds++}`; k.stamp = -1; map.set(k.id, k); }
  W.map = map; W.strange = false; return true;
}
// The model counts an emoji as one character, the browser as two.
const units = (text, n) => /[\ud800-\udfff]/.test(text) ? [...text].slice(0, n).join('').length : n;

export function receive(msg) {
  if (!msg.counted) { msg.counted = true; msg.committed = units(msg.text, msg.committed); msg.skip = units(host.doc(), msg.skip); }
  if (W.fading) { if (msg.whole) { W.held = msg; W.later = null; } else W.later = msg; return; }
  let known = !W.stale && !W.strange && (msg.chain.length ? msg.chain.some(c => W.map.has(c[0]) || W.map.has(c[1])) : W.map.has(msg.root));
  if (!known && !W.stale) known = adopt(msg);
  if (!known) {
    if (!msg.whole) { if (!W.want && !W.stale) { W.want = true; host.resend(); } return; }       // too much is new: ask for every word
    if (W.origin && W.fade > .02) { W.fading = true; W.held = msg; return; }
    rebuild(msg);
  }
  W.want = false; W.stamp++;
  W.msgText = msg.text; W.committed = msg.committed; W.msgPending = msg.text.slice(msg.committed); W.skip = msg.skip; W.opens = msg.opens;

  // 1. the said line
  const now = new Set(), added = [];
  let before = W.root, back = false;
  for (const [id, par, text, p, who, opens] of msg.chain) {
    let c = W.map.get(id);
    if (!c) { const q = W.map.get(par); if (!q) continue; c = new Strand(id, q, text, p, opens); }
    now.add(c); c.who = who;
    if (!c.said) added.push(c);
    W.root = c;
  }
  if (!msg.chain.length) W.root = W.map.get(msg.root);
  const listed = W.chain.findIndex(c => now.has(c)), older = listed > 0 ? W.chain.slice(0, listed) : [];   // the message only lists recent words
  for (const c of W.chain.slice(older.length)) if (!now.has(c)) { c.said = false; c.calm = 1; dissolve(c); back = true; }   // deleted: it fades, unless it becomes a branch again
  W.chain = [...older, ...now];
  if (added.length > 40) for (const c of added) { c.said = true; c.fit = false; c.cov = 0; c.match = c.gold = c.grow = c.level = 1; c.slack = 0; c.hom = .5; c.ghost = 0; c.offA = c.a * .5; W.tip.len = 0; }      // a big paste is simply there
  else if (added.length) commit(added, before);

  // 2. the futures
  for (const [id, par, text, p, lw, opens] of msg.nodes) {
    let k = W.map.get(id);
    if (!k) { const q = W.map.get(par); if (!q) continue; k = new Strand(id, q, text, p, opens); }
    k.lw = lw; k.stamp = W.stamp;
  }
  if (back) for (const k of W.root.kids) if (!k.said && k.ghost && k.stamp !== W.stamp) dissolve(k);     // that moment is open again
  // 3. roads not taken beside words that arrived all at once (pasted, or typed before the model looked)
  for (const [id, par, text, p] of msg.side) {
    const q = W.map.get(par);
    if (q && added.includes(q) && !W.map.has(id)) { const k = new Strand(id, q, text, p); k.ghost = k.peak = rnd(.16, .36); k.openAt = W.time; }
  }
  reweigh();
  if (W.fresh) { W.fresh = false; settle(); }
}

// A branch becomes part of the line.  It takes over the exact curve the tip had reached.
function commit(nodes, before) {
  const T = W.tip; let s = 0;
  const joined = nodes[0].parent === before && T.len > .05 && T.n > 0, root = nodes[nodes.length - 1], wide = (c) => c.m.width * S.type;
  const was = root.kids.filter(k => k.n && !k.frozen).map(k => [k, k.endX, k.endY, k.endZ, k.thT, k.psT]), at = was.length ? [was[0][0].px[0], was[0][0].py[0], was[0][0].pz[0]] : null;
  const ends = nodes.map(c => (s += wide(c), tipPoint(Math.min(s, T.len))));
  let th = before ? before.endTh ?? HOME : HOME; s = 0;
  for (const c of nodes) {
    const len = wide(c);
    if (c.frozen) thaw(c);
    c.said = true; c.fit = false; c.cov = 0; c.match = 1; c.gold = joined ? 1 : .0; c.hom = .5; c.level = Math.max(c.level, .9); c.ghost = 0; c.still = 0; c.calm = 1;
    c.flash = clamp((c.bits - 3) / 11);
    if (joined) {
      const want = tipAngle(T.th, Math.min(s + len, T.len)), e = Math.max(.3, smooth(len / turnLength()));
      c.offA = clamp((want - th) / e - c.hom * (c.home - th), -1.2, 1.2); c.velA = 0;
      c.offB = 0; c.velB = 0; c.grow = clamp((T.len - s) / Math.max(len, .01)); th = want;
    } else { c.offA = c.a * .5; c.offB = 0; c.grow = Math.max(c.grow, .02); }
    s += len;
  }
  T.len = Math.max(0, T.len - s);
  if (!joined) return;
  nodes.forEach((c, i) => { W.root = root; walk(); c.sx += ends[i][0] - c.endX; c.sy += ends[i][1] - c.endY; c.sz += ends[i][2] - c.endZ; });
  walk();
  if (at) { root.bx = at[0] - root.endX; root.by = at[1] - root.endY; root.bz = at[2] - root.endZ; }
  for (const [k, , , , thT, psT] of was) { k.offA += thT - k.thT; k.offB += psT - k.psT; }
  walk();
  for (const [k, x, y, z] of was) { k.sx += x - k.endX; k.sy += y - k.endY; k.sz += z - k.endZ; }
  walk();
}
function tipPoint(s) {
  const T = W.tip; if (!T.n) return [0, 0, 0];
  const f = clamp(s / Math.max(T.ds, 1e-6), 0, T.n), i = Math.min(T.n - 1, Math.floor(f)), u = f - i;
  return [lerp(T.x[i], T.x[i + 1], u), lerp(T.y[i], T.y[i + 1], u), lerp(T.z[i], T.z[i + 1], u)];
}
function tipAngle(arr, s) {
  const T = W.tip; if (!T.n) return HOME;
  const f = clamp(s / Math.max(T.ds, 1e-6), 0, T.n), i = Math.min(T.n - 1, Math.floor(f));
  return lerp(arr[i], arr[i + 1], f - i);
}

// Likelihood of every branch given the letters so far.  Uses the server's exact numbers when they are
// for this text, and filters them locally the instant a key is pressed.
export function reweigh() {
  if (!W.root) return;
  const rem = pending(), exact = rem === W.msgPending;
  W.root.w = 1; W.root.levelT = 1;
  const visit = (par, rem, hop) => {
    let sum = 0, top = 1e-12;
    for (const k of par.kids) {
      k.fit = k.stamp === W.stamp && !k.said && (rem === '' || k.text.startsWith(rem) || rem.startsWith(k.text));
      if (k.fit) sum += 2 ** k.lw;
    }
    for (const k of par.kids) {
      if (!k.fit) { if (!k.said) release(k); continue; }
      k.w = exact ? 2 ** k.lw : 2 ** k.lw / sum * par.w;
      top = Math.max(top, k.w);
    }
    for (const k of par.kids) {
      if (!k.fit) continue;
      const letters = rem.trim().length;
      if (letters && k.w < top * .004) { release(k); dissolve(k); continue; }       // the same word in odd pieces
      if (k.frozen) thaw(k);
      k.cov = letters ? Math.min(k.text.length, rem.length) : 0;
      k.matchT = letters ? clamp(k.w) : clamp(k.w) * .22 * (hop === 0 ? 1 : 0);
      if (hop && !rem) k.matchT = 0;
      const rel = k.w / top;
      if (hop === 0 || letters) {
        const a = clamp(1 + Math.log10(rel) / 2.5), b = clamp(1 + Math.log10(k.w) / 2.3);
        k.levelT = Math.max(.09, (.55 * a + .45 * b) * (hop ? par.levelT : 1));
      } else k.levelT = par.levelT * .9 * (.58 + .42 * Math.sqrt(rel));
      k.ghost = 0; k.ghostAge = 0;
      visit(k, rem.length > k.text.length ? rem.slice(k.text.length) : '', hop + 1);
    }
  };
  visit(W.root, rem, 0);
  for (const c of [W.origin, ...W.chain]) if (c && c !== W.root && !c.pruned) {
    c.pruned = true;                                         // this word is settled: its best few roads not taken become afterimages
    const rest = c.kids.filter(k => !k.said), worth = (k) => k.peak + (k.grow > .3 ? .15 : 0); rest.forEach(k => release(k));
    rest.filter(k => k.ghost > 0).sort((a, b) => worth(b) - worth(a)).slice(AFTERIMAGES).forEach(dissolve);
  }
  W.root.pruned = false;
}

// It will not happen.  The likeliest of it stays behind as an afterimage, and goes on growing to its full length at
// the same unhurried speed while the colour drains, however quickly the words move on.
function release(k, hop = 0) {
  if (k.ghost) return;
  k.matchT = 0; k.fit = false; k.cov = 0; k.ghostAge = 0;
  k.peak = k.levelT;
  k.ghost = k.peak > .05 ? clamp(.12 + .5 * k.peak, .14, .5) : -1;
  if (k.ghost < 0) { dissolve(k); return; }
  [...k.kids].sort((a, b) => b.levelT - a.levelT).forEach((c, i) => { release(c, hop + 1); if (i > (hop ? 0 : 1)) dissolve(c); });
}
function dissolve(k) {                                       // fade to nothing, branches and all
  if (k.frozen) thaw(k);
  k.ghost = -1; k.fit = false; k.matchT = 0; k.cov = 0;
  for (const c of k.kids) if (!c.said) dissolve(c);
}
function atRest(k) { return k.ghost > 0 && k.still > .985 && k.ghostAge > 2.6 && k.grow >= 1 && k.kids.every(atRest); }
function freeze(k) { k.frozen = true; k.still = 1; W.loose.push(k); k.kids.forEach(freeze); }
function thaw(k) {                                           // a whole branch freezes and thaws together
  while (!k.parent.said && k.parent.frozen) k = k.parent;
  (function go(q) { lift(q); q.kids.forEach(go); })(k);
}
function lift(k) {                                           // out of the still layer, back among the living
  if (k.baked) { k.where.c.lines.erase(k.where.l0, k.where.l1); k.where.c.glyphs.erase(k.where.g0, k.where.g1); k.where.c.dots.erase(k.where.d0, k.where.d1); }
  k.frozen = k.baked = false;
}
export function thawAll() { for (const k of W.map.values()) if (k.frozen) { lift(k); k.ghostAge = 0; } for (const c of W.chain) c.calm = 1; }

function settle() {                                          // jump the camera to a rebuilt line
  for (const c of W.chain) { c.gold = 1; c.grow = 1; c.slack = 0; c.offA = c.a * .5; c.flash = 0; }
  W.ink = null;
  walk(); const T = W.tip, e = T.n; Object.assign(W.cam, { x: T.x[e], y: T.y[e], z: T.z[e], vx: 0, vy: 0, vz: 0 });
}

// Words said long enough ago stop being strands: they are drawn once into the `past` layer and let go.
function layDown() {
  for (let n = W.chain.length > 300 ? 60 : 4; n-- && W.chain.length > RECENT;) {
    const o = W.origin, next = W.chain[0]; if (next.parent !== o) { W.chain.shift(); continue; }
    if ((!o.isLead && o.calm > .02) || o.kids.some(k => k !== next && !k.frozen)) return;       // still settling
    (function keep(k) { if (k.frozen && !k.baked) bake(k, R.still); k.kids.forEach(c => c !== next && keep(c)); })(o);
    bake(o, R.past); W.trail.push([o.endX, o.endY, o.endZ]);
    (function drop(k) { W.map.delete(k.id); k.kids.forEach(c => c !== next && drop(c)); })(o);
    W.start = [next.px[0], next.py[0], next.pz[0], next.th0, next.ps0];
    next.parent = { said: true, grow: 1, index: 0, levelT: 1, level: 1, kids: [], nextOpen: 0, text: o.text }; W.origin = next; W.chain.shift();
  }
}

// --------------------------------------------------------------------- simulation
function step(dt) {
  W.time += dt; W.cam.idle += dt; W.quiet += dt; W.tick++;
  host.tick(dt);
  if (W.fading) {
    W.fade = Math.max(0, W.fade - dt * 2.6);
    if (W.fade === 0) { W.fading = false; const m = W.held, l = W.later; W.held = W.later = null; W.origin = null; R.still.wipe(); R.past.wipe(); if (m) { rebuild(m); receive(m); if (l && l.seq > m.seq) receive(l); } }
  } else W.fade = Math.min(1, W.fade + dt * 1.1);
  if (!W.origin) return;

  const ease = (r) => 1 - Math.exp(-dt * r);
  const want = R.atlas.measure(tipText()).width * S.type, T = W.tip;
  T.len += clamp(want - T.len, -dt * 40, dt * (5 + 9 * Math.max(0, want - T.len)));
  const ink = INK[W.who]; W.ink ??= { line: [...ink.line], text: [...ink.text], glow: [...ink.glow] };      // the tip's colour melts from one speaker to the next
  for (const part in W.ink) for (let i = 0; i < 3; i++) W.ink[part][i] += (ink[part][i] - W.ink[part][i]) * ease(5);

  const slow = ease(3.2), quick = ease(9), dead = [];
  for (const k of W.map.values()) {
    if (k.isLead || k.frozen) continue;
    if (k.said) { k.matchT = 1; k.levelT = 1; k.calm *= Math.exp(-dt * .9); } else if (!k.fit) {
      k.ghostAge += dt;
      k.levelT = k.ghost > 0 ? k.ghost : 0;
    }
    k.still += ((k.ghost > 0 ? 1 : 0) - k.still) * ease(k.ghost > 0 ? 1.2 : 7);
    if (k.said) { k.match = 1; k.velM = 0; } else {            // momentum: the pull swells and eases, never snaps on
      k.velM += ((k.matchT - k.match) * 225 - 30 * k.velM) * dt; k.match = clamp(k.match + k.velM * dt);
    }
    const aim = k.fit && W.hover.includes(k) ? 1 : k.levelT;
    k.level += (aim - k.level) * (aim > k.level ? ease(aim === 1 ? 11 : 5.5) : slow);
    k.gold += ((k.said ? 1 : 0) - k.gold) * ease(k.said ? 12 : 7);
    k.slack += (1 - Math.max(k.gold, k.match) - k.slack) * ease(k.said ? 4 : 6);
    k.hom += ((k.said ? .5 : k.parent.said && k.fit ? .5 : .12) - k.hom) * quick;
    k.flash *= Math.exp(-dt * 2.1);
    if (k.sx || k.sy || k.sz) { const f = Math.exp(-dt * 6); k.sx *= f; k.sy *= f; k.sz *= f; if (Math.abs(k.sx) + Math.abs(k.sy) + Math.abs(k.sz) < 1e-4) k.sx = k.sy = k.sz = 0; }
    if (k.bx || k.by || k.bz) { const f = Math.exp(-dt * 8); k.bx *= f; k.by *= f; k.bz *= f; if (Math.abs(k.bx) + Math.abs(k.by) + Math.abs(k.bz) < 1e-4) k.bx = k.by = k.bz = 0; }
    const half = 1 - .5 * clamp(S.pull, 0, 1.6) * k.match;   // ...and the line does the other half
    const wn = k.said ? 5.5 : 7.5;
    let d = k.a * half - k.offA; k.velA += (d * wn * wn - 2 * .8 * wn * k.velA) * dt; k.offA += k.velA * dt;
    d = k.b * half * (1 - .9 * k.match) - k.offB; k.velB += (d * wn * wn - 2 * .9 * wn * k.velB) * dt; k.offB += k.velB * dt;

    // Branches open one after another, likeliest first; one that fits the letters being typed opens at once.
    const q = k.parent;
    if (k.said || k.cov > 0) k.openAt = Math.min(k.openAt < 0 ? W.time : k.openAt, W.time);
    else if (k.openAt < 0 && (k.fit || k.ghost > 0) && (q.said || q.grow > .8)) {
      k.openAt = Math.max(W.time, q.nextOpen); q.nextOpen = k.openAt + OPEN_GAP * (q.said || q.match > .8 ? 1 : .6);
    }
    if (!k.grow && k.fit && !k.cov && k.openAt >= 0 && W.time >= k.openAt && (q.said || q.grow > .8)) host.opened(k);
    if (k.openAt >= 0 && W.time >= k.openAt && (q.said || q.grow > .8)) k.grow = Math.min(1, k.grow + dt * (k.match > .5 ? 16 : 6.5) / Math.max(k.L, .4));
    if (!k.fit && !k.said && k.level < .012 && k.levelT < .012 && !k.kids.length) dead.push(k);
    else if (k.ghost > 0 && q.said && W.tick % 40 === 0 && atRest(k)) freeze(k);
  }
  for (const k of dead) { W.map.delete(k.id); k.parent.kids.splice(k.parent.kids.indexOf(k), 1); }
  if (W.tick % 12 === 0) layDown();
  W.lit += ((W.free ? 1 : 0) - W.lit) * ease(2.4);           // afterimages brighten a little while you go and look at them
  walk();

  // Camera: follow the tip; when the typing pauses, ease back until the whole sentence is in view.
  const C = W.cam, e = T.n, aspect = R.w / Math.max(1, R.h), near = VIEW / S.zoom;
  let first = W.origin; for (const c of W.chain) if (c.opens || /[.!?…]["”']?$/.test(c.parent.text || '')) first = c;
  const from = first.isLead ? T.x[e] : first.px[0];
  const flat = 1 - smooth((C.view - 22) / 45);               // seen from far away, everything is flat and in focus
  W.near = flat; W.yaw = (-ANGLE * S.angle + .085 * Math.sin(W.time * .071) + .02 * Math.sin(W.time * .19)) * flat; W.pitch = (-ABOVE * S.angle + .05 * Math.sin(W.time * .053 + 1)) * flat;
  const cos = Math.cos(W.yaw), sin = -Math.sin(W.yaw), tan = aspect / FOCAL;      // how much of the line fits to the left of the tip, at this angle
  const whole = clamp((T.x[e] - from + 1.6) / (aspect * (.5 / (cos + tan * sin) + TIP_AT / cos)), near * 1.1, near * 1.75);
  if (!W.free) C.view += (lerp(near, whole, smooth((C.idle - 1.6) / 4.5)) - C.view) * ease(.9);
  const go = (p, v, to, f) => { C[v] += ((to - C[p]) * f * f - 2 * f * C[v]) * dt; C[p] += C[v] * dt; };
  if (!W.free) { go('x', 'vx', T.x[e] - C.view * aspect * TIP_AT / cos, 3.1); go('y', 'vy', T.y[e] - .2 - .05 * C.view * S.angle * flat, 2.2); go('z', 'vz', T.z[e], 2.2); return; }
  wander(dt, ease);
}

// ------------------------------------------------------------------- looking around
// While `free`, the camera is yours: the line goes on without you until you type again or come back.
function survey(f) {                                         // how far the talk reaches, and how near or far the line is here
  const C = W.cam, b = f.box = [1e9, W.tip.x[W.tip.n], 1e9, -1e9]; let best = 1e18;
  const see = (x, y, z) => { if (x < b[0]) b[0] = x; if (x > b[1]) b[1] = x; if (y < b[2]) b[2] = y; if (y > b[3]) b[3] = y; const d = Math.abs(x - C.x); if (d < best) { best = d; f.z = z; f.line = y; } };
  for (const p of W.trail) see(p[0], p[1], p[2]); for (const c of W.chain) see(c.endX, c.endY, c.endZ); see(W.tip.x[W.tip.n], W.tip.y[W.tip.n], W.tip.z[W.tip.n]); b[0] -= 6;
}
function wander(dt, ease) {
  const C = W.cam, f = W.free, was = C.view;
  if (W.tick % 6 === 0) survey(f);
  f.at ??= f.line; { const rise = (f.line - f.at) * ease(4); f.at += rise; C.y += rise * W.near; }       // going along the line means climbing and falling with it
  C.view += (f.view - C.view) * ease(13); C.x += f.ax * (was - C.view); C.y += f.ay * (was - C.view);      // zoom towards the pointer
  const stay = (at, lo, hi, half) => { const in_ = Math.min(half, (hi - lo) / 2); return clamp(at, lo + in_, hi - in_); };      // the further out, the closer to the middle
  C.x = stay(C.x + f.vx * dt, f.box[0] - 6, f.box[1] + 14, C.view * R.w / R.h * .4); C.y = stay(C.y + f.vy * dt, f.box[2] - 18, f.box[3] + 18, C.view * .4);
  f.vx *= Math.exp(-dt * 3.4); f.vy *= Math.exp(-dt * 3.4); C.z += (f.z - C.z) * ease(5);
}
export function hold() { const C = W.cam; W.free ??= { view: C.view, from: C.view, ax: 0, ay: 0, vx: 0, vy: 0, z: C.z, box: null }; if (!W.free.box) survey(W.free); W.free.vx = W.free.vy = 0; C.vx = C.vy = C.vz = 0; return W.free; }
export function drag(dx, dy) { hold(); const p = W.cam.view / innerHeight; W.cam.x -= dx * p / Math.cos(W.yaw); W.cam.y += dy * p; }
export function fling(vx, vy) { if (!W.free) return; const p = W.cam.view / innerHeight; W.free.vx = -vx * p / Math.cos(W.yaw); W.free.vy = vy * p; }
export function zoomBy(by, mx, my) {
  const f = hold(), b = f.box, aspect = innerWidth / innerHeight;
  f.view = clamp(f.view * by, 4, Math.max(45, (b[1] - b[0] + 30) / aspect * 1.1, (b[3] - b[2] + 30) * 1.1));
  f.ax = (mx - innerWidth / 2) / innerHeight / Math.cos(W.yaw); f.ay = (innerHeight / 2 - my) / innerHeight;
}
// Back to where the words are happening.  If you had only changed the zoom a little, with the line still in view, returns that zoom to keep.
export function comeBack() {
  const f = W.free, C = W.cam, e = W.tip.n; W.free = null; if (!f) return null;
  const inView = Math.abs(W.tip.x[e] - C.x) < C.view * innerWidth / innerHeight * .5 && Math.abs(W.tip.y[e] - C.y) < C.view * .5, by = f.from / f.view;
  return inView && Math.abs(by - 1) > .03 && S.zoom * by >= .5 && S.zoom * by <= 2 ? S.zoom * by : null;
}

// Lay every strand out from the origin, then bend the tip through the branches it could become.
function walk() {
  const trace = (k, x, y, z, th, ps) => {
    k.shape(th, ps);
    if (!k.said && k.grow <= 0 && k.match < .01) { k.n = 0; return; }       // not open yet
    const len = k.L * smooth(k.grow) ** .8, n = k.isLead ? 25 : clamp(Math.ceil(len / .28), 2, 25);
    k.n = n; k.ds = len / n;
    for (let i = 0; i <= n; i++) {
      k.px[i] = x; k.py[i] = y; k.pz[i] = z;
      if (i === n) break;
      const s = (i + .5) * k.ds, a = k.theta(s), b = k.psi(s), c = Math.cos(b);
      x += Math.cos(a) * c * k.ds; y += Math.sin(a) * c * k.ds; z += Math.sin(b) * k.ds;
      if (k.sx || k.sy || k.sz) { const u = smooth((i + 1) / n) - smooth(i / n); x += k.sx * u; y += k.sy * u; z += k.sz * u; }
    }
    k.endTh = k.theta(len); k.endPs = k.psi(len); k.endX = x; k.endY = y; k.endZ = z;
    let next = null;
    for (const c of k.kids) if (c.said) next = c; else if (!c.frozen) trace(c, x + k.bx, y + k.by, z + k.bz, k.endTh, k.endPs);
    return next;
  };
  for (let k = W.origin, at = W.start; k;) { const next = trace(k, ...at); at = [k.endX, k.endY, k.endZ, k.endTh, k.endPs]; k = next; }

  const T = W.tip, root = W.root, n = clamp(Math.ceil(T.len / .2), 1, 60), bend = turnLength();
  T.n = n; T.ds = T.len / n;
  let x = root.px[root.n], y = root.py[root.n], z = root.pz[root.n];
  const th0 = root.endTh, ps0 = root.endPs, home = HOME + .11 * Math.sin((root.index + 1) * .31), out = [0, 0];
  const blend = (k, s, w) => {                               // direction at distance s, averaged over the matching kids
    let free = w;
    if (s > k.L) { let sum = 0; for (const c of k.kids) if (!c.said && c.match > .01) sum += c.match;
      const f = w / Math.max(1, sum); if (sum) for (const c of k.kids) if (!c.said && c.match > .01) { blend(c, s - k.L, c.match * f); free -= c.match * f; } }
    out[0] += k.theta(s) * free; out[1] += k.psi(s) * free;
  };
  let sum = 0; for (const k of root.kids) if (!k.said && k.match > .01) sum += k.match;
  const share = 1 / Math.max(1, sum);
  for (let i = 0; i <= n; i++) {
    const s = i * T.ds, e = smooth(s / bend), free = Math.max(0, 1 - sum * share);
    out[0] = (th0 + .5 * (home - th0) * e) * free; out[1] = ps0 * (1 - .5 * e) * free;
    for (const k of root.kids) if (!k.said && k.match > .01) blend(k, s, k.match * share);
    T.th[i] = out[0]; T.ps[i] = out[1];
  }
  for (let i = 0; i <= n; i++) {
    T.x[i] = x; T.y[i] = y; T.z[i] = z;
    if (i === n) break;
    const a = (T.th[i] + T.th[i + 1]) / 2, b = (T.ps[i] + T.ps[i + 1]) / 2, c = Math.cos(b);
    x += Math.cos(a) * c * T.ds; y += Math.sin(a) * c * T.ds; z += Math.sin(b) * T.ds;
  }
}

// ----------------------------------------------------------------------- pointing
// The live branch whose word is under the pointer (x, y in CSS pixels), or null.
export function wordAt(mx, my) {
  if (!W.vp) return null;
  const em = innerHeight / W.cam.view; let best = null, near = 1;
  for (const k of W.map.values()) {
    if (!k.fit || k.said || k.level < .1 || k.grow < .6 || !k.n || !k.text.trim()) continue;
    const size = k.size, from = k.lead * (1 - k.match) * .72, len = k.n * k.ds, tol = Math.max(13, size * em * .8);
    let last = null, dist = 1e9;
    for (let i = 0; i <= 6; i++) {
      const s = Math.min(len, from + size * k.m.width * i / 6), f = clamp(s / Math.max(k.ds, 1e-6), 0, k.n), j = Math.min(k.n - 1, f | 0), u = f - j, up = size * .4, th = k.theta(s);
      const q = project(W.vp, lerp(k.px[j], k.px[j + 1], u) - Math.sin(th) * up, lerp(k.py[j], k.py[j + 1], u) + Math.cos(th) * up, lerp(k.pz[j], k.pz[j + 1], u));
      if (!q) { last = null; continue; }
      const x = q[0] * innerWidth, y = q[1] * innerHeight;
      if (last) { const dx = x - last[0], dy = y - last[1], t = clamp(((mx - last[0]) * dx + (my - last[1]) * dy) / (dx * dx + dy * dy + 1e-6)); dist = Math.min(dist, Math.hypot(mx - last[0] - dx * t, my - last[1] - dy * t)); }
      last = [x, y];
    }
    const score = dist / tol / (.6 + .4 * k.level);
    if (dist < tol && score < near) { near = score; best = k; }
  }
  return best;
}
// Every strand from the line up to this one, plus whatever is needed to finish its word.
export function pathTo(k) {
  const path = []; for (let q = k; q && !q.said; q = q.parent) path.unshift(q);
  for (let q = k; ;) { q = q.kids.filter(c => c.fit && c.joined && /^[\p{L}'’]/u.test(c.text)).sort((a, b) => b.w - a.w)[0]; if (!q || q.p < .4) break; path.push(q); }
  return path;
}
// How surprising the word just finished was to Qwen, in bits: the sum over its pieces, or a lot if it wasn't among the branches.
export function bitsNow() {
  let q = W.root, rem = pending().replace(/[^\p{L}\p{N}]+$/u, ''), bits = 0; if (!q || !rem.trim()) return 5;
  while (rem) { const k = q.kids.filter(k => k.fit && rem.startsWith(k.text)).sort((a, b) => b.text.length - a.text.length)[0]; if (!k) return Math.max(12, bits); bits += k.bits; rem = rem.slice(k.text.length); q = k; }
  return bits;
}
// Where a branch is heading (-1 down .. 1 up) and how many words ahead it is.
export function heading(k) { let a = 0, hop = -1; for (let q = k; q && !q.said; q = q.parent) { a += q.a; hop++; } return { angle: clamp(a / 1.25, -1, 1), hop }; }
// How much Qwen expects `next` (a word with its leading space) right after what is typed now:
// 1 = its best guess, 0 = it isn't even among the branches, null = it hasn't looked yet.
export function expects(next) {
  let q = W.root; if (!q) return null;
  for (let rem = pending(); rem.trim();) { const k = q.kids.filter(k => k.fit && rem.startsWith(k.text)).sort((a, b) => b.w - a.w)[0]; if (!k) return null; rem = rem.slice(k.text.length); q = k; }
  const open = q.kids.filter(k => k.fit && /^\s/.test(k.text)); if (open.length < 2) return null;
  const top = Math.max(...open.map(k => k.w)), hit = open.filter(k => next.startsWith(k.text)).map(k => k.w);
  return hit.length ? Math.max(...hit) / top : 0;
}

// ------------------------------------------------------------------------ drawing
const PALE = [.42, .66, .86], WHITE = [.86, 1.02, 1.12];
const INK = [                                                // 0 the person, 1 Qwen, 2 an agent (and 3, the same agent in the person's seat)
  { line: [1.5, .86, .27], text: [1.25, 1.12, .92], hot: [1.35, .95, .5], glow: [1.5, .85, .35] },
  { line: [1.36, .49, .53], text: [1.28, 1.0, 1.0], hot: [1.35, .66, .66], glow: [1.05, .42, .42] },
  { line: [.34, 1.16, .66], text: [1.0, 1.24, 1.08], hot: [.62, 1.3, .86], glow: [.22, .74, .43] },
];
INK[3] = INK[2];
const AFTER_LINE = [.0078, .0124, .0222], AFTER_TEXT = [.0120, .0188, .0320];    // grey-blue, a breath above the background
const dust = Array.from({ length: 580 }, () => [Math.random(), Math.random(), Math.random(), rnd(.008, .03), rnd(.1, .7), rnd(0, 6.3)]);

let facing = [0, 0, 1];                                      // where the reader stands; words turn their faces that way
function word(chars, xs, at, size, alpha, blur, col, must = 1) {      // must: how much it has to stay visible even when seen end-on
  for (let i = 0; i < chars.length; i++) {
    const al = alpha(i); if (al < .004) continue;
    const s = at.offset + size * (xs[i] + xs[i + 1]) / 2, q = at.pos(s); if (!q) continue;
    const ca = Math.cos(q.th), sa = Math.sin(q.th), cb = Math.cos(q.ps), sb = Math.sin(q.ps), up = .19 * size + .02;
    const c = col(i), dx = ca * cb, dy = sa * cb, dz = sb, [bx, by, bz] = facing; let nx = by * dz - bz * dy, ny = bz * dx - bx * dz, nz = bx * dy - by * dx;
    const v = Math.hypot(nx, ny, nz) || 1e-6, seen = lerp(smooth((v - .25) / .35), 1, must); if (al * seen < .004) continue; nx /= v; ny /= v; nz /= v;
    R.letter(chars[i], q.x + nx * up, q.y + ny * up, q.z + nz * up, dx, dy, dz, nx, ny, nz, size, blur, c[0], c[1], c[2], al * seen);
  }
}

function paint(k, F, after) {
  const g = k.gold, lv = k.level, par = k.parent, dead = k.still, live = k.fit ? 1 : 0, ink = INK[k.said || g > .5 ? k.who : W.who];
  const soften = (lv, live) => (live ? .13 * Math.max(0, 1 - lv) ** 1.5 : .035) * S.focus, blur = lerp(soften(lv, live), .02, dead) * (1 - g);
  const under = k.fit ? smooth(k.match * 1.1) * (k.cov > 0 ? 1 : 0) : 0;   // the tip is drawn on top of it
  const lead = par && par.said ? lv : par ? par.level : lv;                // strands thin out along the way
  const tipness = k.said ? 0 : k.kids.some(c => c.n || c.frozen) ? 1 - smooth((k.grow - .7) / .3) : 1;   // a growing end fades out, never a cut
  const lineCol = mix3(mix3(mix3(PALE, WHITE, lv * lv), ink.line, Math.max(g, under * .6)), AFTER_LINE, dead);
  const len = k.n * k.ds, warm = k.flash, crowd = k.said ? 1 : 1 / Math.sqrt(Math.max(1, (par ? par.kids.length : 1) * .8)), thick = .034 + .016 * S.type;
  const many = (q) => q.kids.reduce((n, c) => n + (c.n || c.frozen ? 1 : 0), 0) > 1, forks = many(k), rooted = par && (par.said || many(par)), from = par && !par.said ? lerp(soften(par.level, par.fit), .02, par.still) : blur;
  for (let i = 0; i <= k.n; i++) {
    const t = i / k.n, l = lerp(lead, lv, smooth(t)), end = lerp(1, 1 - smooth((t - .35) / .65), tipness);
    const s = i * k.ds, th = k.theta(s), ps = k.psi(s), c = Math.cos(ps);
    const knot = (rooted ? Math.exp(-((s / .3) ** 2)) : 0) + (forks ? Math.exp(-(((len - s) / .3) ** 2)) : 0);      // it swells where it joins
    const wd = lerp(lerp(.018 + .058 * l * l, .030, dead) * lerp(k.g0, k.g1, t) * (1 + .75 * knot), thick + .03 * warm, g) * lerp(1, .25 + .75 * end, tipness);
    const fan = end * lerp(crowd, 1, smooth(s / 1.8));
    const al = lerp(lerp((.05 + .85 * l ** 1.45) * F, after, dead) * fan, (1.05 + warm) * F, g) * (k.isLead ? smooth(t * 1.6) : 1);
    R.strand(k.px[i], k.py[i], k.pz[i], Math.cos(th) * c, Math.sin(th) * c, Math.sin(ps), wd, lerp(from, blur, smooth(t * 1.4)), lineCol[0], lineCol[1], lineCol[2], al, i === 0);
  }
  if (k.m.chars.length) {
    const pos = (s) => { if (s > len + .02) return null; const f = clamp(s / k.ds, 0, k.n), i = Math.min(k.n - 1, f | 0), u = f - i;
      return { x: lerp(k.px[i], k.px[i + 1], u), y: lerp(k.py[i], k.py[i + 1], u), z: lerp(k.pz[i], k.pz[i + 1], u), th: k.theta(s), ps: k.psi(s) }; };
    const size = k.size, offset = k.lead * (1 - k.match) * .72, show = lerp((live ? .1 + 1.0 * lv ** 1.25 : 1.5 * lv * lv) * F, after, dead), cov = k.cov ? k.cov + k.pad : 0;
    const tint = mix3(mix3(mix3(PALE, WHITE, lv), ink.text, g), AFTER_TEXT, dead), hot = mix3(tint, ink.hot, .2 + .65 * lv);
    word(k.m.chars, k.m.xs, { pos, offset }, size,
      (i) => lerp(i < cov ? show * (1 - under) : show, F, g) * smooth((len - offset - size * k.m.xs[i]) / .4 + .3),
      blur * .25, (i) => i < cov ? hot : tint, Math.max(g, k.match));
  }
  if (forks && !k.said && g < .5) {                          // a cell body, where the thought could go more than one way
    const c = mix3(mix3(PALE, WHITE, lv), AFTER_LINE, dead), al = lerp(lv ** 1.3 * F, after, dead) * smooth((k.grow - .8) / .2);
    R.spot(k.px[k.n], k.py[k.n], k.pz[k.n], (.05 + .05 * lv) * k.g1, blur * .6, c[0], c[1], c[2], al * 1.1); R.spot(k.px[k.n], k.py[k.n], k.pz[k.n], .5 * k.g1, -1, c[0], c[1], c[2], al * .22);
  }
  if (k.said && !k.isLead) {                                 // a bead where each token begins; bigger = more surprising
    const s = clamp(k.bits / 14), b = .72 + .28 * S.type, c = ink.line; R.spot(k.px[0], k.py[0], k.pz[0], (.04 + .045 * s) * b, .01, c[0], c[1] * 1.1, c[2] * 1.4, F * (.5 + .5 * s));
    if (warm > .02) R.spot(k.px[0], k.py[0], k.pz[0], .4 + 1.0 * (1 - warm), -1, ...ink.glow, F * warm * .42);
  }
}

// Draw a strand into a layer that stays on the card, remembering where, so that it can be rubbed out again.
function bake(k, layer) {
  const c = layer.room(), l0 = c.lines.n, g0 = c.glyphs.n, d0 = c.dots.n;
  R.into(c); paint(k, 1, 1); R.into(R.live);
  for (let i = 0; i <= k.n; i++) layer.stretch(c, k.px[i], k.py[i]);
  k.baked = true; k.where = { c, l0, l1: c.lines.n, g0, g1: c.glyphs.n, d0, d1: c.dots.n };
}

export function draw() {
  const C = W.cam, aspect = R.w / R.h, F = W.fade, D = C.view * FOCAL / 2, after = S.memory * F * (1 + 1.5 * W.lit);
  if (W.loose.length > 40 || (W.loose.length && W.time - W.packed > .6)) { for (const k of W.loose) if (k.frozen && !k.baked) bake(k, R.still); W.loose = []; W.packed = W.time; }
  R.begin();
  const { yaw, pitch, near } = W, ya = -ANGLE * S.angle, pi = -ABOVE * S.angle; facing = [Math.sin(ya) * Math.cos(pi), -Math.sin(pi), Math.cos(ya) * Math.cos(pi)];
  const b = [Math.sin(yaw) * Math.cos(pitch), -Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch)];
  const eye = [C.x + b[0] * D, C.y + b[1] * D, C.z + b[2] * D];

  const air = 1 - smooth((C.view - 26) / 14);
  if (air > 0) for (const d of dust) {                       // a little air
    const wrap = (u, c, span, v) => c + (((u * span + W.time * v - c) % span + span) % span - span / 2);
    const tw = .6 + .4 * Math.sin(W.time * .6 + d[5]);
    R.spot(wrap(d[0], C.x, 76, .12), wrap(d[1], C.y, 44, .07), wrap(d[2], C.z, 26, .05), d[3] * 1.6, .01, .45, .66, 1, d[4] * tw * .8 * air);
  }
  const cos = Math.cos(yaw), sin = -Math.sin(yaw), tan = aspect / FOCAL, ahead = cos - tan * sin > .12 ? Math.min(7 * C.view, D * tan / (cos - tan * sin)) : 7 * C.view;      // what the camera can see, behind and ahead
  const left = C.x - D * tan / (cos + tan * sin) * 1.25 - 8, right = C.x + ahead * 1.1 + 8, high = (C.view * .5 * (1 + ahead * sin / D)) * 1.15 + 8;
  if (W.origin) for (const k of W.map.values()) {
    if (k.baked || !k.n || k.level * F < .006 || (k.px[k.n] < left && k.px[0] < left && !k.isLead) || (k.px[0] > right && k.px[k.n] > right)) continue;
    paint(k, F, after);
  }
  // the tip: what is being typed right now
  const T = W.tip;
  if (W.origin && T.n) {
    const ink = W.ink || INK[W.who], big = .72 + .28 * S.type;
    for (let i = 0; i <= T.n; i++) { const c = Math.cos(T.ps[i]); R.strand(T.x[i], T.y[i], T.z[i], Math.cos(T.th[i]) * c, Math.sin(T.th[i]) * c, Math.sin(T.ps[i]), .034 + .016 * S.type, 0, ...ink.line, 1.05 * F, i === 0); }
    const m = R.atlas.measure(tipText());
    const pos = (s) => { const f = clamp(s / Math.max(T.ds, 1e-5), 0, T.n), i = Math.min(T.n - 1, f | 0), u = f - i;
      return { x: lerp(T.x[i], T.x[i + 1], u), y: lerp(T.y[i], T.y[i + 1], u), z: lerp(T.z[i], T.z[i + 1], u), th: lerp(T.th[i], T.th[i + 1], u), ps: lerp(T.ps[i], T.ps[i + 1], u) }; };
    word(m.chars, m.xs, { pos, offset: 0 }, S.type, (i) => F * smooth((T.len - m.xs[i] * S.type) / (.35 * S.type)), 0, () => ink.text);
    const e = T.n, beat = .75 + .25 * Math.sin(W.time * 3.1), hot = Math.exp(-W.quiet * 3), g = ink.glow;
    R.spot(T.x[e], T.y[e], T.z[e], (.07 + .03 * hot) * big, .01, g[0] * 1.13, g[1] * 1.47, g[2] * 2, F * (beat + hot * .7));
    R.spot(T.x[e], T.y[e], T.z[e], 1.1 * big, -1, ...g, F * .16 * (beat + hot));
  }
  W.vp = viewProjection(eye, yaw, pitch, FOCAL, aspect);
  R.end({ vp: W.vp, focal: FOCAL, focus: D - lerp((T.x[T.n] - C.x) * b[0] + (T.y[T.n] - C.y) * b[1] + (T.z[T.n] - C.z) * b[2], 0, W.lit), sharp: SHARP, aperture: .036 * S.focus * near, glow: S.glow, time: W.time, drift: [C.x * .012, C.y * .012], memory: after, fade: F, view: [left, right, C.y - high, C.y + high] });
  R.still.tidy(); R.past.tidy();
}

export function fit() {
  let d = Math.min(devicePixelRatio || 1, 2); const a = innerWidth * innerHeight * d * d;
  if (a > 8.3e6) d *= Math.sqrt(8.3e6 / a);
  R.resize(Math.max(2, Math.round(innerWidth * d)), Math.max(2, Math.round(innerHeight * d)));
}
export function advance(dt) { for (let left = dt; left > 1e-6; left -= 1 / 120) step(Math.min(left, 1 / 120)); }
