import { Request, Response, NextFunction } from "express";
import { handleRouteError } from "../utils/asyncHandler.js";
import httpResponse from "../utils/http.response.js";
import { recyclebinService } from "../container.js";
import { routeParam } from "../utils/route-param.js";
import { HttpError } from "../utils/http.error.js";

/** Record ids from the body: 24-hex ids only (others used to reach Mongo as a CastError), up to 500. */
const idsFrom = (body: unknown): string[] => {
  const raw = (body as { ids?: unknown })?.ids;
  if (!Array.isArray(raw) || !raw.length) throw HttpError.badRequest("Select at least one record", undefined, "RECYCLEBIN_IDS_REQUIRED");
  if (raw.length > 500) throw HttpError.badRequest("Select up to 500 records at a time", undefined, "RECYCLEBIN_TOO_MANY");
  const ids = raw.map(String);
  if (ids.some((id) => !/^[a-f\d]{24}$/i.test(id))) throw HttpError.badRequest("Some records weren't recognised. Reload and try again.", undefined, "RECYCLEBIN_IDS_INVALID");
  return ids;
};

export class RecyclebinController {
  list = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const accountId = routeParam(req.params.accountId);
      const docs = await recyclebinService.list(accountId);
      httpResponse(req, res, 200, "Recycle bin fetched", { docs });
    } catch (error) {
      handleRouteError("RecyclebinController.list", error, next, req);
    }
  };

  restore = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const accountId = routeParam(req.params.accountId);
      const doc = await recyclebinService.restore(accountId, idsFrom(req.body));
      httpResponse(req, res, 200, "Records restored", { doc });
    } catch (error) {
      handleRouteError("RecyclebinController.restore", error, next, req);
    }
  };

  remove = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const accountId = routeParam(req.params.accountId);
      const doc = await recyclebinService.permanentDelete(accountId, idsFrom(req.body));
      httpResponse(req, res, 200, "Records deleted permanently", { doc });
    } catch (error) {
      handleRouteError("RecyclebinController.remove", error, next, req);
    }
  };

  empty = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const accountId = routeParam(req.params.accountId);
      const doc = await recyclebinService.empty(accountId);
      httpResponse(req, res, 200, "Recycle bin emptied", { doc });
    } catch (error) {
      handleRouteError("RecyclebinController.empty", error, next, req);
    }
  };
}
