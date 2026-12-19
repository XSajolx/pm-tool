import type { INestApplication } from "@nestjs/common";
import type { NestExpressApplication } from "@nestjs/platform-express";

/**
 * Everything that must be applied to the Nest app regardless of how it is hosted
 * (long-running process in main.ts, or a serverless handler in vercel.ts).
 */
export function configureApp(app: INestApplication) {
  app.setGlobalPrefix("api");
  // Row 158: a drawn signature is a PNG data URL of up to 300,000 characters, above
  // Express's default 100 kB JSON limit; per-route zod schemas still cap each field.
  (app as NestExpressApplication).useBodyParser("json", { limit: "1mb" });
  // Request bodies are validated per-route with ZodValidationPipe (see common/),
  // so Nest's class-validator ValidationPipe is intentionally not used.
  app.enableCors({
    origin: process.env.CORS_ORIGIN?.split(",").map((o) => o.trim()) ?? "http://localhost:5173",
    credentials: true,
    // Row 117: the browser needs the download filename.
    exposedHeaders: ["Content-Disposition"],
  });
}
