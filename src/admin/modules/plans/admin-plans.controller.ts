import { FEATURE_GROUPS } from "../../../shared/billing/models/plan-feature.model.js";
import { listFeatures } from "../../../shared/billing/services/feature-catalog.service.js";
import { actorOf, adminRoute, objectId, ok, parse } from "../../core/admin-http.js";
import { PLAN_CATALOG, createPlanSchema, planListSchema, planStatusSchema, updatePlanSchema } from "./admin-plans.dto.js";
import { adminPlansService } from "./admin-plans.service.js";

export const adminPlansController = {
  catalog: adminRoute("plans.catalog", async (req, res) => {
    // Features come from the catalog (Billing › Features); retired ones are left out of new choices.
    const features = (await listFeatures()).filter((f) => f.status !== "retired");
    ok(req, res, "Plan options", { doc: { features, limits: PLAN_CATALOG.limits, groups: FEATURE_GROUPS } });
  }),
  list: adminRoute("plans.list", async (req, res) => {
    ok(req, res, "Plans", await adminPlansService.list(parse(planListSchema, req.query)));
  }),
  get: adminRoute("plans.get", async (req, res) => {
    ok(req, res, "Plan", { doc: await adminPlansService.get(objectId(req.params.id, "Plan")) });
  }),
  create: adminRoute("plans.create", async (req, res) => {
    ok(req, res, "Plan created", { doc: await adminPlansService.create(actorOf(req), parse(createPlanSchema, req.body)) }, 201);
  }),
  update: adminRoute("plans.update", async (req, res) => {
    ok(req, res, "Plan saved", { doc: await adminPlansService.update(actorOf(req), objectId(req.params.id, "Plan"), parse(updatePlanSchema, req.body)) });
  }),
  setStatus: adminRoute("plans.setStatus", async (req, res) => {
    const { isActive } = parse(planStatusSchema, req.body);
    ok(req, res, isActive ? "Plan restored" : "Plan archived", { doc: await adminPlansService.setStatus(actorOf(req), objectId(req.params.id, "Plan"), isActive) });
  }),
  duplicate: adminRoute("plans.duplicate", async (req, res) => {
    ok(req, res, "Plan copied", { doc: await adminPlansService.duplicate(actorOf(req), objectId(req.params.id, "Plan")) }, 201);
  }),
  remove: adminRoute("plans.remove", async (req, res) => {
    ok(req, res, "Plan deleted", await adminPlansService.remove(actorOf(req), objectId(req.params.id, "Plan")));
  }),
};
