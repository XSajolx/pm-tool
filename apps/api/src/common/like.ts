/**
 * An ILIKE "contains" pattern that treats the user's text literally: `%`, `_`
 * and the escape character `\` itself are escaped (Postgres' default LIKE escape is `\`).
 */
export function likeContains(text: string) {
  return `%${text.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
}
