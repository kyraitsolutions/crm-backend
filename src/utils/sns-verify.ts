import crypto from "crypto";

/**
 * Checks that a webhook body really is an Amazon SNS message (signature v1 or v2), so nobody can
 * post fake bounces and wipe out good addresses. The signing certificate is only fetched from an
 * Amazon SNS host over HTTPS, and cached.
 */

const SNS_HOST = /^sns\.[a-z0-9-]+\.amazonaws\.com(\.cn)?$/;
const certs = new Map<string, string>();

export const isSnsUrl = (value: unknown) => {
  try {
    const url = new URL(String(value));
    return url.protocol === "https:" && SNS_HOST.test(url.hostname);
  } catch {
    return false;
  }
};

const FIELDS: Record<string, string[]> = {
  Notification: ["Message", "MessageId", "Subject", "Timestamp", "TopicArn", "Type"],
  SubscriptionConfirmation: ["Message", "MessageId", "SubscribeURL", "Timestamp", "Token", "TopicArn", "Type"],
  UnsubscribeConfirmation: ["Message", "MessageId", "SubscribeURL", "Timestamp", "Token", "TopicArn", "Type"],
};

export function snsStringToSign(body: Record<string, unknown>) {
  const fields = FIELDS[String(body.Type)] ?? [];
  return fields
    .filter((key) => body[key] !== undefined && body[key] !== null)
    .map((key) => `${key}\n${body[key]}\n`)
    .join("");
}

export type CertFetcher = (url: string) => Promise<string>;
const fetchCert: CertFetcher = async (url) => {
  const res = await fetch(url, { redirect: "error" });
  if (!res.ok) throw new Error(`SNS cert ${res.status}`);
  return res.text();
};

export async function verifySnsMessage(body: Record<string, unknown>, fetcher: CertFetcher = fetchCert): Promise<boolean> {
  if (!body || typeof body !== "object" || !FIELDS[String(body.Type)]) return false;
  if (!isSnsUrl(body.SigningCertURL) || typeof body.Signature !== "string") return false;
  if (body.SubscribeURL !== undefined && !isSnsUrl(body.SubscribeURL)) return false;
  const certUrl = String(body.SigningCertURL);
  let pem = certs.get(certUrl);
  if (!pem) {
    pem = await fetcher(certUrl);
    if (certs.size > 20) certs.clear();
    certs.set(certUrl, pem);
  }
  const algorithm = String(body.SignatureVersion) === "2" ? "RSA-SHA256" : "RSA-SHA1";
  try {
    return crypto.createVerify(algorithm).update(snsStringToSign(body), "utf8").verify(pem, body.Signature, "base64");
  } catch {
    return false;
  }
}
