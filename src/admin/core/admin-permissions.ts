// Who can do what in the admin dashboard. The API enforces this on every route; the dashboard
// reads the same list (GET /admin/auth/me → permissions) to hide what an admin can't use.
//
// SUPER_ADMIN  everything, including the Kyra team (invite, roles, disable)
// ADMIN        clients (incl. emailing them in bulk), plans, subscriptions, invoices, audit log
// SUPPORT      sees everything a client has and helps with their profile; no billing changes
// Deleting (and restoring) a client is SUPER_ADMIN only.

export const ADMIN_ROLES = ["SUPER_ADMIN", "ADMIN", "SUPPORT"] as const;
export type AdminRole = (typeof ADMIN_ROLES)[number];

export const ADMIN_PERMISSIONS = [
  "dashboard.view",
  "clients.view",
  "clients.edit",
  "clients.message",
  "clients.delete",
  "plans.view",
  "plans.edit",
  "subscriptions.edit",
  "invoices.view",
  "invoices.edit",
  "audit.view",
  "team.view",
  "team.manage",
] as const;
export type AdminPermission = (typeof ADMIN_PERMISSIONS)[number];

const ROLE_PERMISSIONS: Record<AdminRole, readonly AdminPermission[]> = {
  SUPER_ADMIN: ADMIN_PERMISSIONS,
  ADMIN: [
    "dashboard.view",
    "clients.view",
    "clients.edit",
    "clients.message",
    "plans.view",
    "plans.edit",
    "subscriptions.edit",
    "invoices.view",
    "invoices.edit",
    "audit.view",
    "team.view",
  ],
  SUPPORT: ["dashboard.view", "clients.view", "clients.edit", "plans.view", "invoices.view", "team.view"],
};

export const permissionsFor = (role: AdminRole): AdminPermission[] => [...(ROLE_PERMISSIONS[role] || [])];

export const roleCan = (role: AdminRole, permission: AdminPermission) => (ROLE_PERMISSIONS[role] || []).includes(permission);
