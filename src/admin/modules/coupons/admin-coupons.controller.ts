import { actorOf, adminRoute, objectId, ok, parse } from "../../core/admin-http.js";
import { couponListSchema, createCouponSchema, updateCouponSchema, validateCouponSchema } from "./admin-coupons.dto.js";
import { adminCouponsService } from "./admin-coupons.service.js";

export const adminCouponsController = {
  list: adminRoute("coupons.list", async (req, res) => {
    ok(req, res, "Offers", await adminCouponsService.list(parse(couponListSchema, req.query).status));
  }),
  create: adminRoute("coupons.create", async (req, res) => {
    ok(req, res, "Offer created", { doc: await adminCouponsService.create(actorOf(req), parse(createCouponSchema, req.body)) }, 201);
  }),
  update: adminRoute("coupons.update", async (req, res) => {
    ok(req, res, "Offer saved", { doc: await adminCouponsService.update(actorOf(req), objectId(req.params.id, "Offer"), parse(updateCouponSchema, req.body)) });
  }),
  remove: adminRoute("coupons.remove", async (req, res) => {
    ok(req, res, "Offer removed", await adminCouponsService.remove(actorOf(req), objectId(req.params.id, "Offer")));
  }),
  validate: adminRoute("coupons.validate", async (req, res) => {
    const { code, planId } = parse(validateCouponSchema, req.body);
    ok(req, res, "Offer can be used", { doc: await adminCouponsService.validate(code, planId) });
  }),
};
