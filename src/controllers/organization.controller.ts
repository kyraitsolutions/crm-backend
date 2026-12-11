import { NextFunction, Request, Response } from "express";
import { handleRouteError } from "../utils/asyncHandler.js";
import {
  organizationOnboardingService,
  organizationService,
} from "../container.js";
import { OrganizationResponseDto } from "../dtos/organization.dto.js";
import { parseOnboardingRequest, parseOrganizationUpdate } from "../dtos/onboarding.dto.js";
import { parseOnboardingDraft } from "../dtos/onboarding-draft.dto.js";
import { OnboardingDraftService } from "../services/onboarding-draft.service.js";
import { HttpError } from "../utils/http.error.js";
import httpResponse from "../utils/http.response.js";

const onboardingDraftService = new OnboardingDraftService();

/**
 * The organization in the URL must be the signed-in user's own. The permission check runs
 * against the user's organization, so without this an owner of one organization could read
 * or change another one's details by putting its id in the URL.
 */
const ownOrganizationId = (req: Request): string => {
  const requested = String(req.params.organizationId || "");
  const own = String((req.user as { organizationId?: unknown } | undefined)?.organizationId ?? "");
  if (!requested || !own || requested !== own) throw HttpError.notFound("Organization not found");
  return own;
};

export class OrganizationController {
  createOrganizationOnboarding = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      const user = req.user as { id: string; email: string };
      const input = parseOnboardingRequest(req.body);
      const result = await organizationOnboardingService.createOrganization(input, {
        id: String(user.id),
        email: String(user.email),
      });
      httpResponse(req, res, 201, "Workspace created", result);
    } catch (error) {
      handleRouteError("OrganizationController", error, next, req);
    }
  };

  /** GET /organization/onboarding/draft → the saved unfinished form, or null. */
  getOnboardingDraft = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const user = req.user as { id: string };
      const draft = await onboardingDraftService.get(String(user.id));
      httpResponse(req, res, 200, "Onboarding draft", { doc: draft });
    } catch (error) {
      handleRouteError("OrganizationController", error, next, req);
    }
  };

  /** PUT /organization/onboarding/draft: saves progress (Continue / log out). */
  saveOnboardingDraft = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const user = req.user as { id: string };
      // Too late once the workspace exists: the draft would never be read again.
      if (await organizationService.isOrganizationExists(String(user.id))) {
        throw HttpError.conflict("Your workspace is already set up", undefined, "ORGANIZATION_EXISTS");
      }
      const draft = await onboardingDraftService.save(String(user.id), parseOnboardingDraft(req.body));
      httpResponse(req, res, 200, "Progress saved", { doc: draft });
    } catch (error) {
      handleRouteError("OrganizationController", error, next, req);
    }
  };

  getOrganizationDetails = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      const orgId = ownOrganizationId(req);
      const result = await organizationService.getOrganizationDetailsByOrganizationId(orgId);
      httpResponse(req, res, 200, "Organization details fetched successfully", result);
    } catch (error) {
      handleRouteError("OrganizationController", error, next, req);
    }
  };

  updateOrganizationDetails = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      const orgId = ownOrganizationId(req);
      // Company fields only (name, address, links, phone, tax ID, size, currency, logo), each
      // checked; phone stored as E.164 and the PIN / ZIP checked for the country.
      const update = parseOrganizationUpdate(req.body);
      const result = await organizationService.update(orgId, update as never);
      if (!result) throw HttpError.notFound("Organization not found");
      httpResponse(req, res, 200, "Company details saved", {
        doc: new OrganizationResponseDto(result as never),
      });
    } catch (error) {
      handleRouteError("OrganizationController", error, next, req);
    }
  };
}


