import { useState, type ReactNode } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { Button, Heading, Text } from '../../../../design-system';

const PAGE_SIZE = 10;

type ScheduledItemsSectionProps<T> = {
  title: string;
  items: readonly T[];
  getDate: (item: T) => string;
  renderItem: (item: T) => ReactNode;
};

function dateLabel(value: string) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return 'Data indisponível';
  const today = new Date();
  const tomorrow = new Date(today);
  tomorrow.setDate(today.getDate() + 1);
  const formatted = date.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric' });
  if (date.toDateString() === today.toDateString()) return `Hoje · ${formatted}`;
  if (date.toDateString() === tomorrow.toDateString()) return `Amanhã · ${formatted}`;
  return date.toLocaleDateString('pt-BR', { weekday: 'long', day: '2-digit', month: '2-digit', year: 'numeric' });
}

export default function ScheduledItemsSection<T>({ title, items, getDate, renderItem }: ScheduledItemsSectionProps<T>) {
  const [requestedPage, setPage] = useState(1);
  const pageCount = Math.max(1, Math.ceil(items.length / PAGE_SIZE));
  const page = Math.min(requestedPage, pageCount);
  const start = (page - 1) * PAGE_SIZE;
  const end = Math.min(start + PAGE_SIZE, items.length);
  const groups = new Map<string, T[]>();
  for (const item of items.slice(start, end)) {
    const day = dateLabel(getDate(item));
    const group = groups.get(day) ?? [];
    group.push(item);
    groups.set(day, group);
  }

  return (
    <section className="whatsapp-scheduled-list" aria-label={title}>
      {Array.from(groups, ([day, group]) => (
        <section key={day} className="whatsapp-scheduled-day" aria-label={day}>
          <Heading level={3} size="sm" tone="muted">{day}</Heading>
          <ul className="whatsapp-scheduled-rows">{group.map(renderItem)}</ul>
        </section>
      ))}
      <footer className="whatsapp-scheduled-list-footer">
        <Text size="sm" tone="muted" aria-live="polite">{start + 1}–{end} de {items.length}</Text>
        {pageCount > 1 && (
          <nav aria-label={`Paginação de ${title}`}>
            <div className="flex gap-2">
              <Button variant="secondary" size="sm" disabled={page === 1} onClick={() => setPage(page - 1)} aria-label={`Página anterior de ${title}`}>
                <ChevronLeft className="kds-control-icon" aria-hidden="true" /> Anterior
              </Button>
              <Button variant="secondary" size="sm" disabled={page === pageCount} onClick={() => setPage(page + 1)} aria-label={`Próxima página de ${title}`}>
                Próxima <ChevronRight className="kds-control-icon" aria-hidden="true" />
              </Button>
            </div>
          </nav>
        )}
      </footer>
    </section>
  );
}
