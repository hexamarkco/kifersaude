import { databaseClient } from "../../../infrastructure/supabase";

const previewColumns = "id, slug, title, excerpt, cover_image_url, category, published_at, read_time";

export async function listPublishedArticles(offset: number, limit: number, signal: AbortSignal) {
  const { data, error } = await databaseClient.from("blog_posts")
    .select(previewColumns)
    .eq("published", true)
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
