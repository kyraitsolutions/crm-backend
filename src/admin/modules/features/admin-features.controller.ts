import { actorOf, adminRoute, objectId, ok, parse } from "../../core/admin-http.js";
import { createFeatureSchema, updateFeatureSchema } from "./admin-features.dto.js";
import { adminFeaturesService } from "./admin-features.service.js";

export const adminFeaturesController = {
  list: adminRoute("features.list", async (req, res) => {
    ok(req, res, "Features", await adminFeaturesService.list());
  }),
  create: adminRoute("features.create", async (req, res) => {
    ok(req, res, "Feature added", { doc: await adminFeaturesService.create(actorOf(req), parse(createFeatureSchema, req.body)) }, 201);
  }),
  update: adminRoute("features.update", async (req, res) => {
    ok(req, res, "Feature saved", { doc: await adminFeaturesService.update(actorOf(req), objectId(req.params.id, "Feature"), parse(updateFeatureSchema, req.body)) });
  }),
  remove: adminRoute("features.remove", async (req, res) => {
    ok(req, res, "Feature deleted", await adminFeaturesService.remove(actorOf(req), objectId(req.params.id, "Feature")));
  }),
};
