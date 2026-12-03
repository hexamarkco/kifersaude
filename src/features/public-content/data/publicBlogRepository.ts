import { databaseClient } from "../../../infrastructure/supabase";

const previewColumns = "id, slug, title, excerpt, cover_image_url, category, published_at, read_time";

type ArticleFilters = { query?: string; category?: string; exclude?: string };

export async function listPublishedArticles(offset: number, limit: number, signal: AbortSignal, filters: ArticleFilters = {}) {
  let request = databaseClient.from("blog_posts")
    .select(previewColumns)
    .eq("published", true);
  if (filters.category) request = request.eq("category", filters.category);
  if (filters.exclude) request = request.neq("slug", filters.exclude);
  if (filters.query) {
    const literal = filters.query.replace(/[\\%_*]/g, character => "\\" + (character === "*" ? "%" : character));
    request = request.ilike("title", `%${literal}%`);
  }

  const { data, error } = await request
    .order("published_at", { ascending: false, nullsFirst: false })
    .order("id", { ascending: false })
    .range(offset, offset + limit - 1)
    .abortSignal(signal);
  if (error) throw error;
  return data ?? [];
}

export async function findPublishedArticle(slug: string, signal: AbortSignal) {
  const { data, error } = await databaseClient.from("blog_posts")
    .select(`${previewColumns}, content, meta_title, meta_description`)
    .eq("published", true)
    .eq("slug", slug)
    .abortSignal(signal)
    .maybeSingle();
  if (error) throw error;
  return data;
}

export type ArticlePreview = Awaited<ReturnType<typeof listPublishedArticles>>[number];
