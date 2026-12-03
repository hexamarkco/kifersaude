import { createElement, useMemo, type ReactNode } from "react";
import { Image, Text, TextLink } from "../../../design-system";
import { publicMediaUrl } from "../domain/publicBlog";

const blocks = new Set(["p", "div", "h1", "h2", "h3", "h4", "h5", "h6", "ul", "ol", "li", "blockquote", "pre"]);
const marks = new Set(["span", "strong", "b", "em", "i", "u", "s", "code", "sub", "sup", "br", "hr"]);
const ignored = new Set(["script", "style", "iframe", "object", "embed", "svg", "math"]);

function parseArticle(html: string) {
  const template = document.createElement("template");
  template.innerHTML = html;
  const headings: { id: string; title: string }[] = [];

  function renderNode(node: Node, index: number): ReactNode {
    if (node.nodeType === Node.TEXT_NODE) return node.textContent;
    if (!(node instanceof Element)) return null;
    const tag = node.localName;
    if (ignored.has(tag)) return null;
    if (tag === "p" && node.childNodes.length === 1 && node.firstElementChild?.localName === "br") return null;
    if (tag === "img") {
      const src = publicMediaUrl(node.getAttribute("src"));
      return src ? <Image key={index} src={src} alt={node.getAttribute("alt") ?? ""} loading="lazy" /> : null;
    }
    const title = node.textContent?.trim() ?? "";
    const attributes: { key: number; id?: string } = { key: index };
    if ((tag === "h1" || tag === "h2") && title) {
      const id = `secao-${headings.length + 1}`;
      headings.push({ id, title });
      attributes.id = id;
    }
    const children = Array.from(node.childNodes, renderNode);
    if (tag === "a") {
      const href = publicMediaUrl(node.getAttribute("href"));
      return href ? <TextLink key={index} href={href}>{children}</TextLink> : <span key={index}>{children}</span>;
    }
    if (tag === "br" || tag === "hr") return createElement(tag, attributes);
    return createElement(tag === "h1" ? "h2" : blocks.has(tag) || marks.has(tag) ? tag : "span", attributes, children);
  }

  return { headings, nodes: Array.from(template.content.childNodes, renderNode) };
}

export default function ArticleBody({ html, readingTools }: { html: string; readingTools?: ReactNode }) {
  const { headings, nodes } = useMemo(() => parseArticle(html), [html]);
  const prose = <div className="home-blog-prose editorial-prose">{nodes}</div>;
  if (!readingTools) return prose;

  return <div className="editorial-reading">
    <aside className="editorial-rail">
      {headings.length > 0 && <nav className="editorial-outline" aria-label="Neste artigo">
        <Text weight="semibold">Neste artigo</Text>
        <ul>{headings.map(heading => <li key={heading.id}><TextLink href={`#${heading.id}`}>{heading.title}</TextLink></li>)}</ul>
      </nav>}
      {readingTools}
    </aside>
    {prose}
  </div>;
}
