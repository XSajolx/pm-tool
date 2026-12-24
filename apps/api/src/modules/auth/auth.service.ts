import { randomUUID } from "node:crypto";
import { ConflictException, Inject, Injectable, Logger } from "@nestjs/common";
import { and, eq, isNull } from "drizzle-orm";
import type { JWTPayload } from "jose";
import { DRIZZLE } from "../../db/drizzle.module.js";
import type { DB } from "../../db/index.js";
import { invitations, memberships, organizations, users } from "../../db/schema.js";
import type { AuthContext, Role } from "./auth.types.js";
import { isSlugClash, slugBase } from "./org-slug.js";
import { isValidTimeZone } from "../../common/workspace-time.js";

/** Shape of the Supabase claims we actually read. */
type Claims = JWTPayload & {
  sub: string;
  email?: string;
  user_metadata?: { name?: string; full_name?: string; avatar_url?: string };
};

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(@Inject(DRIZZLE) private readonly db: DB) {}

  /**
   * Maps a verified Supabase identity onto our own `users` row, creating it on
   * first sight ("just-in-time provisioning").
   *
   * The email-claim step matters for continuity: seeded rows were written with a
   * placeholder subject (`seed|demo-user`). The first time the real Supabase
   * account with that same email signs in, we attach the real `sub` to the
   * existing row rather than creating a duplicate — so the demo user keeps their
   * seeded tasks, assignments and chat history.
   */
  async resolveUser(claims: Claims) {
    const bySubject = await this.db.query.users.findFirst({
      where: eq(users.authSubject, claims.sub),
    });
    if (bySubject) return bySubject;

    const email = claims.email?.toLowerCase();
    if (!email) {
      throw new ConflictException("Supabase account has no email address");
    }

    const meta = claims.user_metadata ?? {};
    const name = meta.name ?? meta.full_name ?? email.split("@")[0]!;

    const byEmail = await this.db.query.users.findFirst({
      where: eq(users.email, email),
    });
    if (byEmail) {
      const [claimed] = await this.db
        .update(users)
        .set({ authSubject: claims.sub, updatedAt: new Date() })
        .where(eq(users.id, byEmail.id))
        .returning();
      this.logger.log(`linked existing user ${email} to subject ${claims.sub}`);
      // Row 83: the invite is accepted the moment the invitee signs in with that address.
      await this.db.update(invitations).set({ acceptedAt: new Date() }).where(and(eq(invitations.userId, byEmail.id), isNull(invitations.acceptedAt), isNull(invitations.revokedAt)));
      return claimed!;
    }

    const [created] = await this.db
      .insert(users)
      .values({
        authSubject: claims.sub,
        email,
        name,
        avatarUrl: meta.avatar_url ?? null,
      })
      .returning();
    this.logger.log(`provisioned new user ${email}`);
    return created!;
  }

  /** Orgs the user belongs to, with their role in each. Drives the org switcher. */
  async membershipsFor(userId: string) {
    const rows = await this.db.query.memberships.findMany({
      where: eq(memberships.userId, userId),
      with: { organization: true },
      // Oldest membership first: the web opens the first one when nothing valid is stored, so the default workspace
      // must not depend on the physical row order (it changed between runs).
      orderBy: (m, { asc }) => [asc(m.createdAt), asc(m.id)],
    });
    return rows.map((m) => ({
      organizationId: m.organizationId,
      role: m.role,
      /** Row 81: this workspace insists on 2FA for my role. */
      mfaRequired: (m.organization.mfaRequiredRoles ?? []).includes(m.role),
      /** Row 86: deactivated (or past the end date) - the API refuses every call for this workspace. */
      accessEnded: accessEnded(m),
      endDate: m.endDate,
      organization: {
        id: m.organization.id,
        name: m.organization.name,
        slug: m.organization.slug,
      },
    }));
  }

  /* ---------------- Row 80: Google Workspace SSO ---------------- */

  /**
   * A Google-verified sign-in whose e-mail domain matches a workspace's
   * `ssoDomain` joins that workspace as a member automatically - so the Google
   * admin adding someone to the company domain is all the onboarding needed.
   * Password sign-ups never auto-join: anyone can type any address.
   */
  async autoJoinBySsoDomain(userId: string, email: string, provider?: string) {
    if (provider !== "google") return [];
    const domain = email.split("@")[1]?.toLowerCase();
    if (!domain) return [];
    const orgs = await this.db.query.organizations.findMany({ where: eq(organizations.ssoDomain, domain), columns: { id: true, name: true } });
    const joined: string[] = [];
    for (const org of orgs) {
      const existing = await this.membershipIn(userId, org.id);
      if (existing) continue;
      await this.db.insert(memberships).values({ organizationId: org.id, userId, role: "member" satisfies Role }).onConflictDoNothing();
      joined.push(org.name);
      this.logger.log(`SSO auto-join: ${email} -> ${org.name}`);
    }
    return joined;
  }

  async getSso(orgId: string) {
    const org = await this.db.query.organizations.findFirst({ where: eq(organizations.id, orgId), columns: { ssoDomain: true } });
    return { ssoDomain: org?.ssoDomain ?? null, googleProviderHint: "Enable Google under Supabase → Authentication → Providers with your OAuth client; add this app's origin to Redirect URLs." };
  }

  async updateSso(orgId: string, ssoDomain: string | null) {
    const clean = ssoDomain?.trim().toLowerCase().replace(/^@/, "") || null;
    await this.db.update(organizations).set({ ssoDomain: clean, updatedAt: new Date() }).where(eq(organizations.id, orgId));
    return this.getSso(orgId);
  }

  /** The tenant check behind OrgGuard: is this user a member of this org? */
  async membershipIn(userId: string, orgId: string) {
    return this.db.query.memberships.findFirst({
      where: and(eq(memberships.userId, userId), eq(memberships.organizationId, orgId)),
    });
  }

  /**
   * Creates an organization and makes the caller its owner. Needed because a
   * brand-new signup belongs to nothing yet and every other route is org-scoped.
   */
  async createOrganization(userId: string, name: string, timezone?: string) {
    // The creator's browser zone (sent by the web) decides the workspace's days and weeks; anything unknown keeps the default.
    const zone = timezone && isValidTimeZone(timezone) ? timezone : undefined;
    // The free-slug check and the insert are not atomic: a workspace with the same name created at the same moment
    // can take the slug first (organizations_slug_uq). Then look again and retry instead of answering 500.
    for (let attempt = 0; ; attempt++) {
      const slug = attempt < 5 ? await this.uniqueSlug(name) : `${slugBase(name)}-${randomUUID().slice(0, 8)}`;
      try {
        return await this.db.transaction(async (tx) => {
          const [org] = await tx
            .insert(organizations)
            .values({ name, slug, ownerId: userId, ...(zone ? { timezone: zone } : {}) })
            .returning();
          await tx.insert(memberships).values({
            organizationId: org!.id,
            userId,
            role: "owner" satisfies Role,
          });
          return { id: org!.id, name: org!.name, slug: org!.slug, role: "owner" as Role };
        });
      } catch (e) {
        if (!isSlugClash(e) || attempt >= 5) throw e;
      }
    }
  }

  private async uniqueSlug(name: string) {
    const base = slugBase(name);

    for (let i = 0; i < 50; i++) {
      const candidate = i === 0 ? base : `${base}-${i + 1}`;
      const clash = await this.db.query.organizations.findFirst({
        where: eq(organizations.slug, candidate),
      });
      if (!clash) return candidate;
    }
    return `${base}-${Date.now().toString(36)}`;
  }

  /** Assembles the object handlers receive from `@Auth()`. */
  toContext(
    user: { id: string; authSubject: string; email: string; name: string },
    org?: { organizationId: string; role: Role },
  ): AuthContext {
    return {
      userId: user.id,
      subject: user.authSubject,
      email: user.email,
      name: user.name,
      orgId: org?.organizationId ?? "",
      role: org?.role ?? "guest",
    };
  }
}

/** Row 86: is this membership switched off? Immediately when deactivated, or once the end date passes. */
export function accessEnded(m: { deactivatedAt: Date | null; endDate: Date | null }) {
  const now = Date.now();
  if (m.deactivatedAt && m.deactivatedAt.getTime() <= now) return true;
  if (m.endDate && m.endDate.getTime() <= now) return true;
  return false;
}
