import { z } from "zod";

import { fields, listQuerySchema } from "../../core/admin-http.js";
import { ADMIN_ROLES } from "../../core/admin-permissions.js";

export const teamListSchema = listQuerySchema.extend({
  role: z.enum(ADMIN_ROLES).optional(),
  status: z.enum(["invited", "active", "disabled"]).optional(),
});

export const inviteSchema = z.object({
  name: fields.name,
  email: fields.email,
  role: z.enum(ADMIN_ROLES),
  jobTitle: z.string().trim().max(80).optional(),
});

export const updateMemberSchema = z.object({
  name: fields.name.optional(),
  role: z.enum(ADMIN_ROLES).optional(),
  status: z.enum(["active", "disabled"]).optional(),
  jobTitle: z.string().trim().max(80).optional(),
  phone: fields.phone,
});
