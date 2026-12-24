import { actorOf, adminRoute, objectId, ok, parse } from "../../core/admin-http.js";
import { inviteSchema, teamListSchema, updateMemberSchema } from "./admin-team.dto.js";
import { adminTeamService } from "./admin-team.service.js";

export const adminTeamController = {
  list: adminRoute("team.list", async (req, res) => {
    ok(req, res, "Team", await adminTeamService.list(parse(teamListSchema, req.query)));
  }),
  invite: adminRoute("team.invite", async (req, res) => {
    ok(req, res, "Invite sent", await adminTeamService.invite(actorOf(req), parse(inviteSchema, req.body)), 201);
  }),
  resendInvite: adminRoute("team.resendInvite", async (req, res) => {
    ok(req, res, "Invite sent again", await adminTeamService.resendInvite(actorOf(req), objectId(req.params.id)));
  }),
  update: adminRoute("team.update", async (req, res) => {
    ok(req, res, "Team member saved", await adminTeamService.update(actorOf(req), objectId(req.params.id), parse(updateMemberSchema, req.body)));
  }),
  remove: adminRoute("team.remove", async (req, res) => {
    ok(req, res, "Invite cancelled", await adminTeamService.remove(actorOf(req), objectId(req.params.id)));
  }),
};
