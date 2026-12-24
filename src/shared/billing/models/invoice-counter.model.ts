import { Schema, model } from "mongoose";

// One counter per prefix and financial year ("KYRA/26-27"). Numbers are taken with an atomic
// $inc when an invoice is issued, so two admins issuing at once never get the same number, and
// drafts never use one up (GST rules expect consecutive numbers).

const invoiceCounterSchema = new Schema(
  {
    key: { type: String, required: true, unique: true },
    seq: { type: Number, default: 0 },
  },
  { versionKey: false, timestamps: true },
);

export const InvoiceCounter = model("InvoiceCounter", invoiceCounterSchema);
