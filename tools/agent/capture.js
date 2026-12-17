'use strict';
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { pipeline } = require('node:stream/promises');
const fs = require('node:fs');
const path = require('node:path');
const { launch, sleep, until } = require('./browser.js');

function fail(code, message, extra) {
    throw Object.assign(new Error(message), { code, extra });
}

// Runs in Chrome's isolated world, including players in embedded frames.
function players(start) {
    return Array.from(document.querySelectorAll('video'), video => {
        if (start) {
            video.muted = true;
            video.play().catch(() => {});
            return;
        }
        return {
            src: video.currentSrc || video.src,
            label: video.title || video.getAttribute('aria-label') || video.id,
            width: video.videoWidth, height: video.videoHeight, duration: video.duration,
            protected: !!video.mediaKeys, live: video.duration === Infinity && video.readyState > 0
        };
    });
}

// Keep cookies, request headers and unrelated tabs inside the temporary profile.
function resources(tabId) {
    return (cacheData[tabId] || []).filter(item =>
        (!item.method || item.method === 'GET') && /^https?:\/\//i.test(item.url) &&
        (isM3U8(item) || isMPD(item) || isMedia(item) || ['mkv', 'flv', 'avi'].includes(item.ext))
    ).map(item => ({
        url: item.url, size: item.size, ext: item.ext,
        kind: isM3U8(item) ? 'hls' : isMPD(item) ? 'dash' :
            item.ext === 'm4s' && !item.type?.startsWith('audio/') ? 'track' :
            item.type?.startsWith('audio/') || ['mp3', 'wav', 'm4a', 'aac'].includes(item.ext) ? 'audio' : 'video'
    }));
}

function candidates(items, videos) {
    const unique = new Map();
    for (const item of items) {
        const url = new URL(item.url);
        if (url.username || url.password || item.ext === 'ts') { continue; }
        url.hash = '';
        const key = new URL(url);
        for (const name of [...key.searchParams.keys()]) {
            if (/^(?:token|sign|signature|sig|expires|policy|key-pair-id|x-amz-.+|x-goog-.+)$/i.test(name)) {
                key.searchParams.delete(name);
            }
        }
        key.searchParams.sort();
        unique.set(url.href, { ...item, url: url.href, name: path.posix.basename(url.pathname), key: key.href });
    }
    const list = [...unique.values()];
    const keys = new Set();
    const duplicates = new Set();
    for (const { key } of list) {
        if (keys.has(key)) { duplicates.add(key); }
        keys.add(key);
    }
    for (const item of list) {
        const player = videos.find(v => v.src.split('#')[0] === item.url);
        const id = crypto.createHash('sha256').update(duplicates.has(item.key) ? item.url : item.key).digest('hex').slice(0, 12);
        item.info = {
            id, kind: item.kind, host: new URL(item.url).host, name: item.name.slice(-120), bytes: item.size,
            label: player?.label?.split(/[?#]/)[0].slice(0, 100), width: player?.width, height: player?.height,
            seconds: player?.duration
        };
    }
    return list;
}

function select(list, pick) {
    const options = list.filter(item => item.kind !== 'audio' && (pick || item.kind !== 'track'));
    if (pick) { return options.find(item => item.info.id === pick); }
    if (options.length === 1) { return options[0]; }
}

async function inspect(browser, url, options) {
    const { sw } = browser;
    if (await sw.eval(`isDamnUrl(${JSON.stringify(url)})`)) { fail('OPT_OUT', 'Site is on the extension opt-out list.'); }
    const marker = `about:blank#${crypto.randomUUID()}`;
    const page = await browser.open(marker);
    const tabId = await browser.tabId(marker);
    if (!tabId) { fail('BROWSER', 'Could not identify the capture tab.'); }
    const result = await page.send('Page.navigate', { url });
    if (result.errorText && !result.isDownload) { fail('NAVIGATION', `Chrome navigation failed: ${result.errorText}`); }
    const readPlayers = start => sw.eval(`chrome.scripting.executeScript({
        target: {tabId: ${tabId}, allFrames: true}, func: ${players}, args: [${start}]
    })`);
    if (!result.isDownload) {
        await until(() => page.eval('document.readyState !== "loading" && location.protocol.startsWith("http")'), 10000);
        await readPlayers(true);
        await sleep(options.wait * 1000);
    }
    const tab = await sw.eval(`chrome.tabs.get(${tabId}).then(t => ({url:t.url, blocked:isDamnUrl(t.url)}))`);
    if (tab.blocked) { fail('OPT_OUT', 'Site is on the extension opt-out list.'); }
    const frames = result.isDownload ? [] : await readPlayers(false);
    const videos = frames.flatMap(frame => frame.result || []);
    const items = await sw.eval(`(${resources})(${tabId})`);
    const list = candidates(items, videos);
    const source = new URL(result.isDownload ? url : tab.url);
    const summary = {
        source: source.origin + source.pathname, protected: videos.some(v => v.protected),
        live: videos.some(v => v.live), candidates: list.map(item => item.info)
    };
    return { page, list, summary, source };
}

// Read the selected response through Chrome in chunks. No cookie export or
// untrusted file names; signed URLs need not appear in a command line or log.
async function transfer(page, item, file) {
    const { resource } = await page.send('Network.loadNetworkResource', {
        frameId: page.mainFrame, url: item.url, options: { disableCache: true, includeCredentials: true }
    });
    if (!resource.success || !resource.stream) {
        fail('DOWNLOAD', `Chrome could not fetch the media (HTTP ${resource.httpStatusCode || 'unavailable'}).`);
    }
    const handle = resource.stream;
    const headers = new Headers(resource.headers);
    const output = fs.createWriteStream(file, { flags: 'wx' });
    async function* chunks() {
        let size = 0;
        for (;;) {
            const { data, base64Encoded, eof } = await page.send('IO.read', { handle, size: 512 * 1024 });
            const chunk = Buffer.from(data, base64Encoded ? 'base64' : 'utf8');
            size += chunk.length;
            if (['hls', 'dash'].includes(item.kind) && size > 16 * 1024 * 1024) {
                fail('MANIFEST', 'Unexpectedly large manifest.');
            }
            if (!headers.has('content-length') && size > 4 * 1024 ** 3) {
                fail('UNBOUNDED', 'No declared length after 4 GiB. Verify this is a finite recording.');
            }
            yield chunk;
            if (eof) { break; }
        }
        if (headers.has('content-range') && headers.get('content-range') !== `bytes 0-${size - 1}/${size}`) {
            fail('PARTIAL', 'Server returned only a byte range.');
        }
        if (!size || (!headers.has('content-encoding') && headers.has('content-length') && +headers.get('content-length') !== size)) {
            fail('PARTIAL', 'Incomplete response.');
        }
    }
    try {
        await pipeline(chunks(), output);
    } finally {
        await page.send('IO.close', { handle }).catch(() => {});
    }
}

function streamDownloader() {
    for (const command of [['yt-dlp'], ['uvx', '--offline', 'yt-dlp']]) {
        if (spawnSync(command[0], [...command.slice(1), '--ignore-config', '--no-plugin-dirs', '--version'],
            { stdio: 'ignore', timeout: 10000 }).status === 0) { return command; }
    }
}

// yt-dlp selects compatible representations; never pass the browser's profile,
// credentials or a signed manifest URL on the command line.
function downloadStream(url, dir, bilibili, noProxy) {
    const command = streamDownloader();
    if (!command) { fail('DEPENDENCY', 'Install yt-dlp or run "uvx yt-dlp --version" to cache it.'); }
    const [bin, ...args] = command;
    if (noProxy) { args.push('--proxy', ''); }
    args.push('--ignore-config', '--no-plugin-dirs', '--no-playlist', '--no-progress', '--quiet',
        '--match-filters', '!is_live & !has_drm', '--abort-on-unavailable-fragments',
        '--socket-timeout', '20', '--retries', '2', '--fragment-retries', '2',
        '--output', 'stream.%(ext)s', '--batch-file', '-');
    if (bilibili) {
        args.push('--format', 'bv[vcodec^=avc1]+ba/bv+ba/b', '--merge-output-format', 'mp4');
    } else {
        args.push('--use-extractors', 'generic', '--downloader', 'native');
    }
    const result = spawnSync(bin, args, { cwd: dir, input: `${url}\n`, encoding: 'utf8' });
    const files = fs.readdirSync(dir).filter(name => /^stream\.(mp4|mkv|webm|ts|mov)$/i.test(name));
    if (result.status !== 0 || files.length !== 1) {
        const hint = result.stderr?.match(/HTTP Error \d{3}|Connection refused|timed out|DRM|Unsupported URL|Requested format is not available/i)?.[0];
        fail('STREAM', `yt-dlp did not return a complete recording${hint ? ': ' + hint : ''}.`);
    }
    fs.renameSync(path.join(dir, files[0]), path.join(dir, 'source.bin'));
}

async function capture(url, options, dir) {
    const browser = await launch({ headed: options.headed });
    try {
        const { page, list, summary, source } = await inspect(browser, url, options);
        if (!dir) { return summary; }
        if (summary.protected) { fail('PROTECTED', 'Player uses encrypted media.'); }
        if (summary.live) { fail('LIVE', 'A finite recording is required.'); }
        if (!options.pick && !options.audio && source.hostname === 'www.bilibili.com' && /^\/video\/(BV\w+|av\d+)\/?$/.test(source.pathname)) {
            const video = new URL(summary.source);
            const part = source.searchParams.get('p');
            if (part && /^\d+$/.test(part)) { video.searchParams.set('p', part); }
            return { source: video.href, stream: video.href, backend: 'bilibili' };
        }
        const item = select(list, options.pick);
        if (!item) {
            if (!list.length) { fail('NO_MEDIA', 'No supported media. Try --headed --wait 30 for a player requiring interaction.'); }
            fail('SELECTION', 'Choose one video using --pick ID.', summary);
        }
        const audio = options.audio && list.find(i => i !== item && i.info.id === options.audio && ['audio', 'track'].includes(i.kind));
        if (options.audio && !audio) { fail('SELECTION', 'Choose an audio ID using --audio ID.', summary); }
        const file = path.join(dir, 'source.bin');
        await transfer(page, item, file);
        const manifest = ['hls', 'dash'].includes(item.kind);
        if (manifest) {
            const text = fs.readFileSync(file, 'utf8').trim();
            fs.unlinkSync(file);
            if (/#EXT-X-(SESSION-)?KEY:|<(?:\w+:)?ContentProtection\b/i.test(text)) { fail('PROTECTED', 'Encrypted manifest.'); }
            if (item.kind === 'hls' ? !text.startsWith('#EXTM3U') : !/<(?:\w+:)?MPD\b/.test(text)) {
                fail('MANIFEST', 'Unexpected manifest response.');
            }
            if (item.kind === 'hls' ? !/#EXT-X-(ENDLIST|STREAM-INF)/.test(text) : /type\s*=\s*["']dynamic/i.test(text)) {
                fail('LIVE', 'A finite recording is required.');
            }
        }
        if (audio) { await transfer(page, audio, path.join(dir, 'audio.bin')); }
        return {
            source: summary.source, selected: item.info, audio: audio?.info,
            stream: manifest ? item.url : null, backend: manifest ? item.kind : 'chrome'
        };
    } finally {
        await browser.close();
    }
}

module.exports = { capture, downloadStream, streamDownloader, fail };
