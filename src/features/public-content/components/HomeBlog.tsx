import { ArrowUpRight, BookOpen } from "lucide-react";
import { Heading, Image, LinkButton, Text, TextLink } from "../../../design-system";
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

export default function HomeBlog() {
  const result = usePublicArticles(loadHomeArticles);
  return (
    <section className="section home-blog" id="blog" aria-labelledby="home-blog-title">
      <div className="wrap">
        <div className="section-head">
          <div>
            <Text className="eyebrow">Blog da Kifer</Text>
            <Heading family="display" level={2} id="home-blog-title">Entenda melhor seu plano de saúde.</Heading>
          </div>
          <Text className="lead">Guias para tirar dúvidas sobre cobertura, carência e contratação.</Text>
        </div>
        {result.status === "loading" && <Text role="status">Carregando artigos…</Text>}
        {result.status === "error" && <Text>Os artigos estão indisponíveis no momento.</Text>}
        {result.status === "ready" && (result.data.length > 0
          ? <ArticleCards articles={result.data} />
          : <Text>Ainda não há artigos publicados.</Text>)}
        <LinkButton href="/blog" variant="secondary" className="button home-blog-all">
          Ver todos os artigos <ArrowUpRight aria-hidden="true" />
        </LinkButton>
      </div>
    </section>
  );
}
