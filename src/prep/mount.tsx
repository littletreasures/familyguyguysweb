import React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { PrepApp, parsePrepRouteFromLocation } from './PrepApp';
import type { PrepRouteParams } from './lib/types';
import './styles/prep.css';

let prepRoot: Root | null = null;

export function mountPrep(container: HTMLElement, initialRoute?: PrepRouteParams | null): void {
  if (!prepRoot) {
    prepRoot = createRoot(container);
  }
  const route = initialRoute || parsePrepRouteFromLocation();
  prepRoot.render(
    <React.StrictMode>
      <PrepApp initialRoute={route} />
    </React.StrictMode>
  );
}
