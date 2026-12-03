import assert from 'node:assert/strict';
import { act } from 'react';
import { render } from '@testing-library/react';
import { test, vi } from 'vitest';
import BlogTabScreen from '../BlogTabScreen';

const calls = vi.hoisted(() => ({ save: 0, remove: 0, publish: 0, open: 0 }));
const saveControl = vi.hoisted(() => ({ pending: null as Promise<void> | null, fail: false }));
vi.mock('../../../contexts/AuthContext', () => ({ useAuth: () => ({ user: { id: 'operator-demo' } }) }));
vi.mock('../data/blogRepository', () => ({
  listBlogPosts: async () => [{ id: 'demo', title: 'Orientação para escolher um plano', slug: 'orientacao', excerpt: 'Resumo da publicação', content: '<p>Conteúdo do artigo real.</p>', category: 'Guias', read_time: '3 min', published: false, created_at: '2026-10-20T12:00:00Z', views_count: 0 }],
  saveBlogPost: async () => { calls.save += 1; if (saveControl.pending) await saveControl.pending; if (saveControl.fail) throw new Error('falha simulada'); },
  deleteBlogPost: async () => { calls.remove += 1; },
  setBlogPostPublished: async () => { calls.publish += 1; },
}));
vi.mock('../../../design-system/components/RichTextEditor', async () => {
  const { forwardRef } = await import('react');
  return { default: forwardRef<HTMLDivElement, { value: string; readOnly?: boolean }>(
    ({ value, readOnly }, ref) => <div ref={ref} data-testid="preview-content" data-readonly={readOnly}>{value}</div>,
  ) };
});

const waitForBlogLoaded = async (container: HTMLElement) => {
  const started = Date.now();
  while (!container.textContent?.includes('Orientação para escolher um plano')) {
    if (Date.now() - started > 3000) throw new Error('Artigo da fixture não foi carregado.');
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 16)); });
  }
};

test('previews the selected article read-only without publishing, saving or opening a missing route', async () => {
  const originalOpen = window.open;
  window.open = () => { calls.open += 1; return null; };
  const view = render(<BlogTabScreen />);
  try {
    await waitForBlogLoaded(view.container);
    const menu = view.container.querySelector<HTMLButtonElement>('.kds-blog-library button[aria-haspopup="menu"]');
    assert.ok(menu);
    act(() => menu.click());
    const preview = Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')).find(item => item.textContent?.includes('Visualizar'));
    assert.ok(preview);
    act(() => preview.click());
    const dialog = document.body.querySelector('[role="dialog"][aria-label="Prévia do artigo"]');
    assert.ok(dialog);
    assert.equal(dialog.querySelector('h3')?.textContent, 'Orientação para escolher um plano');
    assert.ok(dialog.textContent?.includes('Resumo da publicação'));
    assert.ok(dialog.textContent?.includes('Rascunho'));
    const content = dialog.querySelector('.editorial-prose');
    assert.equal(content?.querySelector('p')?.textContent, 'Conteúdo do artigo real.');
    assert.equal(content?.querySelector('[contenteditable="true"]'), null);
    const mobilePreview = [...dialog.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find(button => button.textContent === 'Celular');
    assert.ok(mobilePreview);
    act(() => mobilePreview.click());
    assert.ok(dialog.querySelector('.kds-blog-preview-mobile'));
    assert.equal(mobilePreview.getAttribute('aria-checked'), 'true');
    const close = dialog.querySelector<HTMLButtonElement>('.kds-dialog-footer button');
    assert.ok(close);
    act(() => close.click());
    assert.equal(document.body.querySelector('[role="dialog"]'), null);
    assert.deepEqual(calls, { save: 0, remove: 0, publish: 0, open: 0 });
  } finally { view.unmount(); window.open = originalOpen; }
});

test('filters articles by publication status without changing the totals', async () => {
  const view = render(<BlogTabScreen />);
  try {
    await waitForBlogLoaded(view.container);
    const filter = Array.from(view.container.querySelectorAll<HTMLButtonElement>('[role="radio"]')).find(button => button.textContent === 'Publicado');
    assert.ok(filter);
    act(() => filter.click());
    assert.ok(view.container.textContent?.includes('Nenhum artigo encontrado'));
    assert.deepEqual(Array.from(view.container.querySelectorAll('.kds-kpi-value')).map(element => element.textContent), ['0', '1', '0', '0']);
    assert.equal(view.container.querySelectorAll('.kds-blog-library > li').length, 0);
  } finally { view.unmount(); }
});

test('uses the article library and publication filters', async () => {
  const view = render(<BlogTabScreen />);
  try {
    await waitForBlogLoaded(view.container);
    assert.ok(Array.from(view.container.querySelectorAll('h1')).some(heading => heading.textContent === 'Conteúdo que aproxima.'));
    assert.ok(view.container.querySelector('.kds-blog-library-toolbar [role="radiogroup"]'));
    assert.ok(view.container.querySelector('.kds-blog-library-toolbar input[aria-label="Buscar artigos"]'));
    assert.equal(view.container.querySelectorAll('.kds-blog-library > li').length, 1);
  } finally { view.unmount(); }
});

test('opens the article preview from the compact collection menu', async () => {
  const view = render(<BlogTabScreen />);
  try {
    await waitForBlogLoaded(view.container);
    const menuButton = view.container.querySelector<HTMLButtonElement>('.kds-blog-library button[aria-haspopup="menu"]');
    assert.ok(menuButton);
    act(() => menuButton.click());
    const preview = Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')).find(item => item.textContent?.includes('Visualizar'));
    assert.ok(preview);
    act(() => preview.click());
    assert.ok(document.body.querySelector('[role="dialog"][aria-label="Prévia do artigo"]'));
    assert.equal(calls.save, 0);
    assert.equal(calls.publish, 0);
  } finally { view.unmount(); }
});

test('identifies the article in the deletion confirmation and cancels without deleting', async () => {
  const view = render(<BlogTabScreen />);
  try {
    await waitForBlogLoaded(view.container);
    const menuButton = view.container.querySelector<HTMLButtonElement>('.kds-blog-library button[aria-haspopup="menu"]');
    assert.ok(menuButton);
    act(() => menuButton.click());
    const remove = Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')).find(item => item.textContent?.includes('Excluir'));
    assert.ok(remove);
    act(() => remove.click());
    const dialog = document.body.querySelector('[role="dialog"]');
    assert.ok(dialog);
    assert.ok(dialog.textContent?.includes('Orientação para escolher um plano'));
    const cancel = Array.from(dialog.querySelectorAll('button')).find(button => button.textContent === 'Cancelar');
    assert.ok(cancel);
    act(() => cancel.click());
    assert.equal(document.body.querySelector('[role="dialog"]'), null);
    assert.equal(calls.remove, 0);
  } finally { view.unmount(); }
});

test('opens the article editor and returns without saving', async () => {
  const view = render(<BlogTabScreen />);
  try {
    await waitForBlogLoaded(view.container);
    const create = Array.from(view.container.querySelectorAll('button')).find(button => button.textContent?.includes('Novo artigo'));
    assert.ok(create);
    act(() => create.click());
    assert.ok(view.container.querySelector('textarea[placeholder="Digite o título do artigo"]'));
    assert.ok(view.container.querySelector('input[placeholder="endereco-do-artigo"]'));
    assert.ok(view.container.textContent?.includes('Busca e compartilhamento'));
    const save = Array.from(view.container.querySelectorAll('button')).find(button => button.textContent?.includes('Salvar'));
    assert.ok(save);
    act(() => save.click());
    assert.equal(view.container.querySelector('textarea[placeholder="Digite o título do artigo"]')?.getAttribute('aria-invalid'), 'true');
    assert.equal(document.activeElement, view.container.querySelector('textarea[placeholder="Digite o título do artigo"]'));
    assert.ok(view.container.textContent?.includes('Escreva o conteúdo do artigo.'));
    assert.equal(calls.save, 0);
    const cancel = Array.from(view.container.querySelectorAll('button')).find(button => button.textContent?.includes('Voltar para artigos'));
    assert.ok(cancel);
    act(() => cancel.click());
    assert.ok(view.container.querySelector('[aria-label="Biblioteca de artigos"]'));
    assert.equal(calls.save, 0);
  } finally { view.unmount(); }
});

test('locks the editor during save and returns to the list after success', async () => {
  calls.save = 0;
  let resolveSave: (() => void) | undefined;
  saveControl.pending = new Promise<void>(resolve => { resolveSave = resolve; });
  const view = render(<BlogTabScreen />);
  try {
    await waitForBlogLoaded(view.container);
    const menu = view.container.querySelector<HTMLButtonElement>('.kds-blog-library button[aria-haspopup="menu"]');
    assert.ok(menu);
    act(() => menu.click());
    const edit = Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')).find(item => item.textContent?.includes('Editar'));
    assert.ok(edit);
    act(() => edit.click());
    const save = Array.from(view.container.querySelectorAll('button')).find(button => button.textContent?.includes('Salvar'));
    assert.ok(save);
    act(() => { save.click(); save.click(); });
    assert.equal(calls.save, 1);
    assert.ok(view.container.querySelector('button[aria-busy="true"]')?.textContent?.includes('Salvando'));
    assert.ok(view.container.querySelector('fieldset')?.disabled);
    const cancel = Array.from(view.container.querySelectorAll('button')).find(button => button.textContent?.includes('Voltar para artigos'));
    assert.ok(cancel?.disabled);
    assert.ok(resolveSave);
    await act(async () => { resolveSave?.(); await new Promise(resolve => setTimeout(resolve, 0)); });
    assert.ok(view.container.querySelector('[aria-label="Biblioteca de artigos"]'));
    assert.equal(calls.save, 1);
  } finally { view.unmount(); saveControl.pending = null; calls.save = 0; }
});

test('keeps article data and enables retry when saving fails', async () => {
  saveControl.fail = true;
  const view = render(<BlogTabScreen />);
  try {
    await waitForBlogLoaded(view.container);
    const menu = view.container.querySelector<HTMLButtonElement>('.kds-blog-library button[aria-haspopup="menu"]');
    assert.ok(menu);
    act(() => menu.click());
    const edit = Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')).find(item => item.textContent?.includes('Editar'));
    assert.ok(edit);
    act(() => edit.click());
    const save = Array.from(view.container.querySelectorAll('button')).find(button => button.textContent?.includes('Salvar'));
    assert.ok(save);
    await act(async () => { save.click(); await new Promise(resolve => setTimeout(resolve, 0)); });
    assert.equal(view.container.querySelector<HTMLTextAreaElement>('textarea[placeholder="Digite o título do artigo"]')?.value, 'Orientação para escolher um plano');
    const retry = Array.from(view.container.querySelectorAll('button')).find(button => button.textContent?.includes('Salvar'));
    assert.ok(retry);
    assert.equal(retry.disabled, false);
  } finally { view.unmount(); saveControl.fail = false; calls.save = 0; }
});

test('requires confirmation before publishing from an article card', async () => {
  const view = render(<BlogTabScreen />);
  try {
    await waitForBlogLoaded(view.container);
    const menu = view.container.querySelector<HTMLButtonElement>('.kds-blog-library button[aria-haspopup="menu"]');
    assert.ok(menu);
    act(() => menu.click());
    const publish = Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')).find(item => item.textContent?.includes('Publicar'));
    assert.ok(publish);
    act(() => publish.click());
    const dialog = document.body.querySelector('[role="dialog"]');
    assert.ok(dialog);
    assert.ok(dialog.textContent?.includes('Orientação para escolher um plano'));
    assert.equal(calls.publish, 0);
    assert.ok(dialog.classList.contains('kds-blog-publish-dialog'));
    const inputs = [...dialog.querySelectorAll<HTMLInputElement>('input')];
    assert.equal(inputs.length, 4);
    assert.ok(inputs.every(input => input.readOnly));
    assert.ok(inputs.some(input => input.value === 'Publicar agora'));
    const cancel = Array.from(dialog.querySelectorAll('button')).find(button => button.textContent === 'Cancelar');
    assert.ok(cancel);
    await act(async () => cancel.click());
    assert.equal(calls.publish, 0);
    assert.equal(document.body.querySelector('[role="dialog"]'), null);
    act(() => menu.click());
    const publishAgain = Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')).find(item => item.textContent?.includes('Publicar'));
    assert.ok(publishAgain);
    act(() => publishAgain.click());
    const reopened = document.body.querySelector('[role="dialog"]');
    assert.ok(reopened);
    const confirm = Array.from(reopened.querySelectorAll('button')).find(button => button.textContent === 'Publicar artigo');
    assert.ok(confirm);
    await act(async () => confirm.click());
    assert.equal(calls.publish, 1);
  } finally { view.unmount(); calls.publish = 0; }
});
