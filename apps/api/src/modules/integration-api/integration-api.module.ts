import { MiddlewareConsumer, Module, NestModule } from "@nestjs/common";
import { WorkspaceModule } from "../workspace/workspace.module.js";
import { ProjectsModule } from "../projects/projects.module.js";
import { IntegrationReadService } from "./integration-read.service.js";
import { IntegrationWriteService } from "./integration-write.service.js";
import { IntegrationMcpService } from "./integration-mcp.service.js";
import { IntegrationMcpController } from "./integration-mcp.controller.js";
import { IntegrationAuditService } from "./integration-audit.service.js";
import { IntegrationAuditFilter } from "./integration-audit.filter.js";
import { IntegrationAuditInterceptor } from "./integration-audit.interceptor.js";
import { IdempotencyInterceptor } from "./idempotency.interceptor.js";
import { IntegrationContextMiddleware } from "./integration-request-context.js";
import { TasksModule } from "../tasks/tasks.module.js";
import { CommentsModule } from "../comments/comments.module.js";
import { LinkedFilesModule } from "../linked-files/linked-files.module.js";
import { IntegrationApiController } from "./integration-api.controller.js";
import { IntegrationTokensController } from "./integration-tokens.controller.js";
import { IntegrationApiService } from "./integration-api.service.js";
import { IntegrationTokensService } from "./integration-tokens.service.js";
import { IntegrationTokenGuard } from "./integration-token.guard.js";
import { DrizzleIntegrationStore } from "./integration-store.drizzle.js";
import { INTEGRATION_STORE } from "./integration-api.types.js";
import { FixedWindowRateLimiter, INTEGRATION_RATE_LIMIT, INTEGRATION_RATE_LIMITER } from "./rate-limiter.js";

/** Integration gateway: token-guarded REST v1 + MCP, audited per call (see README). Webhooks and outbox are deferred. */
@Module({
  imports: [TasksModule, CommentsModule, LinkedFilesModule, WorkspaceModule, ProjectsModule],
  controllers: [IntegrationApiController, IntegrationMcpController, IntegrationTokensController],
  providers: [
    IntegrationApiService,
    IntegrationReadService,
    IntegrationWriteService,
    IntegrationMcpService,
    IntegrationTokensService,
    IntegrationTokenGuard,
    IntegrationAuditService,
    IntegrationAuditFilter,
    IntegrationAuditInterceptor,
    IdempotencyInterceptor,
    { provide: INTEGRATION_STORE, useClass: DrizzleIntegrationStore },
    {
      provide: INTEGRATION_RATE_LIMITER,
      useFactory: () => new FixedWindowRateLimiter(INTEGRATION_RATE_LIMIT.limit, INTEGRATION_RATE_LIMIT.windowMs),
    },
  ],
})
export class IntegrationApiModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    // Every gateway call (REST and MCP) runs inside an audit context.
    consumer.apply(IntegrationContextMiddleware).forRoutes(IntegrationApiController, IntegrationMcpController);
  }
}
