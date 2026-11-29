import { Injectable, NestMiddleware } from "@nestjs/common";
import type { NextFunction, Request, Response } from "express";
import { randomUUID } from "node:crypto";
import { runWithIntegrationContext } from "../../common/integration-context.js";

/** Opens the audit context for every /integrations/* request and sets x-request-id. */
@Injectable()
export class IntegrationContextMiddleware implements NestMiddleware {
  use(req: Request, res: Response, next: NextFunction) {
    const requestId = randomUUID();
    res.setHeader("x-request-id", requestId);
    const forwarded = req.headers["x-forwarded-for"];
    const ip = (Array.isArray(forwarded) ? forwarded[0] : forwarded)?.split(",")[0]?.trim() || req.socket?.remoteAddress || null;
    runWithIntegrationContext(
      {
        requestId,
        startedAt: Date.now(),
        transport: (req.originalUrl ?? req.url).includes("/integrations/mcp") ? "mcp" : "rest",
        method: req.method,
        ip: ip ? ip.slice(0, 64) : null,
        userAgent: (req.headers["user-agent"] ?? "").slice(0, 255) || null,
      },
      next,
    );
  }
}

/** "/api/integrations/v1/tasks/:id" → "/tasks/:id". */
export function routeTemplate(path: string) {
  return path.replace(/^.*\/integrations\/v1/, "") || "/";
}
