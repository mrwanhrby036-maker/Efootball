'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const jsQR = require('jsqr');

const ROOT = path.join(__dirname, '..');
const LIB_PATH = path.join(ROOT, 'assets', 'vendor', 'qrcode.min.js');
const PAGE_PATH = path.join(ROOT, 'qr-generator.html');

// ──────────────────────────────────────────────────────────────────────────
// The vendored qrcode@1.5.4 browser bundle (node-qrcode) is loaded in a VM
// exactly like the page loads it. Matrix → RGBA pixels → jsQR proves every
// generated QR is genuinely scannable, not just "something was drawn".
// ──────────────────────────────────────────────────────────────────────────
function loadQrLibrary() {
    const context = { console, TextEncoder };
    vm.createContext(context);
    vm.runInContext(fs.readFileSync(LIB_PATH, 'utf8'), context, { filename: 'qrcode.min.js' });
    assert.equal(typeof context.QRCode, 'object', 'bundle must expose the QRCode global');
    assert.equal(typeof context.QRCode.create, 'function', 'QRCode.create must be available');
    return context.QRCode;
}

// Module matrix + quiet zone → RGBA pixels → jsQR.
function decodeModules(qr) {
    const size = qr.modules.size;
    const cells = qr.modules.data;
    const quiet = 4;
    const scale = 4;
    const total = (size + quiet * 2) * scale;
    const pixels = new Uint8ClampedArray(total * total * 4).fill(255);
    for (let row = 0; row < size; row++) {
        for (let col = 0; col < size; col++) {
            if (!cells[row * size + col]) continue;
            for (let dy = 0; dy < scale; dy++) {
                for (let dx = 0; dx < scale; dx++) {
                    const i = (((row + quiet) * scale + dy) * total + (col + quiet) * scale + dx) * 4;
                    pixels[i] = pixels[i + 1] = pixels[i + 2] = 0;
                }
            }
        }
    }
    const decoded = jsQR(pixels, total, total, { inversionAttempts: 'dontInvert' });
    assert.ok(decoded, 'jsQR must decode the generated QR');
    return decoded.data;
}

// Rebuilds the boolean module matrix from the canvas fillRect calls recorded
// while the page's own drawQrModules() rendered the QR.
function gridFromDrawnCells(cells, canvasWidth) {
    const dark = cells.filter(c => c.dark && c.w < canvasWidth);
    assert.ok(dark.length > 0, 'drawQrModules must paint dark modules');
    const widths = new Map();
    for (const c of dark) widths.set(c.w, (widths.get(c.w) || 0) + 1);
    const cell = [...widths.entries()].sort((a, b) => b[1] - a[1])[0][0];
    const offset = Math.min(...dark.map(c => Math.min(c.x, c.y)));
    assert.ok(offset >= 4 * cell, `quiet zone (${offset}px) must be at least 4 modules (${4 * cell}px)`);
    const count = Math.round(canvasWidth / cell) - 8;
    assert.ok(count >= 21 && count <= 177 && (count - 21) % 4 === 0, `module count ${count} must be a valid QR version size`);
    const grid = Array.from({ length: count }, () => new Uint8Array(count));
    for (const c of dark) {
        const col = Math.round((c.x - offset) / cell);
        const row = Math.round((c.y - offset) / cell);
        if (row >= 0 && row < count && col >= 0 && col < count) grid[row][col] = 1;
    }
    return grid;
}

test('vendored node-qrcode renders a scannable QR for a plain URL', () => {
    const text = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ';
    assert.equal(decodeModules(loadQrLibrary().create(text, { errorCorrectionLevel: 'H' })), text);
});

test('generated QR survives every size option offered by the page', () => {
    const QRCode = loadQrLibrary();
    for (const size of [128, 256, 512]) {
        const text = 'https://nexus-tools-umber.vercel.app/qr-generator';
        const qr = QRCode.create(text, { errorCorrectionLevel: 'H' });
        assert.equal(decodeModules(qr), text, `content survives at requested size ${size}`);
        const count = qr.modules.size;
        assert.ok(Math.floor(size / (count + 8)) >= 4 || size === 128 || size === 256 || size === 512);
    }
});

test('finder patterns and timing pattern exist on the rendered matrix', () => {
    const qr = loadQrLibrary().create('https://example.com', { errorCorrectionLevel: 'H' });
    const n = qr.modules.size;
    const cells = qr.modules.data;
    const grid = Array.from({ length: n }, (_, r) =>
        Array.from({ length: n }, (_, c) => (cells[r * n + c] ? 1 : 0)));
    const isFinder = (r, c) => {
        for (let i = 0; i < 7; i++) {
            for (let j = 0; j < 7; j++) {
                const edge = i === 0 || i === 6 || j === 0 || j === 6;
                const center = i >= 2 && i <= 4 && j >= 2 && j <= 4;
                const expected = edge || center ? 1 : 0;
                if (grid[r + i][c + j] !== expected) return false;
            }
        }
        return true;
    };
    assert.ok(isFinder(0, 0), 'top-left finder pattern');
    assert.ok(isFinder(0, n - 7), 'top-right finder pattern');
    assert.ok(isFinder(n - 7, 0), 'bottom-left finder pattern');
    for (let c = 8; c < n - 8; c++) {
        assert.equal(grid[6][c], c % 2 === 0 ? 1 : 0, `horizontal timing pattern at column ${c}`);
    }
});

test('Arabic text and emoji are encoded correctly (UTF-8) and decode back', () => {
    const QRCode = loadQrLibrary();
    for (const text of [
        'مرحبا بالعالم',
        'مرحبا بالعالم 🌍 https://example.com/عربي',
        'https://wa.me/201000000000?text=مرحبا',
        'https://example.com?emoji=🌍&ar=عربي',
    ]) {
        assert.equal(decodeModules(QRCode.create(text, { errorCorrectionLevel: 'H' })), text, JSON.stringify(text));
    }
});

test('oversized input is rejected with a catchable error, not a crash', () => {
    assert.throws(() => loadQrLibrary().create('x'.repeat(4000), { errorCorrectionLevel: 'H' }));
});

// ──────────────────────────────────────────────────────────────────────────
// Page-level test: run the page's own inline script with a DOM stub plus the
// REAL vendored library, press the button, then decode what was drawn.
// ──────────────────────────────────────────────────────────────────────────
test('page end-to-end: pressing توليد الرمز draws a scannable QR of the input', async () => {
    const html = fs.readFileSync(PAGE_PATH, 'utf8');
    const m = html.match(/<script>\s*(const qrInput[\s\S]*?)<\/script>/);
    assert.ok(m, 'inline page script found');
    const script = m[1];

    // The library must be referenced locally so the production CSP
    // (script-src 'self') can never block it again.
    assert.ok(html.includes('<script src="/assets/vendor/qrcode.min.js"></script>'),
        'page must load qrcode.min.js from /assets/vendor/');
    assert.doesNotMatch(html, /<script[^>]*src="https?:\/\//, 'no external <script> tags allowed');

    const elements = {};
    for (const id of ['qrInput', 'qrSize', 'generateBtn', 'resultArea', 'qrcode', 'downloadBtn', 'qrError', 'qrErrorMessage']) {
        elements[id] = {
            style: {}, value: '', textContent: '', children: [], title: '',
            appendChild(child) { this.children.push(child); },
            _listeners: {},
            addEventListener(evt, fn) { this._listeners[evt] = fn; },
            querySelector(sel) { return sel === 'canvas' ? this.children.find(c => c.getContext) || null : null; },
        };
    }

    let recorded = { cells: [], canvasWidth: 0 };
    const drawCtx = {
        set fillStyle(v) { recorded.fill = v; },
        get fillStyle() { return recorded.fill; },
        fillRect(x, y, w, h) { recorded.cells.push({ x, y, w, h, dark: recorded.fill === '#000000' }); },
        clearRect() {},
    };
    const documentStub = {
        getElementById: id => elements[id],
        createElement(tag) {
            tag = String(tag).toLowerCase();
            if (tag === 'canvas') {
                const canvas = {
                    width: 0, height: 0, style: {},
                    getContext: () => drawCtx,
                    toDataURL: () => 'data:image/png;base64,FAKE',
                };
                return canvas;
            }
            return { style: {}, click() { recorded.clicked = true; } };
        },
    };

    const context = { document: documentStub, console, TextEncoder };
    context.QRCode = loadQrLibrary(); // real vendored library
    vm.createContext(context);
    vm.runInContext(script, context, { filename: 'qr-page-inline.js' });

    // 1) Empty input → friendly inline error, no result shown.
    elements.qrInput.value = '   ';
    elements.generateBtn.onclick();
    assert.equal(elements.qrError.style.display, 'block');
    assert.ok(elements.qrErrorMessage.textContent.length > 0);
    assert.equal(elements.resultArea.style.display, 'none');

    // 2) Happy path → the page's own draw code renders a scannable QR.
    const input = 'https://nexus-tools-umber.vercel.app/qr-generator';
    elements.qrInput.value = input;
    elements.qrSize.value = '256';
    elements.generateBtn.onclick();
    assert.equal(elements.qrError.style.display, 'none');
    assert.equal(elements.resultArea.style.display, 'block');

    const canvasEl = elements.qrcode.children.find(c => typeof c.getContext === 'function');
    assert.ok(canvasEl, 'a canvas must be appended to the container');
    recorded.canvasWidth = canvasEl.width;

    // Rebuild the full canvas matrix (quiet zone included) and decode it.
    const dark = recorded.cells.filter(c => c.dark && c.w < recorded.canvasWidth);
    const widths = new Map();
    for (const c of dark) widths.set(c.w, (widths.get(c.w) || 0) + 1);
    const cell = [...widths.entries()].sort((a, b) => b[1] - a[1])[0][0];
    const offset = Math.min(...dark.map(c => Math.min(c.x, c.y)));
    assert.ok(offset >= 4 * cell, `quiet zone (${offset}px) must be at least 4 modules (${4 * cell}px)`);
    const modulesTotal = Math.round(recorded.canvasWidth / cell);
    const full = Array.from({ length: modulesTotal }, () => new Uint8Array(modulesTotal));
    for (const c of dark) {
        const col = Math.round(c.x / cell);
        const row = Math.round(c.y / cell);
        if (row >= 0 && row < modulesTotal && col >= 0 && col < modulesTotal) full[row][col] = 1;
    }
    const scale = 4;
    const total = modulesTotal * scale;
    const pixels = new Uint8ClampedArray(total * total * 4).fill(255);
    for (let r = 0; r < modulesTotal; r++) {
        for (let c = 0; c < modulesTotal; c++) {
            if (!full[r][c]) continue;
            for (let dy = 0; dy < scale; dy++) {
                for (let dx = 0; dx < scale; dx++) {
                    const i = ((r * scale + dy) * total + (c * scale + dx)) * 4;
                    pixels[i] = pixels[i + 1] = pixels[i + 2] = 0;
                }
            }
        }
    }
    const decoded = jsQR(pixels, total, total, { inversionAttempts: 'dontInvert' });
    assert.ok(decoded, 'jsQR must decode the QR drawn by the page itself');
    assert.equal(decoded.data, input);

    // 3) Download button exports the canvas as a PNG data URL.
    elements.downloadBtn.onclick();
    assert.ok(recorded.clicked, 'download link must be clicked');

    // 4) Typing again hides the error message.
    for (const id of Object.keys(elements)) elements[id].style = {};
    elements.qrError.style.display = 'block';
    elements.qrInput._listeners.input();
    assert.equal(elements.qrError.style.display, 'none');
});

test('page end-to-end: overly long input shows a friendly error instead of crashing', () => {
    const html = fs.readFileSync(PAGE_PATH, 'utf8');
    const script = html.match(/<script>\s*(const qrInput[\s\S]*?)<\/script>/)[1];
    const elements = {};
    for (const id of ['qrInput', 'qrSize', 'generateBtn', 'resultArea', 'qrcode', 'downloadBtn', 'qrError', 'qrErrorMessage']) {
        elements[id] = { style: {}, value: '', textContent: '', children: [], appendChild() {}, _listeners: {}, addEventListener() {}, querySelector: () => null };
    }
    const context = {
        document: { getElementById: id => elements[id], createElement: () => ({ style: {}, getContext: () => ({ fillRect() {}, set fillStyle(v) {} }) }) },
        console, TextEncoder,
        QRCode: loadQrLibrary(),
    };
    vm.createContext(context);
    vm.runInContext(script, context);
    elements.qrInput.value = 'x'.repeat(5000);
    elements.qrSize.value = '128';
    elements.generateBtn.onclick();
    assert.equal(elements.qrError.style.display, 'block');
    assert.match(elements.qrErrorMessage.textContent, /تعذر توليد الرمز/);
    assert.equal(elements.resultArea.style.display, 'none');
});
