/**
 * A page keeps the same key when a source is crawled again, so a page the user turned off
 * stays off after Refresh. Website pages use their URL; PDF pages and pasted text use a
 * hash of their text (a changed page is new content, so it starts out included).
 */
export const knowledgePageKey = (page: { sourceUrl?: string; contentHash?: string }) => {
  const url = String(page.sourceUrl || "").trim();
  if (/^https?:\/\//i.test(url)) return url;
  return page.contentHash ? `hash:${page.contentHash}` : "";
};

/** Key of a stored document, including ones saved before pageKey existed. */
export const documentPageKey = (document: {
  pageKey?: string;
  sourceUrl?: string;
  contentHash?: string;
}) => document.pageKey || knowledgePageKey(document);
