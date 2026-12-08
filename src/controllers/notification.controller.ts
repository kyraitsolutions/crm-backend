import { NextFunction, Request, Response } from "express";
import { handleRouteError } from "../utils/asyncHandler.js";
import { notificationService } from "../container.js";
import httpResponse from "../utils/http.response.js";
import { HttpError } from "../utils/http.error.js";
import { parsePageQuery } from "../modules/notifications/utils/page-query.util.js";

export class NotificationController {
  private orgId(req: Request) {
    // The signed-in user's organization wins; the URL value is only a fallback for old tokens.
    const organizationId = String(req.user?.organizationId || req.params.organizationId || "");
    if (!organizationId) {
      throw HttpError.forbidden("Organization is required");
    }
    return organizationId;
  }

  private userId(req: Request) {
    return req.user?.id ? String(req.user.id) : null;
  }

  getNotifications = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      const organizationId = this.orgId(req);
      const pageQuery = parsePageQuery(req.query);
      const result = pageQuery
        ? await notificationService.getNotificationPage(organizationId, this.userId(req), pageQuery)
        : await notificationService.getAllNotifications(organizationId, this.userId(req));
      httpResponse(req, res, 200, "notifications fetched successfully", result);
    } catch (error) {
      handleRouteError("NotificationController", error, next, req);
    }
  };

  markAsRead = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const notification = await notificationService.markAsRead(
        this.orgId(req),
        String(req.params.notificationId),
        this.userId(req),
      );
      httpResponse(req, res, 200, "Notification marked as read", {
        doc: notification,
      });
    } catch (error) {
      handleRouteError("NotificationController", error, next, req);
    }
  };

  markAllAsRead = async (req: Request, res: Response, next: NextFunction) => {
    try {
      await notificationService.markAllAsRead(this.orgId(req), this.userId(req));
      httpResponse(req, res, 200, "All notifications marked as read", {
        doc: { success: true },
      });
    } catch (error) {
      handleRouteError("NotificationController", error, next, req);
    }
  };
}
