import { NextFunction, Request, Response } from "express";
import { handleRouteError } from "../utils/asyncHandler.js";
import {
  organizationOnboardingService,
  organizationService,
} from "../container.js";
import { CreateOrganizationDto } from "../dtos/organization.dto.js";
import { parseOnboardingRequest } from "../dtos/onboarding.dto.js";
import { parseOnboardingDraft } from "../dtos/onboarding-draft.dto.js";
import { OnboardingDraftService } from "../services/onboarding-draft.service.js";
import { HttpError } from "../utils/http.error.js";
import { parsePhoneInput } from "../utils/phone.util.js";
import { countryIsoOf, postalCodeProblem } from "../utils/address.util.js";
import httpResponse from "../utils/http.response.js";

const onboardingDraftService = new OnboardingDraftService();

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
      // const user = req.user as any;
      const { organizationId } = req.params;

      const orgId = organizationId as string;

      const result =
        await organizationService.getOrganizationDetailsByOrganizationId(orgId);
      httpResponse(
        req,
        res,
        200,
        "Organization details fetched successfully",
        result,
      );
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
      // const user = req.user as any;
      const { organizationId } = req.params;
      const payload = { ...req.body };
      // Company phone: checked for its country, stored as E.164 (400 INVALID_PHONE otherwise).
      if (payload.phone !== undefined) {
        payload.phone = parsePhoneInput(payload.phone, { label: "company phone number" });
      }
      // Postal code checked for the address's country (same rule as onboarding).
      if (payload.address && typeof payload.address === "object") {
        const message = postalCodeProblem(payload.address.pincode, countryIsoOf(payload.address.country));
        if (message) throw HttpError.badRequest(message, { field: "address.pincode", reason: "FORMAT" }, "INVALID_POSTAL_CODE");
      }

      const updateDto=new CreateOrganizationDto(payload)
      const orgId = organizationId as string;

      const result =await organizationService.update(orgId,updateDto);
      httpResponse(req,res,200,"Organization details fetched successfully",{
        doc:result,
      }
      );
    } catch (error) {
      handleRouteError("OrganizationController", error, next, req);
    }
  };
}


