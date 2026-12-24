/** Short human keys for tasks ("PM-142"), unique per organization (tasks_org_reference_uq). */
export const TASK_REFERENCE_PREFIX = "PM";

/** The next reference after the highest number already used in the org (null = none yet). */
export function nextTaskReference(maxUsed: number | null | undefined): string {
  return `${TASK_REFERENCE_PREFIX}-${(maxUsed ?? 0) + 1}`;
}

type PgError = { code?: string; constraint_name?: string; constraint?: string; message?: string; cause?: unknown };

/** True when a DB error is a unique-key clash on the per-org task reference. */
export function isReferenceClash(e: unknown): boolean {
  let err = e as PgError | undefined;
  for (let i = 0; err && i < 4; i++, err = err.cause as PgError | undefined) {
    if (err.code === "23505") {
      const name = err.constraint_name ?? err.constraint ?? err.message ?? "";
      return name.includes("tasks_org_reference_uq");
    }
  }
  return false;
}
