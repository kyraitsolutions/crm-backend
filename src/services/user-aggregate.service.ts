// services/user-aggregate.service.ts

import { ROLES } from "../config/permissions.js";
import { rbacService } from "../container.js";
import { TApiResponse } from "../types/api-response.type.js";
import { TUserAggregate } from "../types/user.type.js";
import { OrganizationService } from "./organization.service.js";
import { SubscriptionService } from "./subscription.service.js";
import { UserService } from "./user.service.js";

export class UserAggregateService {
  constructor(
    private userService: UserService,
    private organizationService: OrganizationService,
    private subscriptionService: SubscriptionService,
  ) {}

  async getMe(
    userId: string,
    role: { id: string; name: string; level: number },
    includes: string[],
  ): Promise<TApiResponse<TUserAggregate>> {
    // The user, organization and permissions are independent: fetch them together.
    const wantsPermissions = includes.includes("permissions") && role && role.id;
    const [user, orgDetails, perms] = await Promise.all([
      this.userService.getUserById(userId),
      includes.includes("organization")
        ? this.organizationService.getOrganizationMembersByUserId(userId)
        : Promise.resolve(null),
      !wantsPermissions
        ? Promise.resolve([] as string[])
        : role.name === ROLES.OWNER
          ? Promise.resolve(["*"])
          : rbacService.getPermissionsByRole(role.id).then(({ docs }) => docs as string[]),
    ]);

    const organization = orgDetails ? orgDetails?.organizationId : null;
    // A deactivated member keeps signing in but the app shows them as inactive.
    const membershipActive =
      orgDetails && typeof (orgDetails as any).isActive === "boolean" ? (orgDetails as any).isActive : true;

    const orgId =
      (organization as any)?.id ||
      (organization as any)?._id ||
      (typeof organization === "string" ? organization : null);

    // The legacy per-user subscription is only the fallback, so it is loaded only then.
    let subscription = null;
    if (orgId) {
      try {
        subscription = await this.subscriptionService.getSnapshot(String(orgId));
      } catch {
        subscription = await this.subscriptionService.getCurrentSubscription(userId);
      }
    } else {
      subscription = await this.subscriptionService.getCurrentSubscription(userId);
    }

    return {
      doc: {
        ...user,
        ...(organization && { organization }),
        ...(role && {
          role: { name: role.name, level: role.level },
        }),
        ...(perms && perms.length && { permissions: perms }),
        ...(subscription && { subscription: subscription }),
        membershipActive,
      },
    };
  }
}
