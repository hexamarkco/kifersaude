import { ArrowUpRight, BookOpen } from "lucide-react";
import { Heading, Image, Text, TextLink } from "../../../design-system";
import { listPublishedArticles, type ArticlePreview } from "../data/publicBlogRepository";
import { usePublicArticles } from "../hooks/usePublicArticles";

import { publicArticleUrl, publicMediaUrl } from "../domain/publicBlog";

export function ArticleCards({ articles }: { articles: ArticlePreview[] }) {
  return (
    <div className="home-blog-grid">
      {articles.map((article) => {
        const cover = publicMediaUrl(article.cover_image_url);
        return (
          <article className="profile home-blog-card" key={article.id}>
            <div className="home-blog-cover">
              {cover ? <Image src={cover} alt="" loading="lazy" /> : <BookOpen aria-hidden="true" />}
            </div>
            <div className="profile-body">
              {article.category && <Text className="profile-label">{article.category}</Text>}
              <Heading family="display" level={3}>{article.title}</Heading>
              {article.excerpt && <Text className="lead home-blog-excerpt">{article.excerpt}</Text>}
              <TextLink className="home-blog-link" href={publicArticleUrl(article.slug)} aria-label={`Ler artigo: ${article.title}`}>
                Ler artigo <ArrowUpRight aria-hidden="true" />
              </TextLink>
            </div>
          </article>
        );
      })}
    </div>
  );
}

const loadHomeArticles = (signal: AbortSignal) => listPublishedArticles(0, 3, signal);

/** Artigos recentes na home; some quando não há artigos para mostrar. */
export default function HomeBlog() {
  const result = usePublicArticles(loadHomeArticles);
  if (result.status === "error" || (result.status === "ready" && result.data.length === 0)) {
    return null;
  }
  return (
    <section className="section home-blog" id="blog" aria-labelledby="home-blog-title">
      <div className="wrap">
        <div className="site-home-head">
          <Heading family="display" level={2} id="home-blog-title">Conteúdo para entender seu plano</Heading>
          <TextLink className="text-link" href="/blog">
            Ver todos os artigos <ArrowUpRight aria-hidden="true" />
          </TextLink>
        </div>
        {result.status === "loading" && <Text role="status">Carregando artigos…</Text>}
        {result.status === "ready" && <ArticleCards articles={result.data} />}
      </div>
    </section>
  );
}
