/**
 * WhatsApp campaign ↔ template variables.
 *
 * A template can need values in four places: header text variables or a header photo / video /
 * document, body variables, a dynamic-URL button and a copy-code button. Variables are numbered
 * ({{1}}, POSITIONAL) or named ({{first_name}}, NAMED). A campaign maps each "slot" to a contact
 * field (name, first name, phone, email, a contact attribute) or a fixed value, with a fallback for
 * contacts missing that field. Before this, every variable was filled with the contact's name and
 * named variables, media headers and buttons got nothing, so Meta refused those sends.
 */

type Loose = Record<string, any>;

export const VARIABLE_SOURCES = ["name", "first_name", "last_name", "phone", "email", "attribute", "static"] as const;
export type TVariableSource = (typeof VARIABLE_SOURCES)[number];

export type TCampaignVariable = {
  /** Slot key from `templateSlots`, e.g. "body:1", "body:first_name", "header:media", "button:0". */
  key: string;
  source: TVariableSource;
  /** Fixed text, media URL or coupon code (source "static"); the attribute name (source "attribute"). */
  value?: string;
  /** Used when the contact has no value for the field. */
  fallback?: string;
  /** Document headers only: the file name the customer sees. */
  filename?: string;
};

export type TSlotKind = "text" | "media" | "url" | "coupon";
export type TTemplateSlot = {
  key: string;
  component: "header" | "body" | "button";
  kind: TSlotKind;
  /** Variable name or number ("1", "first_name"); "media" for a header file; button index for buttons. */
  name: string;
  format?: "IMAGE" | "VIDEO" | "DOCUMENT";
  buttonIndex?: number;
  /** What the user sees: "Message {{1}}", "Header photo", "Link button “Track order”". */
  label: string;
  /** Sample value from the template, when Meta has one. */
  example?: string;
};

const VARIABLE = /{{\s*([^{}]+?)\s*}}/g;
const MEDIA = new Set(["IMAGE", "VIDEO", "DOCUMENT"]);
const NAME_SOURCES = new Set<TVariableSource>(["name", "first_name", "last_name"]);

const uniqueVariables = (text?: string) => {
  const seen: string[] = [];
  for (const match of String(text || "").matchAll(VARIABLE)) {
    const name = match[1].trim();
    if (!seen.includes(name)) seen.push(name);
  }
  // Numbered variables are sent in number order, whatever order the text uses them in.
  if (seen.every((name) => /^\d+$/.test(name))) seen.sort((a, b) => Number(a) - Number(b));
  return seen;
};

/** Meta's sample values: positional `body_text: [["Asha", "A1"]]`, named `body_text_named_params`. */
function exampleOf(component: Loose, name: string, position: number): string | undefined {
  const example = component?.example;
  if (!example) return undefined;
  const named = [...(example.body_text_named_params ?? []), ...(example.header_text_named_params ?? [])];
  const hit = named.find((row: Loose) => row?.param_name === name);
  if (hit?.example) return String(hit.example);
  const positional = example.body_text?.[0] ?? example.header_text;
  const value = Array.isArray(positional) ? positional[position] : undefined;
  return value === undefined || value === null ? undefined : String(value);
}

export function templateSlots(template: { components?: Loose[] } | null | undefined): TTemplateSlot[] {
  const slots: TTemplateSlot[] = [];
  for (const component of template?.components ?? []) {
    const type = String(component?.type || "").toUpperCase();

    if (type === "HEADER") {
      const format = String(component.format || (component.text ? "TEXT" : "")).toUpperCase();
      if (MEDIA.has(format)) {
        slots.push({
          key: "header:media",
          component: "header",
          kind: "media",
          name: "media",
          format: format as TTemplateSlot["format"],
          label: `Header ${format === "IMAGE" ? "photo" : format.toLowerCase()}`,
        });
      } else {
        uniqueVariables(component.text).forEach((name, index) =>
          slots.push({ key: `header:${name}`, component: "header", kind: "text", name, label: `Header {{${name}}}`, example: exampleOf(component, name, index) }),
        );
      }
    }

    if (type === "BODY") {
      uniqueVariables(component.text).forEach((name, index) =>
        slots.push({ key: `body:${name}`, component: "body", kind: "text", name, label: `Message {{${name}}}`, example: exampleOf(component, name, index) }),
      );
    }

    if (type === "BUTTONS") {
      (component.buttons ?? []).forEach((button: Loose, index: number) => {
        const kind = String(button?.type || "").toUpperCase();
        if (kind === "URL" && /{{\s*[^{}]+\s*}}/.test(String(button?.url || ""))) {
          slots.push({
            key: `button:${index}`,
            component: "button",
            kind: "url",
            name: String(index),
            buttonIndex: index,
            label: `Link ending for “${button.text || "Link"}”`,
            example: Array.isArray(button.example) ? String(button.example[0] ?? "") || undefined : undefined,
          });
        }
        if (kind === "COPY_CODE") {
          slots.push({
            key: `button:${index}`,
            component: "button",
            kind: "coupon",
            name: String(index),
            buttonIndex: index,
            label: `Code for “${button.text || "Copy code"}”`,
            example: Array.isArray(button.example) ? String(button.example[0] ?? "") || undefined : button.example ? String(button.example) : undefined,
          });
        }
      });
    }
  }
  return slots;
}

export type TContactValues = { name?: string; phone?: string; email?: string; attributes?: Record<string, unknown> | null };

function contactValue(source: TVariableSource, contact: TContactValues, attribute?: string): string {
  const name = String(contact.name || "").trim();
  switch (source) {
    case "name":
      return name;
    case "first_name":
      return name.split(/\s+/)[0] || "";
    case "last_name":
      return name.split(/\s+/).slice(1).join(" ");
    case "phone":
      return String(contact.phone || "").trim();
    case "email":
      return String(contact.email || "").trim();
    case "attribute": {
      const value = attribute ? contact.attributes?.[attribute] : undefined;
      return value === undefined || value === null ? "" : String(value).trim();
    }
    default:
      return "";
  }
}

/** The text that goes into one slot for one contact ("" when nothing usable is set). */
export function resolveVariable(variable: TCampaignVariable | undefined, contact: TContactValues): string {
  if (!variable) return "";
  if (variable.source === "static") return String(variable.value || "").trim();
  const value = contactValue(variable.source, contact, variable.value);
  if (value) return value;
  const fallback = String(variable.fallback || "").trim();
  if (fallback) return fallback;
  return NAME_SOURCES.has(variable.source) ? "there" : "";
}

/** Campaigns made before variables existed filled every text variable with the contact's name. */
export function legacyVariables(slots: TTemplateSlot[]): TCampaignVariable[] {
  return slots.filter((slot) => slot.kind === "text").map((slot) => ({ key: slot.key, source: "name" as const, fallback: "there" }));
}

const isHttpsUrl = (value: string) => {
  try {
    const parsed = new URL(value);
    return parsed.protocol === "https:" && parsed.hostname.includes(".");
  } catch {
    return false;
  }
};

/**
 * What the campaign still needs before it can be sent, in words ("Header photo (a https:// link)").
 * Contact-field slots are fine without a fallback for name fields (they become "there"); other
 * fields need a fallback, because Meta refuses an empty variable.
 */
export function missingVariables(slots: TTemplateSlot[], variables: TCampaignVariable[] = []): string[] {
  const byKey = new Map(variables.map((variable) => [variable.key, variable]));
  const missing: string[] = [];
  for (const slot of slots) {
    const variable = byKey.get(slot.key);
    if (!variable) {
      missing.push(slot.label);
      continue;
    }
    if (slot.kind === "media") {
      if (variable.source !== "static" || !isHttpsUrl(String(variable.value || ""))) missing.push(`${slot.label} (a https:// link)`);
      continue;
    }
    if (variable.source === "static") {
      if (!String(variable.value || "").trim()) missing.push(slot.label);
      continue;
    }
    if (variable.source === "attribute" && !String(variable.value || "").trim()) {
      missing.push(`${slot.label} (which contact field)`);
      continue;
    }
    if (!NAME_SOURCES.has(variable.source) && !String(variable.fallback || "").trim()) {
      missing.push(`${slot.label} (a fallback for contacts without it)`);
    }
  }
  return missing;
}

/** The `components` array for Meta's send-template call, for one contact. */
export function buildCampaignComponents(
  template: { components?: Loose[]; parameterFormat?: string } | null | undefined,
  variables: TCampaignVariable[],
  contact: TContactValues,
): Loose[] | undefined {
  const slots = templateSlots(template);
  if (!slots.length) return undefined;
  const byKey = new Map(variables.map((variable) => [variable.key, variable]));
  const named = String(template?.parameterFormat || "").toUpperCase() === "NAMED";
  const textParam = (slot: TTemplateSlot) => {
    const text = resolveVariable(byKey.get(slot.key), contact);
    const isNamed = named || !/^\d+$/.test(slot.name);
    return { type: "text", text, ...(isNamed ? { parameter_name: slot.name } : {}) };
  };

  const components: Loose[] = [];
  const header = slots.filter((slot) => slot.component === "header");
  if (header.length) {
    const media = header.find((slot) => slot.kind === "media");
    if (media) {
      const variable = byKey.get(media.key);
      const type = String(media.format).toLowerCase();
      const file: Loose = { link: String(variable?.value || "").trim() };
      if (type === "document" && variable?.filename) file.filename = variable.filename;
      components.push({ type: "header", parameters: [{ type, [type]: file }] });
    } else {
      components.push({ type: "header", parameters: header.map(textParam) });
    }
  }

  const body = slots.filter((slot) => slot.component === "body");
  if (body.length) components.push({ type: "body", parameters: body.map(textParam) });

  for (const slot of slots.filter((item) => item.component === "button")) {
    const value = resolveVariable(byKey.get(slot.key), contact);
    components.push(
      slot.kind === "coupon"
        ? { type: "button", sub_type: "copy_code", index: String(slot.buttonIndex), parameters: [{ type: "coupon_code", coupon_code: value }] }
        : { type: "button", sub_type: "url", index: String(slot.buttonIndex), parameters: [{ type: "text", text: value }] },
    );
  }

  return components;
}
