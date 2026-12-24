import { actorOf, adminRoute, ok, parse } from "../../core/admin-http.js";
import { clientIp } from "../../core/admin-auth.middleware.js";
import {
  acceptInviteSchema,
  changePasswordSchema,
  forgotPasswordSchema,
  loginSchema,
  resetPasswordSchema,
  tokenSchema,
  updateMeSchema,
} from "./admin-auth.dto.js";
import { adminAuthService } from "./admin-auth.service.js";

const ua = (req: { headers: Record<string, unknown> }) => String(req.headers["user-agent"] || "").slice(0, 200);

export const adminAuthController = {
  login: adminRoute("auth.login", async (req, res) => {
    const { email, password } = parse(loginSchema, req.body);
    ok(req, res, "Signed in", await adminAuthService.login(email, password, clientIp(req), ua(req)));
  }),

  me: adminRoute("auth.me", async (req, res) => {
    ok(req, res, "Your account", await adminAuthService.me(actorOf(req).id));
  }),

  updateMe: adminRoute("auth.updateMe", async (req, res) => {
    ok(req, res, "Profile saved", await adminAuthService.updateMe(actorOf(req), parse(updateMeSchema, req.body)));
  }),

  changePassword: adminRoute("auth.changePassword", async (req, res) => {
    const { currentPassword, newPassword } = parse(changePasswordSchema, req.body);
    ok(req, res, "Password changed", await adminAuthService.changePassword(actorOf(req), currentPassword, newPassword));
  }),

  signOutEverywhere: adminRoute("auth.signOutEverywhere", async (req, res) => {
    await adminAuthService.signOutEverywhere(actorOf(req));
    ok(req, res, "Signed out everywhere", { done: true });
  }),

  inspectInvite: adminRoute("auth.inspectInvite", async (req, res) => {
    ok(req, res, "Invite", await adminAuthService.inspectInvite(parse(tokenSchema, req.body).token));
  }),

  acceptInvite: adminRoute("auth.acceptInvite", async (req, res) => {
    const { token, password, name } = parse(acceptInviteSchema, req.body);
    ok(req, res, "Welcome to Kyra admin", await adminAuthService.acceptInvite(token, password, name, clientIp(req), ua(req)));
  }),

  forgotPassword: adminRoute("auth.forgotPassword", async (req, res) => {
    const { email } = parse(forgotPasswordSchema, req.body);
    ok(req, res, "If that email belongs to a Kyra admin, a reset link is on its way.", await adminAuthService.forgotPassword(email, clientIp(req)));
  }),

  resetPassword: adminRoute("auth.resetPassword", async (req, res) => {
    const { token, password } = parse(resetPasswordSchema, req.body);
    ok(req, res, "Password changed", await adminAuthService.resetPassword(token, password, clientIp(req), ua(req)));
  }),
};
