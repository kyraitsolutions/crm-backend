import { Application } from "express";
import swaggerUi from "swagger-ui-express";
import { ENV } from "../constants/env.constants.js";
import {
  accountSwaggerComponents,
  accountSwaggerPaths,
} from "./account.swagger.js";
import { contactImportSwaggerPaths } from "./contact-import.swagger.js";
import { kyraSwaggerPaths, kyraSwaggerSchemas, kyraSwaggerTags } from "./kyra.swagger.js";

export const swaggerSpec = {
  openapi: "3.0.3",
  info: {
    title: "Kyra CRM API",
    version: ENV.APP.APP_VERSION || "1.0.0",
    description:
      "Kyra CRM API. Most endpoints need the signed-in user's token (`Authorization: Bearer <JWT>`). " +
      "To send leads from your own website or tools, use **Incoming webhook** with an API token from Settings › Developer space › Webhooks.",
  },
  servers: [
    {
      url: "/api",
      description: "Current server",
    },
  ],
  tags: [
    ...kyraSwaggerTags,
    { name: "Accounts", description: "Workspace account CRUD and access" },
    { name: "Account Chatbots", description: "Chatbots under an account" },
    { name: "Chatflows", description: "Conversation flows used by chatbots and WhatsApp auto-reply" },
    { name: "Account Forms", description: "Lead forms under an account" },
    { name: "Account Leads", description: "Leads under an account" },
    { name: "Account Analytics", description: "Overview dashboard and search" },
    { name: "Account Email", description: "Subscribers and email templates" },
    { name: "Account AI", description: "AI template generation" },
    { name: "Account Campaigns", description: "Email campaign broadcasting" },
    { name: "Account Recycle Bin", description: "Deleted records" },
    { name: "Account Contact Imports", description: "Bulk contact import" },
  ],
  paths: {
    ...accountSwaggerPaths,
    ...contactImportSwaggerPaths,
    ...kyraSwaggerPaths,
  },
  components: {
    ...accountSwaggerComponents,
    schemas: {
      ...((accountSwaggerComponents as { schemas?: Record<string, unknown> }).schemas ?? {}),
      ...kyraSwaggerSchemas,
    },
    securitySchemes: {
      bearerAuth: {
        type: "http",
        scheme: "bearer",
        bearerFormat: "JWT",
        description: "Paste the JWT from login. Example: Bearer <token>",
      },
      webhookToken: {
        type: "http",
        scheme: "bearer",
        bearerFormat: "webhook_…",
        description: "An API token from Settings › Developer space › Webhooks.",
      },
    },
  },
};

export const setupSwagger = (app: Application) => {
  app.get("/api/docs.json", (_req, res) => {
    res.json(swaggerSpec);
  });

  app.use("/api/docs", swaggerUi.serve);
  app.get(
    "/api/docs",
    swaggerUi.setup(swaggerSpec, {
      explorer: true,
      customSiteTitle: "Kyra CRM API Docs",
      swaggerOptions: {
        persistAuthorization: true,
      },
    }),
  );
};
