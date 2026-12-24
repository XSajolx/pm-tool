import { BadRequestException } from "@nestjs/common";
import type { z, ZodTypeAny } from "zod";

/** Zod parse that answers 400 with field errors (never a raw ZodError, which Nest turns into 500). */
export function parseOr400<S extends ZodTypeAny>(schema: S, value: unknown): z.output<S> {
  const r = schema.safeParse(value);
  if (!r.success) {
    const f = r.error.flatten();
    throw new BadRequestException({ message: "Validation failed", errors: { ...f.fieldErrors, ...(f.formErrors.length ? { _: f.formErrors } : {}) } });
  }
  return r.data;
}
