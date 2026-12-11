import { NextFunction, Request, Response } from "express";
import { handleRouteError } from "../utils/asyncHandler.js";
import httpResponse from "../utils/http.response.js";
import { configBootstrapService } from "../container.js";
import { ConfigurationItemDto, parseReorder } from "../dtos/configuration.dto.js";
import { routeParam } from "../utils/route-param.js";

/** The signed-in user's organisation: configurations are only read or changed inside it. */
const orgOf = (req: Request) => String(req.user?.organizationId ?? "");

export class ConfigurationController {
  getConfigurations = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      const organizationId = req.user?.organizationId;
      const { module, configType } = req.query;

      const result = await configBootstrapService.getConfigurations({
        organizationId: organizationId as string,
        module: module as string,
        configType: configType as string,
      });

      httpResponse(
        req,
        res,
        200,
        "Configurations fetched successfully",
        result,
      );
    } catch (error) {
      handleRouteError("ConfigurationController", error, next, req);
    }
  };

  createConfigItem = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      const dto = new ConfigurationItemDto(req.body);
      const result = await configBootstrapService.createConfigItem(
        orgOf(req),
        routeParam(req.params.configId),
        dto,
      );

      httpResponse(
        req,
        res,
        201,
        "Configuration item created successfully",
        result,
      );
    } catch (error) {
      handleRouteError("ConfigurationController", error, next, req);
    }
  };

  updateConfigItem = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      const dto = new ConfigurationItemDto(req.body);

      const result = await configBootstrapService.updateConfigItem(
        orgOf(req),
        routeParam(req.params.configId),
        routeParam(req.params.itemId),
        dto,
      );

      httpResponse(
        req,
        res,
        200,
        "Configuration item updated successfully",
        result,
      );
    } catch (error) {
      handleRouteError("ConfigurationController", error, next, req);
    }
  };

  deleteConfigItem = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      const result = await configBootstrapService.deleteConfigItem(
        orgOf(req),
        routeParam(req.params.configId),
        routeParam(req.params.itemId),
      );

      httpResponse(
        req,
        res,
        200,
        "Configuration item deleted successfully",
        result,
      );
    } catch (error) {
      handleRouteError("ConfigurationController", error, next, req);
    }
  };

  reorderConfigItems = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      const result = await configBootstrapService.reorderConfigItems(
        orgOf(req),
        routeParam(req.params.configId),
        parseReorder(req.body),
      );

      httpResponse(req, res, 200, "Configuration reordered successfully", {
        doc: result,
      });
    } catch (error) {
      handleRouteError("ConfigurationController", error, next, req);
    }
  };
}
