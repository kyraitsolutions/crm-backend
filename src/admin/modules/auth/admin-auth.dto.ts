import { z } from "zod";

import { fields } from "../../core/admin-http.js";

export const loginSchema = z.object({
  email: fields.email,
  password: z.string().min(1, "Enter your password.").max(128),
});

export const tokenSchema = z.object({ token: z.string().trim().min(20, "This link isn't complete.").max(200) });

export const acceptInviteSchema = tokenSchema.extend({ password: fields.password, name: fields.name.optional() });

export const resetPasswordSchema = tokenSchema.extend({ password: fields.password });

export const forgotPasswordSchema = z.object({ email: fields.email });

export const changePasswordSchema = z
  .object({ currentPassword: z.string().min(1, "Enter your current password."), newPassword: fields.password })
  .refine((v) => v.currentPassword !== v.newPassword, { path: ["newPassword"], message: "Choose a password you haven't used here." });

export const updateMeSchema = z.object({
  name: fields.name.optional(),
  phone: fields.phone,
  jobTitle: z.string().trim().max(80).optional(),
});
