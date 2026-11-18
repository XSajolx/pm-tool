import { Module } from "@nestjs/common";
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

/** Trial: a generic, polled integration API. Webhooks, outbox and MCP are deferred (see README). */
@Module({
  imports: [TasksModule, CommentsModule, LinkedFilesModule],
  controllers: [IntegrationApiController, IntegrationTokensController],
  providers: [
    IntegrationApiService,
    IntegrationTokensService,
    IntegrationTokenGuard,
    { provide: INTEGRATION_STORE, useClass: DrizzleIntegrationStore },
    {
      provide: INTEGRATION_RATE_LIMITER,
      useFactory: () => new FixedWindowRateLimiter(INTEGRATION_RATE_LIMIT.limit, INTEGRATION_RATE_LIMIT.windowMs),
    },
  ],
})
export class IntegrationApiModule {}
