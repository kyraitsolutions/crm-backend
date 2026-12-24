import { actorOf, adminRoute, objectId, ok, parse } from "../../core/admin-http.js";
import { createSubscriptionSchema, extendSchema, quoteSchema, statusSchema, subscriptionListSchema, termsSchema } from "./admin-subscriptions.dto.js";
import { adminSubscriptionsService as service } from "./admin-subscriptions.service.js";

const client = (req: { params: Record<string, unknown> }) => objectId(req.params.id, "Client");

export const adminSubscriptionsController = {
  quote: adminRoute("subscriptions.quote", async (req, res) => ok(req, res, "Price", { doc: await service.quote(parse(quoteSchema, req.body)) })),
  list: adminRoute("subscriptions.list", async (req, res) => ok(req, res, "Subscriptions", await service.list(parse(subscriptionListSchema, req.query)))),
  create: adminRoute("subscriptions.create", async (req, res) => {
    const result = await service.createForClient(actorOf(req), client(req), parse(createSubscriptionSchema, req.body));
    ok(req, res, result.activated ? "Subscription started" : "Invoice created; the plan starts when it is paid", { doc: result }, 201);
  }),
  extend: adminRoute("subscriptions.extend", async (req, res) => ok(req, res, "Subscription extended", { doc: await service.extend(actorOf(req), client(req), parse(extendSchema, req.body)) })),
  setStatus: adminRoute("subscriptions.setStatus", async (req, res) => ok(req, res, "Subscription updated", { doc: await service.setStatus(actorOf(req), client(req), parse(statusSchema, req.body)) })),
  updateTerms: adminRoute("subscriptions.updateTerms", async (req, res) => ok(req, res, "Custom terms saved", { doc: await service.updateTerms(actorOf(req), client(req), parse(termsSchema, req.body)) })),
};
