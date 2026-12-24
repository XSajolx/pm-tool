const graphemes = (word: string): string[] =>
  typeof Intl !== "undefined" && "Segmenter" in Intl ? [...new Intl.Segmenter().segment(word)].map((s) => s.segment) : [...word];

/** Up to two initials. Whole characters, so an emoji or accented name never leaves a broken half; emoji are skipped when the name has letters. */
export function initialsOf(name: string | null | undefined): string {
  const words = (name ?? "").split(/\s+/).filter(Boolean);
  const lettered = words.filter((w) => /^[\p{L}\p{N}]/u.test(w));
  return (lettered.length ? lettered : words).slice(0, 2).map((w) => graphemes(w)[0]).join("").toUpperCase() || "?";
}
