import React, { useCallback, useEffect, useState } from 'react';
import { navigateTo } from '../router.js';
import { PrepDashboardView } from './components/PrepDashboardView';
import { PrepHubView } from './components/PrepHubView';
import { PrepSubmitView } from './components/PrepSubmitView';
import { PinGate } from './components/PinGate';
import {
  PrepApiError,
  getPrepEpisodeByCode,
  listPrepClips,
  listPrepEpisodes,
  revokeHostSession,
  validateHostSession,
} from './lib/prepApi';
import type { PrepClip, PrepEpisode, PrepRouteParams } from './lib/types';

const HOST_SESSION_STORAGE_KEY = 'fgg-prep:host-session';
const LEGACY_HOST_PIN_STORAGE_KEY = 'fgg-prep:host-pin';

export function parsePrepRouteFromLocation(): PrepRouteParams {
  if (typeof window === 'undefined') {
    return { view: 'hub', code: null, isGuest: false };
  }
  const rawPath = window.location.pathname.replace(/\/+$/, '') || '/';
  const search = new URLSearchParams(window.location.search || '');
  const isGuest = search.get('guest') === '1' || search.get('guest') === 'true';

  if (rawPath === '/prep') {
    return { view: 'hub', code: null, isGuest: false };
  }

  const dashMatch = rawPath.match(/^\/prep\/([^/]+)\/dashboard$/i);
  if (dashMatch) {
    return {
      view: 'dashboard',
      code: decodeURIComponent(dashMatch[1]).toUpperCase(),
      isGuest: false,
    };
  }

  const subMatch = rawPath.match(/^\/prep\/([^/]+)$/i);
  if (subMatch) {
    return { view: 'submit', code: decodeURIComponent(subMatch[1]).toUpperCase(), isGuest };
  }

  return { view: 'hub', code: null, isGuest: false };
}

export interface PrepAppProps {
  initialRoute?: PrepRouteParams;
}

export function PrepApp({ initialRoute }: PrepAppProps) {
  const [route, setRoute] = useState<PrepRouteParams>(
    () => initialRoute || parsePrepRouteFromLocation()
  );

  const [hostPin, setHostPin] = useState<string | null>(() => {
    try {
      localStorage.removeItem(LEGACY_HOST_PIN_STORAGE_KEY);
      return localStorage.getItem(HOST_SESSION_STORAGE_KEY);
    } catch {
      return null;
    }
  });
  const [pinVerified, setPinVerified] = useState(false);
  const [pinChecking, setPinChecking] = useState(false);

  const [episodes, setEpisodes] = useState<PrepEpisode[]>([]);
  const [episode, setEpisode] = useState<PrepEpisode | null>(null);
  const [clips, setClips] = useState<PrepClip[]>([]);
  const [revealBlindTags, setRevealBlindTags] = useState(false);
  const [revealingTags, setRevealingTags] = useState(false);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState('');

  // Keep route synced with SPA routechange events
  useEffect(() => {
    const onRouteChange = (event: Event) => {
      const detail = (event as CustomEvent<{ page?: string; params?: PrepRouteParams | null }>)
        .detail;
      if (detail?.page === 'prep') {
        setRoute(detail.params || parsePrepRouteFromLocation());
      }
    };
    window.addEventListener('routechange', onRouteChange);
    return () => window.removeEventListener('routechange', onRouteChange);
  }, []);

  // Re-verify stored PIN in background when present
  useEffect(() => {
    let active = true;
    if (!hostPin) {
      setPinVerified(false);
      setPinChecking(false);
      return;
    }

    setPinChecking(true);
    validateHostSession(hostPin)
      .then((valid) => {
        if (!active) return;
        if (valid) {
          setPinVerified(true);
        } else {
          setHostPin(null);
          setPinVerified(false);
          try {
            localStorage.removeItem(HOST_SESSION_STORAGE_KEY);
          } catch {
            // ignore
          }
        }
      })
      .catch(() => {
        if (!active) return;
        setPinVerified(false);
      })
      .finally(() => {
        if (active) setPinChecking(false);
      });

    return () => {
      active = false;
    };
  }, [hostPin]);

  useEffect(() => {
    setRevealBlindTags(false);
  }, [route.view, route.code]);

  const loadData = useCallback(async () => {
    if (route.view === 'hub' && (!pinVerified || !hostPin)) {
      setLoading(false);
      return;
    }

    setLoading(true);
    setErrorMsg('');
    try {
      if (route.view === 'hub') {
        const list = await listPrepEpisodes(hostPin!);
        setEpisodes(list);
        setEpisode(null);
        setClips([]);
      } else if (route.code) {
        const ep = await getPrepEpisodeByCode(route.code);
        setEpisode(ep);
        if (ep) {
          const epClips = await listPrepClips(ep.id, { revealHidden: false });
          setClips(epClips);
        } else {
          setClips([]);
        }
      }
    } catch (err) {
      setErrorMsg(err instanceof PrepApiError ? err.message : 'Unable to load FGG Prep data.');
    } finally {
      setLoading(false);
    }
  }, [route.view, route.code, pinVerified, hostPin]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  function handleUnlockPin(sessionToken: string) {
    setHostPin(sessionToken);
    setPinVerified(true);
    try {
      localStorage.removeItem(LEGACY_HOST_PIN_STORAGE_KEY);
      localStorage.setItem(HOST_SESSION_STORAGE_KEY, sessionToken);
    } catch {
      // ignore
    }
  }

  function handleLockPin() {
    if (hostPin) {
      revokeHostSession(hostPin).catch(() => {});
    }
    setHostPin(null);
    setPinVerified(false);
    setRevealBlindTags(false);
    try {
      localStorage.removeItem(HOST_SESSION_STORAGE_KEY);
      localStorage.removeItem(LEGACY_HOST_PIN_STORAGE_KEY);
    } catch {
      // ignore
    }
  }

  async function handleToggleRevealBlindTags() {
    if (!episode || !hostPin) return;
    const nextReveal = !revealBlindTags;
    setRevealingTags(true);
    try {
      const updatedClips = await listPrepClips(episode.id, {
        pin: hostPin,
        revealHidden: nextReveal,
      });
      setClips(updatedClips);
      setRevealBlindTags(nextReveal);
    } catch (err) {
      setErrorMsg(
        err instanceof PrepApiError ? err.message : 'Unable to update hidden tag visibility.'
      );
    } finally {
      setRevealingTags(false);
    }
  }

  function handleNavigate(path: string) {
    navigateTo(path);
  }

  const requiresPin = route.view === 'hub' || route.view === 'dashboard';

  if (requiresPin && pinChecking) {
    return (
      <div className="prep-shell prep-shell--narrow">
        <div className="prep-card" role="status">
          Checking host session…
        </div>
      </div>
    );
  }

  if (requiresPin && !pinVerified) {
    return (
      <PinGate
        title={route.view === 'hub' ? 'FGG Prep Hub Locked' : 'Host Dashboard Locked'}
        onUnlock={handleUnlockPin}
      />
    );
  }

  if (loading) {
    return (
      <div className="prep-shell prep-shell--narrow">
        <div className="prep-card" role="status">
          Loading FGG Prep…
        </div>
      </div>
    );
  }

  if (errorMsg) {
    return (
      <div className="prep-shell prep-shell--narrow">
        <div className="prep-card">
          <div
            className="prep-alert prep-alert--error"
            role="alert"
            style={{ marginBottom: '1rem' }}
          >
            {errorMsg}
          </div>
          <button type="button" className="prep-btn prep-btn--primary" onClick={loadData}>
            Retry
          </button>
        </div>
      </div>
    );
  }

  if (route.view === 'hub') {
    return (
      <PrepHubView
        episodes={episodes}
        pin={hostPin || ''}
        onEpisodeCreated={(created) => {
          setEpisodes((prev) => [created, ...prev]);
          handleNavigate(`/prep/${created.code.toLowerCase()}/dashboard`);
        }}
        onLockPin={handleLockPin}
        onNavigate={handleNavigate}
      />
    );
  }

  if (!episode) {
    return (
      <div className="prep-shell prep-shell--narrow">
        <section className="prep-card">
          <span className="prep-eyebrow">FGG Prep</span>
          <h1 className="prep-section-title" style={{ marginBottom: '0.5rem' }}>
            Episode {route.code || ''} Not Found
          </h1>
          <p className="prep-muted" style={{ marginBottom: '1rem' }}>
            This episode hasn&apos;t been set up in FGG Prep yet. Ask Jason, Collin, or Tyler to
            create it on the Prep Hub.
          </p>
          {!route.isGuest && (
            <button
              type="button"
              className="prep-btn prep-btn--primary"
              onClick={() => handleNavigate('/prep')}
            >
              Open Prep Hub
            </button>
          )}
        </section>
      </div>
    );
  }

  if (route.view === 'dashboard') {
    return (
      <PrepDashboardView
        episode={episode}
        clips={clips}
        pin={hostPin || ''}
        revealBlindTags={revealBlindTags}
        revealingTags={revealingTags}
        onToggleRevealBlindTags={handleToggleRevealBlindTags}
        onEpisodeUpdated={async (updated, importedClips) => {
          setEpisode(updated);
          if (importedClips && importedClips.length > 0 && hostPin) {
            try {
              const refreshed = await listPrepClips(updated.id, {
                pin: hostPin,
                revealHidden: revealBlindTags,
              });
              setClips(refreshed);
            } catch {
              setClips((prev) => {
                const seen = new Set(prev.map((c) => c.id));
                const added = importedClips.filter((c) => !seen.has(c.id));
                return [...prev, ...added];
              });
            }
          }
          if (updated.code.toUpperCase() !== route.code) {
            handleNavigate(`/prep/${updated.code.toLowerCase()}/dashboard`);
          }
        }}
        onEpisodeDeleted={() => handleNavigate('/prep')}
        onClipUpdated={(updated) =>
          setClips((prev) => prev.map((c) => (c.id === updated.id ? updated : c)))
        }
        onClipDeleted={(clipId) => setClips((prev) => prev.filter((c) => c.id !== clipId))}
        onLockPin={handleLockPin}
        onNavigate={handleNavigate}
      />
    );
  }

  return (
    <PrepSubmitView
      episode={episode}
      clips={clips}
      isGuestMode={route.isGuest}
      hostPin={pinVerified ? hostPin : null}
      onClipCreated={(created) => setClips((prev) => [...prev, created])}
      onClipUpdated={(updated) =>
        setClips((prev) => prev.map((c) => (c.id === updated.id ? updated : c)))
      }
      onClipDeleted={(clipId) => setClips((prev) => prev.filter((c) => c.id !== clipId))}
      onNavigate={handleNavigate}
    />
  );
}
