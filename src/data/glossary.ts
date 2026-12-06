import rawGlossaryData from '../../glossary-data.json' with { type: 'json' };

export type GlossaryCategoryId = 'frameworks' | 'segments' | 'personas' | 'terminology' | 'aliases';

export interface EpisodeRef {
  season: number;
  episode: number;
  timestamp?: string;
  note?: string;
}

export interface GlossaryCategory {
  id: GlossaryCategoryId;
  name: string;
  shortName?: string;
  emoji: string;
}

export interface GlossaryEntry {
  id: string;
  term: string;
  aka?: string;
  categoryId: GlossaryCategoryId;
  definition: string;
  origin?: EpisodeRef | null;
  references: EpisodeRef[];
}

interface RawGlossaryCategory {
  id: string;
  name: string;
  shortName?: string;
  emoji: string;
}

interface RawGlossaryEntry {
  id: string;
  term: string;
  aka?: string;
  category?: string;
  categoryId?: string;
  definition: string;
  origin?: EpisodeRef | null;
  references?: EpisodeRef[];
}

const CATEGORY_SHORT_NAMES: Record<GlossaryCategoryId, string> = {
  frameworks: 'Frameworks',
  segments: 'Segments',
  personas: 'Host Lore',
  terminology: 'Terminology',
  aliases: 'Aliases',
};

export const GLOSSARY_CATEGORIES: GlossaryCategory[] = (
  rawGlossaryData.categories as RawGlossaryCategory[]
).map((cat) => {
  const id = cat.id as GlossaryCategoryId;
  return {
    id,
    name: cat.name,
    shortName: cat.shortName ?? CATEGORY_SHORT_NAMES[id],
    emoji: cat.emoji,
  };
});

const categoryNameToId = new Map<string, GlossaryCategoryId>(
  GLOSSARY_CATEGORIES.map((cat) => [cat.name, cat.id])
);
const validCategoryIds = new Set<string>(GLOSSARY_CATEGORIES.map((cat) => cat.id));

export const GLOSSARY_ENTRIES: GlossaryEntry[] = (
  rawGlossaryData.entries as RawGlossaryEntry[]
).map((entry) => {
  const resolvedCategoryId =
    entry.categoryId ?? (entry.category ? categoryNameToId.get(entry.category) : undefined);

  if (!resolvedCategoryId || !validCategoryIds.has(resolvedCategoryId)) {
    throw new Error(
      `glossary.ts: Unable to map category for glossary entry "${entry.id}" (category="${entry.category ?? ''}", categoryId="${entry.categoryId ?? ''}")`
    );
  }

  const mapped: GlossaryEntry = {
    id: entry.id,
    term: entry.term,
    categoryId: resolvedCategoryId as GlossaryCategoryId,
    definition: entry.definition,
    origin: entry.origin ?? null,
    references: Array.isArray(entry.references) ? entry.references : [],
  };

  if (entry.aka !== undefined) {
    mapped.aka = entry.aka;
  }

  return mapped;
});

export const GLOSSARY_ENTRY_COUNT: number = GLOSSARY_ENTRIES.length;

export function getGlossarySortKey(term: string): string {
  return term
    .trim()
    .replace(/^the\s+/i, '')
    .trim()
    .toLowerCase();
}

export function getEntriesByCategory(categoryId: GlossaryCategoryId): GlossaryEntry[] {
  return GLOSSARY_ENTRIES.filter((entry) => entry.categoryId === categoryId).sort((a, b) => {
    const aKey = getGlossarySortKey(a.term);
    const bKey = getGlossarySortKey(b.term);
    return aKey.localeCompare(bKey, 'en', { sensitivity: 'base' });
  });
}

export function getGlossaryAlphabet(): string[] {
  const letters = new Set<string>();
  for (const entry of GLOSSARY_ENTRIES) {
    const sortKey = getGlossarySortKey(entry.term);
    if (sortKey.length > 0) {
      letters.add(sortKey.charAt(0).toUpperCase());
    }
  }
  return Array.from(letters).sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' }));
}
