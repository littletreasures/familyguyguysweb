import { describe, it, expect } from 'vitest';
import {
  parseCatalogQueryParams,
  buildCatalogQueryString,
} from '../src/reviews/lib/reviewHelpers';
import { parseBootstrapDataset } from '../src/reviews/ReviewApp';

describe('reviewCatalogState URL query params', () => {
  it('defaults to status=published and sort=newest when query params are absent', () => {
    expect(parseCatalogQueryParams('')).toEqual({
      search: '',
      seasonFilter: 'all',
      statusFilter: 'published',
      sortOrder: 'newest',
    });
  });

  it('parses explicit search, season, status, and sort query params', () => {
    expect(parseCatalogQueryParams('?q=stewie&season=2&status=all&sort=oldest')).toEqual({
      search: 'stewie',
      seasonFilter: '2',
      statusFilter: 'all',
      sortOrder: 'oldest',
    });
  });

  it('ignores invalid status or sort query params and falls back safely', () => {
    expect(parseCatalogQueryParams('?status=invalid&sort=random')).toEqual({
      search: '',
      seasonFilter: 'all',
      statusFilter: 'published',
      sortOrder: 'newest',
    });
  });

  it('serializes only non-default values cleanly', () => {
    expect(
      buildCatalogQueryString({
        search: '',
        seasonFilter: 'all',
        statusFilter: 'published',
        sortOrder: 'newest',
      })
    ).toBe('');

    expect(
      buildCatalogQueryString({
        search: 'peter',
        seasonFilter: '1',
        statusFilter: 'all',
        sortOrder: 'oldest',
      })
    ).toBe('?q=peter&season=1&status=all&sort=oldest');
  });
});

describe('parseBootstrapDataset', () => {
  it('returns null for missing or empty payloads', () => {
    expect(parseBootstrapDataset(null)).toBeNull();
    expect(parseBootstrapDataset({})).toBeNull();
    expect(parseBootstrapDataset({ episodes: [] })).toBeNull();
  });

  it('hydrates normalized PodcastDataset with aligned reviews and config', () => {
    const dataset = parseBootstrapDataset({
      cohosts: [
        {
          id: '01201e1a-dafd-424a-b596-ff9ece65f1aa',
          name: 'Jason Hackett',
          role: 'Host',
          bio: 'Bio',
          accent: 'Host',
        },
      ],
      episodes: [
        {
          id: 's02e01',
          season: 2,
          episode_number: 1,
          title: 'Peter, Peter, Caviar Eater',
          watch_status: 'published',
        },
      ],
      reviews: [
        {
          episode_id: 's02e01',
          cohost_id: '01201e1a-dafd-424a-b596-ff9ece65f1aa',
          rating: 4.5,
          review: 'Great mansion episode.',
          pull_quote: 'Fancy.',
        },
      ],
      config: {
        rating_label: 'Quahogs',
        rating_max: 5,
        show_name: 'Family Guy Guys',
      },
    });

    expect(dataset).not.toBeNull();
    expect(dataset?.episodes).toHaveLength(1);
    expect(dataset?.episodes[0].title).toBe('Peter, Peter, Caviar Eater');
    expect(dataset?.episodes[0].reviews[0].rating).toBe(4.5);
    expect(dataset?.episodes[0].reviews[0].review).toBe('Great mansion episode.');
  });
});
