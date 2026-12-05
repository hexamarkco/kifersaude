import { useState, type ReactNode } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';

import { Button, Table, TableBody, TableHead, TableHeader, TableRow, Text } from '../../../../design-system';

const PAGE_SIZE = 10;

type ScheduledItemsSectionProps<T> = {
  title: string;
  contentLabel: string;
  dateLabel: string;
  items: readonly T[];
  renderItem: (item: T) => ReactNode;
};

export default function ScheduledItemsSection<T>({ title, contentLabel, dateLabel, items, renderItem }: ScheduledItemsSectionProps<T>) {
  const [requestedPage, setPage] = useState(1);
  const pageCount = Math.max(1, Math.ceil(items.length / PAGE_SIZE));
  const page = Math.min(requestedPage, pageCount);
  const start = (page - 1) * PAGE_SIZE;
  const end = Math.min(start + PAGE_SIZE, items.length);

  return (
    <section className="whatsapp-inbox-scheduled-section" aria-label={title}>
      <Table aria-label={title} className="whatsapp-inbox-scheduled-table" columnWidths={['23%', '32%', '20%', '12%', '13%']}>
        <TableHeader><TableRow>
          <TableHead>Contato</TableHead>
          <TableHead>{contentLabel}</TableHead>
          <TableHead>{dateLabel}</TableHead>
          <TableHead>Situação</TableHead>
          <TableHead align="right">Ações</TableHead>
        </TableRow></TableHeader>
        <TableBody>{items.slice(start, end).map(renderItem)}</TableBody>
      </Table>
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
