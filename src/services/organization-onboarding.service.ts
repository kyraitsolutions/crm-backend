import { HttpError } from "../utils/http.error.js";
import mongoose from "mongoose";
import { ROLES } from "../config/permissions.js";
import { DASHBOARD_URL_PATH } from "../constants/path.js";
import {
  CreateOrganizationDto,
  CreateOrganizationResponseDto,
} from "../dtos/organization.dto.js";
import { AccountService } from "./account.service.js";
import { ConfigBootstrapService } from "./configBootstrap.service.js";
import { EmailService } from "./email.service.js";
import { OrganizationService } from "./organization.service.js";
import { RbacService } from "./rbac.service.js";
import { SubscriptionService } from "./subscription.service.js";
import { UserService } from "./user.service.js";
import { UserProfileService } from "./userprofile.service.js";
import { TApiResponse } from "../types/api-response.type.js";
import type { OnboardingInput } from "../dtos/onboarding.dto.js";
import logger from "../utils/logger.js";
import { OnboardingDraftService } from "./onboarding-draft.service.js";

export class OrganizationOnboardingService {
  constructor(
    private organizationService: OrganizationService,
    private userService: UserService,
    private userProfileService: UserProfileService,
    private accountService: AccountService,
    private rbacService: RbacService,
    private configBootstrapService: ConfigBootstrapService,
    private emailService: EmailService,
    private subscriptionService: SubscriptionService,
    private draftService: Pick<OnboardingDraftService, "remove"> = new OnboardingDraftService(),
  ) {}

  /**
   * Creates the workspace in one transaction: organization, trial, roles, owner
   * membership, first account, profile details, default configs, onboarding flag.
   * The welcome email is queued only after the commit (never for a rolled-back workspace).
   */
  async createOrganization(
    input: OnboardingInput,
    actor: { id: string; email: string },
  ): Promise<TApiResponse<CreateOrganizationResponseDto>> {
    // Cheap checks first, outside the transaction.
    if (await this.organizationService.isOrganizationExists(actor.id)) {
      throw HttpError.conflict("Your workspace is already set up", undefined, "ORGANIZATION_EXISTS");
    }

    const slug = await this.organizationService.generateUniqueSlug(input.name);
    // The new setup screens have no company email; the owner's email is used instead
    // (it was "" before, which collided with every other workspace without an email).
    const workspaceEmail = (input.email || actor.email).toLowerCase();

    const organizationData = new CreateOrganizationDto({
      name: input.name,
      slug,
      email: workspaceEmail,
      createdBy: actor.id,
      website: input.website,
      industry: input.industry,
      companySize: input.companySize,
      phone: input.phone,
      currency: input.currency,
      taxId: input.taxId,
      address: input.address as CreateOrganizationDto["address"],
      privacyPolicy: input.privacyPolicy,
      terms: input.terms,
    } as CreateOrganizationDto);

    const profile = compact({
      firstName: input.firstName,
      lastName: input.lastName,
      jobTitle: input.jobTitle,
      profilePicture: input.profilePicture,
      // Older clients only send the company phone, which used to be copied here.
      phone: input.profilePhone ?? input.phone,
    });

    const session = await mongoose.startSession();
    let organization: Awaited<ReturnType<OrganizationService["create"]>> = null;
    try {
      await session.withTransaction(async () => {
        // Re-check inside the transaction: a double-click must not create two workspaces.
        if (await this.organizationService.isOrganizationExists(actor.id, session)) {
          throw HttpError.conflict("Your workspace is already set up", undefined, "ORGANIZATION_EXISTS");
        }

        organization = await this.organizationService.create(
          { ...organizationData, useCases: input.goals } as CreateOrganizationDto,
          session,
        );
        const organizationId = String(organization?.id);

        await this.subscriptionService.createTrialForOrganization(organizationId, session);

        const roles = await this.rbacService.createDefaultRolesAndPermissions(organizationId, session);
        const ownerRole = roles.find((r: { name: string }) => r.name === ROLES.OWNER);
        await this.organizationService.createOrganizationMember(
          { userId: actor.id, organizationId: organization?.id, roleId: ownerRole?.id },
          session,
        );

        await this.accountService.createAccount(
          actor.id,
          organizationId,
          { accountName: input.name, email: workspaceEmail },
          session,
        );

        await this.userService.updateUser(actor.id, { onboarding: true }, session);
        await this.draftService.remove(actor.id, session); // the saved form is now the workspace
        if (Object.keys(profile).length) {
          await this.userProfileService.update(actor.id, { userId: actor.id, ...profile }, session);
        }

        await this.configBootstrapService.seedDefaultConfigs({ organizationId, userId: actor.id, session });
      });
    } catch (error) {
      throw toOnboardingError(error);
    } finally {
      await session.endSession();
    }

    const created = organization as unknown as { id: string; name: string; createdAt?: Date } | null;

    // After the commit; a queue hiccup must not fail a workspace that now exists.
    void this.emailService
      .onboardingEmail({
        organizationName: created?.name,
        firstName: input.firstName,
        lastName: input.lastName,
        email: actor.email,
        dashboardUrl: DASHBOARD_URL_PATH,
        createdAt: created?.createdAt,
        year: new Date().getFullYear(),
      })
      .catch((error: unknown) =>
        logger.warn("Onboarding email not queued", { error: (error as Error)?.message, userId: actor.id }),
      );

    return { doc: { id: String(created?.id), name: String(created?.name) } };
  }
}

/** Drops undefined values so a $set never blanks a field the user didn't send. */
function compact<T extends Record<string, unknown>>(value: T): Partial<T> {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as Partial<T>;
}

/** Duplicate-key races → clear 409s instead of a raw Mongo 500. */
function toOnboardingError(error: unknown): unknown {
  const mongo = error as { code?: number; keyPattern?: Record<string, unknown> };
  if (mongo?.code !== 11000) return error;
  if (mongo.keyPattern?.email) {
    return HttpError.conflict(
      "This email is already used by another workspace",
      undefined,
      "ORGANIZATION_EMAIL_TAKEN",
    );
  }
  if (mongo.keyPattern?.slug) {
    return HttpError.conflict("Please try again", undefined, "ORGANIZATION_SLUG_TAKEN");
  }
  return HttpError.conflict("Your workspace is already set up", undefined, "ORGANIZATION_EXISTS");
}
