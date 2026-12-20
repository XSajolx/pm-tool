import { eq } from "drizzle-orm";
import type { DB } from "../db/index.js";
import { organizations } from "../db/schema.js";
import { DEFAULT_TIME_ZONE } from "./workspace-time.js";

/** The workspace's timezone (organizations.timezone), for day and week boundaries in time tracking. */
export async function orgTimeZone(db: DB, orgId: string): Promise<string> {
  const org = await db.query.organizations.findFirst({ where: eq(organizations.id, orgId), columns: { timezone: true } });
  return org?.timezone ?? DEFAULT_TIME_ZONE;
}
