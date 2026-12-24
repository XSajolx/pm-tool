import { Body, Controller, Get, Param, Patch, Put, Query, UsePipes } from "@nestjs/common";
import { z } from "zod";
import { ZodValidationPipe } from "../../common/zod-validation.pipe.js";
import { ResourcingService } from "./resourcing.service.js";
import { Auth, Roles } from "../auth/auth.decorators.js";
import { ProjectAccessService } from "../access/project-access.service.js";
import type { AuthContext } from "../auth/auth.types.js";

const allocationSchema = z.object({
  userId: z.string().uuid(),
  projectId: z.string().uuid(),
  stageId: z.string().uuid().nullable().optional(),
  /** Any date inside the target week. */
  weekStart: z.string().min(8),
  hours: z.number().min(0).max(168),
  note: z.string().max(500).optional(),
});

const capacitySchema = z.object({ hours: z.number().int().min(0).max(168) });

/** Planning is a management activity: everyone can read, admins write. */
@Controller("resourcing")
@Roles("owner", "admin", "member")
export class ResourcingController {
  constructor(private readonly resourcing: ResourcingService, private readonly access: ProjectAccessService) {}

  @Get()
  board(
    @Auth() auth: AuthContext,
    @Query("from") from?: string,
    @Query("weeks") weeks?: string,
  ) {
    return this.resourcing.board(
      auth.orgId,
      from ?? new Date().toISOString(),
      weeks ? Number(weeks) : 12,
    );
  }

  /** Row 149: one project's planned vs logged hours per person and stage. */
  @Get("plan-vs-logged/:projectId")
  async planVsLogged(@Auth() auth: AuthContext, @Param("projectId") projectId: string, @Query("from") from?: string, @Query("weeks") weeks?: string) {
    await this.access.assertRecord(auth.orgId, auth, "project", projectId);
    return this.resourcing.projectPlanVsLogged(auth.orgId, projectId, from ?? new Date().toISOString(), weeks ? Number(weeks) : 12);
  }

  @Get("allocations")
  allocations(
    @Auth() auth: AuthContext,
    @Query("userIds") userIds?: string,
    @Query("from") from?: string,
    @Query("weeks") weeks?: string,
  ) {
    return this.resourcing.allocationsFor(
      auth.orgId,
      userIds ? userIds.split(",").filter(Boolean) : [],
      from ?? new Date().toISOString(),
      weeks ? Number(weeks) : 12,
    );
  }

  @Put("allocations")
  @Roles("owner", "admin")
  @UsePipes(new ZodValidationPipe(allocationSchema))
  setAllocation(@Auth() auth: AuthContext, @Body() dto: z.infer<typeof allocationSchema>) {
    return this.resourcing.setAllocation(auth.orgId, auth.userId, dto);
  }

  @Patch("capacity/:userId")
  @Roles("owner", "admin")
  @UsePipes(new ZodValidationPipe(capacitySchema))
  setCapacity(
    @Auth() auth: AuthContext,
    @Param("userId") userId: string,
    @Body() dto: z.infer<typeof capacitySchema>,
  ) {
    return this.resourcing.setCapacity(auth.orgId, userId, dto.hours);
  }
}
