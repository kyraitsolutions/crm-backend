import { HttpError } from "../utils/http.error.js";
// import { AccountDto, CreateAccountDto } from "../dtos/account.dto.js";
import { ClientSession } from "mongoose";
import { ROLES } from "../config/permissions.js";
import {
  AccountAccessDto,
  AccountDto,
  CreateAccountDto,
  CreateAccountResponseDto,
  UpdateAccountDto,
} from "../dtos/account.dto.js";
import { AccountRepository } from "../repositories/account.repository.js";
// import { TeamRepository } from "../repositories/team.repository.js";
import { UserAccountRepository } from "../repositories/user-account.repository.js";
import {
  TApiResponse,
  TPaginatedResponse,
} from "../types/api-response.type.js";
import { TUser } from "../types/user.type.js";
import { TAccount, TCreateAccount } from "./../types/account.type.js";
import { RbacService } from "./rbac.service.js";
import { SubscriptionService } from "./subscription.service.js";
import { USAGE_METRIC } from "../constants/subscription.constant.js";
import { TRole } from "../types/roles-permissions.type.js";
import { ActivityLogService } from "./activityLog.service.js";
import { Types } from "mongoose";
import { UserAccount } from "../models/user.accounts.model.js";
import { AccountModel } from "../models/accounts.model.js";
import { OrganizationSubscription } from "../models/organization-subscription.model.js";
import { ConversationModel } from "../models/conversations.model.js";

/** What the workspace picker shows on each card. */
export type TWorkspaceSummary = {
  id: string;
  memberCount: number;
  plan: string | null;
  lastActiveAt: string | null;
};

/** "Pro" for an active plan, "Pro trial" while trialing, null without a subscription. */
export const planLabel = (name?: string | null, status?: string | null) => {
  const plan = String(name ?? "").trim();
  if (!plan) return null;
  return status === "trialing" ? `${plan} trial` : plan;
};

export class AccountService {
  constructor(
    private rbacService: RbacService,
    private accountRepository: AccountRepository,
    private userAccountRepository: UserAccountRepository,
    // private teamRepository: TeamRepository,
    // private userRepository: UserRepository,
    // private emailService: EmailService,
  ) {}
  private activityLogService = new ActivityLogService();

  async getAccountById(accountId: string): Promise<TApiResponse<AccountDto>> {
    if (!accountId) throw HttpError.badRequest("Account id is required");

    const account = await this.accountRepository.findOne(accountId);

    if (!account) {
      throw HttpError.notFound("Account not found");
    }

    return {
      doc: new AccountDto(account),
    };
  }

  async getAllAccounts(
    user: TUser,
    role: TRole,
  ): Promise<TPaginatedResponse<AccountDto>> {
    // const role = await this.rbacService.getRoleById(user.role?.id as string);
    let accounts: TAccount[] | null = [];
    // let totalDocs = null;

    if (role?.name === ROLES.OWNER) {
      const [fetchedAccounts] = await Promise.all([
        this.accountRepository.findAll(user.id as string),
        // this.accountRepository.countDocuments({
        //   createdBy: user.id as string,
        // }),
      ]);

      accounts = fetchedAccounts ?? [];
      // totalDocs = docsCount;

      // accounts = await this.accountRepository.findAll(user.id as string);
      // docsCount = await this.accountRepository.countDocuments({
      //   createdBy: user.id as string,
      // });
    } else {
      const teamMember =
        await this.userAccountRepository.getUserAccontsByUserId(
          user.id as string,
        );
      const accountIds = teamMember.map((acc: any) => acc.accountId);
      accounts = await this.accountRepository.findAccountsByIds(accountIds);
    }

    return {
      docs: accounts?.length ? accounts?.map((account) => account) : [],
    };
  }

  /**
   * Workspace picker cards: members, plan and last activity for the workspaces this user can open
   * (the same set `getAllAccounts` returns, so nothing outside the user's access is counted).
   * Last activity = the newest conversation update (index accountId + updatedAt), else the workspace's own.
   */
  async getWorkspaceSummaries(user: TUser, role: TRole): Promise<{ docs: TWorkspaceSummary[] }> {
    const { docs } = await this.getAllAccounts(user, role);
    const accounts = (docs ?? []).slice(0, 50) as unknown as Array<TAccount & { id: string; createdBy?: unknown; organizationId?: unknown; updatedAt?: Date }>;
    if (!accounts.length) return { docs: [] };

    const ids = accounts.map((a) => new Types.ObjectId(String(a.id)));
    const orgIds = [...new Set(accounts.map((a) => String(a.organizationId ?? "")).filter(Boolean))];

    const [members, subscriptions, latest] = await Promise.all([
      UserAccount.aggregate<{ _id: Types.ObjectId; users: Types.ObjectId[] }>([
        { $match: { accountId: { $in: ids } } },
        { $group: { _id: "$accountId", users: { $addToSet: "$userId" } } },
      ]),
      OrganizationSubscription.find({ organizationId: { $in: orgIds } })
        .sort({ createdAt: -1 })
        .populate<{ planId: { name?: string } | null }>("planId", "name")
        .lean(),
      Promise.all(
        ids.map((accountId) =>
          ConversationModel.findOne({ accountId }).sort({ updatedAt: -1 }).select({ updatedAt: 1 }).lean<{ updatedAt?: Date } | null>(),
        ),
      ),
    ]);

    const usersBy = new Map(members.map((m) => [String(m._id), new Set(m.users.map(String))]));
    const planBy = new Map<string, string | null>();
    for (const sub of subscriptions) {
      const org = String(sub.organizationId);
      if (!planBy.has(org)) planBy.set(org, planLabel(sub.planId?.name, sub.status));
    }

    return {
      docs: accounts.map((account, i) => {
        const users = new Set(usersBy.get(String(account.id)) ?? []);
        if (account.createdBy) users.add(String(account.createdBy));
        const last = latest[i]?.updatedAt ?? account.updatedAt ?? null;
        return {
          id: String(account.id),
          memberCount: Math.max(1, users.size),
          plan: planBy.get(String(account.organizationId)) ?? null,
          lastActiveAt: last ? new Date(last).toISOString() : null,
        };
      }),
    };
  }

  async getAccountAccess(
    userId: string,
    accountId: string,
    role?: string,
  ): Promise<TApiResponse<AccountAccessDto>> {
    if (!accountId) throw HttpError.badRequest("Account id is required");

    const account = await this.accountRepository.findOne(accountId);

    if (!account) {
      throw HttpError.notFound("Account not found");
    }

    if (role === ROLES.OWNER) {
      return {
        doc: {
          accountId: accountId,
          permissions: ["*"],
        },
      };
    }

    // 1. Get account member
    const member = await this.userAccountRepository.getUserAccountByAccountId(
      userId,
      accountId,
    );

    if (!member) {
      throw HttpError.forbidden("Access denied to this account");
    }

    // 2. Get role
    const accountRole = await this.rbacService.getRoleById(
      member?.roleId as string,
    );

    let permissions: string[] = [];

    const { docs } = await this.rbacService.getPermissionsByRole(
      accountRole?.id as string,
    );

    permissions = docs;

    return {
      doc: {
        accountId,
        // role: {
        //   id: role?.id,
        //   name: role.name,
        // },
        permissions,
      },
    };
  }

  async createAccount(
    id: string,
    orgId: string,
    dto: CreateAccountDto,
    session?: ClientSession,
  ): Promise<TApiResponse<CreateAccountResponseDto>> {
    let existingAccount = await this.accountRepository.findAccountByEmail(
      dto?.email as string,
    );

    if (existingAccount) {
      throw HttpError.conflict("A workspace already uses this email. Use a different one.", { field: "email" }, "WORKSPACE_EMAIL_TAKEN");
    }

    if (!session) {
      await new SubscriptionService().checkLimit(orgId, USAGE_METRIC.ACCOUNTS);
    }

    const accountData: TCreateAccount = {
      createdBy: id,
      organizationId: orgId,
      accountName: dto.accountName as string,
      email: dto.email as string,
      status: "active",
    };

    const account = await this.accountRepository.create(accountData, session);

    await this.activityLogService.logCreate({
      accountId: String((account as any)?.id || (account as any)?._id),
      organizationId: orgId,
      entityType: "account",
      entityId: String((account as any)?.id || (account as any)?._id),
      actor: this.activityLogService.userActor({ id }),
      metadata: { accountName: account?.accountName, email: account?.email },
    });

    // this.emailService.queueAccountCreationEmail(
    //   account?.email,
    //   account?.accountName,
    // );

    return {
      doc: new CreateAccountResponseDto(account),
    };
  }

  /** Rename / change email. The route guard has already checked the organisation. */
  async updateAccount(id: string, orgId: string, userId: string, dto: UpdateAccountDto): Promise<TApiResponse<TAccount>> {
    const account = await this.accountRepository.findOne(id);
    if (!account || String((account as any).organizationId) !== String(orgId)) {
      throw HttpError.notFound("Workspace not found", undefined, "ACCOUNT_NOT_FOUND");
    }
    if (dto.email && dto.email !== account.email) {
      const taken = await this.accountRepository.findAccountByEmail(dto.email);
      if (taken && String((taken as any).id ?? (taken as any)._id) !== String(id)) {
        throw HttpError.conflict("A workspace already uses this email. Use a different one.", { field: "email" }, "WORKSPACE_EMAIL_TAKEN");
      }
    }
    const changes: Partial<TAccount> = {};
    if (dto.accountName !== undefined) changes.accountName = dto.accountName;
    if (dto.email !== undefined) changes.email = dto.email;
    const updated = await AccountModel.findByIdAndUpdate(id, { $set: changes }, { new: true, runValidators: true });
    const doc = updated?.toJSON() as unknown as TAccount;

    await this.activityLogService.logUpdate({
      accountId: id,
      organizationId: orgId,
      entityType: "account",
      entityId: id,
      actor: this.activityLogService.userActor({ id: userId }),
      oldDoc: { accountName: account.accountName, email: account.email },
      newDoc: { accountName: doc?.accountName, email: doc?.email },
    } as never);

    return { doc };
  }

  /** Deletes a workspace. The organisation's last workspace can't be deleted. */
  async deleteAccount(id: string, orgId: string, userId?: string): Promise<TApiResponse<{ id: string }>> {
    const account = await this.accountRepository.findOne(id);
    if (!account || String((account as any).organizationId) !== String(orgId)) {
      throw HttpError.notFound("Workspace not found", undefined, "ACCOUNT_NOT_FOUND");
    }
    const remaining = await this.accountRepository.countDocuments({ organizationId: (account as any).organizationId });
    if (remaining <= 1) {
      throw HttpError.conflict("This is your only workspace, so it can't be deleted.", undefined, "LAST_WORKSPACE");
    }

    const result = await this.accountRepository.delete(id);
    // Nobody keeps access to a workspace that no longer exists.
    await UserAccount.deleteMany({ accountId: id });

    await this.activityLogService.logDelete({
      accountId: id,
      organizationId: String((account as any)?.organizationId || ""),
      entityType: "account",
      entityId: id,
      actor: this.activityLogService.userActor({ id: userId }),
      metadata: { accountName: (account as any)?.accountName },
      deletedData: {
        accountName: (account as any)?.accountName,
        email: (account as any)?.email,
      },
    });

    return {
      doc: { id: String(result?.id) },
    };
  }
}
