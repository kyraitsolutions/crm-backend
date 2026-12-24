import { Schema, model, type Document, type Types } from "mongoose";

import {
  ACTIVATION,
  INVOICE_STATUS,
  TAX_MODE,
  type Activation,
  type BillingInterval,
  type InvoiceStatus,
  type TaxMode,
} from "../billing.constants.js";

// A client invoice. Customer and seller details are copied in when it is issued, so editing the
// client's profile later never rewrites an invoice that was already sent.
//
// Life cycle: draft (editable, no number) → issued (numbered, Razorpay link, emailed) → paid | void.
// "Overdue" is not stored: an issued invoice past its due date.

export type InvoiceLine = {
  kind: "plan" | "addon" | "custom";
  refId?: string;
  code?: string;
  description: string;
  sac?: string;
  quantity: number;
  unitPaise: number;
  amountPaise: number;
  recurring: boolean;
};

export type InvoiceParty = {
  name: string;
  email?: string;
  phone?: string;
  gstin?: string;
  address?: string;
  state?: string;
  country?: string;
};

/** What the client gets once this invoice is paid (or at once, when activation is "now"). */
export type SubscriptionTerms = {
  planId: Types.ObjectId;
  planCode: string;
  planName: string;
  interval: BillingInterval;
  cycles: number;
  startAt: Date;
  endAt: Date;
  /** Custom rate in rupees per interval, kept for renewals. null = plan list price. */
  customPrice?: number | null;
  addonItems: { addonId: string; code: string; name: string; quantity: number; unitPrice: number; type: string }[];
  limitOverrides: Record<string, number>;
  featureOverrides: Record<string, boolean>;
  activation: Activation;
  appliedAt?: Date | null;
};

export interface InvoiceDocument extends Document {
  number?: string;
  status: InvoiceStatus;
  organizationId: Types.ObjectId;
  customer: InvoiceParty;
  seller: InvoiceParty & { pan?: string; sac?: string; stateCode?: string; website?: string };
  currency: string;
  lines: InvoiceLine[];
  subtotalPaise: number;
  discount?: { label: string; type: string; value: number; amountPaise: number; couponId?: Types.ObjectId; couponCode?: string } | null;
  taxMode: TaxMode;
  pricesIncludeTax: boolean;
  taxablePaise: number;
  taxes: { label: string; ratePercent: number; amountPaise: number }[];
  taxPaise: number;
  totalPaise: number;
  issueDate?: Date | null;
  dueDate?: Date | null;
  notes: string;
  footer: string;
  subscriptionTerms?: SubscriptionTerms | null;
  payment: {
    razorpayPaymentLinkId?: string;
    razorpayReferenceId?: string;
    shortUrl?: string;
    linkStatus?: string;
    razorpayPaymentId?: string;
    method?: string;
    reference?: string;
    paidAt?: Date | null;
    recordedBy?: Types.ObjectId | null;
  };
  emailLog: { to: string; sentAt: Date; by?: Types.ObjectId | null; ok: boolean; error?: string }[];
  voidReason?: string;
  voidedAt?: Date | null;
  createdBy?: Types.ObjectId | null;
  updatedBy?: Types.ObjectId | null;
  createdAt: Date;
  updatedAt: Date;
}

const partySchema = {
  name: { type: String, default: "" },
  email: { type: String, default: "" },
  phone: { type: String, default: "" },
  gstin: { type: String, default: "" },
  address: { type: String, default: "" },
  state: { type: String, default: "" },
  country: { type: String, default: "" },
};

const lineSchema = new Schema(
  {
    kind: { type: String, enum: ["plan", "addon", "custom"], default: "custom" },
    refId: { type: String },
    code: { type: String },
    description: { type: String, required: true },
    sac: { type: String },
    quantity: { type: Number, default: 1 },
    unitPaise: { type: Number, default: 0 },
    amountPaise: { type: Number, default: 0 },
    recurring: { type: Boolean, default: false },
  },
  { _id: false },
);

const discountSchema = new Schema(
  {
    label: String,
    type: { type: String },
    value: Number,
    amountPaise: Number,
    couponId: { type: Schema.Types.ObjectId, ref: "BillingCoupon" },
    couponCode: String,
  },
  { _id: false },
);

const subscriptionTermsSchema = new Schema(
  {
    planId: { type: Schema.Types.ObjectId, ref: "Plan" },
    planCode: String,
    planName: String,
    interval: { type: String, enum: ["monthly", "yearly"] },
    cycles: Number,
    startAt: Date,
    endAt: Date,
    customPrice: { type: Number, default: null },
    addonItems: { type: [{ addonId: String, code: String, name: String, quantity: Number, unitPrice: Number, type: { type: String }, _id: false }], default: [] },
    limitOverrides: { type: Schema.Types.Mixed, default: {} },
    featureOverrides: { type: Schema.Types.Mixed, default: {} },
    activation: { type: String, enum: Object.values(ACTIVATION), default: ACTIVATION.ON_PAYMENT },
    appliedAt: { type: Date, default: null },
  },
  { _id: false, minimize: false },
);

const invoiceSchema = new Schema<InvoiceDocument>(
  {
    number: { type: String },
    status: { type: String, enum: Object.values(INVOICE_STATUS), default: INVOICE_STATUS.DRAFT, index: true },
    organizationId: { type: Schema.Types.ObjectId, ref: "Organization", required: true, index: true },
    customer: partySchema,
    seller: { ...partySchema, pan: String, sac: String, stateCode: String, website: String },
    currency: { type: String, default: "INR" },
    lines: { type: [lineSchema], default: [] },
    subtotalPaise: { type: Number, default: 0 },
    discount: { type: discountSchema, default: null },
    taxMode: { type: String, enum: Object.values(TAX_MODE), default: TAX_MODE.INTRA },
    pricesIncludeTax: { type: Boolean, default: true },
    taxablePaise: { type: Number, default: 0 },
    taxes: { type: [{ label: String, ratePercent: Number, amountPaise: Number, _id: false }], default: [] },
    taxPaise: { type: Number, default: 0 },
    totalPaise: { type: Number, default: 0 },
    issueDate: { type: Date, default: null },
    dueDate: { type: Date, default: null, index: true },
    notes: { type: String, default: "" },
    footer: { type: String, default: "" },
    subscriptionTerms: { type: subscriptionTermsSchema, default: null },
    payment: {
      razorpayPaymentLinkId: { type: String },
      razorpayReferenceId: { type: String },
      shortUrl: { type: String },
      linkStatus: { type: String },
      razorpayPaymentId: { type: String },
      method: { type: String },
      reference: { type: String },
      paidAt: { type: Date, default: null },
      recordedBy: { type: Schema.Types.ObjectId, ref: "AdminUser", default: null },
    },
    emailLog: {
      type: [{ to: String, sentAt: Date, by: { type: Schema.Types.ObjectId, ref: "AdminUser" }, ok: Boolean, error: String, _id: false }],
      default: [],
    },
    voidReason: { type: String },
    voidedAt: { type: Date, default: null },
    createdBy: { type: Schema.Types.ObjectId, ref: "AdminUser", default: null },
    updatedBy: { type: Schema.Types.ObjectId, ref: "AdminUser", default: null },
  },
  { timestamps: true, versionKey: false, minimize: false },
);

invoiceSchema.index({ number: 1 }, { unique: true, partialFilterExpression: { number: { $type: "string" } } });
invoiceSchema.index({ "payment.razorpayPaymentLinkId": 1 }, { sparse: true });
invoiceSchema.index({ organizationId: 1, createdAt: -1 });
invoiceSchema.index({ status: 1, createdAt: -1 });

export const Invoice = model<InvoiceDocument>("Invoice", invoiceSchema);
