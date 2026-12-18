import { NextFunction, Request, Response } from "express";
import { handleRouteError } from "../utils/asyncHandler.js";
import httpResponse from "../utils/http.response.js";
import { HttpError } from "../utils/http.error.js";
import {
  pushService,
  type PushPlatform,
} from "../modules/notifications/services/push.service.js";

const PLATFORMS: PushPlatform[] = ["android", "ios"];
const MAX_FID_LENGTH = 200;
const MAX_DETAIL_LENGTH = 120;

/** Optional text from the app: trimmed and cut short, empty → null. */
const detail = (value: unknown): string | null => {
  const text = typeof value === "string" ? value.trim().slice(0, MAX_DETAIL_LENGTH) : "";
  return text || null;
};

/** Kyra app phones that receive push notifications. */
export class PushDeviceController {
  private userId(req: Request): string {
    const userId = req.user?.id ? String(req.user.id) : "";
    if (!userId) throw HttpError.unauthorized("Unauthorized");
    return userId;
  }

  private fid(value: unknown): string {
    const fid = String(value ?? "").trim();
    if (!fid || fid.length > MAX_FID_LENGTH) {
      throw HttpError.badRequest("A valid device id (fid) is required.");
    }
    return fid;
  }

  /**
   * POST { fid, platform, rich?, deviceName?, osVersion?, appVersion?, permission? }
   * — after login and whenever Firebase gives a new id.
   * rich: true = this app build draws its own notifications (data-only pushes).
   */
  register = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const body = req.body ?? {};
      const platform = String(body.platform || "") as PushPlatform;
      if (!PLATFORMS.includes(platform)) {
        throw HttpError.badRequest("platform must be android or ios.");
      }
      await pushService.registerDevice(
        this.userId(req),
        this.fid(body.fid),
        platform,
        body.rich === true,
        {
          email: detail(req.user?.email),
          deviceName: detail(body.deviceName),
          osVersion: detail(body.osVersion),
          appVersion: detail(body.appVersion),
          permission: detail(body.permission),
        },
      );
      httpResponse(req, res, 200, "Device registered for push notifications", {
        doc: { success: true },
      });
    } catch (error) {
      handleRouteError("PushDeviceController", error, next, req);
    }
  };

  /** DELETE /:fid — on logout, so the next person on this phone gets nothing of yours. */
  remove = async (req: Request, res: Response, next: NextFunction) => {
    try {
      await pushService.removeDevice(this.userId(req), this.fid(req.params.fid));
      httpResponse(req, res, 200, "Device removed", { doc: { success: true } });
    } catch (error) {
      handleRouteError("PushDeviceController", error, next, req);
    }
  };
}
