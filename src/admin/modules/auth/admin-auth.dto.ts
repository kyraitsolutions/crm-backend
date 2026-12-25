import { z } from "zod";

import { fields } from "../../core/admin-http.js";

/** The ID token from Google's "Sign in with Google" button (a JWT, a few kB at most). */
export const googleSignInSchema = z.object({
  credential: z.string().trim().min(10, "Google didn't send a sign-in. Try again.").max(4096),
  remember: z.boolean().default(false),
});

export const loginSchema = z.object({
  email: fields.email,
  password: z.string().min(1, "Enter your password.").max(128),
  /** Keep me signed in for ADMIN_REMEMBER_DAYS (30) instead of 12 hours. */
  remember: z.boolean().default(false),
});

export const forgotPasswordSchema = z.object({ email: fields.email });

export const resetPasswordSchema = z.object({
  token: z.string().trim().min(20, "This link isn't complete.").max(200),
  password: fields.password,
});

/** Set a first password (Google-only admins) or change it (currentPassword then required). */
export const setPasswordSchema = z.object({
  currentPassword: z.string().max(128).optional(),
  newPassword: fields.password,
});

export const updateMeSchema = z.object({
  name: fields.name.optional(),
  phone: fields.phone,
  jobTitle: z.string().trim().max(80).optional(),
});
