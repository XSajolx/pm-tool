import { inflateSync } from "node:zlib";

/** A decoded image as 8-bit RGB, already composited over white (so a PDF needs no soft mask). */
export interface RgbImage {
  width: number;
  height: number;
  rgb: Buffer;
}

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const CHANNELS: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
/**
 * Large enough for any drawn signature (a wide pad at 2x DPR is under 1M); stops a crafted file
 * from asking for gigabytes. Inflate is capped at exactly what these dimensions need, so a tiny
 * IDAT can't expand into a decompression bomb either (the signer is outside the workspace).
 */
const MAX_PIXELS = 2_000_000;

function paeth(a: number, b: number, c: number) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

/**
 * Decode a PNG (8-bit, non-interlaced; grey, RGB, palette, grey+alpha or RGBA,
 * the formats a canvas exports) to RGB over white. Null when it can't.
 */
export function decodePng(bytes: Buffer): RgbImage | null {
  try {
    if (bytes.length < 8 || !bytes.subarray(0, 8).equals(SIGNATURE)) return null;
    let width = 0;
    let height = 0;
    let depth = 0;
    let type = -1;
    let interlace = 0;
    let palette: Buffer | null = null;
    let trns: Buffer | null = null;
    const idat: Buffer[] = [];
    for (let at = 8; at + 8 <= bytes.length; ) {
      const len = bytes.readUInt32BE(at);
      const kind = bytes.toString("latin1", at + 4, at + 8);
      const data = bytes.subarray(at + 8, at + 8 + len);
      if (kind === "IHDR") {
        width = data.readUInt32BE(0);
        height = data.readUInt32BE(4);
        depth = data[8]!;
        type = data[9]!;
        interlace = data[12]!;
      } else if (kind === "PLTE") palette = data;
      else if (kind === "tRNS") trns = data;
      else if (kind === "IDAT") idat.push(data);
      else if (kind === "IEND") break;
      at += 12 + len;
    }
    const channels = CHANNELS[type];
    if (!channels || depth !== 8 || interlace !== 0 || !width || !height || width * height > MAX_PIXELS) return null;
    if (type === 3 && !palette) return null;

    const stride = width * channels;
    const expected = height * (stride + 1);
    // Throws (→ null) once the output would pass what the header declared.
    const raw = inflateSync(Buffer.concat(idat), { maxOutputLength: expected });
    if (raw.length < expected) return null;
    const px = Buffer.alloc(height * stride);
    for (let y = 0; y < height; y++) {
      const filter = raw[y * (stride + 1)]!;
      const src = y * (stride + 1) + 1;
      const row = y * stride;
      for (let x = 0; x < stride; x++) {
        const a = x >= channels ? px[row + x - channels]! : 0;
        const b = y > 0 ? px[row - stride + x]! : 0;
        const c = x >= channels && y > 0 ? px[row - stride + x - channels]! : 0;
        const v = raw[src + x]!;
        const pred = filter === 1 ? a : filter === 2 ? b : filter === 3 ? (a + b) >> 1 : filter === 4 ? paeth(a, b, c) : 0;
        px[row + x] = (v + pred) & 0xff;
      }
    }

    const rgb = Buffer.alloc(width * height * 3);
    const over = (v: number, alpha: number) => Math.round((v * alpha + 255 * (255 - alpha)) / 255);
    for (let i = 0; i < width * height; i++) {
      const p = i * channels;
      let r: number;
      let g: number;
      let b: number;
      let alpha = 255;
      if (type === 3) {
        const idx = px[p]!;
        r = palette![idx * 3] ?? 0;
        g = palette![idx * 3 + 1] ?? 0;
        b = palette![idx * 3 + 2] ?? 0;
        if (trns && idx < trns.length) alpha = trns[idx]!;
      } else if (type === 0 || type === 4) {
        r = g = b = px[p]!;
        if (type === 4) alpha = px[p + 1]!;
      } else {
        r = px[p]!;
        g = px[p + 1]!;
        b = px[p + 2]!;
        if (type === 6) alpha = px[p + 3]!;
      }
      rgb[i * 3] = over(r, alpha);
      rgb[i * 3 + 1] = over(g, alpha);
      rgb[i * 3 + 2] = over(b, alpha);
    }
    return { width, height, rgb };
  } catch {
    return null;
  }
}

/** The PNG bytes of a `data:image/png;base64,...` URL, or null. */
export function pngFromDataUrl(url: string | null | undefined): Buffer | null {
  const m = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(url ?? "");
  return m ? Buffer.from(m[1]!, "base64") : null;
}
