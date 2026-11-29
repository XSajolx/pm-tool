import { BadRequestException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import { INTEGRATION_SCOPES, INTEGRATION_STORE, type IntegrationContext, type IntegrationScope, type IntegrationStore, type IntegrationTokenRow } from "./integration-api.types.js";

/** Prefix makes leaked tokens greppable by secret scanners. */
export const TOKEN_PREFIX = "orbit_it_";
/** last_used_at is written at most this often per token. */
export const TOUCH_INTERVAL_MS = 60_000;

export const createTokenSchema = z.object({
  name: z.string().trim().min(1).max(120),
  scopes: z.array(z.enum(INTEGRATION_SCOPES)).min(1).max(INTEGRATION_SCOPES.length),
  project_ids: z.array(z.string().uuid()).min(1).max(200).nullable().optional(),
});
export type CreateTokenDto = z.infer<typeof createTokenSchema>;

export function hashToken(plaintext: string) {
  return createHash("sha256").update(plaintext, "utf8").digest("hex");
}

/** The public view of a token: never the hash, never the plaintext. */
export function shapeToken(t: IntegrationTokenRow) {
  return {
    id: t.id,
    name: t.name,
    scopes: t.scopes,
    project_ids: t.projectIds,
    created_by: t.createdById,
    created_at: t.createdAt.toISOString(),
    last_used_at: t.lastUsedAt?.toISOString() ?? null,
    revoked_at: t.revokedAt?.toISOString() ?? null,
  };
}

@Injectable()
export class IntegrationTokensService {
  constructor(@Inject(INTEGRATION_STORE) private readonly store: IntegrationStore) {}

  /** Returns the plaintext token exactly once; only its sha256 is stored. */
  async create(orgId: string, userId: string, dto: CreateTokenDto) {
    const projectIds = dto.project_ids ? [...new Set(dto.project_ids)] : null;
    // Creating projects cannot be limited to existing projects, so the scope needs a workspace-wide token.
    if (projectIds && dto.scopes.includes("projects:write")) throw new BadRequestException("projects:write needs an unrestricted token");
    if (projectIds) {
      const found = await this.store.projectsIn(orgId, projectIds);
      if (found.length !== projectIds.length) throw new BadRequestException("Unknown project for this organization");
    }
    const token = TOKEN_PREFIX + randomBytes(32).toString("base64url");
    const row = await this.store.insertToken({
      organizationId: orgId,
      name: dto.name,
      tokenHash: hashToken(token),
      scopes: [...new Set(dto.scopes)],
      projectIds,
      createdById: userId,
    });
    return { ...shapeToken(row), token };
  }

  async list(orgId: string) {
    return (await this.store.listTokens(orgId)).map(shapeToken);
  }

  async revoke(orgId: string, id: string) {
    const ok = await this.store.revokeToken(orgId, id, new Date());
    if (!ok) throw new NotFoundException("Token not found");
    return { ok: true };
  }

  /**
   * Resolves a presented bearer token to its context, or null when it is
   * unknown, revoked, or its creator no longer has admin access to the org.
   */
  async resolve(plaintext: string, now = new Date()): Promise<IntegrationContext | null> {
    return (await this.inspect(plaintext, now)).context;
  }

  /**
   * Like resolve(), but also reports which stored token (if any) the plaintext
   * matched, so a revoked or orphaned token's rejection is audited against it.
   */
  async inspect(plaintext: string, now = new Date()): Promise<{ row: IntegrationTokenRow | null; context: IntegrationContext | null }> {
    if (!plaintext.startsWith(TOKEN_PREFIX)) return { row: null, context: null };
    const row = await this.store.findTokenByHash(hashToken(plaintext));
    if (!row) return { row: null, context: null };
    if (row.revokedAt) return { row, context: null };
    if (!(await this.store.creatorActive(row.organizationId, row.createdById))) return { row, context: null };
    if (!row.lastUsedAt || now.getTime() - row.lastUsedAt.getTime() >= TOUCH_INTERVAL_MS) {
      // Bookkeeping only: a failed write must not fail the call.
      await this.store.touchToken(row.id, now).catch(() => undefined);
    }
    return {
      row,
      context: {
        tokenId: row.id,
        orgId: row.organizationId,
        actorId: row.createdById,
        tokenName: row.name,
        scopes: row.scopes.filter((s): s is IntegrationScope => (INTEGRATION_SCOPES as readonly string[]).includes(s)),
        projectIds: row.projectIds,
      },
    };
  }
}
