import { BadRequestException } from "@nestjs/common";
import { describe, expect, it } from "vitest";
import { ADMIN_A, FakeStore, ORG_A, PROJ_A1 } from "./integration-api.fakes.js";
import { IntegrationTokensService, createTokenSchema } from "./integration-tokens.service.js";

describe("integration token creation (gateway scopes)", () => {
  const svc = () => new IntegrationTokensService(new FakeStore());

  it("projects:write with project_ids is rejected", async () => {
    const dto = createTokenSchema.parse({ name: "AI", scopes: ["projects:write"], project_ids: [PROJ_A1] });
    await expect(svc().create(ORG_A, ADMIN_A, dto)).rejects.toThrow(BadRequestException);
    await expect(svc().create(ORG_A, ADMIN_A, dto)).rejects.toThrow("projects:write needs an unrestricted token");
  });

  it("unknown scope \"admin\" is rejected", () => {
    expect(createTokenSchema.safeParse({ name: "AI", scopes: ["admin"] }).success).toBe(false);
  });

  it("audit:read and every gateway scope is accepted", async () => {
    const scopes = ["members:read", "projects:read", "projects:write", "tasks:read", "tasks:write", "comments:write", "audit:read"];
    const dto = createTokenSchema.parse({ name: "AI", scopes });
    const created = await svc().create(ORG_A, ADMIN_A, dto);
    expect(created.scopes).toEqual(scopes);
  });
});
