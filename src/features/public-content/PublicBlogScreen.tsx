import { useCallback } from "react";
import { useParams, useSearchParams } from "react-router-dom";
import PublicSeo from "../../components/public/PublicSeo";
import { Heading, Image, LinkButton, PublicShell, Text, TextLink } from "../../design-system";
import { ArticleCards } from "./components/HomeBlog";
import { publicArticleUrl, publicMediaUrl } from "./domain/publicBlog";
import PublicArticleBody from "./components/PublicArticleBody";
import PublicHomeHeader from "./components/PublicHomeHeader";
import HomeFooter from "./components/home/HomeFooter";
import { findPublishedArticle, listPublishedArticles } from "./data/publicBlogRepository";
import { usePublicArticles } from "./hooks/usePublicArticles";

const blogDescription = "Guias da Kifer Saúde para entender cobertura, carência e contratação de planos de saúde.";

function BlogIndex() {
  const [search] = useSearchParams();
  const requested = Number(search.get("pagina"));
  const page = Number.isSafeInteger(requested) && requested > 0 && requested <= 10000 ? requested : 1;
  const pageSize = 12;
  const load = useCallback((signal: AbortSignal) => listPublishedArticles((page - 1) * pageSize, pageSize + 1, signal), [page]);
  const result = usePublicArticles(load);
  const pageUrl = (number: number) => number === 1 ? "/blog" : `/blog?pagina=${number}`;
  return (
    <main className="section">
      <PublicSeo title="Blog" description={blogDescription} canonicalPath={pageUrl(page)} />
      <div className="wrap">
        <div className="section-head">
          <div><Text className="eyebrow">Blog da Kifer</Text><Heading family="display" level={1}>Artigos sobre planos de saúde</Heading></div>
          <Text className="lead">{blogDescription}</Text>
        </div>
        {result.status === "loading" && <Text role="status">Carregando artigos…</Text>}
        {result.status === "error" && <Text role="alert">Não foi possível carregar os artigos. Tente atualizar a página.</Text>}
        {result.status === "ready" && (result.data.length > 0
          ? <ArticleCards articles={result.data.slice(0, pageSize)} />
          : <Text>{page === 1 ? "Ainda não há artigos publicados." : "Não há artigos nesta página."}</Text>)}
        {result.status === "ready" && (page > 1 || result.data.length > pageSize) && (
          <nav className="home-blog-pagination" aria-label="Paginação do blog">
            {page > 1 && <LinkButton href={pageUrl(page - 1)} variant="secondary">Página anterior</LinkButton>}
            {result.data.length > pageSize && <LinkButton href={pageUrl(page + 1)} variant="secondary">Próxima página</LinkButton>}
          </nav>
        )}
      </div>
    </main>
  );
}

function BlogArticle({ slug }: { slug: string }) {
  const load = useCallback((signal: AbortSignal) => findPublishedArticle(slug, signal), [slug]);
  const result = usePublicArticles(load);
  const article = result.status === "ready" ? result.data : null;
  const cover = publicMediaUrl(article?.cover_image_url ?? null);
  return (
    <main className="section">
      <div className="wrap home-blog-article">
        <TextLink href="/blog">← Todos os artigos</TextLink>
        {article ? (
          <article>
            <PublicSeo title={article.meta_title || article.title} description={article.meta_description || article.excerpt || blogDescription}
              canonicalPath={publicArticleUrl(article.slug)} imagePath={cover}
              breadcrumbs={[{ name: "Blog", path: "/blog" }, { name: article.title, path: publicArticleUrl(article.slug) }]} />
            {article.category && <Text className="eyebrow">{article.category}</Text>}
            <Heading family="display" level={1}>{article.title}</Heading>
            {article.excerpt && <Text className="lead">{article.excerpt}</Text>}
            {cover && <Image className="home-blog-article-cover" src={cover} alt="" />}
            <PublicArticleBody html={article.content} />
          </article>
        ) : (
          <>
            <PublicSeo title="Artigo do blog" description={blogDescription} canonicalPath={publicArticleUrl(slug)} indexable={false} />
            {result.status === "loading" ? <Text role="status">Carregando artigo…</Text>
              : <Heading level={1}>{result.status === "error" ? "Não foi possível carregar o artigo" : "Artigo não encontrado"}</Heading>}
          </>
        )}
      </div>
    </main>
  );
}

export default function PublicBlogScreen() {
  const { slug } = useParams();
  return (
    <PublicShell width="full" className="kifer-landing">
      <PublicHomeHeader />
      {slug ? <BlogArticle slug={slug} /> : <BlogIndex />}
      <HomeFooter />
    </PublicShell>
  );
}
