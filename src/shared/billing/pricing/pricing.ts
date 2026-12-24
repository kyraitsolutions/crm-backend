import {
  ADDON_TYPE,
  DISCOUNT_TYPE,
  GST_RATE_PERCENT,
  TAX_MODE,
  type AddonType,
  type BillingInterval,
  type DiscountType,
  type TaxMode,
  toPaise,
} from "../billing.constants.js";

// The subscription calculator. Pure: no database, no Razorpay. The admin dashboard calls it live
// while a plan is being set up, and the same numbers go onto the invoice, so what Kyra quotes is
// what the client is billed. Amounts in paise.

export type QuotePlan = {
  id: string;
  code: string;
  name: string;
  monthlyPrice: number; // rupees
  yearlyPrice: number; // rupees, for the whole year
  limits?: Record<string, number>;
  featureMap?: Record<string, boolean>;
};

export type QuoteAddon = {
  id: string;
  code: string;
  name: string;
  type: AddonType;
  unitLabel?: string;
  /** Rupees per unit: per billing interval for recurring add-ons, once for one-time add-ons. */
  unitPrice: number;
  quantity: number;
  limitIncrements?: Record<string, number>;
  featureGrants?: string[];
};

export type QuoteExtraLine = { description: string; quantity: number; unitPrice: number };

export type QuoteDiscount = { type: DiscountType; value: number; label?: string };

export type QuoteInput = {
  interval: BillingInterval;
  /** Billing periods charged on this invoice: 3 = three months (or three years) paid upfront. */
  cycles: number;
  plan: QuotePlan | null;
  /** Custom rate in rupees per interval for this client; replaces the plan's list price. */
  customPrice?: number | null;
  addons?: QuoteAddon[];
  extraLines?: QuoteExtraLine[];
  discount?: QuoteDiscount | null;
  taxMode: TaxMode;
  /** true: the prices already include GST (what live checkout charges); false: GST is added on top. */
  pricesIncludeTax: boolean;
  /** Per-client limits that win over the plan and add-ons (-1 = unlimited). */
  limitOverrides?: Record<string, number>;
  featureOverrides?: Record<string, boolean>;
};

export type QuoteLine = {
  kind: "plan" | "addon" | "custom";
  refId?: string;
  code?: string;
  description: string;
  quantity: number;
  unitPaise: number;
  amountPaise: number;
  recurring: boolean;
};

export type QuoteTax = { label: string; ratePercent: number; amountPaise: number };

export type Quote = {
  interval: BillingInterval;
  cycles: number;
  currency: "INR";
  lines: QuoteLine[];
  subtotalPaise: number;
  discount: (QuoteDiscount & { label: string; amountPaise: number }) | null;
  taxMode: TaxMode;
  pricesIncludeTax: boolean;
  taxablePaise: number;
  taxes: QuoteTax[];
  taxPaise: number;
  totalPaise: number;
  /** Plan list price per interval, and the client's price per interval (custom rate when set). */
  listPricePaise: number;
  pricePaise: number;
  /** What one billing period costs on renewal (recurring lines, after a percent discount), before tax. */
  recurringPerCyclePaise: number;
  /** Recurring revenue per month from this subscription, before tax (for MRR). */
  monthlyEquivalentPaise: number;
  /** Plan limits + add-on increments + per-client overrides. -1 = unlimited. */
  limits: Record<string, number>;
  features: Record<string, boolean>;
  warnings: string[];
};

export const MAX_CYCLES = 36;

const intervalLabel = (interval: BillingInterval, cycles: number) => {
  const unit = interval === "yearly" ? "year" : "month";
  return cycles === 1 ? (interval === "yearly" ? "Yearly" : "Monthly") : `${cycles} ${unit}s`;
};

const clampInt = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, Math.round(Number.isFinite(value) ? value : min)));

/** Plan limits plus add-on increments, then the client's overrides. Unlimited (-1) stays unlimited. */
export function effectiveLimits(
  planLimits: Record<string, number> = {},
  addons: Pick<QuoteAddon, "quantity" | "limitIncrements">[] = [],
  overrides: Record<string, number> = {},
): Record<string, number> {
  const limits: Record<string, number> = { ...planLimits };
  for (const addon of addons) {
    for (const [key, perUnit] of Object.entries(addon.limitIncrements || {})) {
      const base = Number(limits[key] ?? 0);
      if (base < 0) continue;
      limits[key] = base + Number(perUnit || 0) * Math.max(0, Number(addon.quantity || 0));
    }
  }
  for (const [key, value] of Object.entries(overrides)) {
    if (Number.isFinite(Number(value))) limits[key] = Number(value);
  }
  return limits;
}

export function effectiveFeatures(
  featureMap: Record<string, boolean> = {},
  addons: Pick<QuoteAddon, "quantity" | "featureGrants">[] = [],
  overrides: Record<string, boolean> = {},
): Record<string, boolean> {
  const features: Record<string, boolean> = { ...featureMap };
  for (const addon of addons) {
    if (Number(addon.quantity || 0) <= 0) continue;
    for (const key of addon.featureGrants || []) features[key] = true;
  }
  return { ...features, ...overrides };
}

/** GST split for a taxable amount. CGST + SGST always add up to the full tax (no lost paisa). */
export function gstLines(taxablePaise: number, taxMode: TaxMode, inclusiveGrossPaise?: number): QuoteTax[] {
  if (taxMode === TAX_MODE.NONE) return [];
  const tax =
    inclusiveGrossPaise !== undefined
      ? inclusiveGrossPaise - taxablePaise
      : Math.round((taxablePaise * GST_RATE_PERCENT) / 100);
  if (taxMode === TAX_MODE.INTER) {
    return [{ label: `IGST ${GST_RATE_PERCENT}%`, ratePercent: GST_RATE_PERCENT, amountPaise: tax }];
  }
  const half = GST_RATE_PERCENT / 2;
  const cgst = Math.round(tax / 2);
  return [
    { label: `CGST ${half}%`, ratePercent: half, amountPaise: cgst },
    { label: `SGST ${half}%`, ratePercent: half, amountPaise: tax - cgst },
  ];
}

export function buildQuote(input: QuoteInput): Quote {
  const interval: BillingInterval = input.interval === "yearly" ? "yearly" : "monthly";
  const cycles = clampInt(input.cycles || 1, 1, MAX_CYCLES);
  const warnings: string[] = [];
  const lines: QuoteLine[] = [];
  const period = intervalLabel(interval, cycles);

  const listPricePaise = input.plan
    ? toPaise(interval === "yearly" ? input.plan.yearlyPrice : input.plan.monthlyPrice)
    : 0;
  const hasCustom = input.customPrice !== null && input.customPrice !== undefined && Number(input.customPrice) >= 0;
  const pricePaise = hasCustom ? toPaise(Number(input.customPrice)) : listPricePaise;

  if (input.plan) {
    lines.push({
      kind: "plan",
      refId: input.plan.id,
      code: input.plan.code,
      description: `${input.plan.name} plan · ${period}${hasCustom ? " (custom rate)" : ""}`,
      quantity: 1,
      unitPaise: pricePaise * cycles,
      amountPaise: pricePaise * cycles,
      recurring: true,
    });
    if (hasCustom && listPricePaise > 0 && pricePaise < listPricePaise) {
      const off = Math.round(((listPricePaise - pricePaise) / listPricePaise) * 100);
      warnings.push(`Custom rate is ${off}% below the plan's list price.`);
    }
  }

  const addons = (input.addons || []).filter((addon) => Number(addon.quantity) > 0);
  for (const addon of addons) {
    const quantity = clampInt(addon.quantity, 1, 100000);
    const recurring = addon.type !== ADDON_TYPE.ONE_TIME;
    const unitPaise = toPaise(addon.unitPrice) * (recurring ? cycles : 1);
    lines.push({
      kind: "addon",
      refId: addon.id,
      code: addon.code,
      description: `${addon.name}${addon.unitLabel ? ` (${addon.unitLabel})` : ""}${recurring ? ` · ${period}` : " · one-time"}`,
      quantity,
      unitPaise,
      amountPaise: unitPaise * quantity,
      recurring,
    });
  }

  for (const extra of input.extraLines || []) {
    const description = String(extra.description || "").trim();
    if (!description) continue;
    const quantity = clampInt(extra.quantity || 1, 1, 100000);
    const unitPaise = toPaise(extra.unitPrice);
    lines.push({ kind: "custom", description, quantity, unitPaise, amountPaise: unitPaise * quantity, recurring: false });
  }

  const subtotalPaise = lines.reduce((sum, line) => sum + line.amountPaise, 0);

  let discount: Quote["discount"] = null;
  if (input.discount && Number(input.discount.value) > 0 && subtotalPaise > 0) {
    const value = Number(input.discount.value);
    const amountPaise =
      input.discount.type === DISCOUNT_TYPE.PERCENT
        ? Math.round((subtotalPaise * Math.min(100, value)) / 100)
        : Math.min(subtotalPaise, toPaise(value));
    const label =
      input.discount.label?.trim() ||
      (input.discount.type === DISCOUNT_TYPE.PERCENT ? `Discount ${Math.min(100, value)}%` : "Discount");
    discount = { type: input.discount.type, value, label, amountPaise };
  }

  const afterDiscount = subtotalPaise - (discount?.amountPaise || 0);
  const taxMode = input.taxMode;
  let taxablePaise: number;
  let taxes: QuoteTax[];
  if (taxMode === TAX_MODE.NONE) {
    taxablePaise = afterDiscount;
    taxes = [];
  } else if (input.pricesIncludeTax) {
    taxablePaise = Math.round((afterDiscount * 100) / (100 + GST_RATE_PERCENT));
    taxes = gstLines(taxablePaise, taxMode, afterDiscount);
  } else {
    taxablePaise = afterDiscount;
    taxes = gstLines(taxablePaise, taxMode);
  }
  const taxPaise = taxes.reduce((sum, tax) => sum + tax.amountPaise, 0);
  const totalPaise = taxablePaise + taxPaise;

  // Renewal price for one period: recurring lines only; a percent discount carries over, a flat one doesn't.
  const recurringAll = lines.filter((line) => line.recurring).reduce((sum, line) => sum + line.amountPaise, 0);
  let recurringPerCyclePaise = Math.round(recurringAll / cycles);
  if (discount?.type === DISCOUNT_TYPE.PERCENT) {
    recurringPerCyclePaise = Math.round((recurringPerCyclePaise * (100 - Math.min(100, discount.value))) / 100);
  }
  if (input.pricesIncludeTax && taxMode !== TAX_MODE.NONE) {
    recurringPerCyclePaise = Math.round((recurringPerCyclePaise * 100) / (100 + GST_RATE_PERCENT));
  }
  const monthlyEquivalentPaise = interval === "yearly" ? Math.round(recurringPerCyclePaise / 12) : recurringPerCyclePaise;

  if (!input.plan && lines.length === 0) warnings.push("Add a plan, an add-on or a line to bill.");
  if (input.plan && pricePaise === 0 && !hasCustom) warnings.push("This plan has no price for the chosen interval.");

  return {
    interval,
    cycles,
    currency: "INR",
    lines,
    subtotalPaise,
    discount,
    taxMode,
    pricesIncludeTax: Boolean(input.pricesIncludeTax),
    taxablePaise,
    taxes,
    taxPaise,
    totalPaise,
    listPricePaise,
    pricePaise,
    recurringPerCyclePaise,
    monthlyEquivalentPaise,
    limits: effectiveLimits(input.plan?.limits, addons, input.limitOverrides),
    features: effectiveFeatures(input.plan?.featureMap, addons, input.featureOverrides),
    warnings,
  };
}

/** India states are compared by name, case and spacing ignored ("Uttar  pradesh" = "Uttar Pradesh"). */
const norm = (value?: string | null) => String(value || "").trim().toLowerCase().replace(/\s+/g, " ");

/** Which GST applies, from the customer's address and the seller's state. */
export function resolveTaxMode(customer: { country?: string | null; state?: string | null }, sellerState: string): TaxMode {
  const country = norm(customer.country);
  if (country && !["india", "in", "ind", "bharat"].includes(country)) return TAX_MODE.NONE;
  if (!norm(customer.state)) return TAX_MODE.INTRA;
  return norm(customer.state) === norm(sellerState) ? TAX_MODE.INTRA : TAX_MODE.INTER;
}
