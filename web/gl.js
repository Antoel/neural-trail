// Neural Trail - WebGL2 renderer.  No libraries.
// Everything is drawn additively into a half-float buffer, then bloomed and graded.
// Blur is analytic: lines, glyphs and dots know how out of focus they are and soften themselves.

const VERT_COMMON = `#version 300 es
precision highp float;
uniform mat4 uVP; uniform vec2 uRes; uniform float uPx, uFocus, uAperture, uGain, uSharp;
// How far out of focus something is, in world units: sharp for a little way in front of the present, then softer and softer;
// what lies beyond it softens more slowly.
float coc(float w){ float d = uFocus - w; return uAperture * (d > 0. ? max(0., d - uSharp) : -.6 * d); }
`;

const RIBBON_VS = VERT_COMMON + `
layout(location=0) in vec3 aPos; layout(location=1) in vec3 aTan;
layout(location=2) in vec3 aShape;                          // side, width, blur
layout(location=3) in vec4 aCol;
out float vD; out float vHalf; out float vSoft; out vec4 vCol;
void main(){
  vec4 c = uVP * vec4(aPos, 1.), d = uVP * vec4(aPos + aTan * .02, 1.);
  if (c.w < .6) { gl_Position = vec4(2., 2., 2., 1.); vCol = vec4(0.); return; }
  vec2 t = d.xy / d.w * uRes - c.xy / c.w * uRes;
  float px = uPx / c.w, flat_ = length(t) / (.04 * px);        // 0 when it points straight at you, where a ribbon has no side to show
  t = length(t) > 1e-5 ? normalize(t) : vec2(1., 0.);
  vHalf = max(aShape.y * px * .5, aShape.y > .036 ? .6 : 0.);     // the said line never gets too thin to see, however far out you are
  vSoft = (aShape.z + coc(c.w)) * px + .75;
  float ext = vHalf + vSoft;
  vD = aShape.x * ext;
  c.xy += vec2(-t.y, t.x) * vD / (uRes * .5) * c.w;
  gl_Position = c; vCol = aCol * vec4(1., 1., 1., uGain * smoothstep(.06, .26, flat_));
}`;
const RIBBON_FS = `#version 300 es
precision highp float;
in float vD; in float vHalf; in float vSoft; in vec4 vCol; out vec4 o;
void main(){
  float a = smoothstep(-vSoft, vSoft, vHalf - vD) - smoothstep(-vSoft, vSoft, -vHalf - vD);
  float core = .82 + .8 * exp(-vD * vD / max(vHalf * vHalf * .24 + (vSoft - .75) * (vSoft - .75) * .35, .2));   // rounded, and lit from within like a nerve
  o = vec4(vCol.rgb * vCol.a * a * core, 0.);
}`;

const TEXT_VS = VERT_COMMON + `
layout(location=0) in vec3 aPos; layout(location=1) in vec2 aUV;
layout(location=2) in vec2 aShape;                          // size, blur
layout(location=3) in vec4 aCol;
uniform float uSpreadEm;
out vec2 vUV; out vec4 vCol; out float vBlur;
void main(){
  vec4 c = uVP * vec4(aPos, 1.);
  if (c.w < .6) { gl_Position = vec4(2., 2., 2., 1.); vCol = vec4(0.); return; }
  gl_Position = c; vUV = aUV;
  float em = (aShape.y + coc(c.w) * .35) / aShape.x;
  vBlur = min(em / (2. * uSpreadEm), .46);
  float tall = aShape.x * uPx / c.w;                        // letters too small to read fade out instead of flickering
  vCol = vec4(aCol.rgb, aCol.a * uGain * smoothstep(2.5, 6., tall) / (1. + 1.2 * max(em - .05, 0.)));
}`;
const TEXT_FS = `#version 300 es
precision highp float;
uniform sampler2D uAtlas; uniform float uDisc;
in vec2 vUV; in vec4 vCol; in float vBlur; out vec4 o;
void main(){
  float d = texture(uAtlas, vUV).r, e = fwidth(d) * .75, a;
  if (vBlur < .03) { float w = min(e + vBlur, .49); a = smoothstep(.5 - w, .5 + w, d); }
  else {                                                    // out of focus, as through a lens: every point spreads into a little disc
    float w = min(e + .05 + vBlur * .3, .4), turn = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) * 6.2832; a = 0.;
    for (int i = 0; i < 14; i++) { float r = sqrt((float(i) + .5) / 14.), t = turn + float(i) * 2.39996; a += smoothstep(.5 - w, .5 + w, texture(uAtlas, vUV + vec2(cos(t), sin(t)) * r * vBlur * uDisc).r); }
    a /= 14.;
  }
  o = vec4(vCol.rgb * vCol.a * a, 0.);
}`;

const DOT_VS = VERT_COMMON + `
layout(location=0) in vec3 aPos; layout(location=1) in vec2 aShape;   // radius, blur
layout(location=2) in vec4 aCol;
out vec4 vCol; out float vR; out float vS; out float vP; flat out float vGlow;
void main(){
  vec4 c = uVP * vec4(aPos, 1.); vGlow = aShape.y < 0. ? 1. : 0.;
  if (c.w < .6) { gl_Position = vec4(2., 2., 2., 1.); gl_PointSize = 0.; vCol = vec4(0.); return; }
  float px = uPx / c.w, r = aShape.x * px, b = (max(aShape.y, 0.) + coc(c.w)) * px;
  float big = r + b;                                        // spread the same light over a bigger disc
  vR = big; vS = max(.75, r * .6 + b * .25); vP = 2. * (big + vS);
  vCol = vec4(aCol.rgb, aCol.a * uGain * clamp(r * r / max(big * big, .01), .0, 1.));
  gl_Position = c; gl_PointSize = min(vP, 900.);
}`;
const DOT_FS = `#version 300 es
precision highp float;
in vec4 vCol; in float vR; in float vS; in float vP; flat in float vGlow; out vec4 o;
void main(){
  float d = length(gl_PointCoord - .5) * vP;
  float disc = 1. - smoothstep(vR - vS, vR + vS, d), halo = pow(max(0., 1. - d / (vP * .5)), 3.);
  o = vec4(vCol.rgb * vCol.a * mix(disc, halo, vGlow), 0.);
}`;

const FULL_VS = `#version 300 es
out vec2 vUV; void main(){ vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2); vUV = p; gl_Position = vec4(p * 2. - 1., 0., 1.); }`;
const DOWN_FS = `#version 300 es
precision highp float; uniform sampler2D uTex; uniform vec2 uTexel; in vec2 vUV; out vec4 o;
void main(){ vec2 h = uTexel;
  vec3 s = texture(uTex, vUV).rgb * 4.;
  s += texture(uTex, vUV + h).rgb + texture(uTex, vUV - h).rgb
     + texture(uTex, vUV + vec2(h.x, -h.y)).rgb + texture(uTex, vUV - vec2(h.x, -h.y)).rgb;
  o = vec4(min(s / 8., vec3(30.)), 1.); }`;
const UP_FS = `#version 300 es
precision highp float; uniform sampler2D uTex; uniform vec2 uTexel; uniform float uGain; in vec2 vUV; out vec4 o;
void main(){ vec2 h = uTexel;
  vec3 s = texture(uTex, vUV + vec2(-h.x * 2., 0.)).rgb + texture(uTex, vUV + vec2(h.x * 2., 0.)).rgb
     + texture(uTex, vUV + vec2(0., h.y * 2.)).rgb + texture(uTex, vUV - vec2(0., h.y * 2.)).rgb;
  s += 2. * (texture(uTex, vUV + h).rgb + texture(uTex, vUV - h).rgb
     + texture(uTex, vUV + vec2(h.x, -h.y)).rgb + texture(uTex, vUV - vec2(h.x, -h.y)).rgb);
  o = vec4(s / 12. * uGain, 1.); }`;
const GRADE_FS = `#version 300 es
precision highp float; uniform sampler2D uScene, uBloom; uniform vec2 uRes, uDrift; uniform float uGlow, uTime;
in vec2 vUV; out vec4 o;
float hash(vec2 p){ vec3 q = fract(vec3(p.xyx) * .1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
float noise(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y); }
void main(){
  vec2 p = (vUV - vec2(.54, .56)) * vec2(uRes.x / uRes.y, 1.);
  float r = length(p);
  vec3 bg = mix(vec3(.0023, .0046, .0142), vec3(.0002, .0004, .0018), smoothstep(.0, 1.0, r));
  vec2 q = p * 1.6 + uDrift;
  float n = noise(q) * .6 + noise(q * 2.1 + 7.) * .3 + noise(q * 4.3 + 3.) * .1;
  bg *= .45 + 1.1 * n;
  vec3 c = bg + texture(uScene, vUV).rgb + texture(uBloom, vUV).rgb * uGlow;
  c *= 1. - .42 * smoothstep(.45, 1.25, r);
  c = 1. - exp(-c * 1.25);                                  // soft shoulder, keeps the gold's hue
  c = pow(c, vec3(1. / 2.2));
  c += (hash(gl_FragCoord.xy + fract(uTime) * 91.7) - .5) * .014;   // film grain, also hides banding
  o = vec4(c, 1.);
}`;

function program(gl, vs, fs) {
  const p = gl.createProgram();
  for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) {
    const s = gl.createShader(type);
    gl.shaderSource(s, src); gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS) && !gl.isContextLost()) throw new Error(gl.getShaderInfoLog(s));
    gl.attachShader(p, s);
  }
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS) && !gl.isContextLost()) throw new Error(gl.getProgramInfoLog(p));
  const u = {};
  const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS) || 0;
  for (let i = 0; i < n; i++) { const a = gl.getActiveUniform(p, i); u[a.name] = gl.getUniformLocation(p, a.name); }
  return { p, u };
}

// ---------------------------------------------------------------- glyph atlas
// Signed-distance glyphs drawn from an installed font, added on demand.
export class Atlas {
  constructor(gl, font) {
    this.gl = gl; this.font = font;
    this.em = 88; this.pad = 22; this.cell = 152; this.size = 2432; this.cols = this.size / this.cell;
    this.spreadEm = this.pad / this.em;
    this.map = new Map(); this.widths = new Map(); this.next = 0;
    const c = document.createElement('canvas'); c.width = c.height = this.cell;
    this.ctx = c.getContext('2d', { willReadFrequently: true });
    this.ctx.textBaseline = 'alphabetic'; this.ctx.fillStyle = '#fff';
    this.tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.R8, this.size, this.size);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  }
  // Cumulative pen positions in em, kerning included: xs[i] is where character i starts.
  measure(text) {
    let m = this.widths.get(text);
    if (m) return m;
    this.ctx.font = `${this.em}px ${this.font}`;
    const chars = Array.from(text), xs = new Float32Array(chars.length + 1);
    let acc = '';
    for (let i = 0; i < chars.length; i++) { acc += chars[i]; xs[i + 1] = this.ctx.measureText(acc).width / this.em; }
    m = { chars, xs, width: xs[chars.length] };
    if (this.widths.size > 8000) this.widths.clear();
    this.widths.set(text, m);
    return m;
  }
  glyph(ch) {
    let g = this.map.get(ch);
    if (g !== undefined) return g;
    if (!ch.trim()) { this.map.set(ch, null); return null; }
    if (this.next >= this.cols * this.cols) { this.map.clear(); this.next = 0; }
    const { ctx, cell, em, pad } = this;
    ctx.font = `${em}px ${this.font}`;
    const m = ctx.measureText(ch), w = Math.max(1, m.width);
    const ox = Math.round((cell - w) / 2), oy = Math.round(cell * .68);
    ctx.clearRect(0, 0, cell, cell); ctx.fillText(ch, ox, oy);
    const img = ctx.getImageData(0, 0, cell, cell).data, n = cell * cell;
    const out = new Float64Array(n), inn = new Float64Array(n), INF = 1e20;
    for (let i = 0; i < n; i++) {
      const a = img[i * 4 + 3] / 255;
      if (a >= 1) { out[i] = 0; inn[i] = INF; } else if (a <= 0) { out[i] = INF; inn[i] = 0; }
      else { const d = .5 - a; out[i] = d > 0 ? d * d : 0; inn[i] = d < 0 ? d * d : 0; }
    }
    edt(out, cell); edt(inn, cell);
    const px = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      const d = Math.sqrt(out[i]) - Math.sqrt(inn[i]);
      px[i] = Math.max(0, Math.min(255, 255 * (.5 - d / (2 * pad))));
    }
    const cx = this.next % this.cols, cy = Math.floor(this.next / this.cols); this.next++;
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, cx * cell, cy * cell, cell, cell, gl.RED, gl.UNSIGNED_BYTE, px);
    // Quad in em relative to the glyph's pen centre and baseline.
    g = { u0: cx * cell / this.size, v0: cy * cell / this.size, u1: (cx + 1) * cell / this.size, v1: (cy + 1) * cell / this.size,
      x0: (-ox - w / 2) / em, x1: (cell - ox - w / 2) / em, y0: oy / em, y1: (oy - cell) / em };
    this.map.set(ch, g);
    return g;
  }
}
function edt(grid, n) {                     // Felzenszwalb-Huttenlocher squared distance transform
  const f = new Float64Array(n), v = new Int32Array(n), z = new Float64Array(n + 1);
  const pass = (o, step) => {
    for (let q = 0; q < n; q++) f[q] = grid[o + q * step];
    let k = 0; v[0] = 0; z[0] = -1e20; z[1] = 1e20;
    for (let q = 1; q < n; q++) {
      let s;
      do { const r = v[k]; s = (f[q] - f[r] + q * q - r * r) / (q - r) / 2; } while (s <= z[k] && --k > -1);
      k++; v[k] = q; z[k] = s; z[k + 1] = 1e20;
    }
    for (let q = 0, j = 0; q < n; q++) { while (z[j + 1] < q) j++; const r = v[j]; grid[o + q * step] = f[r] + (q - r) * (q - r); }
  };
  for (let x = 0; x < n; x++) pass(x, n);
  for (let y = 0; y < n; y++) pass(y * n, 1);
}

// -------------------------------------------------------------------- batches
class Batch {
  constructor(gl, sizes, max, quads) {
    this.gl = gl; this.stride = sizes.reduce((a, b) => a + b); this.data = new Float32Array(max * this.stride);
    this.max = max; this.n = 0; this.sent = this.sentI = 0;       // how much of it the card already has
    this.vao = gl.createVertexArray(); this.buf = gl.createBuffer();
    gl.bindVertexArray(this.vao); gl.bindBuffer(gl.ARRAY_BUFFER, this.buf);
    gl.bufferData(gl.ARRAY_BUFFER, this.data.byteLength, gl.DYNAMIC_DRAW);
    let off = 0;
    sizes.forEach((s, i) => { gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, s, gl.FLOAT, false, this.stride * 4, off * 4); off += s; });
    this.indexed = !!quads;
    if (quads) {
      this.index = new Uint32Array(max * 3); this.ni = 0; this.ibuf = gl.createBuffer();
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.ibuf);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, this.index.byteLength, gl.DYNAMIC_DRAW);
    }
    gl.bindVertexArray(null);
  }
  clear() { this.n = 0; this.ni = 0; this.sent = this.sentI = 0; }
  // Rub out vertices that may already be on the card.  They stay in place, invisible.
  erase(from, to) {
    if (to <= from) return; const zero = new Float32Array((to - from) * this.stride), gl = this.gl;
    if (this.data) this.data.set(zero, from * this.stride);
    if (from < this.sent) { gl.bindBuffer(gl.ARRAY_BUFFER, this.buf); gl.bufferSubData(gl.ARRAY_BUFFER, from * this.stride * 4, zero, 0, (Math.min(to, this.sent) - from) * this.stride); }
  }
  seal() { this.upload(); this.data = this.index = null; }   // full: once the card has it all, our copy can go
  free() { const gl = this.gl; gl.deleteBuffer(this.buf); if (this.ibuf) gl.deleteBuffer(this.ibuf); gl.deleteVertexArray(this.vao); }
  quad(a, b, c, d) { const i = this.index, k = this.ni; i[k] = a; i[k + 1] = b; i[k + 2] = c; i[k + 3] = c; i[k + 4] = b; i[k + 5] = d; this.ni += 6; }
  upload() {
    const gl = this.gl; gl.bindVertexArray(this.vao); gl.bindBuffer(gl.ARRAY_BUFFER, this.buf);
    if (this.n > this.sent) gl.bufferSubData(gl.ARRAY_BUFFER, this.sent * this.stride * 4, this.data, this.sent * this.stride, (this.n - this.sent) * this.stride);
    if (this.indexed && this.ni > this.sentI) gl.bufferSubData(gl.ELEMENT_ARRAY_BUFFER, this.sentI * 4, this.index, this.sentI, this.ni - this.sentI);
    this.sent = this.n; this.sentI = this.ni;
  }
  draw(mode) {
    if (!this.n) return;
    const gl = this.gl; this.upload();
    if (this.indexed) { gl.drawElements(gl.TRIANGLES, this.ni, gl.UNSIGNED_INT, 0); }
    else gl.drawArrays(mode, 0, this.n);
  }
}

// A drawing that only ever grows, kept on the card in chunks: what is finished costs nothing per frame,
// and a chunk that is out of sight is not drawn at all.
class Layer {
  constructor(gl) { this.gl = gl; this.chunks = []; }
  room() {                                                   // the chunk to draw into now
    let c = this.chunks[this.chunks.length - 1];
    if (!c || c.lines.n > 22000 || c.glyphs.n > 17000 || c.dots.n > 900) {
      c = { lines: new Batch(this.gl, [3, 3, 3, 4], 24000, true), glyphs: new Batch(this.gl, [3, 2, 2, 4], 20000, true), dots: new Batch(this.gl, [3, 2, 4], 1200, false), box: [1e9, -1e9, 1e9, -1e9], sealed: false };
      this.chunks.push(c);
    }
    return c;
  }
  stretch(c, x, y) { const b = c.box; if (x < b[0]) b[0] = x; if (x > b[1]) b[1] = x; if (y < b[2]) b[2] = y; if (y > b[3]) b[3] = y; }
  tidy() { const c = this.chunks[this.chunks.length - 2]; if (c && !c.sealed) { c.lines.seal(); c.glyphs.seal(); c.dots.seal(); c.sealed = true; } }
  wipe() { for (const c of this.chunks) { c.lines.free(); c.glyphs.free(); c.dots.free(); } this.chunks = []; }
}

// ------------------------------------------------------------------- renderer
export class Renderer {
  constructor(canvas, font) {
    this.canvas = canvas;
    const gl = this.gl = canvas.getContext('webgl2', { alpha: false, antialias: false, powerPreference: 'high-performance' });
    if (!gl) throw new Error('This browser has no WebGL2.');
    if (!gl.getExtension('EXT_color_buffer_float') && !gl.getExtension('EXT_color_buffer_half_float')) throw new Error('No half-float rendering here.');
    gl.getExtension('OES_texture_float_linear');
    this.atlas = new Atlas(gl, font);
    this.ribbon = program(gl, RIBBON_VS, RIBBON_FS); this.text = program(gl, TEXT_VS, TEXT_FS); this.dot = program(gl, DOT_VS, DOT_FS);
    this.down = program(gl, FULL_VS, DOWN_FS); this.up = program(gl, FULL_VS, UP_FS); this.grade = program(gl, FULL_VS, GRADE_FS);
    // `live` is rewritten every frame.  `still` holds frozen afterimages, `past` the words said long ago.
    this.live = { lines: new Batch(gl, [3, 3, 3, 4], 60000, true), glyphs: new Batch(gl, [3, 2, 2, 4], 48000, true) };
    this.live.dots = new Batch(gl, [3, 2, 4], 6000, false);
    this.still = new Layer(gl); this.past = new Layer(gl);
    this.into(this.live);
    this.empty = gl.createVertexArray();
    this.targets = []; this.w = this.h = 0;
  }
  resize(w, h) {
    if (w === this.w && h === this.h) return;
    const gl = this.gl; this.w = w; this.h = h; this.canvas.width = w; this.canvas.height = h;
    for (const t of this.targets) { gl.deleteTexture(t.tex); gl.deleteFramebuffer(t.fb); }
    this.targets = [];
    for (let i = 0, a = w, b = h; i < 8 && a > 8 && b > 8; i++, a = a >> 1, b = b >> 1) {
      const tex = gl.createTexture(), fb = gl.createFramebuffer();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA16F, a, b);
      for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
      gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      this.targets.push({ tex, fb, w: a, h: b });
    }
  }
  into(place) { this.lines = place.lines; this.glyphs = place.glyphs; this.dots = place.dots; }
  begin() { this.into(this.live); this.lines.clear(); this.glyphs.clear(); this.dots.clear(); }

  // One vertex pair of a strand.  `first` starts a new strand.
  strand(x, y, z, tx, ty, tz, width, blur, r, g, b, a, first) {
    const L = this.lines; if (L.n + 2 > L.max) return;
    const d = L.data; let o = L.n * L.stride;
    for (let s = -1; s <= 1; s += 2) {
      d[o] = x; d[o + 1] = y; d[o + 2] = z; d[o + 3] = tx; d[o + 4] = ty; d[o + 5] = tz;
      d[o + 6] = s; d[o + 7] = width; d[o + 8] = blur; d[o + 9] = r; d[o + 10] = g; d[o + 11] = b; d[o + 12] = a; o += 13;
    }
    if (!first) L.quad(L.n - 2, L.n - 1, L.n, L.n + 1);
    L.n += 2;
  }
  // A glyph whose pen centre sits at (x,y,z); t = direction along the line, n = up.
  letter(ch, x, y, z, tx, ty, tz, nx, ny, nz, size, blur, r, g, b, a) {
    const G = this.glyphs, q = this.atlas.glyph(ch);
    if (!q || a < .004 || G.n + 4 > G.max) return;
    const d = G.data; let o = G.n * G.stride;
    for (let i = 0; i < 4; i++) {
      const ex = (i & 1 ? q.x1 : q.x0) * size, ey = (i & 2 ? q.y1 : q.y0) * size;
      d[o] = x + tx * ex + nx * ey; d[o + 1] = y + ty * ex + ny * ey; d[o + 2] = z + tz * ex + nz * ey;
      d[o + 3] = i & 1 ? q.u1 : q.u0; d[o + 4] = i & 2 ? q.v1 : q.v0; d[o + 5] = size; d[o + 6] = blur;
      d[o + 7] = r; d[o + 8] = g; d[o + 9] = b; d[o + 10] = a; o += 11;
    }
    G.quad(G.n, G.n + 1, G.n + 2, G.n + 3); G.n += 4;
  }
  spot(x, y, z, radius, blur, r, g, b, a) {
    const D = this.dots; if (D.n + 1 > D.max) return;
    const d = D.data, o = D.n * D.stride;
    d[o] = x; d[o + 1] = y; d[o + 2] = z; d[o + 3] = radius; d[o + 4] = blur; d[o + 5] = r; d[o + 6] = g; d[o + 7] = b; d[o + 8] = a; D.n++;
  }

  end({ vp, focal, focus, aperture, glow, time, drift, memory, fade, view, sharp = 0 }) {
    const gl = this.gl, T = this.targets;
    gl.bindFramebuffer(gl.FRAMEBUFFER, T[0].fb); gl.viewport(0, 0, this.w, this.h);
    gl.clearColor(0, 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT);
    gl.disable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE); gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE);
    const shown = (layer) => layer.chunks.filter(c => c.box[0] < view[1] && c.box[1] > view[0] && c.box[2] < view[3] && c.box[3] > view[2]), still = shown(this.still), past = shown(this.past);
    for (const [prog, batch, gain, mode] of [[this.dot, this.live.dots, 1, gl.POINTS], ...past.map(c => [this.dot, c.dots, fade, gl.POINTS]),
      ...still.map(c => [this.dot, c.dots, memory, gl.POINTS]), ...still.map(c => [this.ribbon, c.lines, memory]), ...past.map(c => [this.ribbon, c.lines, fade]), [this.ribbon, this.live.lines, 1],
      ...still.map(c => [this.text, c.glyphs, memory]), ...past.map(c => [this.text, c.glyphs, fade]), [this.text, this.live.glyphs, 1]]) {
      gl.useProgram(prog.p);
      gl.uniformMatrix4fv(prog.u.uVP, false, vp); gl.uniform2f(prog.u.uRes, this.w, this.h);
      gl.uniform1f(prog.u.uPx, focal * this.h * .5); gl.uniform1f(prog.u.uFocus, focus); gl.uniform1f(prog.u.uAperture, aperture); gl.uniform1f(prog.u.uSharp, sharp); if (prog.u.uGain) gl.uniform1f(prog.u.uGain, gain);
      if (prog === this.text) { gl.uniform1f(prog.u.uSpreadEm, this.atlas.spreadEm); gl.uniform1f(prog.u.uDisc, 2 * this.atlas.pad / this.atlas.size); gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.atlas.tex); gl.uniform1i(prog.u.uAtlas, 0); }
      batch.draw(mode);
    }
    gl.disable(gl.BLEND); gl.bindVertexArray(this.empty); gl.activeTexture(gl.TEXTURE0);
    gl.useProgram(this.down.p); gl.uniform1i(this.down.u.uTex, 0);
    for (let i = 1; i < T.length; i++) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, T[i].fb); gl.viewport(0, 0, T[i].w, T[i].h);
      gl.bindTexture(gl.TEXTURE_2D, T[i - 1].tex); gl.uniform2f(this.down.u.uTexel, 1 / T[i - 1].w, 1 / T[i - 1].h);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    gl.useProgram(this.up.p); gl.uniform1i(this.up.u.uTex, 0); gl.enable(gl.BLEND);
    for (let i = T.length - 1; i > 1; i--) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, T[i - 1].fb); gl.viewport(0, 0, T[i - 1].w, T[i - 1].h);
      gl.bindTexture(gl.TEXTURE_2D, T[i].tex); gl.uniform2f(this.up.u.uTexel, .5 / T[i].w, .5 / T[i].h); gl.uniform1f(this.up.u.uGain, .62);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    gl.disable(gl.BLEND); gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, this.w, this.h);
    gl.useProgram(this.grade.p); const u = this.grade.u;
    gl.uniform1i(u.uScene, 0); gl.uniform1i(u.uBloom, 1); gl.uniform2f(u.uRes, this.w, this.h); gl.uniform2f(u.uDrift, drift[0], drift[1]);
    gl.uniform1f(u.uGlow, glow); gl.uniform1f(u.uTime, time);
    gl.bindTexture(gl.TEXTURE_2D, T[0].tex); gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, T[1].tex); gl.activeTexture(gl.TEXTURE0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);
  }
}

// ---------------------------------------------------------------------- maths
// World point -> [x, y] as fractions of the window (0..1 from the top left), or null behind the camera.
export function project(vp, x, y, z) {
  const w = vp[3] * x + vp[7] * y + vp[11] * z + vp[15]; if (w < .6) return null;
  return [.5 + .5 * (vp[0] * x + vp[4] * y + vp[8] * z + vp[12]) / w, .5 - .5 * (vp[1] * x + vp[5] * y + vp[9] * z + vp[13]) / w];
}
export function viewProjection(eye, yaw, pitch, focal, aspect) {
  const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
  const r = [cy, 0, -sy], u = [sy * sp, cp, cy * sp], b = [sy * cp, -sp, cy * cp];     // camera looks along -b
  const dot = (a) => -(a[0] * eye[0] + a[1] * eye[1] + a[2] * eye[2]);
  const n = .5, f = 6000, A = (f + n) / (n - f), B = 2 * f * n / (n - f), fx = focal / aspect;
  const tr = dot(r), tu = dot(u), tb = dot(b);
  return new Float32Array([
    fx * r[0], focal * u[0], A * b[0], -b[0],
    fx * r[1], focal * u[1], A * b[1], -b[1],
    fx * r[2], focal * u[2], A * b[2], -b[2],
    fx * tr, focal * tu, A * tb + B, -tb]);
}
