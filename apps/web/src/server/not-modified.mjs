// Conditional requests for the site's files (server.mjs, serveFile): a browser, or Cloudflare in front of the site,
// that already has a file asks again with what it has, and gets 304 Not Modified instead of the whole file.

// A weak ETag and a Last-Modified time from the file's size and modification time. A deploy writes new files, which
// changes both.
export function validators(stat) {
  const ms = Math.floor(stat.mtimeMs);
  return { etag: `W/"${stat.size.toString(36)}-${ms.toString(36)}"`, modified: new Date(Math.floor(ms / 1000) * 1000) };
}

// If-None-Match decides when it is sent (RFC 9110, 13.2.2), compared weakly; If-Modified-Since only without it.
export function notModified(headers, etag, modified) {
  const match = headers["if-none-match"];
  const bare = (tag) => tag.trim().replace(/^W\//, "");
  if (typeof match === "string") return match.split(",").some((tag) => tag.trim() === "*" || bare(tag) === bare(etag));
  const since = Date.parse(String(headers["if-modified-since"] || ""));
  return Number.isFinite(since) && modified.getTime() <= since;
}
