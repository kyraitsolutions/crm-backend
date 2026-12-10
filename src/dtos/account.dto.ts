import { HttpError } from "../utils/http.error.js";
export class AccountDto {
  id: string;
  createdBy: string;
  organizationId: string;
  accountName: string;
  email: string;
  status: string;
  createdAt: string;
  updatedAt: string;

  constructor(data: {
    id: string;
    createdBy: string;
    accountName: string;
    organizationId: string;
    email: string;
    status: string;
    createdAt: string;
    updatedAt: string;
  }) {
    this.id = data.id;
    this.createdBy = data.createdBy;
    this.organizationId = data.organizationId;
    this.accountName = data.accountName;
    this.email = data.email;
    this.status = data.status;
    this.createdAt = data.createdAt;
    this.updatedAt = data.updatedAt;
  }
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
export const WORKSPACE_NAME_MAX = 60;

/** Trimmed workspace name, 2–60 characters; null when invalid. */
export const cleanWorkspaceName = (value: unknown) => {
  const name = typeof value === "string" ? value.trim().replace(/\s+/g, " ") : "";
  return name.length >= 2 && name.length <= WORKSPACE_NAME_MAX ? name : null;
};
/** Lower-cased email, or null when invalid. */
export const cleanWorkspaceEmail = (value: unknown) => {
  const email = typeof value === "string" ? value.trim().toLowerCase() : "";
  return email.length <= 254 && EMAIL_RE.test(email) ? email : null;
};

const pickFields = (data: unknown, allowed: string[]) => {
  const body = (data && typeof data === "object" ? data : {}) as Record<string, unknown>;
  const unknownFields = Object.keys(body).filter((key) => !allowed.includes(key));
  if (unknownFields.length) throw HttpError.badRequest(`Unknown fields: ${unknownFields.join(", ")}`, undefined, "WORKSPACE_INVALID");
  return body;
};

export class CreateAccountDto {
  accountName: string;
  email: string;
  constructor(data: unknown) {
    const body = pickFields(data, ["accountName", "email"]);
    const accountName = cleanWorkspaceName(body.accountName);
    const email = cleanWorkspaceEmail(body.email);
    if (!accountName) throw HttpError.badRequest(`Enter a workspace name (2–${WORKSPACE_NAME_MAX} characters).`, { field: "accountName" }, "WORKSPACE_INVALID");
    if (!email) throw HttpError.badRequest("Enter a valid email address.", { field: "email" }, "WORKSPACE_INVALID");
    this.accountName = accountName;
    this.email = email;
  }
}

/** PUT /account/:accountId: rename and/or change the workspace email. */
export class UpdateAccountDto {
  accountName?: string;
  email?: string;
  constructor(data: unknown) {
    const body = pickFields(data, ["accountName", "email"]);
    if (body.accountName !== undefined) {
      const accountName = cleanWorkspaceName(body.accountName);
      if (!accountName) throw HttpError.badRequest(`Enter a workspace name (2–${WORKSPACE_NAME_MAX} characters).`, { field: "accountName" }, "WORKSPACE_INVALID");
      this.accountName = accountName;
    }
    if (body.email !== undefined) {
      const email = cleanWorkspaceEmail(body.email);
      if (!email) throw HttpError.badRequest("Enter a valid email address.", { field: "email" }, "WORKSPACE_INVALID");
      this.email = email;
    }
    if (this.accountName === undefined && this.email === undefined) throw HttpError.badRequest("Nothing to change.", undefined, "WORKSPACE_INVALID");
  }
}

export class CreateAccountResponseDto {
  id: string;
  accountName: string;
  email: string;

  constructor(data: { id: string; accountName: string; email: string }) {
    this.id = data.id;
    this.accountName = data.accountName;
    this.email = data.email;
  }
}

export class AccountAccessDto {
  accountId: string;
  permissions: string[];

  constructor(data: { accountId: string; permissions: string[] }) {
    this.accountId = data.accountId;
    this.permissions = data.permissions;
  }
}
