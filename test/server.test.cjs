'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const PAGES = fs.readdirSync(ROOT).filter(f => /^[a-z0-9-]+\.html$/.test(f));

let child;
let base;
let counter = 0;

function request(p, { method = 'GET', ip = 'srv-' + (counter++) } = {}) {
    return new Promise((resolve, reject) => {
        const req = http.request(base + p, { method, headers: { 'x-forwarded-for': ip } }, res => {
            let body = '';
            res.on('data', d => { body += d; });
            res.on('end', () => resolve({ code: res.statusCode, headers: res.headers, body }));
        });
        req.on('error', reject);
        req.end(method === 'POST' ? '{}' : undefined);
    });
}

before(async () => {
    child = spawn(process.execPath, ['server.js'], { cwd: ROOT, env: { ...process.env, PORT: '0' } });
    base = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('server did not start within 15s')), 15000);
        const onData = d => {
            const m = d.toString().match(/Server listening on http:\/\/0\.0\.0\.0:(\d+)/);
            if (m) { clearTimeout(timer); child.stdout.off('data', onData); resolve(`http://127.0.0.1:${m[1]}`); }
        };
        child.stdout.on('data', onData);
    });
});

after(() => { child.kill('SIGTERM'); });

test('every public page is served with the correct content type', async () => {
    for (const page of PAGES) {
        const route = page === 'index.html' ? '/' : `/${page.replace(/\.html$/, '')}`;
        const res = await request(route);
        assert.equal(res.code, 200, `${route} must return 200`);
        assert.match(res.headers['content-type'], /text\/html; charset=utf-8/, `${route} content-type`);
        assert.match(res.headers['x-content-type-options'], /nosniff/);
    }
});

test('the QR and image-compressor pages reference their vendored libraries', async () => {
    const qr = await request('/qr-generator');
    assert.match(qr.body, /src="\/assets\/vendor\/qrcode\.min\.js"/);
    assert.doesNotMatch(qr.body, /<script[^>]*src="https?:\/\//); // no external <script> tags
    const compressor = await request('/image-compressor');
    assert.match(compressor.body, /src="\/assets\/vendor\/browser-image-compression\.js"/);
    assert.match(compressor.body, /src="\/assets\/vendor\/jszip\.min\.js"/);
    assert.doesNotMatch(compressor.body, /<script[^>]*src="https?:\/\//);
});

test('vendored assets are served from /assets/vendor/', async () => {
    const res = await request('/assets/vendor/qrcode.min.js');
    assert.equal(res.code, 200);
    assert.match(res.headers['content-type'], /application\/javascript/);
    assert.ok(res.body.length > 15000);
});

test('favicon.ico and site.webmanifest are served from the root', async () => {
    const ico = await request('/favicon.ico');
    assert.equal(ico.code, 200);
    assert.match(ico.headers['content-type'], /image\/x-icon/);
    assert.ok(ico.body.length > 5000, 'favicon.ico must be the real multi-size logo, not a stub');
    const manifest = await request('/site.webmanifest');
    assert.equal(manifest.code, 200);
    assert.match(manifest.headers['content-type'], /application\/manifest\+json/);
    const parsed = JSON.parse(manifest.body);
    assert.equal(parsed.short_name, 'NEXUS');
    assert.ok(parsed.icons.some(i => i.src === '/assets/logo-512.png'));
    const sw = await request('/sw.js');
    assert.equal(sw.code, 200, 'sw.js must be served at the root scope');
    assert.match(sw.headers['content-type'], /application\/javascript/);
    assert.match(sw.body, /addEventListener\('fetch'/);
});

test('static assets: ads.txt, sitemap.xml, robots.txt and the intro video', async () => {
    assert.equal((await request('/ads.txt')).code, 200);
    assert.equal((await request('/sitemap.xml')).code, 200);
    assert.equal((await request('/robots.txt')).code, 200);
    const head = await request('/assets/videos/neural-plexus-seamless-loop.mp4', { method: 'HEAD' });
    assert.equal(head.code, 200);
    assert.match(head.headers['content-type'], /video\/mp4/);
});

test('unknown, private and traversal paths are all rejected', async () => {
    assert.equal((await request('/does-not-exist')).code, 404);
    assert.equal((await request('/server.js')).code, 404);
    assert.equal((await request('/.env')).code, 404);
    assert.equal((await request('/api/tiktok.js')).code, 404);
    assert.equal((await request('/..%2Fserver.js')).code, 404);
    assert.equal((await request('/%2e%2e%2Fserver.js')).code, 404);
    assert.equal((await request('/docs/security-review.md')).code, 404);
});

test('static routes reject non-GET methods', async () => {
    assert.equal((await request('/', { method: 'POST' })).code, 405);
    assert.equal((await request('/', { method: 'PUT' })).code, 405);
});

test('api/youtube: method, body validation and unconfigured upstream', async () => {
    assert.equal((await request('/api/youtube')).code, 405); // GET
    assert.equal((await request('/api/youtube', { method: 'POST' })).code, 400); // invalid body
    const validBody = { videoId: 'dQw4w9WgXcQ', quality: '720', mode: 'video' };
    const res = await new Promise((resolve, reject) => {
        const req = http.request(base + '/api/youtube', {
            method: 'POST',
            headers: { 'x-forwarded-for': 'srv-valid-' + (counter++), 'content-type': 'application/json' },
        }, r => { let b = ''; r.on('data', d => { b += d; }); r.on('end', () => resolve({ code: r.statusCode, body: JSON.parse(b) })); });
        req.on('error', reject);
        req.end(JSON.stringify(validBody));
    });
    assert.equal(res.code, 503); // no COBALT_API_URL configured in the test environment
    assert.match(res.body.error, /غير مهيأة/);
});

test('api/tiktok: missing url returns 400 and per-IP rate limit kicks in at 21 requests', async () => {
    const ip = 'srv-tiktok-flood';
    for (let i = 0; i < 20; i++) {
        assert.equal((await request('/api/tiktok', { ip })).code, 400, `request ${i + 1}`);
    }
    assert.equal((await request('/api/tiktok', { ip })).code, 429);
});

test('HEAD requests on pages return headers without a body', async () => {
    const res = await request('/', { method: 'HEAD' });
    assert.equal(res.code, 200);
    assert.equal(res.body, '');
});
