import { Body, Controller, Delete, Get, Param, Patch, Post, Query, UsePipes } from "@nestjs/common";
import { z } from "zod";
import { ZodValidationPipe } from "../../common/zod-validation.pipe.js";
import { ContactsService } from "./contacts.service.js";
import { Auth, Roles } from "../auth/auth.decorators.js";
import type { AuthContext } from "../auth/auth.types.js";

const schema = z.object({
  firstName: z.string().min(1).max(128),
  lastName: z.string().max(128).optional(),
  email: z.string().email().max(320).optional().or(z.literal("")),
  phone: z.string().max(64).optional(),
  title: z.string().max(128).optional(),
  companyId: z.string().uuid().nullable().optional(),
  isPrimary: z.boolean().optional(),
});

@Controller("crm/contacts")
// Client records are for the team; guests only see the projects they are invited to.
@Roles("owner", "admin", "member")
export class ContactsController {
  constructor(private readonly contacts: ContactsService) {}

  @Get()
  list(@Auth() auth: AuthContext, @Query("companyId") companyId?: string, @Query("q") q?: string) {
    return this.contacts.list(auth.orgId, { companyId, q: q?.trim() || undefined });
  }

  @Get(":id")
  get(@Auth() auth: AuthContext, @Param("id") id: string) {
    return this.contacts.get(auth.orgId, id);
  }

  @Post()
  @Roles("owner", "admin", "member")
  @UsePipes(new ZodValidationPipe(schema))
  create(@Auth() auth: AuthContext, @Body() dto: z.infer<typeof schema>) {
    return this.contacts.create(auth.orgId, auth.userId, { ...dto, email: dto.email || undefined });
  }

  @Patch(":id")
  @Roles("owner", "admin", "member")
  @UsePipes(new ZodValidationPipe(schema.partial()))
  update(@Auth() auth: AuthContext, @Param("id") id: string, @Body() dto: Partial<z.infer<typeof schema>>) {
    return this.contacts.update(auth.orgId, auth.userId, id, { ...dto, email: dto.email || undefined });
  }

  @Delete(":id")
  @Roles("owner", "admin")
  archive(@Auth() auth: AuthContext, @Param("id") id: string) {
    return this.contacts.archive(auth.orgId, auth.userId, id);
  }
}
