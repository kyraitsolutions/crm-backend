import { Router } from "express";

import { requireAdminPermission } from "../../core/admin-auth.middleware.js";
import { adminTeamController as c } from "./admin-team.controller.js";

// /api/admin/team (Kyra team members who can use the admin dashboard)
//   GET    /                     ?search=&role=&status=&page=&limit=     team.view
//   POST   /                     { name, email, role, jobTitle? }        team.manage → invite email
//   POST   /:id/resend-invite                                            team.manage
//   PATCH  /:id                  { name?, role?, status?, jobTitle?, phone? }  team.manage
//   DELETE /:id                  cancel an invite (never-joined only)    team.manage

export function adminTeamRoutes(): Router {
  const router = Router();
  const manage = requireAdminPermission("team.manage");
  router.get("/", requireAdminPermission("team.view"), c.list);
  router.post("/", manage, c.invite);
  router.post("/:id/resend-invite", manage, c.resendInvite);
  router.patch("/:id", manage, c.update);
  router.delete("/:id", manage, c.remove);
  return router;
}
