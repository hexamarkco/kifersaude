import { createElement, useMemo, type ReactNode } from "react";
import { Image, TextLink } from "../../../design-system";
import { publicMediaUrl } from "../domain/publicBlog";

const blocks = new Set(["p", "div", "h2", "h3", "h4", "h5", "h6", "ul", "ol", "li", "blockquote", "pre"]);
const marks = new Set(["span", "strong", "b", "em", "i", "u", "s", "code", "sub", "sup", "br", "hr"]);
const ignored = new Set(["script", "style", "iframe", "object", "embed", "svg", "math"]);

function renderNode(node: Node, index: number): ReactNode {
  if (node.nodeType === Node.TEXT_NODE) return node.textContent;
  if (!(node instanceof Element)) return null;
  const tag = node.localName;
  if (ignored.has(tag)) return null;

  if (tag === "img") {
    const src = publicMediaUrl(node.getAttribute("src"));
    return src ? <Image key={index} src={src} alt={node.getAttribute("alt") ?? ""} loading="lazy" /> : null;
  }
  const children = Array.from(node.childNodes, renderNode);
  if (tag === "a") {
    const href = publicMediaUrl(node.getAttribute("href"));
    return href ? <TextLink key={index} href={href}>{children}</TextLink> : children;
  }
  if (tag === "br" || tag === "hr") return createElement(tag, { key: index });
  return createElement(tag === "h1" ? "h2" : blocks.has(tag) || marks.has(tag) ? tag : "span", { key: index }, children);
}

export default function PublicArticleBody({ html }: { html: string }) {
  const content = useMemo(() => {
    const template = document.createElement("template");
    template.innerHTML = html;
    return Array.from(template.content.childNodes, renderNode);
  }, [html]);
  return <div className="home-blog-prose">{content}</div>;
}
