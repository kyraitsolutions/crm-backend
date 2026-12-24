// Seller details printed on every invoice. Defaults are Kyra's; set the env keys on the server
// (see .env.example and DEPLOY.md 2.1). GSTIN stays empty until it is set: the invoice then
// prints without one rather than a wrong number.

const env = (key: string, fallback = "") => String(process.env[key] ?? "").trim() || fallback;

export const billingConfig = {
  get seller() {
    return {
      legalName: env("BILLING_LEGAL_NAME", "Kyra IT Solutions Private Limited"),
      gstin: env("BILLING_GSTIN"),
      pan: env("BILLING_PAN"),
      address: env("BILLING_ADDRESS", "Sector 62, Noida, Uttar Pradesh 201309, India"),
      state: env("BILLING_STATE", "Uttar Pradesh"),
      stateCode: env("BILLING_STATE_CODE", "09"),
      email: env("BILLING_EMAIL", "support@kyraitsolutions.com"),
      phone: env("BILLING_PHONE", "+91 80770 47639"),
      website: env("BILLING_WEBSITE", "https://www.kyraitsolutions.com"),
      /** SAC for software / SaaS services; confirm with your CA. */
      sac: env("BILLING_SAC_CODE", "998314"),
    };
  },
  /** KYRA/26-27/0001 */
  get invoicePrefix() {
    return env("BILLING_INVOICE_PREFIX", "KYRA").replace(/[^A-Za-z0-9-]/g, "").slice(0, 10) || "KYRA";
  },
  get defaultDueDays() {
    const days = Number(env("BILLING_DUE_DAYS", "7"));
    return Number.isFinite(days) && days >= 0 && days <= 90 ? Math.round(days) : 7;
  },
  /** Footer text for invoices: bank details for transfers, terms. */
  get invoiceFooter() {
    return env("BILLING_INVOICE_FOOTER", "Thank you for choosing Kyra CRM.");
  },
};

/** Indian financial year label for a date: 2026-12-24 → "26-27", 2027-02-01 → "26-27", 2027-04-01 → "27-28". */
export function financialYear(date: Date): string {
  const ist = new Date(date.getTime() + 330 * 60_000); // the year turns at midnight India time
  const year = ist.getUTCFullYear();
  const start = ist.getUTCMonth() >= 3 ? year : year - 1;
  const two = (n: number) => String(n % 100).padStart(2, "0");
  return `${two(start)}-${two(start + 1)}`;
}
