// Neural Trail - the instruments, built from arithmetic.  Runs as a worker, so that making them never costs a frame.
//
//   piano    a soft, felted one: each note is a few dozen partials, slightly stretched as real strings are, every partial
//            being two strings a hair out of tune, so that it blooms, beats and dies away in two stages
//   strings  a small section: several players per note, each with their own tuning, vibrato and seat, looped seamlessly
//   chimes   struck metal bars: a pure tone with a few quickly fading overtones
//   room     the echo of a wooden hall that loses its high notes first
const TAU = 2 * Math.PI, hz = (m) => 440 * 2 ** ((m - 69) / 12);
let seed = 1;
const rand = () => { seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
const around = () => (rand() + rand() + rand() - 1.5) / 1.5;                     // -1..1, mostly near 0
const ease = (x) => x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x);

function level(L, R, from, to, want) {                       // scale so that this stretch has the loudness we want
  let e = 0; for (let i = from; i < to; i++) e += L[i] * L[i] + R[i] * R[i];
  const g = want / Math.sqrt(e / (2 * (to - from)) + 1e-12); for (let i = 0; i < L.length; i++) { L[i] *= g; R[i] *= g; }
}

// One decaying partial, added into both ears with a small difference in phase.
function ring(L, R, sr, f, amp, t60, spread) {
  const w = TAU * f / sr, r = Math.exp(-6.908 / (t60 * sr)), c = Math.cos(w) * r, s = Math.sin(w) * r, p = rand() * TAU;
  const N = Math.min(L.length, Math.ceil(t60 * 1.25 * sr)), ca = Math.cos(spread), sa = Math.sin(spread);
  let x = Math.sin(p) * amp, y = Math.cos(p) * amp;
  for (let i = 0; i < N; i++) { L[i] += x * ca + y * sa; R[i] += x * ca - y * sa; const nx = c * x + s * y; y = c * y - s * x; x = nx; }
}

function piano(m) {
  const sr = 32000, f0 = hz(m), secs = 7.5 - (m - 50) * .07, N = secs * sr | 0, L = new Float32Array(N), R = new Float32Array(N); seed = 1000 + m;
  const stretch = .00016 * 2 ** ((m - 60) / 13), felt = 820 + f0 * 1.05, sing = 4.6 * 2 ** (-(m - 60) / 17);
  for (let n = 1; n < 40; n++) {
    const f = n * f0 * Math.sqrt(1 + stretch * n * n); if (f > 6500) break;
    const struck = Math.abs(Math.sin(Math.PI * n * .118)) / n ** .85 * Math.exp(-((f / felt) ** 1.3)) * (n === 1 ? 1.7 : 1); if (struck < .0004) continue;
    const t60 = sing / (1 + (f / 1500) ** 1.15), wide = .25 + .5 * rand(), off = 2 ** ((.35 + .5 * rand()) / 1200);
    ring(L, R, sr, f / off, struck * .74, t60, wide); ring(L, R, sr, f * off, struck * .3, t60 * 3, -wide);
  }
  const soft = (.0085 - (m - 50) * .0001) * sr;              // felt lands gently
  for (let i = 0; i < soft; i++) { const g = ease(i / soft); L[i] *= g; R[i] *= g; }
  level(L, R, .03 * sr | 0, .5 * sr | 0, .1);
  for (const X of [L, R]) {                                  // and the key itself makes a small wooden sound
    let a = 0, b = 0, low = 0; for (let i = 0; i < .16 * sr; i++) { a += .08 * (around() - a); b += .08 * (a - b); low += .035 * (b - low); X[i] += (b - low) * .42 * ease(i / 110) * Math.exp(-i / (.02 * sr)); }
  }
  for (let i = 0, n = .9 * sr | 0; i < n; i++) { const g = ease(i / n); L[N - 1 - i] *= g; R[N - 1 - i] *= g; }
  return [sr, L, R];
}

function strings(m) {
  const sr = 24000, loop = 9 * sr, blend = 2 * sr, N = loop + blend, L = new Float32Array(N), R = new Float32Array(N), f0 = hz(m); seed = 5000 + m;
  const players = m < 45 ? 3 : m < 56 ? 6 : 8, step = 32, lead = m < 45 ? .28 : m < 56 ? .6 : .85;      // low down, one player leads: equals would throb
  for (let k = 0; k < players; k++) {
    const seat = k ? ((k * .618) % 1) * 1.6 - .8 : 0, gl = Math.cos((seat + 1) * Math.PI / 4), gr = Math.sin((seat + 1) * Math.PI / 4);
    const part = k ? lead : 1, tune = around() * (m < 45 ? 4 : 7), rate = 4.5 + rand() * 1.3, deep = m < 45 ? 3 + 3 * rand() : 6 + 7 * rand(), p1 = rand() * TAU, p2 = rand() * TAU, p3 = rand() * TAU, w2 = .16 + .2 * rand(), w3 = .09 + .14 * rand();
    let ph = rand(), lp = 0, lp2 = 0; const cut = 1 - Math.exp(-TAU * (900 + 1.4 * f0) / sr);
    for (let i = 0; i < N; i += step) {
      const t = i / sr, cents = tune + 3.5 * Math.sin(TAU * w2 * t + p2) + deep * (.65 + .35 * Math.sin(TAU * w3 * t + p3)) * Math.sin(TAU * rate * t + p1);
      const d = f0 * 2 ** (cents / 1200) / sr, loud = 1 + .22 * Math.sin(TAU * w3 * t + p2);
      for (let j = i; j < i + step && j < N; j++) {
        ph += d; if (ph >= 1) ph -= 1;
        let v = 2 * ph - 1; if (ph < d) { const u = ph / d; v -= u + u - u * u - 1; } else if (ph > 1 - d) { const u = (ph - 1) / d; v -= u * u + u + u + 1; }
        lp += cut * (v * loud + .035 * around() - lp); lp2 += cut * (lp - lp2);        // the saw of the bow on the string, and a breath of rosin
        L[j] += lp2 * gl * part; R[j] += lp2 * gr * part;
      }
    }
  }
  for (const X of [L, R]) for (const [f, q, db] of [[275, 1.1, 3.5], [460, 1.4, 2.5], [1150, 1, -4]]) peak(X, sr, f, q, db);      // the wooden body
  const A = new Float32Array(loop), B = new Float32Array(loop);
  for (let i = 0; i < loop; i++) { const u = i / blend; if (u < 1) { const a = Math.sin(u * Math.PI / 2), b = Math.cos(u * Math.PI / 2); A[i] = L[i] * a + L[loop + i] * b; B[i] = R[i] * a + R[loop + i] * b; } else { A[i] = L[i]; B[i] = R[i]; } }
  level(A, B, 0, loop, .1);
  return [sr, A, B];
}
function peak(X, sr, f, q, db) {
  const A = 10 ** (db / 40), w = TAU * f / sr, al = Math.sin(w) / (2 * q), a0 = 1 + al / A, b0 = (1 + al * A) / a0, b1 = -2 * Math.cos(w) / a0, b2 = (1 - al * A) / a0, a2 = (1 - al / A) / a0;
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0; for (let i = 0; i < X.length; i++) { const x = X[i], y = b0 * x + b1 * x1 + b2 * x2 - b1 * y1 - a2 * y2; x2 = x1; x1 = x; y2 = y1; y1 = y; X[i] = y; }
}

function chime(m) {
  const sr = 32000, f0 = hz(m), N = 4.6 * sr | 0, L = new Float32Array(N), R = new Float32Array(N), long = 3.6 * 2 ** (-(m - 84) / 24); seed = 9000 + m;
  for (const [ratio, amp, t] of [[1, 1, 1], [1.0016, .4, 1.15], [2.004, .07, .5], [2.756, .13, .34], [5.404, .022, .12]]) if (f0 * ratio < 15000) ring(L, R, sr, f0 * ratio, amp, long * t, .2 + .6 * rand());
  const soft = .004 * sr; for (let i = 0; i < soft; i++) { const g = ease(i / soft); L[i] *= g; R[i] *= g; }
  for (let i = 0, n = .5 * sr | 0; i < n; i++) { const g = ease(i / n); L[N - 1 - i] *= g; R[N - 1 - i] *= g; }
  level(L, R, .02 * sr | 0, .4 * sr | 0, .1);
  return [sr, L, R];
}

function room(sr) {
  const N = 4.4 * sr | 0, late = .022 * sr | 0, L = new Float32Array(N), R = new Float32Array(N); seed = 77;
  for (const X of [L, R]) {
    let a = 0, b = 0, low = 0; const hp = 1 - Math.exp(-TAU * 170 / sr);
    for (let i = late; i < N; i++) {
      const t = (i - late) / sr, k = 1 - Math.exp(-TAU * (650 + 4600 * Math.exp(-t * 2.1)) / sr);
      a += k * (around() - a); b += k * (a - b); low += hp * (b - low);
      X[i] = (b - low) * Math.exp(-6.908 * t / 3.4) * (1 - .55 * Math.exp(-t * 26)) / Math.sqrt(k);
    }
    for (let e = 0; e < 7; e++) { const at = (.011 + .052 * rand()) * sr | 0; X[at] += (rand() < .5 ? -1 : 1) * .55 * (1 - at / (.08 * sr)); }
    for (let i = 0, n = .6 * sr | 0; i < n; i++) X[N - 1 - i] *= ease(i / n);
  }
  return [sr, L, R];
}

self.onmessage = ({ data }) => {
  const make = { piano, strings, chime, room };
  for (const [kind, m] of data) { const [rate, L, R] = make[kind](m); self.postMessage({ kind, m, rate, L, R }, [L.buffer, R.buffer]); }
  self.postMessage({ done: true });
};
