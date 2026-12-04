'use client';

// src/components/SearchBox.tsx
//
// Free-text search on the home page: debounced lookup against
// GET /api/search, results rendered as the same ShowListCard used elsewhere
// on the page. A query can match a show's title, description, host or tags,
// so one box covers "shows, topics, titles, and users" (#239).

import { useEffect, useRef, useState, type ChangeEvent, type ReactElement } from 'react';
import { MagnifyingGlass, X } from '@phosphor-icons/react';
import type { PublicSpace } from '@/types';
import { ShowListCard } from '@/components/ShowListCard';
import { useTranslations } from 'next-intl';

export const SEARCH_DEBOUNCE_MS = 250;

interface SearchResponse {
  spaces?: PublicSpace[];
}

export function SearchBox(): ReactElement {
  const t = useTranslations('SearchBox');
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<PublicSpace[] | null>(null);
  const [loading, setLoading] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    const q = query.trim();
    if (!q) {
      abortRef.current?.abort();
      setResults(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    const timer = setTimeout(() => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      fetch(`/api/search?q=${encodeURIComponent(q)}`, { signal: controller.signal })
        .then((res) =>
          res.ok ? (res.json() as Promise<SearchResponse>) : Promise.reject(new Error(`HTTP ${res.status}`))
        )
        .then((body) => {
          if (controller.signal.aborted) return;
          setResults(body.spaces ?? []);
        })
        .catch(() => {
          if (controller.signal.aborted) return;
          setResults([]);
        })
        .finally(() => {
          if (!controller.signal.aborted) setLoading(false);
        });
    }, SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [query]);

  useEffect(() => () => abortRef.current?.abort(), []);

  const onChange = (e: ChangeEvent<HTMLInputElement>): void => setQuery(e.target.value);
  const clear = (): void => setQuery('');
  const trimmed = query.trim();

  return (
    <div className="flex flex-col gap-3" data-testid="home-search">
      <div className="relative">
        <MagnifyingGlass
          size={20}
          weight="bold"
          className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[var(--color-text-tertiary)]"
          aria-hidden
        />
        <input
          type="text"
          value={query}
          onChange={onChange}
          placeholder={t('searchPlaceholder')}
          aria-label={t('searchLabel')}
          data-testid="home-search-input"
          className="h-11 w-full rounded-sm border border-[var(--color-border-strong)] bg-[var(--color-bg)] py-2 pl-10 pr-11 text-body text-[var(--color-text)] placeholder-[var(--color-text-tertiary)] focus:border-[var(--color-accent)] focus:outline-none focus:ring-1 focus:ring-[var(--color-accent)]"
        />
        {trimmed ? (
          <button
            type="button"
            onClick={clear}
            aria-label={t('clearSearch')}
            data-testid="home-search-clear"
            className="absolute right-0 top-1/2 inline-flex min-h-touch min-w-touch -translate-y-1/2 items-center justify-center rounded-sm text-[var(--color-text-tertiary)] hover:text-[var(--color-text)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
          >
            <X size={18} weight="bold" aria-hidden />
          </button>
        ) : null}
      </div>

      {trimmed ? (
        <div className="flex flex-col gap-2" data-testid="home-search-results">
          {loading && results === null ? (
            <p className="text-label text-[var(--color-text-secondary)]">{t('searching')}</p>
          ) : (results ?? []).length === 0 ? (
            <p
              className="rounded-lg border border-dashed border-[var(--color-border-strong)] p-4 text-body text-[var(--color-text-secondary)]"
              data-testid="home-search-empty"
            >
              {t('noResults', { query: trimmed })}
            </p>
          ) : (
            (results ?? []).map((s) => <ShowListCard key={s.id} space={s} />)
          )}
        </div>
      ) : null}
    </div>
  );
}

export default SearchBox;
