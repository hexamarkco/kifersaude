import { useCallback, useState, type FormEvent } from "react";
import { ArrowLeft, ArrowRight, ArrowUpRight, BookOpen, Clock3, Link2, Search } from "lucide-react";
import { useParams, useSearchParams } from "react-router-dom";
import PublicSeo from "../../components/public/PublicSeo";
import { Button, Heading, Image, Input, LinkButton, PublicShell, Skeleton, Text, TextLink } from "../../design-system";
import { publicArticleUrl, publicMediaUrl } from "./domain/publicBlog";
import ArticleBody from "./components/PublicArticleBody";
import PublicHomeHeader from "./components/PublicHomeHeader";
import HomeFooter from "./components/home/HomeFooter";
import { findPublishedArticle, listPublishedArticles, type ArticlePreview } from "./data/publicBlogRepository";
import { usePublicArticles } from "./hooks/usePublicArticles";

const blogDescription = "Guias da Kifer Saúde para entender cobertura, carência e contratação de planos de saúde.";
const pageSize = 10;

function blogUrl(page = 1, query = "", category = "") {
  const params = new URLSearchParams();
  if (query) params.set("busca", query);
  if (category) params.set("categoria", category);
  if (page > 1) params.set("pagina", String(page));
  return params.size ? `/blog?${params}` : "/blog";
}

function ArticleInfo({ article }: { article: ArticlePreview }) {
  return <div className="editorial-meta">
    {article.category && <TextLink href={blogUrl(1, "", article.category)} className="editorial-category">{article.category}</TextLink>}
    {article.read_time && <span><Clock3 size={15} aria-hidden="true" /> {article.read_time.replace(/\s+de leitura$/i, "")} de leitura</span>}
  </div>;
}

function EditorialCard({ article, featured = false }: { article: ArticlePreview; featured?: boolean }) {
  const cover = publicMediaUrl(article.cover_image_url);
  const href = publicArticleUrl(article.slug);
  return (
    <article className={featured ? "editorial-card editorial-feature" : "editorial-card"}>
      <TextLink href={href} className="editorial-card-image" tabIndex={-1} aria-hidden="true">
        {cover ? <Image src={cover} alt="" loading={featured ? "eager" : "lazy"} /> : <BookOpen aria-hidden="true" />}
      </TextLink>
      <div className="editorial-card-body">
        {featured && <Text className="eyebrow">Em destaque</Text>}
        <ArticleInfo article={article} />
        <Heading family="display" level={featured ? 2 : 3}><TextLink href={href}>{article.title}</TextLink></Heading>
        {article.excerpt && <Text className="editorial-card-excerpt">{article.excerpt}</Text>}
        <TextLink href={href} className="editorial-read" aria-label={`Ler artigo: ${article.title}`}>Ler artigo <ArrowUpRight size={17} aria-hidden="true" /></TextLink>
      </div>
    </article>
  );
}

function BlogSearch({ query, category, onSearch }: { query: string; category: string; onSearch: (value: string) => void }) {
  const [value, setValue] = useState(query);
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    onSearch(value.trim());
  }
  return <form onSubmit={submit} className="editorial-search" role="search" aria-label="Busca no blog">
    <Input aria-label="Buscar por título" type="search" value={value} onChange={event => setValue(event.target.value)}
      placeholder={category ? `Buscar em ${category}` : "Pesquisar artigos"} leftIcon={Search} maxLength={120} />
    <Button type="submit">Buscar</Button>
  </form>;
}

function BlogIndex() {
  const [search, setSearch] = useSearchParams();
  const query = (search.get("busca") ?? "").trim().slice(0, 120);
  const category = (search.get("categoria") ?? "").trim().slice(0, 100);
  const requested = Number(search.get("pagina"));
  const page = Number.isSafeInteger(requested) && requested > 0 && requested <= 10000 ? requested : 1;
  const load = useCallback((signal: AbortSignal) =>
    listPublishedArticles((page - 1) * pageSize, pageSize + 1, signal, { query, category }), [page, query, category]);
  const result = usePublicArticles(load);
  const articles = result.status === "ready" ? result.data.slice(0, pageSize) : [];
  const filtered = Boolean(query || category);
  const featured = !filtered && page === 1 ? articles[0] : undefined;
  const remaining = featured ? articles.slice(1) : articles;

  return (
    <main className="editorial-blog">
      <PublicSeo title="Blog sobre planos de saúde no Rio de Janeiro" description={blogDescription}
        canonicalPath={blogUrl(page, query, category)} indexable={!filtered} />
      <header className="editorial-masthead">
        <div className="wrap editorial-masthead-inner">
          <div>
            <Text className="eyebrow">Blog da Kifer Saúde</Text>
            <Heading family="display" level={1}>Seu plano de saúde, em linguagem clara.</Heading>
            <Text className="editorial-intro">Guias para escolher, usar e trocar de plano no Rio de Janeiro.</Text>
          </div>
          <BlogSearch key={query} query={query} category={category} onSearch={value => setSearch({
            ...(category ? { categoria: category } : {}),
            ...(value ? { busca: value } : {}),
          })} />
        </div>
      </header>
      <div className="wrap editorial-library">
        {filtered && <div className="editorial-filter">
          <Text>Mostrando {query ? `resultados para “${query}”` : "artigos"}{category && ` em ${category}`}</Text>
          <TextLink href="/blog">Limpar filtros</TextLink>
        </div>}
        {result.status === "loading" && <div className="editorial-card-grid" role="status" aria-label="Carregando artigos">
          {[1, 2, 3].map(item => <Skeleton className="editorial-card-skeleton" key={item} />)}
        </div>}
        {result.status === "error" && <Text role="alert" className="editorial-status">Não foi possível carregar os artigos. Tente atualizar a página.</Text>}
        {result.status === "ready" && (
          <>
            {featured && <EditorialCard article={featured} featured />}
            {remaining.length > 0 && <section aria-labelledby="blog-library-heading" className="editorial-collection">
              <Heading family="display" level={2} id="blog-library-heading">{filtered ? "Resultados" : "Mais artigos"}</Heading>
              <div className="editorial-card-grid">{remaining.map(article => <EditorialCard key={article.id} article={article} />)}</div>
            </section>}
            {articles.length === 0 && <Text className="editorial-status">{filtered ? "Nenhum artigo encontrado com esses filtros." : page === 1 ? "Ainda não há artigos publicados." : "Não há artigos nesta página."}</Text>}
            {(page > 1 || result.data.length > pageSize) && (
              <nav className="editorial-pager" aria-label="Paginação do blog">
                {page > 1 && <LinkButton href={blogUrl(page - 1, query, category)} variant="secondary"><ArrowLeft size={16} aria-hidden="true" /> Anterior</LinkButton>}
                <Text>Página {page}</Text>
                {result.data.length > pageSize && page < 10000 && <LinkButton href={blogUrl(page + 1, query, category)} variant="secondary">Próxima <ArrowRight size={16} aria-hidden="true" /></LinkButton>}
              </nav>
            )}
          </>
        )}
      </div>
    </main>
  );
}

function ArticleShare() {
  const [status, setStatus] = useState("");
  async function copyLink() {
    try {
      await navigator.clipboard.writeText(window.location.href.split("#")[0]);
      setStatus("Link copiado.");
    } catch {
      setStatus("Copie o endereço pela barra do navegador.");
    }
  }
  return <div className="editorial-share">
    <Button variant="secondary" size="sm" onClick={() => void copyLink()}><Link2 size={16} aria-hidden="true" /> Copiar link</Button>
    <Text size="sm" role="status">{status}</Text>
  </div>;
}

function ArticleContents({ article }: { article: NonNullable<Awaited<ReturnType<typeof findPublishedArticle>>> }) {
  const cover = publicMediaUrl(article.cover_image_url);
  const date = article.published_at && new Intl.DateTimeFormat("pt-BR", { dateStyle: "long", timeZone: "America/Sao_Paulo" }).format(new Date(article.published_at));
  const loadRelated = useCallback((signal: AbortSignal) => listPublishedArticles(0, 3, signal, { exclude: article.slug }), [article.slug]);
  const related = usePublicArticles(loadRelated);
  return <>
    <PublicSeo title={article.meta_title || article.title} description={article.meta_description || article.excerpt || blogDescription}
      canonicalPath={publicArticleUrl(article.slug)} imagePath={cover}
      breadcrumbs={[{ name: "Blog", path: "/blog" }, { name: article.title, path: publicArticleUrl(article.slug) }]} />
    <article>
      <header className="editorial-article-header">
        <ArticleInfo article={article} />
        <Heading family="display" level={1}>{article.title}</Heading>
        {article.excerpt && <Text className="editorial-intro">{article.excerpt}</Text>}
        <div className="editorial-byline"><Text>Por Kifer Saúde</Text>{date && <time dateTime={article.published_at ?? undefined}>{date}</time>}</div>
      </header>
      {cover && <Image className="editorial-article-cover" src={cover} alt="" />}
      <ArticleBody html={article.content} readingTools={<ArticleShare />} />
    </article>
    <aside className="editorial-quote" aria-label="Cotação de plano de saúde">
      <div><Heading family="display" level={2}>Quer comparar suas opções?</Heading><Text>Conte à Kifer quais atendimentos importam para sua rotina no Rio.</Text></div>
      <LinkButton href="/cotacao" className="button">Solicitar cotação <ArrowUpRight size={17} aria-hidden="true" /></LinkButton>
    </aside>
    {related.status === "ready" && related.data.length > 0 && <section className="editorial-collection" aria-labelledby="blog-related-heading">
      <Heading family="display" level={2} id="blog-related-heading">Continue lendo</Heading>
      <div className="editorial-card-grid">{related.data.map(post => <EditorialCard key={post.id} article={post} />)}</div>
    </section>}
  </>;
}

function BlogArticle({ slug }: { slug: string }) {
  const load = useCallback((signal: AbortSignal) => findPublishedArticle(slug, signal), [slug]);
  const result = usePublicArticles(load);
  return (
    <main className="editorial-blog">
      <div className="wrap editorial-article">
        <TextLink href="/blog" className="editorial-back"><ArrowLeft size={17} aria-hidden="true" /> Todos os artigos</TextLink>
        {result.status === "ready" && result.data ? <ArticleContents key={slug} article={result.data} /> : <>
          <PublicSeo title="Artigo do blog" description={blogDescription} canonicalPath={publicArticleUrl(slug)} indexable={false} />
          {result.status === "loading" ? <div role="status" aria-label="Carregando artigo"><Skeleton className="editorial-card-skeleton" /></div>
            : <Heading level={1}>{result.status === "error" ? "Não foi possível carregar o artigo" : "Artigo não encontrado"}</Heading>}
        </>}
      </div>
    </main>
  );
}

export default function PublicBlogScreen() {
  const { slug } = useParams();
  return (
    <PublicShell width="full" className="kifer-landing">
      <PublicHomeHeader current="blog" />
      {slug ? <BlogArticle slug={slug} /> : <BlogIndex />}
      <HomeFooter />
    </PublicShell>
  );
}
