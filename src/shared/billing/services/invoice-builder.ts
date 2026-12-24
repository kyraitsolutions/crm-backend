import { billingConfig } from "../billing.config.js";
import type { InvoiceLine, InvoiceParty } from "../models/invoice.model.js";
import type { Quote } from "../pricing/pricing.js";

// Turns a calculator result into the money fields of an invoice, and fills the seller block.

export function invoiceMoneyFromQuote(quote: Quote) {
  const sac = billingConfig.seller.sac;
  const lines: InvoiceLine[] = quote.lines.map((line) => ({ ...line, sac }));
  return {
    currency: quote.currency,
    lines,
    subtotalPaise: quote.subtotalPaise,
    discount: quote.discount ? { label: quote.discount.label, type: quote.discount.type, value: quote.discount.value, amountPaise: quote.discount.amountPaise } : null,
    taxMode: quote.taxMode,
    pricesIncludeTax: quote.pricesIncludeTax,
    taxablePaise: quote.taxablePaise,
    taxes: quote.taxes,
    taxPaise: quote.taxPaise,
    totalPaise: quote.totalPaise,
  };
}

export function sellerParty(): InvoiceParty & { pan?: string; sac?: string; stateCode?: string; website?: string } {
  const s = billingConfig.seller;
  return {
    name: s.legalName,
    email: s.email,
    phone: s.phone,
    gstin: s.gstin,
    address: s.address,
    state: s.state,
    country: "India",
    pan: s.pan,
    sac: s.sac,
    stateCode: s.stateCode,
    website: s.website,
  };
}

export const addDays = (date: Date, days: number) => new Date(date.getTime() + days * 86_400_000);
