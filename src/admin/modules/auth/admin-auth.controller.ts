import { actorOf, adminRoute, ok, parse } from "../../core/admin-http.js";
import { clientIp } from "../../core/admin-auth.middleware.js";
import { googleSignInSchema, updateMeSchema } from "./admin-auth.dto.js";
import { adminAuthService } from "./admin-auth.service.js";

const ua = (req: { headers: Record<string, unknown> }) => String(req.headers["user-agent"] || "").slice(0, 200);

export const adminAuthController = {
  config: adminRoute("auth.config", async (req, res) => {
    ok(req, res, "Sign-in settings", adminAuthService.config());
  }),

  google: adminRoute("auth.google", async (req, res) => {
    const { credential } = parse(googleSignInSchema, req.body);
    ok(req, res, "Signed in", await adminAuthService.signInWithGoogle(credential, clientIp(req), ua(req)));
  }),

  me: adminRoute("auth.me", async (req, res) => {
    ok(req, res, "Your account", await adminAuthService.me(actorOf(req).id));
  }),

  updateMe: adminRoute("auth.updateMe", async (req, res) => {
    ok(req, res, "Profile saved", await adminAuthService.updateMe(actorOf(req), parse(updateMeSchema, req.body)));
  }),

  signOutEverywhere: adminRoute("auth.signOutEverywhere", async (req, res) => {
    await adminAuthService.signOutEverywhere(actorOf(req));
    ok(req, res, "Signed out everywhere", { done: true });
  }),
};
