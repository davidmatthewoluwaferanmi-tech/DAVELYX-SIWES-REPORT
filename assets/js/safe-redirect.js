// Resolve a post-login "next" target safely.
// - Relative targets resolve against the current page, so the site works at a domain root
//   (Vercel, custom domain) and under a sub-path (GitHub Pages project site).
// - Anything that leaves the current origin (other hosts, javascript:, data:) falls back.
export function safeNext(value, currentHref = globalThis.location?.href, fallback = 'index.html') {
  let base;
  try { base = new URL(currentHref); } catch { return fallback; }
  const fallbackHref = new URL(fallback, base).href;
  if (!value) return fallbackHref;
  try {
    const target = new URL(String(value), base);
    return target.origin === base.origin ? target.href : fallbackHref;
  } catch {
    return fallbackHref;
  }
}

// Build a path to a sibling page that is correct at a domain root and under a sub-path.
export function pagePath(page, currentHref = globalThis.location?.href) {
  const url = new URL(page, currentHref);
  return url.pathname + url.search;
}
