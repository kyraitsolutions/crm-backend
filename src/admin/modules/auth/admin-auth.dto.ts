import { z } from "zod";

import { fields } from "../../core/admin-http.js";

/** The ID token from Google's "Sign in with Google" button (a JWT, a few kB at most). */
export const googleSignInSchema = z.object({
  credential: z.string().trim().min(10, "Google didn't send a sign-in. Try again.").max(4096),
});

export const updateMeSchema = z.object({
  name: fields.name.optional(),
  phone: fields.phone,
  jobTitle: z.string().trim().max(80).optional(),
});
