"use strict";
// qr.js: CS.qr(text, {size, label}) -> an <svg> with the QR code of a text (a link, a connection key). Made in the browser:
// no library, no network, so it works on the venue LAN and in the Client. Always black on white with the full 4-module
// margin, whatever the theme: cameras need that. ISO/IEC 18004, byte mode, error correction M (up to 15% of it can be dirty
// or covered), versions 1-20 (up to 666 bytes; an invite link of 200 characters is version 10).
window.CS = window.CS || { routes: {}, globalRoutes: {}, navItems: [] };     // may load before app.js
(function () {
  // per version (index 0 = version 1), level M: error-correction bytes per block, number of blocks
  const EC = [10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26];
  const BLOCKS = [1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16];
  const align = v => {                      // centres of the small alignment squares along one side
    if (v === 1) return [];
    const n = Math.floor(v / 7) + 2, last = v * 4 + 10, step = Math.ceil((last - 6) / (n - 1) / 2) * 2, out = [6];
    for (let i = n - 2; i >= 0; i--) out.push(last - i * step);
    return out;
  };
  /** modules left for data and error correction once the fixed patterns are drawn */
  const room = v => { const n = v * 4 + 17, a = align(v).length; return n * n - 3 * 64 - 31 - 2 * (n - 16) - (a ? (a * a - 3) * 25 - 2 * (a - 2) * 5 : 0) - (v >= 7 ? 36 : 0); };

  // GF(256) arithmetic for the Reed-Solomon bytes
  const EXP = new Uint8Array(512), LOG = new Uint8Array(256);
  for (let i = 0, x = 1; i < 255; i++) { EXP[i] = EXP[i + 255] = x; LOG[x] = i; x = x << 1 ^ (x & 128 ? 0x11d : 0); }
  const mul = (a, b) => a && b ? EXP[LOG[a] + LOG[b]] : 0;
  function ecBytes(data, n) {
    let gen = [1];
    for (let i = 0; i < n; i++) { const g = gen.concat(0); gen.forEach((c, j) => { g[j + 1] ^= mul(c, EXP[i]); }); gen = g; }
    const rem = new Uint8Array(n);
    for (const d of data) { const f = d ^ rem[0]; rem.copyWithin(0, 1); rem[n - 1] = 0; for (let j = 0; j < n; j++) rem[j] ^= mul(gen[j + 1], f); }
    return rem;
  }

  /** text -> all codewords in the order they are drawn, and the version they need */
  function codewords(text) {
    const bytes = new TextEncoder().encode(text);
    let v = 1, total, cap;
    for (; ; v++) {
      if (v > EC.length) throw new Error("too long for a QR code");
      total = room(v) >> 3; cap = total - EC[v - 1] * BLOCKS[v - 1];
      if (4 + (v < 10 ? 8 : 16) + bytes.length * 8 <= cap * 8) break;
    }
    const bits = [], put = (x, n) => { for (let i = n - 1; i >= 0; i--) bits.push(x >> i & 1); };
    put(4, 4); put(bytes.length, v < 10 ? 8 : 16); bytes.forEach(b => put(b, 8));
    put(0, Math.min(4, cap * 8 - bits.length)); while (bits.length % 8) bits.push(0);
    const data = []; for (let i = 0; i < bits.length; i += 8) data.push(parseInt(bits.slice(i, i + 8).join(""), 2));
    for (let p = 0xec; data.length < cap; p ^= 0xec ^ 0x11) data.push(p);
    // split into blocks (the later ones may be a byte longer), add error correction, interleave
    const nb = BLOCKS[v - 1], short = Math.floor(cap / nb), longs = cap % nb, blocks = [];
    for (let i = 0, at = 0; i < nb; i++) { const n = short + (i >= nb - longs ? 1 : 0), d = data.slice(at, at += n); blocks.push({ d, e: ecBytes(d, EC[v - 1]) }); }
    const out = [];
    for (let i = 0; i <= short; i++) blocks.forEach(b => { if (i < b.d.length) out.push(b.d[i]); });
    for (let i = 0; i < EC[v - 1]; i++) blocks.forEach(b => out.push(b.e[i]));
    return { v, out };
  }

  const MASKS = [(x, y) => (x + y) % 2, (x, y) => y % 2, x => x % 3, (x, y) => (x + y) % 3, (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2,
    (x, y) => x * y % 2 + x * y % 3, (x, y) => (x * y % 2 + x * y % 3) % 2, (x, y) => ((x + y) % 2 + x * y % 3) % 2];
  const bch = (x, poly, n) => { let r = x << n; for (let i = 20; i >= n; i--) if (r >> i & 1) r ^= poly << (i - n); return x << n | r; };

  /** -> rows of 0 / 1 (1 = black) */
  function matrix(text) {
    const { v, out } = codewords(text), n = v * 4 + 17;
    const m = Array.from({ length: n }, () => new Int8Array(n).fill(-1));                    // -1 = free for data
    const set = (x, y, on) => { if (x >= 0 && y >= 0 && x < n && y < n) m[y][x] = on ? 1 : 0; };
    for (let i = 8; i < n - 8; i++) { set(i, 6, i % 2 === 0); set(6, i, i % 2 === 0); }         // timing lines
    for (const [cx, cy] of [[3, 3], [n - 4, 3], [3, n - 4]])                                    // the three big corners, with their white edge
      for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) { const r = Math.max(Math.abs(dx), Math.abs(dy)); set(cx + dx, cy + dy, r !== 2 && r !== 4); }
    const al = align(v), last = al.length - 1;
    al.forEach((cy, i) => al.forEach((cx, j) => {
      if ((i === 0 && j === 0) || (i === 0 && j === last) || (i === last && j === 0)) return;
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) set(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
    }));
    if (v >= 7) { const b = bch(v, 0x1f25, 12); for (let i = 0; i < 18; i++) { const on = b >> i & 1, a = n - 11 + i % 3, c = Math.floor(i / 3); set(a, c, on); set(c, a, on); } }
    const format = k => {                                                                      // level M (00) and the mask number, twice
      const b = bch(k, 0x537, 10) ^ 0x5412, bit = i => b >> i & 1;
      for (let i = 0; i < 6; i++) set(8, i, bit(i));
      set(8, 7, bit(6)); set(8, 8, bit(7)); set(7, 8, bit(8));
      for (let i = 9; i < 15; i++) set(14 - i, 8, bit(i));
      for (let i = 0; i < 8; i++) set(n - 1 - i, 8, bit(i));
      for (let i = 8; i < 15; i++) set(8, n - 15 + i, bit(i));
      set(8, n - 8, 1);
    };
    format(0);
    const cells = [];                       // the free modules in reading order: two columns at a time, right to left, up and down
    for (let r = n - 1, up = true; r > 0; r -= 2, up = !up) {
      if (r === 6) r = 5;
      for (let i = 0; i < n; i++) for (const x of [r, r - 1]) { const y = up ? n - 1 - i : i; if (m[y][x] < 0) cells.push([x, y]); }
    }
    cells.forEach(([x, y], i) => { m[y][x] = i >> 3 < out.length ? out[i >> 3] >> (7 - i % 8) & 1 : 0; });
    // the mask with the lowest penalty (fewest runs, blocks and look-alike corners) reads best
    let best = null;
    for (let k = 0; k < 8; k++) {
      cells.forEach(([x, y]) => { if (!MASKS[k](x, y)) m[y][x] ^= 1; });
      format(k);
      const p = penalty(m, n);
      if (!best || p < best.p) best = { p, m: m.map(r => Array.from(r)) };
      cells.forEach(([x, y]) => { if (!MASKS[k](x, y)) m[y][x] ^= 1; });
    }
    return best.m;
  }
  function penalty(m, n) {
    let p = 0, dark = 0;
    const line = get => {
      let run = 0, prev = -1, s = "";
      for (let i = 0; i < n; i++) { const c = get(i); s += c; if (c === prev) { run++; if (run === 5) p += 3; else if (run > 5) p++; } else { prev = c; run = 1; } }
      for (const look of ["10111010000", "00001011101"]) for (let i = s.indexOf(look); i >= 0; i = s.indexOf(look, i + 1)) p += 40;
    };
    for (let i = 0; i < n; i++) { line(j => m[i][j]); line(j => m[j][i]); }
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
      dark += m[y][x];
      if (x && y && m[y][x] === m[y][x - 1] && m[y][x] === m[y - 1][x] && m[y][x] === m[y - 1][x - 1]) p += 3;
    }
    return p + 10 * Math.floor(Math.abs(dark * 20 / (n * n) - 10));
  }

  CS.qr = (text, opts = {}) => {
    const m = matrix(String(text)), n = m.length + 8, NS = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(NS, "svg"), size = opts.size || 220;
    for (const [k, v] of Object.entries({ viewBox: `0 0 ${n} ${n}`, width: size, height: size, role: "img", "aria-label": opts.label || "QR code", "shape-rendering": "crispEdges", class: "qr" })) svg.setAttribute(k, v);
    let d = "";
    m.forEach((row, y) => { for (let x = 0; x < row.length; x++) if (row[x]) { let w = 1; while (row[x + w]) w++; d += `M${x + 4} ${y + 4}h${w}v1h-${w}z`; x += w; } });
    for (const [tag, at] of [["rect", { width: n, height: n, fill: "#fff" }], ["path", { d, fill: "#000" }]]) {
      const el = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(at)) el.setAttribute(k, v); svg.appendChild(el);
    }
    return svg;
  };
  CS.qr.matrix = matrix;
})();
