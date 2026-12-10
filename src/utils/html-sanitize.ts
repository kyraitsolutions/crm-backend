// Email HTML from the compose window (and AI output) is shown again inside Kyra (lead email
// history) and sent to customers. Keep formatting, drop anything that can run code:
// only allowlisted tags, only safe attributes, links and images over http(s) / mailto.
// The editor's classes (ql-size-*, ql-align-*, ql-indent-*) become inline styles so the
// formatting survives in Gmail / Outlook, which ignore our CSS.

const ALLOWED = new Set([
  "p", "br", "div", "span", "strong", "b", "em", "i", "u", "s", "strike", "sub", "sup",
  "ul", "ol", "li", "blockquote", "pre", "code", "h1", "h2", "h3", "h4", "a", "img", "hr",
  "table", "thead", "tbody", "tr", "td", "th",
]);
/** Removed together with everything inside them. */
const DROP_WITH_CONTENT = /<(script|style|iframe|object|embed|noscript|template|svg|math|head|title|textarea|select|form)\b[^>]*>[\s\S]*?<\/\1\s*>/gi;

const SIZE: Record<string, string> = { small: "font-size:0.85em", large: "font-size:1.5em", huge: "font-size:2.25em" };

const escapeAttr = (value: string) => value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const safeUrl = (raw: string, allowMailto: boolean) => {
  const url = raw.trim().replace(/&amp;/g, "&");
  // Control characters and whitespace inside the scheme are a classic bypass ("java\tscript:").
  const compact = url.replace(/[\u0000- ]+/g, "").toLowerCase();
  if (compact.startsWith("https://") || compact.startsWith("http://")) return url;
  if (allowMailto && compact.startsWith("mailto:")) return url;
  return null;
};

const readAttrs = (source: string) => {
  const attrs: Record<string, string> = {};
  const re = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*(?:=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(source))) attrs[m[1].toLowerCase()] = m[2] ?? m[3] ?? m[4] ?? "";
  return attrs;
};

function cleanTag(name: string, rawAttrs: string) {
  const attrs = readAttrs(rawAttrs);
  const out: string[] = [];
  const styles: string[] = [];

  for (const cls of (attrs.class ?? "").split(/\s+/)) {
    const size = /^ql-size-(small|large|huge)$/.exec(cls);
    const align = /^ql-align-(center|right|justify)$/.exec(cls);
    const indent = /^ql-indent-([1-8])$/.exec(cls);
    if (size) styles.push(SIZE[size[1]]);
    if (align) styles.push(`text-align:${align[1]}`);
    if (indent) styles.push(`padding-left:${Number(indent[1]) * 3}em`);
  }

  if (name === "a") {
    const href = attrs.href ? safeUrl(attrs.href, true) : null;
    if (href) out.push(`href="${escapeAttr(href)}"`, 'target="_blank"', 'rel="noopener noreferrer"');
  }
  if (name === "img") {
    const src = attrs.src ? safeUrl(attrs.src, false) : null;
    if (!src) return null; // data: / javascript: images are dropped
    out.push(`src="${escapeAttr(src)}"`);
    if (attrs.alt) out.push(`alt="${escapeAttr(attrs.alt.slice(0, 200))}"`);
    for (const dim of ["width", "height"]) if (/^\d{1,4}$/.test(attrs[dim] ?? "")) out.push(`${dim}="${attrs[dim]}"`);
    styles.push("max-width:100%");
  }
  if ((name === "td" || name === "th") && /^\d{1,2}$/.test(attrs.colspan ?? "")) out.push(`colspan="${attrs.colspan}"`);

  if (styles.length) out.push(`style="${escapeAttr(styles.join(";"))}"`);
  return out.length ? `<${name} ${out.join(" ")}>` : `<${name}>`;
}

export function sanitizeEmailHtml(input: string): string {
  let html = String(input ?? "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<!\[CDATA\[[\s\S]*?\]\]>/gi, "")
    .replace(DROP_WITH_CONTENT, "");
  html = html.replace(/<\s*(\/?)\s*([a-zA-Z][a-zA-Z0-9]*)([^>]*)>/g, (_whole, close: string, tag: string, attrs: string) => {
    const name = tag.toLowerCase();
    if (!ALLOWED.has(name)) return "";
    if (close) return name === "br" || name === "img" || name === "hr" ? "" : `</${name}>`;
    return cleanTag(name, attrs) ?? "";
  });
  // Any "<" left that doesn't start a tag we produced is text.
  return html.replace(/<(?!\/?(?:[a-z][a-z0-9]*)(?:\s|>|\/))/gi, "&lt;");
}

/** Plain-text version (multipart alternative and the history preview). */
export function emailHtmlToText(html: string): string {
  return String(html ?? "")
    .replace(/<\s*br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|h[1-4]|tr|blockquote)>/gi, "\n")
    .replace(/<li[^>]*>/gi, "• ")
    .replace(/<[^>]*>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
