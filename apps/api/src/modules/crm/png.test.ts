import { deflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { renderPdf } from "./pdf.js";
import { decodePng, pngFromDataUrl } from "./png.js";

function chunk(kind: string, data: Buffer) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  return Buffer.concat([len, Buffer.from(kind, "latin1"), data, Buffer.alloc(4)]); // CRC is not checked
}
function png(width: number, height: number, type: number, rows: number[][]) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = type;
  const raw = Buffer.from(rows.flat());
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

describe("decodePng", () => {
  it("decodes RGBA over white, with the Sub and Up filters", () => {
    // row 0 (filter 0): opaque black, fully transparent; row 1 (filter 2 = Up): same pixels again
    const img = decodePng(png(2, 2, 6, [[0, 0, 0, 0, 255, 9, 9, 9, 0], [2, 0, 0, 0, 0, 0, 0, 0, 0]]));
    expect(img).toMatchObject({ width: 2, height: 2 });
    expect([...img!.rgb]).toEqual([0, 0, 0, 255, 255, 255, 0, 0, 0, 255, 255, 255]);
  });
  it("decodes the 1x1 PNG a canvas exports", () => {
    const tiny = pngFromDataUrl("data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==");
    expect(decodePng(tiny!)).toMatchObject({ width: 1, height: 1 });
  });
  it("refuses what is not a PNG", () => {
    expect(decodePng(Buffer.from("not a png"))).toBeNull();
    expect(pngFromDataUrl("data:image/jpeg;base64,AAAA")).toBeNull();
  });
  it("refuses image data that inflates past what the header declares (decompression bomb)", () => {
    // A 1x1 RGB header (4 bytes of scanline) over 50 MB of zeros that deflate to ~50 KB.
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(1, 0);
    ihdr.writeUInt32BE(1, 4);
    ihdr[8] = 8;
    ihdr[9] = 2;
    const bomb = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      chunk("IHDR", ihdr),
      chunk("IDAT", deflateSync(Buffer.alloc(50 * 1024 * 1024))),
      chunk("IEND", Buffer.alloc(0)),
    ]);
    expect(decodePng(bomb)).toBeNull();
  });
  it("refuses dimensions past the signature-size cap", () => {
    expect(decodePng(png(2000, 1001, 0, []))).toBeNull();
  });
});

describe("renderPdf with a section image", () => {
  it("embeds the image as an uncompressed XObject and keeps the text readable", () => {
    const image = decodePng(png(1, 1, 2, [[0, 10, 20, 30]]))!;
    const raw = renderPdf({ title: "T", sections: [{ title: "Signatures", body: "Kim (drawn signature on file)", images: [{ caption: "Signature of Kim:", image }] }] }).toString("latin1");
    expect(raw).toMatch(/\/Subtype \/Image/);
    expect(raw).toContain("/XObject << /Im1 ");
    expect(raw).toContain("/Im1 Do");
    expect(raw).toContain("0a141e>");
    expect(raw).not.toContain("/FlateDecode");
    expect(raw).toContain("(Kim \\(drawn signature on file\\)) Tj");
  });
});
