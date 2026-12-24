import { actorOf, adminRoute, objectId, ok, parse } from "../../core/admin-http.js";
import { clientListSchema, updateOrganizationSchema, updateOwnerSchema } from "./admin-clients.dto.js";
import { adminClientsService } from "./admin-clients.service.js";

export const adminClientsController = {
  list: adminRoute("clients.list", async (req, res) => {
    ok(req, res, "Clients", await adminClientsService.list(parse(clientListSchema, req.query)));
  }),
  summary: adminRoute("clients.summary", async (req, res) => {
    ok(req, res, "Client counts", { doc: await adminClientsService.summary() });
  }),
  detail: adminRoute("clients.detail", async (req, res) => {
    ok(req, res, "Client", { doc: await adminClientsService.detail(objectId(req.params.id, "Client")) });
  }),
  updateOrganization: adminRoute("clients.updateOrganization", async (req, res) => {
    const doc = await adminClientsService.updateOrganization(actorOf(req), objectId(req.params.id, "Client"), parse(updateOrganizationSchema, req.body));
    ok(req, res, "Company details saved", { doc });
  }),
  updateOwner: adminRoute("clients.updateOwner", async (req, res) => {
    const doc = await adminClientsService.updateOwner(actorOf(req), objectId(req.params.id, "Client"), parse(updateOwnerSchema, req.body));
    ok(req, res, "Owner profile saved", { doc });
  }),
  sendOwnerPasswordReset: adminRoute("clients.sendOwnerPasswordReset", async (req, res) => {
    ok(req, res, "Password reset email sent", await adminClientsService.sendOwnerPasswordReset(actorOf(req), objectId(req.params.id, "Client")));
  }),
};
