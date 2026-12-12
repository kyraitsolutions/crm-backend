import { HttpError } from "../../../../utils/http.error.js";

/**
 * Before a template goes to Meta, check the send carries a value for everything the approved
 * template needs: header text variables or header media, body variables, dynamic-URL and
 * copy-code buttons. A missing one would come back from Meta as a vague 132000 / 131008;
 * here it's a clear 400 naming what to fill in. Templates with no variables pass untouched.
 */

type Loose = Record<string, any>;

const VARIABLE = /{{\s*([^{}]+?)\s*}}/g;
const uniqueVariables = (text?: string) => new Set([...String(text || "").matchAll(VARIABLE)].map((m) => m[1].trim())).size;

const MEDIA = ["IMAGE", "VIDEO", "DOCUMENT"];

const filled = (param: Loose) => {
  const type = String(param?.type || "text").toLowerCase();
  if (type === "text") return Boolean(String(param?.text ?? "").trim());
  if (type === "coupon_code") return Boolean(String(param?.coupon_code ?? "").trim());
  if (["image", "video", "document"].includes(type)) return Boolean(param?.[type]?.link || param?.[type]?.id);
  return true; // currency, date_time, location, payload…: Meta checks those
};

export function missingTemplateParams(stored: { components?: Loose[] } | null, sent: Loose[] = []): string[] {
  if (!stored?.components?.length) return [];
  const sentOf = (type: string) => sent.filter((c) => String(c?.type || "").toLowerCase() === type);
  const missing: string[] = [];

  for (const component of stored.components) {
    const type = String(component?.type || "").toUpperCase();

    if (type === "HEADER") {
      const format = String(component.format || (component.text ? "TEXT" : "")).toUpperCase();
      const params: Loose[] = sentOf("header")[0]?.parameters ?? [];
      if (MEDIA.includes(format)) {
        if (!params.some((p) => String(p?.type).toUpperCase() === format && filled(p))) missing.push(`header ${format.toLowerCase()}`);
      } else {
        const need = uniqueVariables(component.text);
        const have = params.filter(filled).length;
        if (have < need) missing.push(`${need - have} header value${need - have === 1 ? "" : "s"}`);
      }
    }

    if (type === "BODY") {
      const need = uniqueVariables(component.text);
      const have = (sentOf("body")[0]?.parameters ?? []).filter(filled).length;
      if (have < need) missing.push(`${need - have} message value${need - have === 1 ? "" : "s"}`);
    }

    if (type === "BUTTONS") {
      (component.buttons ?? []).forEach((button: Loose, index: number) => {
        const kind = String(button?.type || "").toUpperCase();
        const dynamicUrl = kind === "URL" && /{{\s*[^{}]+\s*}}/.test(String(button?.url || ""));
        if (!dynamicUrl && kind !== "COPY_CODE") return;
        const sentButton = sentOf("button").find((c) => String(c?.index) === String(index));
        if (!(sentButton?.parameters ?? []).some(filled)) {
          missing.push(kind === "COPY_CODE" ? `the code for “${button.text || "Copy code"}”` : `the link ending for “${button.text || "Link"}”`);
        }
      });
    }
  }

  return missing;
}

export function assertTemplateParams(stored: { components?: Loose[] } | null, sent: Loose[] = []) {
  const missing = missingTemplateParams(stored, sent);
  if (missing.length) {
    throw HttpError.badRequest(
      `This template needs ${missing.join(", ")} before it can be sent.`,
      { missing },
      "TEMPLATE_PARAMS_MISSING",
    );
  }
}
