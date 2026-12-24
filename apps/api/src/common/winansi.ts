/** Punctuation the PDFs' built-in fonts have, at its WinAnsi code (these sit outside Latin-1). */
const WIN_ANSI: Record<string, number> = { "€": 0x80, "…": 0x85, "‘": 0x91, "’": 0x92, "“": 0x93, "”": 0x94, "•": 0x95, "–": 0x96, "—": 0x97, "™": 0x99, "Š": 0x8a, "š": 0x9a, "Ž": 0x8e, "ž": 0x9e, "Œ": 0x8c, "œ": 0x9c, "Ÿ": 0x9f };

/** One PDF string literal's text. A letter the fonts lack falls back to its base letter (ś → s), else "?". */
export function pdfText(s: string): string {
  return [...s]
    .map((ch) => {
      if (/[\x20-\x7E\xA0-\xFF]/.test(ch)) return ch;
      if (WIN_ANSI[ch]) return String.fromCharCode(WIN_ANSI[ch]!);
      const base = ch.normalize("NFD")[0]!;
      return /[\x20-\x7E]/.test(base) ? base : ({ ł: "l", Ł: "L", đ: "d", Đ: "D", ı: "i" }[ch] ?? "?");
    })
    .join("")
    .replace(/\\/g, "\\\\")
    .replace(/\(/g, "\\(")
    .replace(/\)/g, "\\)");
}
