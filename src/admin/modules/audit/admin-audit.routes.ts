import { Router } from "express";
import { Types } from "mongoose";
import { z } from "zod";

import { requireAdminPermission } from "../../core/admin-auth.middleware.js";
import { adminRoute, escapeRegex, listQuerySchema, ok, pagination, parse } from "../../core/admin-http.js";
import { AdminAuditLog } from "../../models/admin-audit-log.model.js";

// /api/admin/audit
//   GET /   ?adminId=&targetType=&organizationId=&action=&search=&from=&to=&page=&limit=   audit.view
// Read-only: entries are written by src/admin/core/admin-audit.ts on every admin change.

const auditListSchema = listQuerySchema.extend({
  adminId: z.string().regex(/^[a-f\d]{24}$/i).optional(),
  organizationId: z.string().regex(/^[a-f\d]{24}$/i).optional(),
  targetType: z.string().trim().max(40).optional(),
  action: z.string().trim().max(60).optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
});

async function listAudit(query: z.output<typeof auditListSchema>) {
  const filter: Record<string, unknown> = {};
  if (query.adminId) filter.adminId = new Types.ObjectId(query.adminId);
  if (query.organizationId) filter.organizationId = new Types.ObjectId(query.organizationId);
  if (query.targetType) filter.targetType = query.targetType;
  if (query.action) filter.action = new RegExp(`^${escapeRegex(query.action)}`);
  if (query.from || query.to) filter.createdAt = { ...(query.from ? { $gte: query.from } : {}), ...(query.to ? { $lte: query.to } : {}) };
  if (query.search) {
    const rx = new RegExp(escapeRegex(query.search), "i");
    filter.$or = [{ summary: rx }, { targetLabel: rx }, { adminEmail: rx }];
  }
  const [docs, total] = await Promise.all([
    AdminAuditLog.find(filter).sort({ createdAt: -1 }).skip((query.page - 1) * query.limit).limit(query.limit).lean(),
    AdminAuditLog.countDocuments(filter),
  ]);
  return {
    docs: docs.map((d) => ({
      id: String(d._id),
      adminId: d.adminId ? String(d.adminId) : null,
      adminName: d.adminName,
      adminEmail: d.adminEmail,
      action: d.action,
      targetType: d.targetType,
      targetId: d.targetId || null,
      targetLabel: d.targetLabel || "",
      organizationId: d.organizationId ? String(d.organizationId) : null,
      summary: d.summary,
      changes: d.changes || null,
      ip: d.ip || "",
      createdAt: d.createdAt,
    })),
    pagination: pagination(query.page, query.limit, total, docs.length),
  };
}

export function adminAuditRoutes(): Router {
  const router = Router();
  router.get("/", requireAdminPermission("audit.view"), adminRoute("audit.list", async (req, res) => ok(req, res, "Audit log", await listAudit(parse(auditListSchema, req.query)))));
  return router;
}
