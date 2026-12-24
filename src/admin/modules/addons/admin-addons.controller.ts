import { actorOf, adminRoute, objectId, ok, parse } from "../../core/admin-http.js";
import { addonListSchema, createAddonSchema, updateAddonSchema } from "./admin-addons.dto.js";
import { adminAddonsService } from "./admin-addons.service.js";

export const adminAddonsController = {
  list: adminRoute("addons.list", async (req, res) => {
    ok(req, res, "Add-ons", await adminAddonsService.list(parse(addonListSchema, req.query).status));
  }),
  create: adminRoute("addons.create", async (req, res) => {
    ok(req, res, "Add-on created", { doc: await adminAddonsService.create(actorOf(req), parse(createAddonSchema, req.body)) }, 201);
  }),
  update: adminRoute("addons.update", async (req, res) => {
    ok(req, res, "Add-on saved", { doc: await adminAddonsService.update(actorOf(req), objectId(req.params.id, "Add-on"), parse(updateAddonSchema, req.body)) });
  }),
  archive: adminRoute("addons.archive", async (req, res) => {
    ok(req, res, "Add-on archived", { doc: await adminAddonsService.archive(actorOf(req), objectId(req.params.id, "Add-on")) });
  }),
};
