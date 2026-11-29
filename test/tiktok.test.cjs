'use strict';
const { test, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const https = require('node:https');
const { EventEmitter } = require('node:events');
const handler = require('../api/tiktok');

const originalGet = https.get;
let counter = 0;

function call(url, { quality = '', method = 'GET', ip = 'free-' + (counter++) } = {}) {
    const query = {};
    if (url !== undefined) query.url = url;
    if (quality) query.quality = quality;
    const req = {
        method,
        query,
        headers: { 'x-forwarded-for': ip },
        socket: { remoteAddress: '9.9.9.9' },
    };
    const res = {
        headers: {},
        setHeader(k, v) { this.headers[k] = v; },
        status(code) { this.code = code; return this; },
        json(data) { this.data = data; return this; },
    };
    return handler(req, res).then(() => res);
}

// Mocks the upstream tikwm.com call made with https.get().
function mockUpstream({ body = {}, statusCode = 200, timeoutAfter = false, emitError = null, bigChunks = 0 } = {}) {
    https.get = (opts, cb) => {
        const req = new EventEmitter();
        req.destroy = err => { if (err) req.emit('error', err); };
        process.nextTick(() => {
            if (timeoutAfter) return req.emit('timeout');
            if (emitError) return req.emit('error', emitError);
            const res = new EventEmitter();
            res.statusCode = statusCode;
            res.destroy = () => {};
            cb(res);
            if (bigChunks > 0) {
                for (let i = 0; i < bigChunks; i++) res.emit('data', Buffer.alloc(1024 * 1024, 0x61));
                res.emit('end');
            } else {
                res.emit('data', Buffer.from(typeof body === 'string' ? body : JSON.stringify(body)));
                res.emit('end');
            }
        });
        return req;
    };
}

afterEach(() => { https.get = originalGet; });

test('only GET is allowed', async () => {
    const res = await call('https://www.tiktok.com/@x/video/1', { method: 'POST' });
    assert.equal(res.code, 405);
    assert.equal(res.headers.Allow, 'GET');
});

test('input validation rejects missing, foreign, insecure and oversized URLs', async () => {
    assert.equal((await call(undefined)).code, 400);
    assert.equal((await call('https://www.youtube.com/watch?v=x')).code, 400);
    assert.equal((await call('http://www.tiktok.com/@x/video/1')).code, 400); // not https
    assert.equal((await call('https://www.tiktok.com/@x/video/1 extra')).code, 400);
    assert.equal((await call('https://www.tiktok.com/' + 'a'.repeat(500))).code, 400);
    assert.equal((await call('https://www.tiktok.com/@x/video/1', { quality: '2160' })).code, 400);
});

test('forwards a valid TikTok link and passes the upstream JSON through', async () => {
    const upstream = { code: 0, msg: 'success', data: { play: 'https://tikwm.com/video.mp4', hdplay: '' } };
    let captured = null;
    https.get = (opts, cb) => {
        captured = opts;
        const req = new EventEmitter();
        req.destroy = () => {};
        process.nextTick(() => {
            const res = new EventEmitter();
            res.statusCode = 200;
            res.destroy = () => {};
            cb(res);
            res.emit('data', Buffer.from(JSON.stringify(upstream)));
            res.emit('end');
        });
        return req;
    };
    const res = await call('https://www.tiktok.com/@user/video/7300000000000000000', { quality: '720' });
    assert.equal(res.code, 200);
    assert.deepEqual(res.data, upstream);
    assert.equal(captured.hostname, 'www.tikwm.com');
    assert.match(captured.path, /^\/api\/\?url=https%3A%2F%2Fwww\.tiktok\.com%2F%40user%2Fvideo%2F7300000000000000000&hd=1$/);
});

test('standard quality requests the non-HD rendition', async () => {
    let captured = null;
    mockUpstream({ body: { code: 0 } });
    const original = https.get;
    https.get = (opts, cb) => { captured = opts; return original(opts, cb); };
    await call('https://vt.tiktok.com/x/', { quality: '360' });
    assert.match(captured.path, /&hd=0$/);
});

test('upstream errors map to clean client responses', async () => {
    mockUpstream({ timeoutAfter: true });
    assert.equal((await call('https://www.tiktok.com/@x/video/1')).code, 504);

    mockUpstream({ emitError: new Error('ECONNREFUSED') });
    assert.equal((await call('https://www.tiktok.com/@x/video/1')).code, 502);
    assert.match((await call('https://www.tiktok.com/@x/video/1')).data.error, /الخدمة الخارجية/);

    mockUpstream({ bigChunks: 3 }); // 3 MB > the 2 MB cap
    assert.equal((await call('https://www.tiktok.com/@x/video/1')).code, 502);

    mockUpstream({ body: '<html>not json</html>' });
    assert.equal((await call('https://www.tiktok.com/@x/video/1')).code, 502);
});

test('per-IP rate limiting returns 429 after 20 requests per minute', async () => {
    mockUpstream({ body: { code: 0 } });
    const ip = 'rate-limit-victim';
    for (let i = 0; i < 20; i++) {
        assert.equal((await call('https://www.tiktok.com/@x/video/1', { ip })).code, 200, `request ${i + 1}`);
    }
    const blocked = await call('https://www.tiktok.com/@x/video/1', { ip });
    assert.equal(blocked.code, 429);
    assert.match(blocked.data.error, /كثيرة/);
});
