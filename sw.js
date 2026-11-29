'use strict';
// NEXUS ULTRA — Service Worker (pass-through).
//
// Purpose: satisfy the browser's installability requirement for "Add to Home
// Screen / Install app" across Chromium browsers. The manifest supplies the
// identity, icons and display mode; this worker supplies the required
// controller.
//
// Strategy: strict pass-through. Every request is handed back to the browser
// untouched — no caching, no offline fallback, no response rewriting. Live
// data (gold prices, download APIs) can never go stale and the site behaves
// exactly as it does without the worker. Update this file deliberately:
// adding a cache here also adds cache-invalidation responsibilities.

const SW_VERSION = 'nexus-passthrough-v1';

self.addEventListener('install', () => {
    // Nothing is precached by design; activate immediately.
    self.skipWaiting();
});

self.addEventListener('activate', (event) => {
    // Take control of open pages right away; there are no old caches to purge.
    event.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', () => {
    // Intentional no-op: no respondWith() means default network behavior.
});
