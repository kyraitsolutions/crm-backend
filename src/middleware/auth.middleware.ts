import { Request, Response, NextFunction } from "express";
import passport from "passport";
import { OrganizationMember } from "../models/organizationMember.model.js";
import { TUser } from "../types/user.type.js";
import mongoose from "mongoose";
import { MongoServerError } from "mongodb";
import { TRole } from "../types/roles-permissions.type.js";
import { config } from "../config/index.js";
import logger from "../utils/logger.js";
import { buildRequestMeta } from "../utils/http.response.js";
import { HttpError } from "../utils/http.error.js";

const isGoogleConfigured = () =>
  Boolean(config.google.clientId && config.google.clientSecret);

function redirectGoogleFailure(res: Response, reason: string) {
  const target = config.frontend.callbackUrl;
  if (!target) {
    return res.status(503).json({
      success: false,
      responseStatusCode: 503,
      responseMessage: "Google sign-in is unavailable",
      message: "Google sign-in is unavailable",
    });
  }
  return res.redirect(`${target}?error=${encodeURIComponent(reason)}`);
}

/** Populated role (lean) → `{ id, name, level, ... }`: same shape the old `.toJSON()` gave (id = ObjectId, no _id). */
function normalizeRole(role: unknown): TRole {
  const r = role as { _id?: unknown; id?: unknown; name?: string; level?: number } | null;
  if (!r || typeof r !== "object") return r as unknown as TRole;
  const { _id, ...rest } = r;
  return { ...rest, id: r.id ?? _id } as unknown as TRole;
}

export class AuthMiddleware {
  static authenticate(req: Request, res: Response, next: NextFunction): void {
    passport.authenticate(
      "jwt",
      { session: false },
      async (err: any, user: TUser, _info: any) => {
        if (err) {
          return next(err);
        }
        if (!user) {
          return res.status(401).json({
            success: false,
            responseStatusCode: 401,
            responseMessage: "Unauthorized",
            message: "Unauthorized",
          });
        }

        try {
          // One query instead of three: getUserById (JWT strategy) already joined the
          // profile, so only the membership + role is fetched here.
          const organizationMember = (
            await OrganizationMember.findOne({ userId: user.id })
              .populate("roleId", "name level")
              .lean()
          ) as { organizationId?: unknown; roleId?: unknown } | null;

          const profile = (user as TUser & {
            userProfile?: { firstName?: string; lastName?: string };
          }).userProfile;

          req.user = {
            id: user.id as string,
            ...(profile?.firstName
              ? { name: `${profile.firstName} ${profile.lastName || ""}`.trim() }
              : {}),
            ...(typeof user.email === "string" && user.email ? { email: user.email } : {}),
            ...(organizationMember && {
              organizationId: organizationMember.organizationId as any,
            }),
            ...(organizationMember && {
              role: normalizeRole(organizationMember.roleId),
            }),
          };
          // Removed: `UserModel.updateOne({ lastUsedAt })` on every request. `lastUsedAt`
          // is not in the User schema, so Mongoose strict mode dropped it: a DB write per
          // request that saved nothing.
        } catch (error) {
          return next(error);
        }
        next();
      },
    )(req, res, next);
  }

  static googleAuth() {
    return (req: Request, res: Response, next: NextFunction) => {
      if (!isGoogleConfigured()) return redirectGoogleFailure(res, "google_not_configured");
      const platform = req.query.platform === "mobile" ? "mobile" : "web";

      passport.authenticate("google", {
        scope: ["profile", "email"],
        session: false,
        state: platform, // preserved through OAuth
      })(req, res, next);
    };
  }

  static googleCallback() {
    // Before: failureRedirect "/auth/google/failure" — a backend path with no route (404).
    // Now any failure lands on the app's "Google sign-in failed" screen.
    return (req: Request, res: Response, next: NextFunction) => {
      if (!isGoogleConfigured()) return redirectGoogleFailure(res, "google_not_configured");
      passport.authenticate("google", { session: false }, (err: unknown, user: unknown) => {
        if (err || !user) {
          if (err) {
            logger.warn("Google sign-in failed", {
              error: err instanceof Error ? err.message : String(err),
            });
          }
          return redirectGoogleFailure(res, "google_failed");
        }
        req.user = user as Express.User;
        next();
      })(req, res, next);
    };
  }

  static localLogin() {
    return passport.authenticate("local-login", { session: false });
  }
}

export class ErrorMiddleware {
  static handle(
    err: any,
    req: Request,
    res: Response,
    _next: NextFunction,
  ): void {
    let statusCode = 500;
    let message = err?.message || "Internal server error";
    let errors: any[] = [];

    if (err instanceof HttpError) {
      statusCode = err.statusCode;
      message = err.message;
      if (err.details) {
        errors = Array.isArray(err.details) ? err.details : [err.details];
      }
    } else if (err?.error?.description || err?.error?.code) {
      statusCode = 502;
      message =
        err.error.description ||
        "Payment provider request failed. Check Razorpay configuration.";
      errors = [err.error];
    } else if (err instanceof mongoose.Error.ValidationError) {
      statusCode = 400;
      message = "Validation failed";

      errors = Object.values(err.errors).map((e: any) => {
        if (e.name === "CastError") {
          return {
            field: e.path,
            value: e.value,
            message: `${e.path} must be a valid ID`,
          };
        }

        return {
          field: e.path,
          message: e.message,
          value: e.value,
        };
      });
    } else if (err instanceof mongoose.Error.CastError) {
      statusCode = 400;
      if (err.path === "_id") {
        message = "Validation failed";
        errors.push({
          field: err.path,
          value: err.value,
          message: `${err.path} must be a valid ID`,
        });
      } else {
        message = `Invalid ${err.path}`;
        errors.push({
          field: err.path,
          value: err.value,
          message: `Invalid ${err.path}`,
        });
      }
    } else if (err instanceof MongoServerError && err.code === 11000) {
      statusCode = 409;

      const field = Object.keys(err.keyValue)[0];

      message = `${field} already exists`;

      errors.push({
        field,
        message,
      });
    } else if (err.name === "JsonWebTokenError") {
      statusCode = 401;
      message = "Invalid token";
    } else if (err.name === "TokenExpiredError") {
      statusCode = 401;
      message = "Token expired";
    } else if (err.response?.data?.error) {
      statusCode = err.response.status || 400;
      message =
        err.response.data.error.error_data?.details ||
        err.response.data.error.message;
    }

    logger.error("Unhandled request error", {
      message,
      statusCode,
      method: req.method,
      path: req.originalUrl,
      stack: err?.stack,
    });

    res.status(statusCode).json({
      success: false,
      responseStatusCode: statusCode,
      responseMessage: message,
      message,
      request: buildRequestMeta(req),
      ...(err?.code && { code: err.code }),
      ...(errors.length && { errors }),
    });
  }

  static notFound(req: Request, res: Response, _next: NextFunction): void {
    res.status(404).json({
      success: false,
      responseStatusCode: 404,
      responseMessage: "Route not found",
      message: "Route not found",
      request: buildRequestMeta(req),
    });
  }
}
