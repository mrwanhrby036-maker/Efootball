'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const pages = fs.readdirSync(ROOT).filter(f => /^[a-z0-9-]+\.html$/.test(f)).sort();
const pageNames = pages.map(f => f.replace(/\.html$/, ''));

function read(p) { return fs.readFileSync(path.join(ROOT, p), 'utf8'); }

// ──────────────────────────────────────────────────────────────────────────
// CSP (vercel.json) awareness: script-src is 'self' + 'unsafe-inline' plus the
// Monetag ad domains, so ANY other external <script src> breaks features in
// production exactly like the old QR generator bug. These tests lock that in.
// ──────────────────────────────────────────────────────────────────────────
const vercel = JSON.parse(read('vercel.json'));
const cspHeader = vercel.headers.find(h => h.source === '/(.*)').headers.find(h => h.key === 'Content-Security-Policy').value;
const cspDirective = name => {
    const m = cspHeader.match(new RegExp(`${name} ([^;]+)`));
    return m ? m[1].split(/\s+/).filter(v => v && v !== ';') : [];
};
const scriptSrcHosts = cspDirective('script-src').filter(v => v.startsWith('http')).map(v => v.replace(/^https?:\/\//, '').replace(/^\*\./, ''));
const connectSrcHosts = cspDirective('connect-src').filter(v => v.startsWith('http')).map(v => v.replace(/^https?:\/\//, '').replace(/^\*\./, ''));

function hostAllowed(host, allowlist) {
    return allowlist.some(a => host === a || host.endsWith('.' + a));
}

test('every public page exists in sitemap.xml', () => {
    const sitemap = read('sitemap.xml');
    const locs = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map(m => new URL(m[1]).pathname);
    for (const name of pageNames) {
        const expected = name === 'index' ? '/' : `/${name}`;
        assert.ok(locs.includes(expected), `sitemap must list ${expected}`);
    }
    assert.equal(locs.length, pageNames.length, 'sitemap must not contain stale entries');
});

test('every page links only to pages/assets that exist', () => {
    for (const page of pages) {
        const html = read(page);
        const anchors = [...html.matchAll(/<a\s[^>]*href="([^"]+)"/g)].map(m => m[1]);
        for (const href of anchors) {
            if (!href.startsWith('/')) continue; // external or in-page anchors
            const clean = href.split('#')[0].split('?')[0];
            const target = clean === '/' ? 'index.html' : `${clean.replace(/^\//, '')}.html`;
            const ok = /^[a-z0-9-]+$/.test(clean.replace(/^\//, ''))
                ? pages.includes(target)
                : fs.existsSync(path.join(ROOT, clean.replace(/^\//, '')));
            assert.ok(ok, `${page} links to missing target: ${href}`);
        }
    }
});

test('no page loads an external script that the production CSP would block', () => {
    for (const page of pages) {
        const html = read(page);
        const srcs = [...html.matchAll(/<script[^>]*src="([^"]+)"/g)].map(m => m[1]);
        for (const src of srcs) {
            if (src.startsWith('/')) continue; // first-party asset, always allowed
            const host = new URL(src).host;
            assert.ok(hostAllowed(host, scriptSrcHosts),
                `${page} loads ${src} — blocked by vercel.json script-src. Vendor it under /assets/vendor/ instead.`);
        }
    }
});

test('external APIs called from page scripts are allowed by CSP connect-src', () => {
    for (const page of pages) {
        const html = read(page);
        const calls = [...html.matchAll(/fetch\((['"`])(https?:\/\/[^'"`\\]+)\1/g)].map(m => m[2]);
        for (const url of calls) {
            const host = new URL(url).host;
            assert.ok(hostAllowed(host, connectSrcHosts),
                `${page} fetches ${url} — host missing from connect-src in vercel.json`);
        }
    }
});

test('inline scripts on every page compile without syntax errors', () => {
    for (const page of pages) {
        const html = read(page);
        const inline = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]);
        for (let i = 0; i < inline.length; i++) {
            assert.doesNotThrow(() => new Function(inline[i]), `${page} inline script #${i + 1} has a syntax error`);
        }
    }
});

test('every getElementById reference resolves to a real element in its own page', () => {
    // Ids created at runtime (ad SDK script tag, optional homepage search box).
    const dynamicIds = new Set(['aclib', 'toolSearchInput']);
    for (const page of pages) {
        const html = read(page);
        const ids = new Set([...html.matchAll(/\bid=["']([\w-]+)["']/g)].map(m => m[1]));
        const referenced = [...html.matchAll(/getElementById\((["'])([\w-]+)\1\)/g)].map(m => m[2]);
        for (const id of referenced) {
            assert.ok(ids.has(id) || dynamicIds.has(id), `${page} references #${id} via getElementById but has no such element`);
        }
    }
});

test('every page has the required SEO + mobile meta tags', () => {
    for (const page of pages) {
        const html = read(page);
        assert.match(html, /<title>[^<]+<\/title>/, `${page} title`);
        assert.match(html, /name="viewport"/, `${page} viewport`);
        assert.match(html, /name="description" content="[^"]{50,}"/, `${page} meta description`);
        assert.match(html, /rel="canonical" href="https:\/\/nexus-tools-umber\.vercel\.app/, `${page} canonical`);
    }
});

test('shared sidebar covers every tool page exactly once per page', () => {
    for (const page of pages) {
        const html = read(page);
        const navLinks = [...html.matchAll(/<a class="nav-item[^"]*" href="\/([^"]*)"/g)].map(m => m[1] || '');
        const unique = new Set(navLinks);
        for (const name of pageNames) {
            const href = name === 'index' ? '' : name;
            assert.ok(unique.has(href), `${page} sidebar must link to /${href}`);
        }
    }
});

test('CSS custom property var(--tiktok) used in nav is defined in every page', () => {
    for (const page of pages) {
        const html = read(page);
        if (html.includes('var(--tiktok)')) {
            assert.match(html, /--tiktok:\s*#/, `${page} must define --tiktok in :root`);
        }
    }
});

test('every page uses the real logo favicon, webmanifest and theme-color', () => {
    for (const page of pages) {
        const html = read(page);
        assert.match(html, /<link rel="icon" type="image\/png" sizes="192x192" href="\/assets\/logo-192\.png">/,
            `${page} must use the logo PNG as favicon`);
        assert.match(html, /<link rel="manifest" href="\/site\.webmanifest">/, `${page} must link site.webmanifest`);
        assert.match(html, /<meta name="theme-color" content="#05070a">/, `${page} must set theme-color`);
        assert.doesNotMatch(html, /rel="icon" href="data:image\/svg\+xml/,
            `${page} must not keep the old per-page SVG letter favicon`);
        assert.match(html, /<link rel="apple-touch-icon" href="\/assets\/logo-192\.png">/, `${page} apple-touch-icon`);
    }
});

test('every page warms up the ad provider connections before the SDK loads', () => {
    const requiredPreconnects = ['https://acscdn.com', 'https://my.rtmark.net', 'https://ldrws.com', 'https://usrpubtrck.com'];
    for (const page of pages) {
        const html = read(page);
        for (const host of requiredPreconnects) {
            assert.match(html, new RegExp(`<link rel="preconnect" href="${host.replace(/\./g, '\\.')}">`),
                `${page} must preconnect to ${host}`);
        }
        // The preloaded script URL must be the exact URL the page's own loader
        // injects, otherwise the preload is wasted (double download).
        const preload = html.match(/<link rel="preload" as="script" href="([^"]+)">/);
        assert.ok(preload, `${page} must preload the ad SDK script`);
        const loaderSdk = html.match(/sdk\.src\s*=\s*'([^']+)'/);
        assert.ok(loaderSdk, `${page} banner loader SDK URL not found`);
        assert.equal(preload[1], loaderSdk[1], `${page} preload href must match the loader's sdk.src exactly`);
    }
});

test('every page registers the pass-through service worker for installability', () => {
    for (const page of pages) {
        const html = read(page);
        assert.match(html, /if \('serviceWorker' in navigator\)/, `${page} must feature-check serviceWorker`);
        assert.match(html, /navigator\.serviceWorker\.register\('\/sw\.js'\)/, `${page} must register /sw.js`);
        // Registration must sit before </body> so it ships with the page.
        assert.ok(html.indexOf('serviceWorker.register') < html.indexOf('</body>'),
            `${page} SW registration must be inside the body`);
    }
});

test('sw.js is a deliberate pass-through worker (installable, cache-free)', () => {
    const sw = read('sw.js').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, ''); // strip comments
    assert.match(sw, /addEventListener\('install'/, 'sw.js must have an install handler');
    assert.match(sw, /addEventListener\('activate'/, 'sw.js must have an activate handler');
    assert.match(sw, /addEventListener\('fetch'/, 'sw.js must expose a fetch handler (browser install requirement)');
    assert.doesNotMatch(sw, /respondWith|caches\.open|cacheStorage/, 'pass-through worker must not cache or intercept responses');
});

test('site.webmanifest is valid PWA metadata pointing at the logo icons', () => {
    const manifest = JSON.parse(read('site.webmanifest'));
    assert.equal(manifest.name.length > 10, true);
    assert.equal(manifest.short_name, 'NEXUS');
    assert.equal(manifest.id, '/', 'manifest must pin a stable app id');
    assert.equal(manifest.start_url, '/');
    assert.equal(manifest.display, 'standalone');
    const sizes = manifest.icons.map(i => i.sizes);
    for (const required of ['192x192', '512x512']) {
        assert.ok(sizes.includes(required), `manifest icons must include ${required}`);
    }
    for (const icon of manifest.icons) {
        assert.match(icon.src, /^\/assets\/logo-(192|512)\.png$/, 'icons must point at the committed logo files');
    }
    assert.ok(fs.existsSync(path.join(ROOT, 'assets', 'logo-192.png')), 'logo-192.png must exist');
    assert.ok(fs.existsSync(path.join(ROOT, 'assets', 'logo-512.png')), 'logo-512.png must exist');
});

test('vendor directory contains the pinned self-hosted libraries', () => {
    const vendor = fs.readdirSync(path.join(ROOT, 'assets', 'vendor'));
    for (const file of ['qrcode.min.js', 'qrcode.LICENSE', 'jszip.min.js', 'browser-image-compression.js']) {
        assert.ok(vendor.includes(file), `assets/vendor/${file} missing`);
    }
    const qr = fs.readFileSync(path.join(ROOT, 'assets', 'vendor', 'qrcode.min.js'), 'utf8');
    assert.ok(qr.length > 15000, 'qrcode.min.js looks truncated');
    assert.ok(qr.includes('node-qrcode') || qr.includes('QRCode'), 'qrcode.min.js should be the node-qrcode bundle');
});
