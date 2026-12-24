import logger from "../../utils/logger.js";
import { AdminAuditLog } from "../models/admin-audit-log.model.js";
import type { AdminActor } from "./admin-http.js";

// Writes the admin audit trail. Never throws: a failed log line must not undo the change itself,
// but it is reported in the server log.

export type AuditEntry = {
  action: string;
  targetType: string;
  targetId?: string;
  targetLabel?: string;
  organizationId?: string | null;
  summary: string;
  before?: Record<string, unknown>;
  after?: Record<string, unknown>;
};

/** Only the keys whose values differ, so the log shows what actually changed. */
export function diff(before: Record<string, unknown>, after: Record<string, unknown>) {
  const changedBefore: Record<string, unknown> = {};
  const changedAfter: Record<string, unknown> = {};
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (JSON.stringify(before[key] ?? null) !== JSON.stringify(after[key] ?? null)) {
      changedBefore[key] = before[key] ?? null;
      changedAfter[key] = after[key] ?? null;
    }
  }
  return { before: changedBefore, after: changedAfter };
}

export async function audit(actor: AdminActor | null, entry: AuditEntry) {
  try {
    await AdminAuditLog.create({
      adminId: actor?.id || null,
      adminEmail: actor?.email || "",
      adminName: actor?.name || "",
      action: entry.action,
      targetType: entry.targetType,
      targetId: entry.targetId,
      targetLabel: entry.targetLabel,
      organizationId: entry.organizationId || null,
      summary: entry.summary,
      changes: entry.before || entry.after ? { before: entry.before, after: entry.after } : null,
      ip: actor?.ip,
      userAgent: actor?.userAgent,
    });
  } catch (error) {
    logger.error("Admin audit log write failed", { action: entry.action, error: (error as Error).message });
  }
}
