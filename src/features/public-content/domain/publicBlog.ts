export function publicArticleUrl(slug: string) {
  return `/blog/${encodeURIComponent(slug)}`;
}

export function publicMediaUrl(value: string | null) {
  if (!value) return undefined;
  try {
    const url = new URL(value, window.location.origin);
    return ["http:", "https:"].includes(url.protocol) ? url.href : undefined;
  } catch {
    return undefined;
  }
}
