import { billingConfig, financialYear } from "../billing.config.js";
import { InvoiceCounter } from "../models/invoice-counter.model.js";

/** Next invoice number for the date's financial year: KYRA/26-27/0001, KYRA/26-27/0002 … */
export async function nextInvoiceNumber(date = new Date()): Promise<string> {
  const series = `${billingConfig.invoicePrefix}/${financialYear(date)}`;
  const counter = await InvoiceCounter.findOneAndUpdate({ key: series }, { $inc: { seq: 1 } }, { upsert: true, new: true, setDefaultsOnInsert: true });
  return `${series}/${String(counter.seq).padStart(4, "0")}`;
}
