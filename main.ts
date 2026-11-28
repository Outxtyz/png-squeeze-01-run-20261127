// png-squeeze-01: squeeze a 1280x720 RGBA screenshot into the smallest lossless PNG.
// Per image: decode to RGBA, reduce the colour type to the theme (palette for at most
// 256 colours, grey, grey+alpha, RGB, RGB with one transparent colour, or RGBA), then
// try seven whole-image filterings — the five fixed PNG filters plus per-row
// minimum-entropy and minimum-absolute-difference picks — and keep the smallest
// zlib level-9 stream. A single fixed filter usually wins on screenshots because it
// keeps repeated rows byte-identical, so the LZ77 window matches across rows.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateSync, inflateSync, constants as zlibConstants } from 'node:zlib';

const WIDTH = 1280;
const HEIGHT = 720;

// CRC-32 (PNG, ISO 3309, polynomial 0xedb88320).
const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    table[n] = c;
  }
  return table;
})();

function crc32(bytes, start = 0, end = bytes.length) {
  let c = -1;
  for (let i = start; i < end; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

// Undo one PNG scanline filter. `row` holds the filtered bytes, `prev` the previous
// row's unfiltered bytes (all zero for the first row). Writes into `out`.
function unfilterRow(row, prev, bpp, filter, out) {
  const n = row.length;
  if (filter === 0) { out.set(row); return; }
  if (filter === 1) {
    for (let i = 0; i < n; i++) out[i] = (row[i] + (i >= bpp ? out[i - bpp] : 0)) & 255;
    return;
  }
  if (filter === 2) {
    for (let i = 0; i < n; i++) out[i] = (row[i] + prev[i]) & 255;
    return;
  }
  if (filter === 3) {
    for (let i = 0; i < n; i++) {
      const left = i >= bpp ? out[i - bpp] : 0;
      out[i] = (row[i] + ((left + prev[i]) >> 1)) & 255;
    }
    return;
  }
  for (let i = 0; i < n; i++) {
    const left = i >= bpp ? out[i - bpp] : 0;
    const up = prev[i];
    const upLeft = i >= bpp ? prev[i - bpp] : 0;
    out[i] = (row[i] + paeth(left, up, upLeft)) & 255;
  }
}

// Decode any PNG the contest reads (bit depth 8, colour types 0/2/3/4/6,
// non-interlaced) into RGBA bytes.
function decodePng(buf) {
  const sig = [137, 80, 78, 71, 13, 10, 26, 10];
  for (let i = 0; i < 8; i++) if (buf[i] !== sig[i]) throw new Error('bad PNG signature');
  let pos = 8;
  let width = 0, height = 0, bitDepth = 0, colorType = 0, interlace = 0;
  let palette = null;
  let trns = null;
  const idat = [];
  let seenIhdr = false, seenIend = false;
  while (pos + 8 <= buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString('ascii', pos + 4, pos + 8);
    const data = buf.subarray(pos + 8, pos + 8 + len);
    const crc = buf.readUInt32BE(pos + 8 + len);
    if (crc32(buf, pos + 4, pos + 8 + len) !== crc) throw new Error(`bad CRC in ${type}`);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0); height = data.readUInt32BE(4);
      bitDepth = data[8]; colorType = data[9];
      if (data[10] !== 0 || data[11] !== 0) throw new Error('unsupported compression/filter method');
      interlace = data[12];
      seenIhdr = true;
    } else if (type === 'PLTE') {
      palette = Buffer.from(data);
    } else if (type === 'tRNS') {
      trns = Buffer.from(data);
    } else if (type === 'IDAT') {
      idat.push(data);
    } else if (type === 'IEND') {
      seenIend = true;
      break;
    } else {
      throw new Error(`unexpected chunk ${type}`);
    }
    pos += 12 + len;
  }
  if (!seenIhdr || !seenIend) throw new Error('missing IHDR/IEND');
  if (bitDepth !== 8 || interlace !== 0) throw new Error('only bit depth 8, non-interlaced');
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[colorType];
  if (!channels) throw new Error(`unsupported colour type ${colorType}`);
  if (width !== WIDTH || height !== HEIGHT) throw new Error(`unexpected size ${width}x${height}`);
  const raw = inflateSync(Buffer.concat(idat));
  const rowBytes = width * channels;
  if (raw.length !== height * (rowBytes + 1)) throw new Error('bad IDAT length');
  const rgba = Buffer.alloc(width * height * 4);
  const prev = Buffer.alloc(rowBytes);
  const cur = Buffer.alloc(rowBytes);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (rowBytes + 1)];
    const row = raw.subarray(y * (rowBytes + 1) + 1, (y + 1) * (rowBytes + 1));
    unfilterRow(row, prev, channels, filter, cur);
    const o = y * width * 4;
    if (colorType === 6) {
      rgba.set(cur, o);
    } else if (colorType === 2) {
      for (let x = 0, i = 0; x < width; x++, i += 3) {
        rgba[o + x * 4] = cur[i]; rgba[o + x * 4 + 1] = cur[i + 1];
        rgba[o + x * 4 + 2] = cur[i + 2]; rgba[o + x * 4 + 3] = 255;
      }
    } else if (colorType === 0) {
      for (let x = 0; x < width; x++) {
        const g = cur[x];
        rgba[o + x * 4] = g; rgba[o + x * 4 + 1] = g;
        rgba[o + x * 4 + 2] = g; rgba[o + x * 4 + 3] = 255;
      }
    } else if (colorType === 4) {
      for (let x = 0, i = 0; x < width; x++, i += 2) {
        const g = cur[i];
        rgba[o + x * 4] = g; rgba[o + x * 4 + 1] = g;
        rgba[o + x * 4 + 2] = g; rgba[o + x * 4 + 3] = cur[i + 1];
      }
    } else {
      if (!palette) throw new Error('palette colour type without PLTE');
      for (let x = 0; x < width; x++) {
        const idx = cur[x];
        const p = idx * 3;
        if (p + 2 >= palette.length) throw new Error('palette index out of range');
        rgba[o + x * 4] = palette[p]; rgba[o + x * 4 + 1] = palette[p + 1];
        rgba[o + x * 4 + 2] = palette[p + 2];
        rgba[o + x * 4 + 3] = trns && idx < trns.length ? trns[idx] : 255;
      }
    }
    cur.copy(prev);
  }
  return rgba;
}

// Analyse the RGBA image and pick the smallest exact representation. Colours are
// keyed as r*2^24 + g*2^16 + b*2^8 + a. The distinct-colour table is capped: once
// it passes 256 entries the image cannot be a palette image, so tracking stops.
function analyse(rgba) {
  const seen = new Map();
  const palette = [];
  let allOpaque = true;
  let allGrey = true;
  let transRgb = new Map();
  let transRgbBad = false;
  let transGrey = new Map();
  let transGreyBad = false;
  for (let i = 0; i < rgba.length; i += 4) {
    const r = rgba[i], g = rgba[i + 1], b = rgba[i + 2], a = rgba[i + 3];
    if (seen.size <= 256) {
      const key = r * 16777216 + g * 65536 + b * 256 + a;
      if (!seen.has(key)) {
        seen.set(key, palette.length);
        palette.push(key);
      }
    }
    if (a !== 255) allOpaque = false;
    if (r !== g || g !== b) allGrey = false;
    if (a !== 255) {
      const rgb = r * 65536 + g * 256 + b;
      if (transRgb.size === 0) transRgb.set(rgb, a);
      else if (!transRgb.has(rgb) || transRgb.get(rgb) !== a) transRgbBad = true;
      if (a !== 0) transRgbBad = true;
      if (transGrey.size === 0) transGrey.set(r, a);
      else if (!transGrey.has(r) || transGrey.get(r) !== a) transGreyBad = true;
      if (a !== 0) transGreyBad = true;
    }
  }
  // Order a palette by luminance so neighbouring colours get neighbouring
  // indices: a smooth gradient then filters like a grey image instead of
  // random-looking bytes. Rebuild the colour->index map to match.
  if (palette.length <= 256 && seen.size <= 256) {
    const lum = (key) => {
      const r = Math.floor(key / 16777216);
      const g = Math.floor(key / 65536) % 256;
      const b = Math.floor(key / 256) % 256;
      return r * 299 + g * 587 + b * 114;
    };
    palette.sort((a, b) => lum(a) - lum(b) || a - b);
    seen.clear();
    palette.forEach((key, idx) => seen.set(key, idx));
  }
  let rep;
  if (palette.length <= 256 && seen.size <= 256) {
    rep = { type: 3, palette };
  } else if (allGrey && !transGreyBad && transGrey.size === 1 && !greyAppearsOpaque(rgba, [...transGrey.keys()][0])) {
    rep = { type: 0, trnsGrey: [...transGrey.keys()][0] };
  } else if (allGrey && allOpaque) {
    rep = { type: 0 };
  } else if (allGrey) {
    rep = { type: 4 };
  } else if (!transRgbBad && transRgb.size === 1 && !rgbAppearsOpaque(rgba, [...transRgb.keys()][0])) {
    rep = { type: 2, trnsRgb: [...transRgb.keys()][0] };
  } else if (allOpaque) {
    rep = { type: 2 };
  } else {
    rep = { type: 6 };
  }
  return { rep, seen };
}

// Second-pass checks for the single-transparent-colour shortcuts: the value must
// never appear opaque, or marking it transparent would change opaque pixels.
function greyAppearsOpaque(rgba, grey) {
  for (let i = 0; i < rgba.length; i += 4) {
    if (rgba[i] === grey && rgba[i + 3] === 255) return true;
  }
  return false;
}

function rgbAppearsOpaque(rgba, rgb) {
  const r = (rgb / 65536) & 255, g = (rgb / 256) & 255, b = rgb & 255;
  for (let i = 0; i < rgba.length; i += 4) {
    if (rgba[i] === r && rgba[i + 1] === g && rgba[i + 2] === b && rgba[i + 3] === 255) return true;
  }
  return false;
}

// Pack the RGBA pixels into the chosen representation's sample bytes.
function buildPixels(rgba, rep, seen) {
  const npix = rgba.length / 4;
  const bpp = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[rep.type];
  const data = Buffer.alloc(npix * bpp);
  if (rep.type === 3) {
    for (let i = 0, j = 0; i < rgba.length; i += 4, j++) {
      data[j] = seen.get(rgba[i] * 16777216 + rgba[i + 1] * 65536 + rgba[i + 2] * 256 + rgba[i + 3]);
    }
  } else if (rep.type === 0) {
    for (let i = 0, j = 0; i < rgba.length; i += 4, j++) data[j] = rgba[i];
  } else if (rep.type === 4) {
    for (let i = 0, j = 0; i < rgba.length; i += 4, j += 2) { data[j] = rgba[i]; data[j + 1] = rgba[i + 3]; }
  } else if (rep.type === 2) {
    for (let i = 0, j = 0; i < rgba.length; i += 4, j += 3) {
      data[j] = rgba[i]; data[j + 1] = rgba[i + 1]; data[j + 2] = rgba[i + 2];
    }
  } else {
    data.set(rgba);
  }
  return { data, bpp };
}

// Apply one PNG filter to a row. `out` receives the filtered bytes.
function filterRow(row, prev, bpp, filter, out) {
  const n = row.length;
  if (filter === 0) { out.set(row); return; }
  if (filter === 1) {
    for (let i = 0; i < n; i++) out[i] = (row[i] - (i >= bpp ? row[i - bpp] : 0)) & 255;
    return;
  }
  if (filter === 2) {
    for (let i = 0; i < n; i++) out[i] = (row[i] - prev[i]) & 255;
    return;
  }
  if (filter === 3) {
    for (let i = 0; i < n; i++) {
      const left = i >= bpp ? row[i - bpp] : 0;
      out[i] = (row[i] - ((left + prev[i]) >> 1)) & 255;
    }
    return;
  }
  for (let i = 0; i < n; i++) {
    const left = i >= bpp ? row[i - bpp] : 0;
    const up = prev[i];
    const upLeft = i >= bpp ? prev[i - bpp] : 0;
    out[i] = (row[i] - paeth(left, up, upLeft)) & 255;
  }
}

function entropyCost(buf) {
  const hist = new Int32Array(256);
  for (let i = 0; i < buf.length; i++) hist[buf[i]]++;
  let ent = 0;
  for (let v = 0; v < 256; v++) {
    if (hist[v]) {
      const p = hist[v] / buf.length;
      ent -= p * Math.log2(p);
    }
  }
  return ent;
}

function sadCost(buf) {
  let s = 0;
  for (let i = 0; i < buf.length; i++) {
    const v = buf[i];
    s += v > 127 ? 256 - v : v;
  }
  return s;
}

// Filter the whole image with one strategy: 'fixed0'..'fixed4' (one filter for
// every row), 'ent' (per-row minimum zero-order entropy) or 'sad' (per-row
// minimum sum of absolute signed bytes). Returns the filtered scanlines, each
// row prefixed by its filter byte.
function filterImage(data, bpp, mode) {
  const rowBytes = WIDTH * bpp;
  const out = Buffer.alloc(HEIGHT * (rowBytes + 1));
  const prev = Buffer.alloc(rowBytes);
  const scratch = [
    Buffer.alloc(rowBytes), Buffer.alloc(rowBytes), Buffer.alloc(rowBytes),
    Buffer.alloc(rowBytes), Buffer.alloc(rowBytes),
  ];
  const fixed = mode.startsWith('fixed') ? Number(mode.slice(5)) : -1;
  for (let y = 0; y < HEIGHT; y++) {
    const row = data.subarray(y * rowBytes, (y + 1) * rowBytes);
    let best = fixed;
    if (fixed < 0) {
      let bestScore = Infinity;
      const cost = mode === 'ent' ? entropyCost : sadCost;
      for (let f = 0; f < 5; f++) {
        filterRow(row, prev, bpp, f, scratch[f]);
        const s = cost(scratch[f]);
        if (s < bestScore) { bestScore = s; best = f; }
      }
    }
    out[y * (rowBytes + 1)] = best;
    if (fixed < 0) {
      scratch[best].copy(out, y * (rowBytes + 1) + 1);
    } else {
      filterRow(row, prev, bpp, fixed, scratch[0]);
      scratch[0].copy(out, y * (rowBytes + 1) + 1);
    }
    row.copy(prev);
  }
  return out;
}

function chunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 'ascii');
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out, 4, 8 + data.length), 8 + data.length);
  return out;
}

// Write the strict PNG the contest reads: only IHDR/PLTE/tRNS/IDAT/IEND, one
// IDAT holding one zlib stream, bit depth 8, not interlaced.
function writePng(rep, zlibData) {
  const parts = [Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])];
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(WIDTH, 0);
  ihdr.writeUInt32BE(HEIGHT, 4);
  ihdr[8] = 8; ihdr[9] = rep.type; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  parts.push(chunk('IHDR', ihdr));
  if (rep.type === 3) {
    const plte = Buffer.alloc(rep.palette.length * 3);
    rep.palette.forEach((key, idx) => {
      plte[idx * 3] = Math.floor(key / 16777216);
      plte[idx * 3 + 1] = Math.floor(key / 65536) % 256;
      plte[idx * 3 + 2] = Math.floor(key / 256) % 256;
    });
    parts.push(chunk('PLTE', plte));
    const alphas = rep.palette.map((key) => key & 255);
    let last = -1;
    for (let i = alphas.length - 1; i >= 0; i--) {
      if (alphas[i] !== 255) { last = i; break; }
    }
    if (last >= 0) parts.push(chunk('tRNS', Buffer.from(alphas.slice(0, last + 1))));
  }
  if (rep.type === 0 && rep.trnsGrey !== undefined) {
    const t = Buffer.alloc(2);
    t.writeUInt16BE(rep.trnsGrey, 0);
    parts.push(chunk('tRNS', t));
  }
  if (rep.type === 2 && rep.trnsRgb !== undefined) {
    const t = Buffer.alloc(6);
    t.writeUInt16BE((rep.trnsRgb >> 16) & 255, 0);
    t.writeUInt16BE((rep.trnsRgb >> 8) & 255, 2);
    t.writeUInt16BE(rep.trnsRgb & 255, 4);
    parts.push(chunk('tRNS', t));
  }
  parts.push(chunk('IDAT', zlibData));
  parts.push(chunk('IEND', Buffer.alloc(0)));
  return Buffer.concat(parts);
}

// Squeeze one RGBA image into its smallest lossless PNG.
function squeeze(rgba) {
  const { rep, seen } = analyse(rgba);
  const { data, bpp } = buildPixels(rgba, rep, seen);
  const modes = ['fixed0', 'fixed1', 'fixed2', 'fixed3', 'fixed4', 'ent', 'sad'];
  let best = null;
  let bestFiltered = null;
  let bestSize = Infinity;
  for (const mode of modes) {
    const filtered = filterImage(data, bpp, mode);
    const comp = deflateSync(filtered, { level: 9 });
    if (comp.length < bestSize) {
      bestSize = comp.length;
      best = comp;
      bestFiltered = filtered;
    }
  }
  const alt = deflateSync(bestFiltered, { level: 9, strategy: zlibConstants.Z_FILTERED });
  if (alt.length < best.length) best = alt;
  const alt9 = deflateSync(bestFiltered, { level: 9, memLevel: 9 });
  if (alt9.length < best.length) best = alt9;
  return writePng(rep, best);
}

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
for (const id of readdirSync(I).sort()) {
  const rgba = decodePng(readFileSync(join(I, id, 'image.png')));
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'image.png'), squeeze(rgba));
}
