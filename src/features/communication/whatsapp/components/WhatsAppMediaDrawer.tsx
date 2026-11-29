import { LoadingState, Skeleton, Heading, Text, Image, ExternalLink } from '../../../../design-system';
import { Button, IconButton, ActionSurface, Input } from '../../../../design-system';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Clock3,
  Coffee,
  Film,
  Flame,
  Globe,
  Heart,
  PartyPopper,
  PawPrint,
  Search,
  Smile,
  Sparkles,
  Sticker,
  SunMedium,
  type LucideIcon,
} from 'lucide-react';

import {
  type TabItem,
  SegmentedControl,
} from '../../../../design-system';
import { PositionedPopover as PanelPopoverShell } from '../../../../design-system';
import { tenorMediaRepository, type TenorMediaItem } from '../data';

type DrawerMode = 'emoji' | 'gif' | 'sticker';

type MediaDrawerPosition = {
  top: number;
  left: number;
  width?: number;
  maxHeight?: number;
};

type EmojiItem = {
  emoji: string;
  label: string;
  keywords: string[];
};

type EmojiCategory = {
  id: string;
  label: string;
  icon: LucideIcon;
  items: EmojiItem[];
};

type MediaShortcut = {
  id: string;
  label: string;
  term: string;
  icon: LucideIcon;
};

type WhatsAppMediaDrawerProps = {
  isOpen: boolean;
  position: MediaDrawerPosition | null;
  triggerRef: React.RefObject<HTMLElement | null>;
  canSendMedia: boolean;
  mediaDisabledReason?: string | null;
  sendingMedia: boolean;
  onClose: () => void;
  onSelectEmoji: (emoji: string) => void;
  onSendMedia: (item: TenorMediaItem) => Promise<void>;
};

const RECENT_EMOJIS_STORAGE_KEY = 'comm.whatsapp.media-drawer.recent-emojis.v1';
const MAX_RECENT_EMOJIS = 18;

const EMOJI_CATEGORIES: EmojiCategory[] = [
  {
    id: 'smileys',
    label: 'Smileys e pessoas',
    icon: Smile,
    items: [
      { emoji: '😀', label: 'Sorriso aberto', keywords: ['feliz', 'sorriso', 'smile'] },
      { emoji: '😃', label: 'Sorriso grande', keywords: ['feliz', 'joy'] },
      { emoji: '😄', label: 'Riso alegre', keywords: ['feliz', 'happy'] },
      { emoji: '😁', label: 'Sorriso com dentes', keywords: ['alegre', 'animado'] },
      { emoji: '😆', label: 'Rindo', keywords: ['risada', 'haha'] },
      { emoji: '🥹', label: 'Emocionado', keywords: ['emocao', 'fofo'] },
      { emoji: '😂', label: 'Rindo muito', keywords: ['risada', 'haha', 'kkk'] },
      { emoji: '🤣', label: 'Rolando de rir', keywords: ['risada', 'meme'] },
      { emoji: '🙂', label: 'Sorriso leve', keywords: ['gentil', 'leve'] },
      { emoji: '😉', label: 'Piscando', keywords: ['wink', 'piscadinha'] },
      { emoji: '😊', label: 'Sorriso tímido', keywords: ['fofo', 'carinho'] },
      { emoji: '🥰', label: 'Apaixonado', keywords: ['amor', 'carinho'] },
      { emoji: '😍', label: 'Olhos de coração', keywords: ['amor', 'apaixonado'] },
      { emoji: '😘', label: 'Beijinho', keywords: ['beijo', 'kiss'] },
      { emoji: '😌', label: 'Alívio', keywords: ['calma', 'sereno'] },
      { emoji: '🤔', label: 'Pensando', keywords: ['duvida', 'hmm'] },
      { emoji: '😎', label: 'Óculos escuros', keywords: ['estilo', 'cool'] },
      { emoji: '🥳', label: 'Comemorando', keywords: ['festa', 'parabens'] },
    ],
  },
  {
    id: 'gestures',
    label: 'Gestos',
    icon: Sparkles,
    items: [
      { emoji: '👍', label: 'Joinha', keywords: ['ok', 'boa'] },
      { emoji: '👎', label: 'Deslike', keywords: ['ruim', 'nao'] },
      { emoji: '👏', label: 'Palmas', keywords: ['aplauso', 'parabens'] },
      { emoji: '🙌', label: 'Mãos pra cima', keywords: ['celebrar', 'gloria'] },
      { emoji: '🤝', label: 'Aperto de mão', keywords: ['acordo', 'parceria'] },
      { emoji: '🙏', label: 'Gratidão', keywords: ['obrigado', 'amem'] },
      { emoji: '💪', label: 'Força', keywords: ['forte', 'bora'] },
      { emoji: '👀', label: 'Olhando', keywords: ['ver', 'atento'] },
      { emoji: '👌', label: 'Perfeito', keywords: ['ok', 'perfeito'] },
      { emoji: '🤌', label: 'Caprichado', keywords: ['detalhe', 'top'] },
      { emoji: '✍️', label: 'Anotando', keywords: ['escrever', 'agenda'] },
      { emoji: '🤳', label: 'Selfie', keywords: ['foto', 'camera'] },
    ],
  },
  {
    id: 'hearts',
    label: 'Corações',
    icon: Heart,
    items: [
      { emoji: '❤️', label: 'Coração vermelho', keywords: ['amor', 'heart'] },
      { emoji: '🧡', label: 'Coração laranja', keywords: ['amor', 'carinho'] },
      { emoji: '💛', label: 'Coração amarelo', keywords: ['amizade', 'luz'] },
      { emoji: '💚', label: 'Coração verde', keywords: ['esperanca', 'natureza'] },
      { emoji: '💙', label: 'Coração azul', keywords: ['calma', 'afeto'] },
      { emoji: '💜', label: 'Coração roxo', keywords: ['carinho', 'fofo'] },
      { emoji: '🩷', label: 'Coração rosa', keywords: ['amor', 'romantico'] },
      { emoji: '🤍', label: 'Coração branco', keywords: ['paz', 'pureza'] },
      { emoji: '🤎', label: 'Coração marrom', keywords: ['acolhimento', 'terra'] },
      { emoji: '🖤', label: 'Coração preto', keywords: ['forte', 'misterio'] },
      { emoji: '💞', label: 'Corações girando', keywords: ['casal', 'amor'] },
      { emoji: '💕', label: 'Dois corações', keywords: ['amor', 'cute'] },
      { emoji: '💖', label: 'Brilho no coração', keywords: ['brilho', 'fofo'] },
      { emoji: '💘', label: 'Coração com flecha', keywords: ['cupido', 'amor'] },
    ],
  },
  {
    id: 'celebration',
    label: 'Celebração',
    icon: PartyPopper,
    items: [
      { emoji: '🎉', label: 'Confete', keywords: ['festa', 'parabens'] },
      { emoji: '🎊', label: 'Confete colorido', keywords: ['celebracao', 'festa'] },
      { emoji: '🎂', label: 'Bolo', keywords: ['aniversario', 'parabens'] },
      { emoji: '🍰', label: 'Fatia de bolo', keywords: ['doce', 'festa'] },
      { emoji: '🎁', label: 'Presente', keywords: ['surpresa', 'gift'] },
      { emoji: '✨', label: 'Brilhos', keywords: ['brilho', 'destaque'] },
      { emoji: '🌟', label: 'Estrela brilhante', keywords: ['estrela', 'show'] },
      { emoji: '🥂', label: 'Brinde', keywords: ['celebrar', 'saude'] },
      { emoji: '🍾', label: 'Champanhe', keywords: ['comemorar', 'festa'] },
      { emoji: '🎈', label: 'Balão', keywords: ['festa', 'aniversario'] },
      { emoji: '🪩', label: 'Globo disco', keywords: ['festa', 'dance'] },
      { emoji: '🕯️', label: 'Vela', keywords: ['aniversario', 'esperanca'] },
    ],
  },
  {
    id: 'nature',
    label: 'Natureza e bichos',
    icon: PawPrint,
    items: [
      { emoji: '🌞', label: 'Sol', keywords: ['bom dia', 'sun'] },
      { emoji: '🌻', label: 'Girassol', keywords: ['flor', 'alegria'] },
      { emoji: '🌷', label: 'Tulipa', keywords: ['flor', 'delicado'] },
      { emoji: '🌹', label: 'Rosa', keywords: ['amor', 'romantico'] },
      { emoji: '🍀', label: 'Trevo', keywords: ['sorte', 'luck'] },
      { emoji: '🦋', label: 'Borboleta', keywords: ['leveza', 'natureza'] },
      { emoji: '🐶', label: 'Cachorro', keywords: ['pet', 'dog'] },
      { emoji: '🐱', label: 'Gato', keywords: ['pet', 'cat'] },
      { emoji: '🐻', label: 'Urso', keywords: ['cute', 'fofo'] },
      { emoji: '🐼', label: 'Panda', keywords: ['fofo', 'panda'] },
      { emoji: '🐥', label: 'Pintinho', keywords: ['fofo', 'bird'] },
      { emoji: '🌈', label: 'Arco-íris', keywords: ['cor', 'esperanca'] },
    ],
  },
  {
    id: 'food',
    label: 'Comidas e drinks',
    icon: Coffee,
    items: [
      { emoji: '☕', label: 'Café', keywords: ['bom dia', 'coffee'] },
      { emoji: '🧉', label: 'Chimarrão', keywords: ['mate', 'bebida'] },
      { emoji: '🥐', label: 'Croissant', keywords: ['cafe da manha', 'pao'] },
      { emoji: '🍞', label: 'Pão', keywords: ['cafe da manha', 'breakfast'] },
      { emoji: '🧀', label: 'Queijo', keywords: ['lanche', 'comida'] },
      { emoji: '🍓', label: 'Morango', keywords: ['fruta', 'doce'] },
      { emoji: '🍫', label: 'Chocolate', keywords: ['doce', 'candy'] },
      { emoji: '🍕', label: 'Pizza', keywords: ['jantar', 'food'] },
      { emoji: '🍔', label: 'Hambúrguer', keywords: ['lanche', 'food'] },
      { emoji: '🍿', label: 'Pipoca', keywords: ['cinema', 'snack'] },
      { emoji: '🍷', label: 'Taça de vinho', keywords: ['brinde', 'drink'] },
      { emoji: '🧁', label: 'Cupcake', keywords: ['doce', 'aniversario'] },
    ],
  },
];

const MEDIA_SHORTCUTS: Record<'gif' | 'sticker', MediaShortcut[]> = {
  gif: [
    { id: 'bom-dia', label: 'Bom dia', term: 'bom dia', icon: SunMedium },
    { id: 'amor', label: 'Amor', term: 'amor', icon: Heart },
    { id: 'parabens', label: 'Parabéns', term: 'happy birthday', icon: PartyPopper },
    { id: 'cafe', label: 'Café', term: 'coffee', icon: Coffee },
    { id: 'reacao', label: 'Reação', term: 'reaction', icon: Sparkles },
    { id: 'em-alta', label: 'Em alta', term: '', icon: Flame },
  ],
  sticker: [
    { id: 'coracao', label: 'Coração', term: 'heart', icon: Heart },
    { id: 'bom-dia', label: 'Bom dia', term: 'bom dia', icon: SunMedium },
    { id: 'cute', label: 'Fofo', term: 'cute', icon: Sparkles },
    { id: 'animais', label: 'Animais', term: 'cat', icon: PawPrint },
    { id: 'festa', label: 'Festa', term: 'party', icon: PartyPopper },
    { id: 'mundo', label: 'Meme global', term: 'meme', icon: Globe },
  ],
};

const DRAWER_MODE_TABS: TabItem<DrawerMode>[] = [
  { id: 'emoji', label: 'Emoji', icon: Smile },
  { id: 'gif', label: 'GIF', icon: Film },
  { id: 'sticker', label: 'Figurinha', icon: Sticker },
];

const readStoredRecents = () => {
  if (typeof window === 'undefined') {
    return [] as string[];
  }

  try {
    const raw = window.localStorage.getItem(RECENT_EMOJIS_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : [];
  } catch {
    return [];
  }
};

const saveStoredRecents = (items: string[]) => {
  if (typeof window === 'undefined') {
    return;
  }

  try {
    window.localStorage.setItem(RECENT_EMOJIS_STORAGE_KEY, JSON.stringify(items.slice(0, MAX_RECENT_EMOJIS)));
  } catch {
    // Ignore localStorage failures for the picker.
  }
};

const buildEmojiLookup = () => {
  const map = new Map<string, EmojiItem>();
  for (const category of EMOJI_CATEGORIES) {
    for (const item of category.items) {
      map.set(item.emoji, item);
    }
  }
  return map;
};

const EMOJI_LOOKUP = buildEmojiLookup();

export default function WhatsAppMediaDrawer({
  isOpen,
  position,
  triggerRef,
  canSendMedia,
  mediaDisabledReason,
  sendingMedia,
  onClose,
  onSelectEmoji,
  onSendMedia,
}: WhatsAppMediaDrawerProps) {
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const sendingRef = useRef(false);
  const [localSending, setLocalSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [retryCount, setRetryCount] = useState(0);
  const sectionRefs = useRef<Record<string, HTMLElement | null>>({});
  const [mode, setMode] = useState<DrawerMode>('emoji');
  const [searchQuery, setSearchQuery] = useState('');
  const [activeEmojiCategoryId, setActiveEmojiCategoryId] = useState('smileys');
  const [activeShortcutId, setActiveShortcutId] = useState('');
  const [recentEmojis, setRecentEmojis] = useState<string[]>(readStoredRecents);
  const [mediaItems, setMediaItems] = useState<TenorMediaItem[]>([]);
  const [mediaLoading, setMediaLoading] = useState(false);
  const [mediaError, setMediaError] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) {
      setSearchQuery('');
      setMediaError(null);
    }
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) {
      return;
    }

    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      const clickedInsidePopover = popoverRef.current && target && popoverRef.current.contains(target);
      const clickedTrigger = triggerRef.current && target && triggerRef.current.contains(target);

      if (!clickedInsidePopover && !clickedTrigger) {
        onClose();
      }
    };

    window.addEventListener('mousedown', handlePointerDown);
    return () => window.removeEventListener('mousedown', handlePointerDown);
  }, [isOpen, onClose, triggerRef]);

  useEffect(() => {
    if (!isOpen || mode === 'emoji') {
      return;
    }

    const activeShortcut = MEDIA_SHORTCUTS[mode].find((item) => item.id === activeShortcutId);
    const effectiveQuery = searchQuery.trim() || activeShortcut?.term || '';
    const controller = new AbortController();
    setMediaLoading(true);
    setMediaError(null);
    setMediaItems([]);
    const timeout = window.setTimeout(() => {
      void tenorMediaRepository.search(effectiveQuery, mode, controller.signal)
        .then((items) => { if (!controller.signal.aborted) setMediaItems(items); })
        .catch((error) => {
          if (controller.signal.aborted) return;
          setMediaError(error instanceof Error ? error.message : 'Não foi possível carregar a biblioteca agora.');
        })
        .finally(() => { if (!controller.signal.aborted) setMediaLoading(false); });
    }, searchQuery.trim() ? 350 : 0);
    return () => { window.clearTimeout(timeout); controller.abort(); };
  }, [activeShortcutId, isOpen, mode, searchQuery, retryCount]);

  const emojiSearchResults = useMemo(() => {
    const normalize = (value: string) => value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    const normalizedQuery = normalize(searchQuery.trim());
    if (!normalizedQuery) {
      return null;
    }

    return EMOJI_CATEGORIES.flatMap((category) => category.items).filter((item) => {
      return [item.label, ...item.keywords, item.emoji].some((value) => normalize(value).includes(normalizedQuery));
    });
  }, [searchQuery]);

  const recentEmojiItems = useMemo(
    () => recentEmojis.map((emoji) => EMOJI_LOOKUP.get(emoji)).filter((item): item is EmojiItem => Boolean(item)),
    [recentEmojis],
  );

  const handleSelectEmoji = (emoji: string) => {
    onSelectEmoji(emoji);
    setRecentEmojis((current) => {
      const next = [emoji, ...current.filter((item) => item !== emoji)].slice(0, MAX_RECENT_EMOJIS);
      saveStoredRecents(next);
      return next;
    });
  };

  const handleSendSelectedMedia = async (item: TenorMediaItem) => {
    if (!canSendMedia || sendingMedia || sendingRef.current) return;
    sendingRef.current = true;
    setLocalSending(true);
    setSendError(null);
    try {
      await onSendMedia(item);
      onClose();
    } catch (error) {
      setSendError(error instanceof Error ? error.message : 'Não foi possível enviar a mídia.');
    } finally {
      sendingRef.current = false;
      setLocalSending(false);
    }
  };

  const handleScrollToCategory = (categoryId: string) => {
    setActiveEmojiCategoryId(categoryId);
    setSearchQuery('');
    window.requestAnimationFrame(() => {
      const section = sectionRefs.current[categoryId];
      const scroll = scrollRef.current;
      if (section && scroll) scroll.scrollTo({ top: scroll.scrollTop + section.getBoundingClientRect().top - scroll.getBoundingClientRect().top, behavior: 'smooth' });
    });
  };

  const emojiPlaceholder = 'Pesquisar emoji';
  const mediaPlaceholder = mode === 'gif' ? 'Pesquisar GIFs' : 'Pesquisar figurinhas';

  return (
    <PanelPopoverShell
      ref={popoverRef}
      isOpen={isOpen}
      position={position}
      onClose={onClose}
      ariaLabel="Gaveta de emoji, GIF e figurinha"
      className="comm-whatsapp-popover comm-emoji-picker comm-media-picker comm-media-picker-redesign"
    >
      <SegmentedControl
        items={DRAWER_MODE_TABS}
        value={mode}
        onChange={(nextMode) => {
          setMode(nextMode);
          setSearchQuery('');
          setActiveShortcutId(nextMode === 'gif' ? 'em-alta' : '');
          setMediaItems([]);
          setMediaError(null);
          setMediaLoading(nextMode !== 'emoji');
          setSendError(null);
          scrollRef.current?.scrollTo({ top: 0 });
        }}
        size="sm"
        className="comm-media-picker-navigation"
        listClassName="comm-media-picker-mode-tabs"
      />
      <div className="comm-media-picker-search">
        <Input
          type="search"
          leftIcon={Search}
          value={searchQuery}
          onChange={(event) => { setSearchQuery(event.target.value); setActiveShortcutId(''); }}
          aria-label={mode === 'emoji' ? emojiPlaceholder : mediaPlaceholder}
          placeholder={mode === 'emoji' ? emojiPlaceholder : mediaPlaceholder}
          maxLength={100}
        />
      </div>
      {mode === 'emoji' ? (
        <div className="comm-emoji-picker-tabs">
          {[
            ...(recentEmojiItems.length > 0 ? [{ id: 'recent', label: 'Recentes', icon: Clock3 }] : []),
            ...EMOJI_CATEGORIES.map((category) => ({ id: category.id, label: category.label, icon: category.icon })),
          ].map((tab) => {
            const Icon = tab.icon;
            const isActive = activeEmojiCategoryId === tab.id;

            return (
              <IconButton variant="ghost" size="sm"
                key={tab.id}
                type="button"
                className={`comm-emoji-picker-tab ${isActive ? "is-active" : ""}`}
                aria-label={tab.label}
                title={tab.label}
                onClick={() => handleScrollToCategory(tab.id)}
              >
                <Icon className="kds-control-icon" aria-hidden="true" />
              </IconButton>
            );
          })}
        </div>
      ) : (
        <div className="comm-media-picker-shortcuts">
          {MEDIA_SHORTCUTS[mode].map((shortcut) => {
            const Icon = shortcut.icon;
            const isActive = activeShortcutId === shortcut.id;

            return (
              <ActionSurface variant="plain" padding="none"
                key={shortcut.id}
                type="button"
                className={`comm-media-picker-shortcut ${isActive ? 'is-active' : ''}`}
                aria-pressed={isActive}
                onClick={() => { setSearchQuery(''); setActiveShortcutId(shortcut.id); scrollRef.current?.scrollTo({ top: 0 }); }}
              >
                <Icon className="kds-control-icon" aria-hidden="true" />
                <span>{shortcut.label}</span>
              </ActionSurface>
            );
          })}
        </div>
      )}

      <div ref={scrollRef} className="comm-emoji-picker-scroll comm-emoji-picker-scroll-height comm-media-picker-content" aria-busy={mode !== 'emoji' && mediaLoading}>
        {mode === 'emoji' ? (
          searchQuery.trim() ? (
            emojiSearchResults && emojiSearchResults.length > 0 ? (
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <Heading level={3} className="comm-emoji-picker-section-title">Resultados</Heading>
                  <span className="comm-emoji-picker-section-meta">{emojiSearchResults.length}</span>
                </div>
                <div className="comm-media-emoji-grid">
                  {emojiSearchResults.map((item) => (
                    <IconButton variant="ghost" size="sm" aria-label={item.label}
                      key={`${item.emoji}-${item.label}`}
                      type="button"
                      className="comm-emoji-picker-item"
                      title={item.label}
                      onClick={() => handleSelectEmoji(item.emoji)}
                    >
                      {item.emoji}
                    </IconButton>
                  ))}
                </div>
              </div>
            ) : (
              <div className="comm-emoji-picker-empty text-sm text-[var(--text-muted)]">
                Nenhum emoji encontrado para essa busca.
              </div>
            )
          ) : (
            <div className="space-y-5">
              {recentEmojiItems.length > 0 ? (
                <section ref={(element) => { sectionRefs.current.recent = element; }} className="space-y-2">
                  <div className="flex items-center justify-between">
                    <Heading level={3} className="comm-emoji-picker-section-title">Recentes</Heading>
                    <span className="comm-emoji-picker-section-meta">{recentEmojiItems.length}</span>
                  </div>
                  <div className="comm-media-emoji-grid">
                    {recentEmojiItems.map((item) => (
                      <IconButton variant="ghost" size="sm" aria-label={item.label}
                        key={`recent-${item.emoji}`}
                        type="button"
                        className="comm-emoji-picker-item"
                        title={item.label}
                        onClick={() => handleSelectEmoji(item.emoji)}
                      >
                        {item.emoji}
                      </IconButton>
                    ))}
                  </div>
                </section>
              ) : null}

              {EMOJI_CATEGORIES.map((category) => (
                <section
                  key={category.id}
                  ref={(element) => {
                    sectionRefs.current[category.id] = element;
                  }}
                  className="space-y-2"
                >
                  <div className="flex items-center justify-between">
                    <Heading level={3} className="comm-emoji-picker-section-title">{category.label}</Heading>
                    <span className="comm-emoji-picker-section-meta">{category.items.length}</span>
                  </div>
                  <div className="comm-media-emoji-grid">
                    {category.items.map((item) => (
                      <IconButton variant="ghost" size="sm" aria-label={item.label}
                        key={`${category.id}-${item.emoji}`}
                        type="button"
                        className="comm-emoji-picker-item"
                        title={item.label}
                        onClick={() => handleSelectEmoji(item.emoji)}
                      >
                        {item.emoji}
                      </IconButton>
                    ))}
                  </div>
                </section>
              ))}
            </div>
          )
        ) : mediaLoading ? (
          <LoadingState label={`Carregando ${mode === 'gif' ? 'GIFs' : 'figurinhas'}`} placeholder={
            <div className={mode === 'gif' ? 'comm-media-gif-grid' : 'comm-media-sticker-grid'}>
              {Array.from({ length: mode === 'gif' ? 6 : 8 }, (_, index) => (
                <Skeleton key={index} variant="block" className="aspect-square h-auto w-full" />
              ))}
            </div>
          } />
        ) : mediaError ? (
          <div className="comm-media-picker-empty-state">
            <Heading level={3} className="comm-media-picker-empty-title">Falha ao carregar</Heading>
            <Text className="comm-media-picker-empty-copy">{mediaError}</Text>
            <Button size="sm" variant="secondary" onClick={() => setRetryCount((value) => value + 1)}>Tentar novamente</Button>
          </div>
        ) : mediaItems.length === 0 ? (
          <div className="comm-media-picker-empty-state">
            <Heading level={3} className="comm-media-picker-empty-title">Nenhum resultado</Heading>
            <Text className="comm-media-picker-empty-copy">Tente outra busca ou um atalho acima.</Text>
          </div>
        ) : (
          <div className={mode === 'gif' ? 'comm-media-gif-grid' : 'comm-media-sticker-grid'}>
            {mediaItems.map((item) => (
              <ActionSurface variant="plain" padding="none"
                key={item.id}
                type="button"
                disabled={!canSendMedia || sendingMedia || localSending}
                title={item.title}
                onClick={() => void handleSendSelectedMedia(item)}
                className={mode === 'gif' ? 'comm-media-picker-gif-card' : 'comm-media-picker-sticker-card'}
              >
                {mode === 'gif' ? (
                  <Image src={item.previewUrl} alt={item.title} className="h-full w-full object-cover" loading="lazy" />
                ) : (
                  <Image src={item.previewUrl} alt={item.title} className="h-full w-full object-contain p-2" loading="lazy" />
                )}
              </ActionSurface>
            ))}
          </div>
        )}
      </div>



      {mode !== 'emoji' && <div className="comm-media-picker-footer">
        {sendError && <Text role="alert">{sendError}</Text>}
        {localSending && <Text role="status">Enviando mídia…</Text>}
        <ExternalLink href="https://giphy.com/" external tone="muted">Powered by GIPHY</ExternalLink>
        {mode === 'sticker' && <Text>Enviada como imagem</Text>}
      </div>}
      {!canSendMedia && mode !== 'emoji' ? (
        <div className="border-t border-[var(--border-subtle)] px-4 pb-4 text-center text-[11px] font-medium text-[var(--text-muted)]">
          {mediaDisabledReason || 'Selecione uma conversa para enviar GIFs e figurinhas.'}
        </div>
      ) : null}
    </PanelPopoverShell>
  );
}
