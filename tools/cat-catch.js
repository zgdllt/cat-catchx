#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { parseArgs } = require('node:util');
const { findChrome } = require('./agent/browser.js');
const { capture, downloadStream, streamDownloader, fail } = require('./agent/capture.js');
const { finishDownload } = require('./agent/media.js');

const usage = `node tools/cat-catch.js doctor
node tools/cat-catch.js scan URL [--headed] [--wait SECONDS]
node tools/cat-catch.js download URL [--headed] [--wait SECONDS] [--pick ID] [--audio ID] [--out NEW_DIR] [--no-proxy]

Only use media you may download. URL commands open temporary Chrome profiles.
--no-proxy disables the proxy only for the yt-dlp subprocess.`;

function doctor() {
    const has = bin => spawnSync(bin, ['-version'], { stdio: 'ignore' }).status === 0;
    let chrome = null;
    try { chrome = findChrome(); } catch { /* Report missing dependencies together. */ }
    return {
        node: process.version, chrome, ffmpeg: has('ffmpeg'), ffprobe: has('ffprobe'),
        streamDownloader: streamDownloader()?.join(' ') || null
    };
}

function directory(out) {
    const base = path.resolve(out ? path.dirname(out) : '.cat-catch');
    fs.mkdirSync(base, { recursive: true, mode: 0o700 });
    if (!out) { return fs.mkdtempSync(path.join(base, 'run-')); }
    const dir = path.resolve(out);
    fs.mkdirSync(dir, { mode: 0o700 });
    return dir;
}

async function main() {
    const { positionals, values } = parseArgs({
        allowPositionals: true,
        options: {
            out: { type: 'string' }, pick: { type: 'string' }, audio: { type: 'string' },
            wait: { type: 'string', default: '3' }, headed: { type: 'boolean' },
            'no-proxy': { type: 'boolean' }, help: { type: 'boolean' }
        }
    });
    const [command, input] = positionals;
    if (!command || values.help || command === 'help') { return { usage }; }
    if (command === 'doctor') { return doctor(); }
    if (!['scan', 'download'].includes(command) || positionals.length !== 2) { fail('USAGE', usage); }
    values.wait = Number(values.wait);
    if (!Number.isFinite(values.wait) || values.wait < 0) { fail('USAGE', 'Expected nonnegative seconds for --wait.'); }
    const url = new URL(input);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
        fail('USAGE', 'Expected an HTTP(S) URL without embedded credentials.');
    }
    if (command === 'scan') { return capture(url.href, values); }
    const dir = directory(values.out);
    const manifest = path.join(dir, 'manifest.json');
    let result;
    try {
        const { stream, ...info } = await capture(url.href, values, dir);
        if (stream) { downloadStream(stream, dir, info.backend === 'bilibili', values['no-proxy']); }
        result = { dir, ...info, ...finishDownload(dir, Boolean(info.audio)) };
        fs.writeFileSync(manifest, JSON.stringify(result, null, 2) + '\n', { flag: 'wx' });
        return { ...result, manifest };
    } catch (error) {
        if (result) { error.extra = { dir, file: result.file }; }
        else { fs.rmSync(dir, { recursive: true, force: true }); }
        throw error;
    }
}

main().then(result => {
    console.log(JSON.stringify({ ok: true, ...result }, null, 2));
}).catch(error => {
    const message = error.code === 'ERR_INVALID_URL' ? 'Invalid URL.' : error.message;
    console.log(JSON.stringify({ ok: false, error: error.code || 'CAPTURE', message, ...error.extra }, null, 2));
    process.exitCode = 1;
});
