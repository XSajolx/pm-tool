/** Workspace slugs (organizations_slug_uq): derived from the name, unique across all workspaces. */

type PgError = { code?: string; constraint_name?: string; constraint?: string; message?: string; cause?: unknown };

/** The slug base for a workspace name: lower-case words joined by "-", at most 48 chars. */
export function slugBase(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 48) || "workspace"
  );
}

/**
 * True when a DB error is a unique-key clash on the workspace slug: two workspaces with the same name were created at
 * the same moment, both saw the slug free, and this insert lost. The caller picks the next free slug and tries again.
 */
export function isSlugClash(e: unknown): boolean {
  let err = e as PgError | undefined;
  for (let i = 0; err && i < 4; i++, err = err.cause as PgError | undefined) {
    if (err.code === "23505") {
      const name = err.constraint_name ?? err.constraint ?? err.message ?? "";
      return name.includes("organizations_slug_uq");
    }
  }
  return false;
}
