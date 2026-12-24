import type { NextFunction, Request, Response } from "express";
import mongoose from "mongoose";
import { z } from "zod";

import { handleRouteError } from "../../utils/asyncHandler.js";
import { HttpError } from "../../utils/http.error.js";
import httpResponse from "../../utils/http.response.js";
import type { AdminRole } from "./admin-permissions.js";

// Small helpers every admin module uses, so all admin routes answer and fail the same way.

/** The signed-in admin, set by adminAuth. */
export type AdminActor = { id: string; email: string; name: string; role: AdminRole; ip?: string; userAgent?: string };

export const actorOf = (req: Request): AdminActor => {
  if (!req.admin) throw HttpError.unauthorized("Sign in again.", undefined, "ADMIN_UNAUTHORIZED");
  return req.admin;
};

/** Wraps an async handler: errors go to the shared error middleware with the route name logged. */
export const adminRoute =
  (name: string, fn: (req: Request, res: Response) => Promise<unknown>) =>
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      await fn(req, res);
    } catch (error) {
      handleRouteError(`Admin.${name}`, error, next, req);
    }
  };

export const ok = (req: Request, res: Response, message: string, result: unknown, status = 200) =>
  httpResponse(req, res, status, message, result);

/** Validates input with a zod schema. Errors list every field: [{ field, message }]. */
export function parse<T extends z.ZodTypeAny>(schema: T, input: unknown, code = "ADMIN_INVALID_INPUT"): z.output<T> {
  const result = schema.safeParse(input ?? {});
  if (result.success) return result.data;
  const errors = result.error.issues.map((issue) => ({ field: issue.path.join(".") || undefined, message: issue.message }));
  throw HttpError.badRequest(errors[0]?.message || "Check the highlighted fields.", errors, code);
}

export const objectId = (value: unknown, label = "ID") => {
  const id = String(value ?? "");
  if (!mongoose.isValidObjectId(id)) throw HttpError.badRequest(`${label} is not valid.`, undefined, "ADMIN_INVALID_ID");
  return id;
};

export const escapeRegex = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export const listQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  search: z.string().trim().max(100).optional().default(""),
});

export function pagination(page: number, limit: number, totalDocs: number, docsCount: number) {
  const totalPages = Math.max(1, Math.ceil(totalDocs / limit));
  return { page, limit, totalDocs, totalPages, docsCount, hasNextPage: page < totalPages, hasPrevPage: page > 1 };
}

/** Shared field rules. */
export const fields = {
  name: z.string().trim().min(2, "Enter at least 2 characters.").max(80, "Keep it under 80 characters."),
  email: z.string().trim().toLowerCase().email("Enter a valid email address.").max(160),
  phone: z.string().trim().max(24, "Phone number is too long.").regex(/^[+\d\s()-]*$/, "Use digits, spaces and + only.").optional(),
  password: z
    .string()
    .min(10, "Use at least 10 characters.")
    .max(128, "Keep it under 128 characters.")
    .regex(/[A-Za-z]/, "Add at least one letter.")
    .regex(/\d/, "Add at least one number."),
  rupees: z.coerce.number().min(0, "Can't be negative.").max(10_000_000, "That amount is too large."),
};
