/** Which inbox app and device opened an email, from the tracking request's User-Agent. */

export type EmailClientInfo = { client: string; device: "mobile" | "desktop" | "tablet" | "unknown" };

export function emailClientOf(userAgent: string | undefined | null): EmailClientInfo {
  const ua = String(userAgent ?? "");
  if (!ua) return { client: "Unknown", device: "unknown" };
  // Gmail and Yahoo fetch images through their own proxy, so the device isn't visible.
  if (/GoogleImageProxy|ggpht\.com/i.test(ua)) return { client: "Gmail", device: "unknown" };
  if (/YahooMailProxy/i.test(ua)) return { client: "Yahoo Mail", device: "unknown" };

  const device: EmailClientInfo["device"] = /iPad|Tablet/i.test(ua)
    ? "tablet"
    : /Mobile|iPhone|Android|Windows Phone/i.test(ua)
      ? "mobile"
      : "desktop";

  const client = /Outlook|Microsoft Office|ms-office|MSOffice/i.test(ua)
    ? "Outlook"
    : /Thunderbird/i.test(ua)
      ? "Thunderbird"
      : /Edg\//.test(ua)
        ? "Edge"
        : /Chrome\//.test(ua)
          ? "Chrome"
          : /Firefox\//.test(ua)
            ? "Firefox"
            : /AppleWebKit/.test(ua) && !/Safari\//.test(ua)
              ? "Apple Mail"
              : /Safari\//.test(ua)
                ? "Safari"
                : "Other";
  return { client, device };
}
