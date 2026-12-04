/**
 * Baseline for the P0 acceptance run: nine personas, two orgs, three projects.
 * Talks to the LOCAL Supabase admin API and the LOCAL Postgres only; refuses anything else.
 * Needs the API running (env.API_URL): projects are created through it so they get stages, chat channel and doc kit.
 * Safe to re-run: auth users are reused by e-mail (password reset), app rows are upserted / found by name.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import postgres from "postgres";

export type Persona = "sakif" | "sajol" | "mina" | "rafi" | "tania" | "karim" | "nadia" | "kim" | "omar";
export type OrgRole = "owner" | "admin" | "member" | "guest";
/** API_URL: base of the running API incl. /api; projects are created through it (it also signs Sakif in). */
export type SeedEnv = { SUPABASE_URL: string; SUPABASE_SERVICE_ROLE_KEY: string; DATABASE_URL: string; API_URL: string };
export type ProjectRef = { id: string; spaceId: string; listId: string };
export type Person = { id: string; email: string; orgId: string; role: OrgRole; password: string };
export type Baseline = {
  orgA: { id: string; name: "Org A" };
  orgB: { id: string; name: "Org B" };
  people: Record<Persona, Person>;
  projects: { riverside: ProjectRef; harbour: ProjectRef; acmeSite: ProjectRef };
};

const E2E_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
export const BASELINE_PATH = join(E2E_DIR, ".auth", "baseline.json");
export const EMAIL_DOMAIN = "orbit-e2e.test";

// Kim: Orbit has no client membership role (enum owner|admin|member|guest). Clients reach the app through
// token-link portal access (portal_access), which needs no account. The cases sign Kim in, so she is an Org A guest.
const PERSONAS: { key: Persona; name: string; org: "A" | "B"; role: OrgRole }[] = [
  { key: "sakif", name: "Sakif", org: "A", role: "owner" },
  { key: "sajol", name: "Sajol", org: "A", role: "admin" },
  { key: "mina", name: "Mina", org: "A", role: "admin" },
  { key: "rafi", name: "Rafi", org: "A", role: "member" },
  { key: "tania", name: "Tania", org: "A", role: "member" },
  { key: "karim", name: "Karim", org: "A", role: "member" },
  { key: "nadia", name: "Nadia", org: "A", role: "guest" },
  { key: "kim", name: "Kim", org: "A", role: "guest" },
  { key: "omar", name: "Omar", org: "B", role: "member" },
];

const isLocal = (url: string) => ["localhost", "127.0.0.1"].includes(new URL(url).hostname);

export function assertLocal(env: SeedEnv) {
  if (!isLocal(env.SUPABASE_URL)) throw new Error("seed: refusing, SUPABASE_URL host is not localhost/127.0.0.1");
  if (!isLocal(env.API_URL)) throw new Error("seed: refusing, API_URL host is not localhost/127.0.0.1");
  if (!isLocal(env.DATABASE_URL)) throw new Error("seed: refusing, DATABASE_URL host is not localhost/127.0.0.1");
}

const newPassword = () => `Pw-${randomBytes(18).toString("base64url")}!9`;

/** Create the auth user, or reset the password of the one that already has this e-mail. Returns the auth id (JWT sub). */
async function upsertAuthUser(env: SeedEnv, email: string, password: string, name: string): Promise<string> {
  const headers = { apikey: env.SUPABASE_SERVICE_ROLE_KEY, Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`, "Content-Type": "application/json" };
  const base = `${env.SUPABASE_URL.replace(/\/$/, "")}/auth/v1/admin/users`;
  const body = JSON.stringify({ email, password, email_confirm: true, user_metadata: { name } });
  const create = await fetch(base, { method: "POST", headers, body });
  if (create.ok) return ((await create.json()) as { id: string }).id;

  // Already registered: find it by e-mail and reset its password.
  for (let page = 1; page < 50; page++) {
    const res = await fetch(`${base}?page=${page}&per_page=200`, { headers });
    if (!res.ok) throw new Error(`auth admin list users: HTTP ${res.status}`);
    const { users } = (await res.json()) as { users: { id: string; email?: string }[] };
    const found = users.find((u) => u.email?.toLowerCase() === email);
    if (found) {
      const upd = await fetch(`${base}/${found.id}`, { method: "PUT", headers, body });
      if (!upd.ok) throw new Error(`auth admin update ${email}: HTTP ${upd.status}`);
      return found.id;
    }
    if (users.length < 200) break;
  }
  throw new Error(`auth admin create ${email}: HTTP ${create.status}`);
}

type Sql = postgres.Sql;

/** App `users` row: the API resolves by auth_subject (= JWT sub), then claims a row by e-mail. We set both. */
async function upsertAppUser(sql: Sql, authId: string, email: string, name: string): Promise<string> {
  const [row] = await sql<{ id: string }[]>`
    insert into users (auth_subject, email, name) values (${authId}, ${email}, ${name})
    on conflict (email) do update set auth_subject = excluded.auth_subject, name = excluded.name, updated_at = now()
    returning id`;
  return row!.id;
}

async function upsertOrg(sql: Sql, name: string, slug: string, ownerId: string): Promise<string> {
  const [row] = await sql<{ id: string }[]>`
    insert into organizations (name, slug, owner_id) values (${name}, ${slug}, ${ownerId})
    on conflict (slug) do update set name = excluded.name, owner_id = excluded.owner_id
    returning id`;
  return row!.id;
}

async function upsertMembership(sql: Sql, orgId: string, userId: string, role: OrgRole) {
  await sql`
    insert into memberships (organization_id, user_id, role) values (${orgId}, ${userId}, ${role}::membership_role)
    on conflict (organization_id, user_id) do update set role = excluded.role, end_date = null, deactivated_at = null`;
}

/** Creates the project through the API (ProjectsService.create: space, statuses, list, stages, channel, doc kit) and sets the team. */
async function ensureProject(sql: Sql, env: SeedEnv, token: string, orgId: string, name: string, color: string, team: { userId: string; role: "lead" | "contributor" | "viewer" }[]): Promise<ProjectRef> {
  const api = env.API_URL.replace(/\/$/, "");
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(`${api}${path}`, { method, headers: { authorization: `Bearer ${token}`, "x-org-id": orgId, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    if (!res.ok) throw new Error(`seed: ${method} ${path} -> HTTP ${res.status}`);
    return (await res.json()) as any;
  };
  const existing = ((await call("GET", "/projects")) as { id: string; name: string }[]).find((p) => p.name === name);
  const project = existing ?? (await call("POST", "/projects", { name, color }));
  for (const m of team) {
    await call("POST", `/projects/${project.id}/members`, { userIds: [m.userId] });
    await call("PATCH", `/projects/${project.id}/members/${m.userId}/role`, { role: m.role });
  }
  const [row] = await sql<{ space_id: string; list_id: string }[]>`select p.space_id, (select id from lists where space_id = p.space_id order by position limit 1) as list_id from projects p where p.id = ${project.id}`;
  return { id: project.id, spaceId: row!.space_id, listId: row!.list_id };
}

export async function seedBaseline(env: SeedEnv, opts: { write?: boolean } = {}): Promise<Baseline> {
  assertLocal(env);
  const sql = postgres(env.DATABASE_URL, { max: 1, onnotice: () => {} });
  try {
    const people = {} as Record<Persona, Person>;
    const ids = {} as Record<Persona, string>;
    for (const p of PERSONAS) {
      const email = `${p.key}@${EMAIL_DOMAIN}`;
      const password = newPassword();
      const authId = await upsertAuthUser(env, email, password, p.name);
      ids[p.key] = await upsertAppUser(sql, authId, email, p.name);
      people[p.key] = { id: ids[p.key], email, orgId: "", role: p.role, password };
    }
    const orgAId = await upsertOrg(sql, "Org A", "org-a", ids.sakif);
    const orgBId = await upsertOrg(sql, "Org B", "org-b", ids.omar);
    for (const p of PERSONAS) {
      const orgId = p.org === "A" ? orgAId : orgBId;
      await upsertMembership(sql, orgId, ids[p.key], p.role);
      people[p.key].orgId = orgId;
    }
    await sql`delete from sign_in_attempts where email like ${"%@" + EMAIL_DOMAIN}`;

    const signIn = await fetch(`${env.API_URL.replace(/\/$/, "")}/auth/sign-in`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: people.sakif.email, password: people.sakif.password }) });
    if (!signIn.ok) throw new Error(`seed: API sign-in as owner failed (HTTP ${signIn.status}); is the API running at ${env.API_URL}?`);
    const token = ((await signIn.json()) as { access_token: string }).access_token;
    const projects = {
      riverside: await ensureProject(sql, env, token, orgAId, "Riverside", "#0ea5e9", [
        { userId: ids.rafi, role: "contributor" },
        { userId: ids.nadia, role: "viewer" },
      ]),
      harbour: await ensureProject(sql, env, token, orgAId, "Harbour", "#14b8a6", []),
      acmeSite: await ensureProject(sql, env, token, orgAId, "Acme Site", "#f97316", []),
    };
    const baseline: Baseline = { orgA: { id: orgAId, name: "Org A" }, orgB: { id: orgBId, name: "Org B" }, people, projects };
    if (opts.write !== false) {
      mkdirSync(dirname(BASELINE_PATH), { recursive: true });
      writeFileSync(BASELINE_PATH, JSON.stringify(baseline, null, 2), { mode: 0o600 });
      chmodSync(BASELINE_PATH, 0o600);
    }
    return baseline;
  } finally {
    await sql.end();
  }
}

/** A throwaway user in `orgId` for cases that lock, reset or delete an account. */
export async function freshUser(env: SeedEnv, orgId: string, role: OrgRole): Promise<{ id: string; email: string; password: string }> {
  assertLocal(env);
  const sql = postgres(env.DATABASE_URL, { max: 1, onnotice: () => {} });
  try {
    const tag = randomUUID().slice(0, 8);
    const email = `fresh-${tag}@${EMAIL_DOMAIN}`;
    const password = newPassword();
    const authId = await upsertAuthUser(env, email, password, `Fresh ${tag}`);
    const id = await upsertAppUser(sql, authId, email, `Fresh ${tag}`);
    await upsertMembership(sql, orgId, id, role);
    return { id, email, password };
  } finally {
    await sql.end();
  }
}

function stackEnv(): SeedEnv {
  const out = execFileSync("bash", [join(E2E_DIR, "scripts", "stack.sh"), "env"], { encoding: "utf8" });
  const get = (k: string) => out.match(new RegExp(`^${k}=(.*)$`, "m"))?.[1] ?? "";
  return { SUPABASE_URL: get("SUPABASE_URL"), SUPABASE_SERVICE_ROLE_KEY: get("SUPABASE_SERVICE_ROLE_KEY"), DATABASE_URL: get("DATABASE_URL"), API_URL: process.env.E2E_API_URL ?? "http://localhost:3334/api" };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  seedBaseline(stackEnv()).then((b) => {
    console.log(`seeded Org A ${b.orgA.id}, Org B ${b.orgB.id}; ${Object.keys(b.people).length} personas; baseline written to ${BASELINE_PATH}`);
  }, (e) => { console.error(e); process.exit(1); });
}
