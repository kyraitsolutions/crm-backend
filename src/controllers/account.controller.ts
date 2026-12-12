import { NextFunction, Request, Response } from "express";
import { handleRouteError } from "../utils/asyncHandler.js";
import { accountService } from "../container.js";
import { CreateAccountDto, UpdateAccountDto } from "../dtos/account.dto.js";
import { TUser } from "../types/user.type.js";
import httpResponse from "../utils/http.response.js";
import { TRole } from "../types/roles-permissions.type.js";
import { routeParam } from "../utils/route-param.js";

export class AccountController {
  getAccounts = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const user = req.user;
      const role = req.user?.role as TRole;
      const result = await accountService.getAllAccounts(user as TUser, role);

      httpResponse(req, res, 200, "Accounts fetched successfully", result);
    } catch (error) {
      handleRouteError("AccountController", error, next, req);
    }
  };

  /** GET /account/workspaces/summary: members, plan and last activity per workspace (picker cards). */
  getWorkspaceSummaries = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const result = await accountService.getWorkspaceSummaries(req.user as TUser, req.user?.role as TRole);
      httpResponse(req, res, 200, "Workspace summaries fetched", result);
    } catch (error) {
      handleRouteError("AccountController", error, next, req);
    }
  };

  getAccountById = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      const accountId = routeParam(req.params.accountId);
      const result = await accountService.getAccountById(accountId);

      httpResponse(req, res, 200, "Account fetched successfully", result);
    } catch (error) {
      handleRouteError("AccountController", error, next, req);
    }
  };

  getAccountAccess = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ) => {
    try {
      const userId = req?.user?.id;
      const role = req?.user?.role;
      const accountId = routeParam(req.params.accountId);

      const result = await accountService.getAccountAccess(
        userId as string,
        accountId,
        role?.name as string,
      );

      httpResponse(
        req,
        res,
        200,
        "Account access fetched successfully",
        result,
      );
    } catch (error) {
      handleRouteError("AccountController", error, next, req);
    }
  };

  createAccount = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      const user = req.user;
      const createAccountDto = new CreateAccountDto(req.body);

      const result = await accountService.createAccount(
        user?.id as string,
        user?.organizationId as string,
        createAccountDto,
      );

      httpResponse(req, res, 201, "Account created successfully", result);
    } catch (error) {
      handleRouteError("AccountController", error, next, req);
    }
  };

  deleteAccount = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const id = routeParam(req.params.accountId);
      const result = await accountService.deleteAccount(id, req.user?.organizationId as string, req.user?.id as string);
      httpResponse(req, res, 200, "Account deleted successfully", result);
    } catch (error) {
      handleRouteError("AccountController", error, next, req);
    }
  };

  /** PUT /account/:accountId: rename / change email (the request used to hang: no response was sent). */
  updateAccount = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const dto = new UpdateAccountDto(req.body);
      const result = await accountService.updateAccount(routeParam(req.params.accountId), req.user?.organizationId as string, req.user?.id as string, dto);
      httpResponse(req, res, 200, "Workspace updated", result);
    } catch (error) {
      handleRouteError("AccountController", error, next, req);
    }
  };
}
