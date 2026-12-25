import { actorOf, adminRoute, ok, parse } from "../../core/admin-http.js";
import { clientIp } from "../../core/admin-auth.middleware.js";
import { forgotPasswordSchema, googleSignInSchema, loginSchema, resetPasswordSchema, setPasswordSchema, updateMeSchema } from "./admin-auth.dto.js";
import { adminAuthService } from "./admin-auth.service.js";

const ua = (req: { headers: Record<string, unknown> }) => String(req.headers["user-agent"] || "").slice(0, 200);

export const adminAuthController = {
  config: adminRoute("auth.config", async (req, res) => {
    ok(req, res, "Sign-in settings", adminAuthService.config());
  }),

  google: adminRoute("auth.google", async (req, res) => {
    const { credential, remember } = parse(googleSignInSchema, req.body);
    ok(req, res, "Signed in", await adminAuthService.signInWithGoogle(credential, clientIp(req), ua(req), remember));
  }),

  login: adminRoute("auth.login", async (req, res) => {
    const { email, password, remember } = parse(loginSchema, req.body);
    ok(req, res, "Signed in", await adminAuthService.login(email, password, clientIp(req), ua(req), remember));
  }),

  forgotPassword: adminRoute("auth.forgotPassword", async (req, res) => {
    const { email } = parse(forgotPasswordSchema, req.body);
    ok(req, res, "If that email belongs to a Kyra admin, a reset link is on its way.", await adminAuthService.forgotPassword(email, clientIp(req)));
  }),

  resetPassword: adminRoute("auth.resetPassword", async (req, res) => {
    const { token, password } = parse(resetPasswordSchema, req.body);
    ok(req, res, "Password changed", await adminAuthService.resetPassword(token, password, clientIp(req), ua(req)));
  }),

  me: adminRoute("auth.me", async (req, res) => {
    ok(req, res, "Your account", await adminAuthService.me(actorOf(req).id));
  }),

  updateMe: adminRoute("auth.updateMe", async (req, res) => {
    ok(req, res, "Profile saved", await adminAuthService.updateMe(actorOf(req), parse(updateMeSchema, req.body)));
  }),

  setPassword: adminRoute("auth.setPassword", async (req, res) => {
    const { currentPassword, newPassword } = parse(setPasswordSchema, req.body);
    ok(req, res, "Password saved", await adminAuthService.setPassword(actorOf(req), currentPassword, newPassword));
  }),

  signOutEverywhere: adminRoute("auth.signOutEverywhere", async (req, res) => {
    await adminAuthService.signOutEverywhere(actorOf(req));
    ok(req, res, "Signed out everywhere", { done: true });
  }),
};
