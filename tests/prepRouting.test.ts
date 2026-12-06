import { describe, it, expect, beforeEach } from 'vitest';
import { initRouter, navigateTo } from '../src/router.js';

function setupDomForPrepRouter() {
  const elements = new Map<string, any>();
  const headChildren: any[] = [];
  const pages = ['page-home', 'page-prep', 'page-404'];

  const createMockEl = (tag: string, id = '') => {
    const attrs = new Map<string, string>();
    const classes = new Set<string>();
    const el: any = {
      tagName: tag.toUpperCase(),
      id,
      style: {},
      get className() {
        return Array.from(classes).join(' ');
      },
      set className(val: string) {
        classes.clear();
        String(val || '')
          .split(/\s+/)
          .filter(Boolean)
          .forEach((c) => classes.add(c));
      },
      classList: {
        add: (c: string) => classes.add(c),
        remove: (c: string) => classes.delete(c),
        contains: (c: string) => classes.has(c),
      },
      setAttribute: (k: string, v: string) => attrs.set(k, v),
      getAttribute: (k: string) => attrs.get(k) ?? null,
      hasAttribute: (k: string) => attrs.has(k),
      appendChild: (child: any) => child,
      remove: () => {
        const idx = headChildren.indexOf(el);
        if (idx !== -1) headChildren.splice(idx, 1);
      },
    };
    return el;
  };

  for (const pid of pages) {
    if (pid !== 'page-404') {
      elements.set(pid, createMockEl('div', pid));
    }
  }

  const metaDesc = createMockEl('meta');
  metaDesc.setAttribute('name', 'description');
  metaDesc.setAttribute('content', 'Home');

  const dispatchedEvents: Array<{ type: string; detail: any }> = [];

  const mockDoc: any = {
    head: {
      appendChild: (child: any) => {
        headChildren.push(child);
        return child;
      },
    },
    title: '',
    getElementById: (id: string) => elements.get(id) ?? null,
    querySelector: (sel: string) => {
      if (sel === 'meta[name="description"]') return metaDesc;
      if (sel === 'meta[data-prep-robots="1"]') {
        return headChildren.find((c) => c.getAttribute('data-prep-robots') === '1') ?? null;
      }
      if (sel === 'main') {
        return {
          appendChild: (el: any) => {
            if (el.id) elements.set(el.id, el);
          },
        };
      }
      return null;
    },
    querySelectorAll: () => [],
    createElement: (tag: string) => createMockEl(tag),
    addEventListener: () => {},
  };

  const mockWin: any = {
    location: { pathname: '/', search: '', hash: '' },
    history: {
      state: {},
      pushState: (_s: any, _t: string, url: string) => {
        const [p, rest = ''] = url.split('?');
        mockWin.location.pathname = p;
        mockWin.location.search = rest ? `?${rest}` : '';
      },
      replaceState: (_s: any, _t: string, url: string) => {
        const [p, rest = ''] = url.split('?');
        mockWin.location.pathname = p;
        mockWin.location.search = rest ? `?${rest}` : '';
      },
    },
    addEventListener: () => {},
    dispatchEvent: (ev: any) => {
      dispatchedEvents.push({ type: ev.type, detail: ev.detail });
      return true;
    },
    scrollTo: () => {},
  };

  (globalThis as any).CustomEvent = class {
    type: string;
    detail: any;
    constructor(type: string, init: any) {
      this.type = type;
      this.detail = init?.detail;
    }
  };
  (globalThis as any).document = mockDoc;
  (globalThis as any).window = mockWin;

  return { elements, headChildren, dispatchedEvents };
}

describe('FGG Prep SPA Routing & Noindex Metadata', () => {
  beforeEach(() => {
    setupDomForPrepRouter();
  });

  it('routes /prep, /prep/:code, ?guest=1, and /prep/:code/dashboard with noindex meta tag', () => {
    const ctx = setupDomForPrepRouter();
    window.history.replaceState({}, '', '/prep/s02e15?guest=1');
    initRouter();

    const prepPage = ctx.elements.get('page-prep');
    expect(prepPage.classList.contains('active')).toBe(true);
    expect(ctx.dispatchedEvents.at(-1)?.detail).toEqual({
      page: 'prep',
      params: { view: 'submit', code: 'S02E15', isGuest: true },
    });

    const robotsMeta = document.querySelector('meta[data-prep-robots="1"]');
    expect(robotsMeta?.getAttribute('content')).toBe('noindex, nofollow');

    navigateTo('/prep/s02e15/dashboard');
    expect(ctx.dispatchedEvents.at(-1)?.detail).toEqual({
      page: 'prep',
      params: { view: 'dashboard', code: 'S02E15', isGuest: false },
    });

    navigateTo('/prep');
    expect(ctx.dispatchedEvents.at(-1)?.detail).toEqual({
      page: 'prep',
      params: { view: 'hub', code: null, isGuest: false },
    });

    // Navigating away removes the injected prep noindex meta tag
    navigateTo('/');
    expect(document.querySelector('meta[data-prep-robots="1"]')).toBeNull();
  });

  it('returns 404 for invalid nested /prep paths', () => {
    const ctx = setupDomForPrepRouter();
    window.history.replaceState({}, '', '/prep/s02e15/unknown/extra');
    initRouter();

    expect(ctx.dispatchedEvents.at(-1)?.detail).toEqual({
      page: '404',
      params: null,
    });
    expect(ctx.elements.get('page-404')?.classList.contains('active')).toBe(true);
  });
});
