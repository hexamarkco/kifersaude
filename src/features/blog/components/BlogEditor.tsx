import { useCallback, useMemo, useRef, type ChangeEvent, type ElementRef } from 'react';
import { ArrowLeft, ArrowUpRight, ChevronDown, Eye, ImagePlus, Redo2, Save, Undo2, Upload } from 'lucide-react';
import {
  Badge, Button, Field, FieldLabel, FileInput, Heading, IconButton, Image, Input, LinkButton, LoadingState, PageHeader,
  RichTextEditor, Select, Surface, Text, Textarea,
} from '../../../design-system';
import { BLOG_CATEGORY_OPTIONS, BLOG_EDITOR_FORMATS, BLOG_EDITOR_TOOLBAR } from '../shared/blogConstants';
import type { BlogPost, BlogPostFormData } from '../shared/blogTypes';
import { countBlogWords, hasBlogContent } from '../shared/blogUtils';

const toolbarLabels = {
  ".ql-header .ql-picker-label": "Estilo do parágrafo",
  ".ql-bold": "Negrito",
  ".ql-italic": "Itálico",
  ".ql-underline": "Sublinhado",
  ".ql-strike": "Tachado",
  '.ql-list[value="ordered"]': "Lista numerada",
  '.ql-list[value="bullet"]': "Lista com marcadores",
  ".ql-blockquote": "Citação",
  ".ql-code-block": "Bloco de código",
  ".ql-link": "Inserir link",
  ".ql-image": "Inserir imagem",
  ".ql-clean": "Remover formatação",
};

type BlogEditorProps = {
  editingPost: BlogPost | null;
  formData: BlogPostFormData;
  onClose: () => void;
  onContentChange: (value: string) => void;
  onContentImageUpload: (event: ChangeEvent<HTMLInputElement>) => void;
  onCoverImageUpload: (event: ChangeEvent<HTMLInputElement>) => void;
  onFormDataChange: (nextFormData: BlogPostFormData) => void;
  onPreview: () => void;
  onSave: () => void;
  onPublish: () => void;
  onTitleChange: (title: string) => void;
  uploadingContent: boolean;
  uploadingCover: boolean;
  validationAttempted: boolean;
  saving: boolean;
};

export default function BlogEditor({
  editingPost, formData, onClose, onContentChange, onContentImageUpload, onCoverImageUpload, onFormDataChange,
  onPreview, onSave, onPublish, onTitleChange, uploadingContent, uploadingCover, validationAttempted, saving,
}: BlogEditorProps) {
  const uploading = uploadingCover || uploadingContent;
  const busy = saving || uploading;
  const titleRef = useRef<HTMLTextAreaElement>(null);
  const slugRef = useRef<HTMLInputElement>(null);
  const excerptRef = useRef<HTMLTextAreaElement>(null);
  const editorRef = useRef<ElementRef<typeof RichTextEditor> | null>(null);
  const attachEditor = useCallback((instance: ElementRef<typeof RichTextEditor> | null) => {
    editorRef.current = instance;
    const editor = instance?.getEditor?.();
    if (!editor) return;
    editor.root.setAttribute("role", "textbox");
    editor.root.setAttribute("aria-multiline", "true");
    editor.root.setAttribute("aria-labelledby", "blog-writing-heading");
    const { container } = editor.getModule("toolbar") as { container: HTMLElement };
    for (const [selector, label] of Object.entries(toolbarLabels)) {
      const control = container.querySelector(selector);
      control?.setAttribute("aria-label", label);
      control?.setAttribute("title", label);
    }
  }, []);
  const modules = useMemo(() => ({ toolbar: BLOG_EDITOR_TOOLBAR, history: { userOnly: true } }), []);
  const wordCount = useMemo(() => countBlogWords(formData.content), [formData.content]);
  const contentMissing = !hasBlogContent(formData.content);
  const applyHistory = (action: "undo" | "redo") => {
    const editor = editorRef.current?.getEditor();
    if (!editor) return;
    const history = editor.getModule("history") as { undo: () => void; redo: () => void };
    history[action]();
    editor.focus();
  };
  const save = (action: () => void) => {
    action();
    if (!formData.title) titleRef.current?.focus();
    else if (!formData.slug) slugRef.current?.focus();
    else if (!formData.excerpt) excerptRef.current?.focus();
    else if (contentMissing) editorRef.current?.focus();
  };
  const published = Boolean(editingPost?.published);
  const categories = formData.category && !BLOG_CATEGORY_OPTIONS.some(({ value }) => value === formData.category)
    ? [...BLOG_CATEGORY_OPTIONS, { value: formData.category, label: formData.category }]
    : BLOG_CATEGORY_OPTIONS;

  return (
    <div className="panel-page-shell kds-blog-workspace kds-blog-editor-page">
      <PageHeader className="kds-blog-page-header" descriptionPlacement="visible" title={editingPost ? "Editar artigo" : "Novo artigo"} description="Escreva o conteúdo e revise como ele vai aparecer no blog da Kifer Saúde." />
      <div className="kds-blog-editor-toolbar">
        <Button variant="ghost" onClick={onClose} disabled={busy}>
          <ArrowLeft className="kds-control-icon" aria-hidden="true" /> Voltar para artigos
        </Button>
        <div className="kds-blog-editor-actions">
          <Badge tone={published ? 'success' : 'neutral'}>{published ? 'Publicado' : 'Rascunho em edição'}</Badge>
          {editingPost?.published && <LinkButton href={`/blog/${encodeURIComponent(editingPost.slug)}`} target="_blank" rel="noopener noreferrer" variant="ghost">
            Ver no site <ArrowUpRight className="kds-control-icon" aria-hidden="true" />
          </LinkButton>}
          <Button variant="secondary" onClick={onPreview} disabled={busy}><Eye className="kds-control-icon" aria-hidden="true" />Prévia</Button>
          <Button variant={published ? 'primary' : 'secondary'} onClick={() => save(onSave)} disabled={busy} loading={saving}>
            <Save className="kds-control-icon" aria-hidden="true" />{saving ? 'Salvando…' : published ? 'Salvar alterações' : 'Salvar rascunho'}
          </Button>
          {!published && <Button onClick={() => save(onPublish)} disabled={busy}><ArrowUpRight className="kds-control-icon" aria-hidden="true" />Publicar</Button>}
        </div>
      </div>
      {uploading && <Text size="sm" tone="muted" role="status">Aguarde o envio da imagem para salvar ou sair.</Text>}

      <fieldset disabled={saving} className="kds-blog-editor-layout" aria-label="Editor de artigo">
        <Surface padding="none" className="kds-blog-editor-content">
          <div className="kds-blog-editor-title">
            <Field label="Título do artigo" htmlFor="blog-title" required error={validationAttempted && !formData.title ? 'Informe o título do artigo.' : undefined}>
              <Textarea id="blog-title" ref={titleRef} rows={2} value={formData.title} onChange={(event) => onTitleChange(event.target.value.replace(/[\r\n]+/g, " "))} placeholder="Digite o título do artigo" />
            </Field>
          </div>
          <div role="group" aria-labelledby="blog-writing-heading" className="kds-blog-writing">
            <div className="kds-blog-writing-header">
              <div>
                <Heading id="blog-writing-heading" level={2} size="sm">Conteúdo do artigo</Heading>
                <Text size="sm" tone="muted">Use subtítulos para organizar a leitura e criar o sumário do artigo.</Text>
              </div>
              <div className="kds-blog-history">
                <IconButton variant="ghost" size="sm" aria-label="Desfazer" title="Desfazer" onClick={() => applyHistory("undo")} disabled={busy}><Undo2 aria-hidden="true" /></IconButton>
                <IconButton variant="ghost" size="sm" aria-label="Refazer" title="Refazer" onClick={() => applyHistory("redo")} disabled={busy}><Redo2 aria-hidden="true" /></IconButton>
              </div>
            </div>
            <RichTextEditor ref={attachEditor} readOnly={saving} theme="snow" value={formData.content}
              onChange={(value, _delta, source) => { if (source === "user") onContentChange(value); }}
              modules={modules} formats={BLOG_EDITOR_FORMATS} placeholder="Escreva o conteúdo do artigo aqui…" className="kds-blog-editor" />
            <div className="kds-blog-editor-attachments">
              <FieldLabel className="kds-blog-upload-inline">
                <FileInput accept="image/jpeg,image/png,image/webp,image/gif" onChange={onContentImageUpload} className="sr-only" disabled={uploadingContent} />
                <LoadingState compact size="inline" active={uploadingContent} label="Adicionando imagem…" fallback={() => <><Upload className="kds-control-icon" aria-hidden="true" />Adicionar imagem ao conteúdo</>} />
              </FieldLabel>
              <Text size="sm" tone="muted">{wordCount} {wordCount === 1 ? "palavra" : "palavras"}</Text>
              {validationAttempted && contentMissing && <Text size="sm" tone="danger" role="alert">Escreva o conteúdo do artigo.</Text>}
            </div>
          </div>
        </Surface>

        <aside className="kds-blog-editor-settings" aria-label="Detalhes da publicação">
          <Surface className="kds-blog-settings-card space-y-4">
            <Heading level={2} size="sm">Detalhes da publicação</Heading>
            <Field label="Categoria" htmlFor="blog-category" required>
              <Select id="blog-category" value={formData.category} options={categories}
                onChange={({ target }) => onFormDataChange({ ...formData, category: target.value })} />
            </Field>
            <Field label="Endereço do artigo" htmlFor="blog-slug" required hint={published ? "O endereço publicado é mantido para preservar os links." : "Aparece depois de /blog/."}
              error={validationAttempted && !formData.slug ? 'Informe o endereço do artigo.' : undefined}>
              <Input id="blog-slug" ref={slugRef} value={formData.slug} readOnly={published}
                onChange={(event) => onFormDataChange({ ...formData, slug: event.target.value })} placeholder="endereco-do-artigo" />
            </Field>
            <Field label="Resumo" htmlFor="blog-excerpt" required error={validationAttempted && !formData.excerpt ? 'Informe um resumo do artigo.' : undefined}>
              <Textarea id="blog-excerpt" ref={excerptRef} value={formData.excerpt} rows={3} maxLength={160}
                onChange={(event) => onFormDataChange({ ...formData, excerpt: event.target.value, meta_description: !formData.meta_description || formData.meta_description === formData.excerpt ? event.target.value : formData.meta_description })} />
            </Field>
            <Field label="Tempo de leitura" htmlFor="blog-read-time" required>
              <Input id="blog-read-time" value={formData.read_time} placeholder="5 min" onChange={(event) => onFormDataChange({ ...formData, read_time: event.target.value })} />
            </Field>
          </Surface>
          <Surface className="kds-blog-settings-card space-y-4">
            <Heading level={2} size="sm">Imagem de capa</Heading>
            <div className="space-y-3">
              <FieldLabel className="kds-blog-cover-upload">
                <FileInput accept="image/jpeg,image/png,image/webp,image/gif" onChange={onCoverImageUpload} className="sr-only" disabled={uploadingCover} />
                <LoadingState compact size="section" active={uploadingCover} label="Enviando imagem…" fallback={() => (
                  <><ImagePlus aria-hidden="true" /><span>{formData.cover_image_url ? 'Trocar imagem de capa' : 'Escolher imagem de capa'}</span><small>JPG, PNG, WEBP ou GIF · até 5 MB</small></>
                )} />
              </FieldLabel>
              {formData.cover_image_url && <div className="kds-blog-cover-current"><Image src={formData.cover_image_url} alt="Imagem de capa" className="kds-blog-cover-thumbnail" /><Button type="button" variant="secondary" size="sm" disabled={busy} onClick={() => onFormDataChange({ ...formData, cover_image_url: "" })}>Remover imagem de capa</Button></div>}
              <Field label="Endereço da imagem" htmlFor="article-cover-url">
                <Input id="article-cover-url" value={formData.cover_image_url} placeholder="https://…"
                  onChange={(event) => onFormDataChange({ ...formData, cover_image_url: event.target.value })} />
              </Field>
            </div>
          </Surface>

          <Surface className="kds-blog-settings-card">
            <details className="kds-blog-search-settings">
              <summary><span>Busca e compartilhamento</span><ChevronDown aria-hidden="true" /></summary>
              <div className="space-y-4">
                <Text size="sm" tone="muted">Personalize o título e a descrição usados em buscas e ao compartilhar o link.</Text>
                <Field label="Título para os buscadores" htmlFor="blog-meta-title" hint={`${formData.meta_title.length}/60 caracteres`}>
                  <Input id="blog-meta-title" value={formData.meta_title} maxLength={60}
                    onChange={(event) => onFormDataChange({ ...formData, meta_title: event.target.value })} />
                </Field>
                <Field label="Descrição para os buscadores" htmlFor="blog-meta-description" hint={`${formData.meta_description.length}/160 caracteres`}>
                  <Textarea id="blog-meta-description" value={formData.meta_description} rows={3} maxLength={160}
                    onChange={(event) => onFormDataChange({ ...formData, meta_description: event.target.value })} />
                </Field>
              </div>
            </details>
          </Surface>
        </aside>
      </fieldset>
    </div>
  );
}
