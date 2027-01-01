import express, { Application, NextFunction, Request, Response } from "express";
import passport from "./config/passport.js";
import { ErrorMiddleware } from "./middleware/auth.middleware.js";
import { botBlock } from "./middleware/bot-block.middleware.js";
import cors from "cors";
import { AppRoutes } from "./routes/index.js";
import { initDB } from "./db/index.js";
import { createWebSocketServer } from "./config/wsServer/wsServer.js";
import http from "http";
import { setupSwagger } from "./docs/swagger.js";
import logger from "./utils/logger.js";
import { seedPermissions } from "./scripts/seed/seedPermissions.js";
import { ensureSystemFeatures } from "./shared/billing/services/feature-catalog.service.js";
// import { seedPlans } from "./scripts/seed/seedPlan.js";

export class App {
  public app: Application;
  private appRoutes: AppRoutes;

  constructor() {
    this.app = express();
    // Behind one proxy (Render / load balancer): req.ip = real client IP, so per-IP
    // limits don't lump every visitor together. Override with TRUST_PROXY_HOPS.
    this.app.set("trust proxy", Number(process.env.TRUST_PROXY_HOPS ?? 1));
    this.initializeMiddlewares();
    this.setupSwagger();
    this.appRoutes = new AppRoutes();
    this.initializeRoutes();
    this.initializeErrorHandling();
    this.initializeDB();
  }

  private async initializeDB() {
    await initDB();
  }

  private initializeMiddlewares(): void {
    // First: AI crawlers are refused before any other work; every answer says "don't index".
    this.app.use(botBlock);
    this.app.use(
      cors({
        origin: "*",
        credentials: true,
      }),
    );
    this.app.use(
      express.json({
        limit: "10mb",
        verify: (req, _res, buf) => {
          (req as any).rawBody = buf;
        },
      }),
    );
    this.app.use(express.urlencoded({ extended: true, limit: "10mb" }));
    this.app.use(passport.initialize());
    this.app.use((req: Request, res: Response, next: NextFunction) => {
      const startedAt = Date.now();
      res.on("finish", () => {
        logger.http(
          `${req.method} ${req.originalUrl} ${res.statusCode} ${Date.now() - startedAt}ms`,
        );
      });
      next();
    });
  }

  private setupSwagger(): void {
    setupSwagger(this.app);
  }

  private initializeRoutes(): void {
    this.app.use("/api", this.appRoutes.getRouter());
  }

  private initializeErrorHandling(): void {
    this.app.use(ErrorMiddleware.notFound);
    this.app.use(ErrorMiddleware.handle);
  }

  public async listen(port: number): Promise<void> {
    const server = http.createServer(this.app);
    createWebSocketServer(server);
    // configureNumber()
    // Idempotent upsert of permission catalog keys (does not grant to roles). A failure (e.g. the
    // database is slow to answer) is logged and the server still starts, instead of never
    // listening and leaving every request refused.
    try {
      await seedPermissions();
    } catch (error) {
      logger.error("Permission catalog sync failed at startup; continuing", { error: error instanceof Error ? error.message : String(error) });
    }
    // Built-in plan features (insert only; edits made in the admin are kept).
    await ensureSystemFeatures().catch((error) => logger.error("Feature catalog sync failed at startup; continuing", { error: error instanceof Error ? error.message : String(error) }));
    // seedPlans()
    server.listen(port, () => {
      logger.info(`Server is running on port ${port}`);
      // void import("./workers/ai-agent/knowledge-ingestion.worker.js");
    });
  }
}
 