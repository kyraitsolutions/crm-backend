import type { NextFunction, Request, Response } from "express";

import { HttpError } from "../../utils/http.error.js";
import { AdminUser } from "../models/admin-user.model.js";
import { roleCan, type AdminPermission } from "./admin-permissions.js";
import { verifyAdminToken } from "./admin-token.js";

// Guards every admin route. Reads "Authorization: Bearer <admin token>", checks it was signed
// with the admin secret, and that the admin is still active and the token version matches
// (a password change or disable ends older sessions at once). Client CRM tokens are refused.

export function clientIp(req: Request): string {
  return String(req.ip || req.socket?.remoteAddress || "").slice(0, 64);
}

export async function adminAuth(req: Request, _res: Response, next: NextFunction) {
  try {
    const header = String(req.headers.authorization || "");
    const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
    const payload = token ? verifyAdminToken(token) : null;
    if (!payload) throw HttpError.unauthorized("Sign in to continue.", undefined, "ADMIN_UNAUTHORIZED");

    const admin = await AdminUser.findById(payload.sub).select("name email role status tokenVersion").lean();
    if (!admin || admin.status !== "active" || Number(admin.tokenVersion || 0) !== payload.tv) {
      throw HttpError.unauthorized("Your session has ended. Sign in again.", undefined, "ADMIN_SESSION_ENDED");
    }

    req.admin = {
      id: String(admin._id),
      email: admin.email,
      name: admin.name,
      role: admin.role,
      ip: clientIp(req),
      userAgent: String(req.headers["user-agent"] || "").slice(0, 200),
    };
    next();
  } catch (error) {
    next(error);
  }
}

/** Route guard: the signed-in admin's role must include this permission. */
export const requireAdminPermission = (permission: AdminPermission) => (req: Request, _res: Response, next: NextFunction) => {
  if (!req.admin) return next(HttpError.unauthorized("Sign in to continue.", undefined, "ADMIN_UNAUTHORIZED"));
  if (!roleCan(req.admin.role, permission)) {
    return next(HttpError.forbidden("Your role can't do this. Ask a super admin.", { permission }, "ADMIN_FORBIDDEN"));
  }
  next();
};
