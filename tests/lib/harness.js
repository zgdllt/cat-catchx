// Test-only helpers around the same Chrome driver used by the CLI.
'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { EXT, launch: start, sleep, until } = require('../../tools/agent/browser.js');
const FIXTURES = path.join(__dirname, '..', 'fixtures');
const sha256 = (buffer) => crypto.createHash('sha256').update(buffer).digest('hex');

async function launch(options = {}) {
    const browser = await start({ ...options, test: true });
    const { targets, downloads } = browser;
    // 等待打开符合条件的新页面 known 是之前已有的页面
    browser.waitPage = (test, known = [], timeout = 8000) => until(async () => (await targets()).find((t) => t.type == 'page' && test.test(t.url) && !known.includes(t.targetId)), timeout);
    browser.pages = async (test) => (await targets()).filter((t) => t.type == 'page' && test.test(t.url)).map((t) => t.targetId);
    // 等待下载目录里出现新文件 返回它的内容
    browser.download = async (before, timeout = 30000) => {
        const name = await until(() => fs.readdirSync(downloads).find((n) => !before.includes(n) && !n.endsWith('.crdownload') && !n.endsWith('.tmp')), timeout, 200);
        return name ? fs.readFileSync(path.join(downloads, name)) : null;
    };
    browser.files = () => fs.readdirSync(downloads);
    return browser;
}

/**
 * 本地测试站点
 * @param {Function} handler (req, res, url) 自己处理了返回 true 否则按 tests/fixtures 里的文件处理
 * @returns {Promise<{ origin, log, close }>} log 是收到的请求 [{ method, path, headers }]
 */
async function serve(handler) {
    const log = [];
    const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mp4': 'video/mp4', '.ts': 'video/mp2t', '.m3u8': 'application/vnd.apple.mpegurl', '.mpd': 'application/dash+xml' };
    const server = http.createServer(async (req, res) => {
        const url = new URL(req.url, 'http://x');
        log.push({ method: req.method, path: url.pathname + url.search, headers: req.headers });
        res.setHeader('Access-Control-Allow-Origin', '*');
        res.setHeader('Access-Control-Allow-Headers', '*');
        res.setHeader('Cache-Control', 'no-store');
        if (req.method == 'OPTIONS') { res.writeHead(204); res.end(); return; }
        try {
            if (handler && await handler(req, res, url)) { return; }
        } catch (e) { res.writeHead(500); res.end(String(e)); return; }
        const file = path.join(FIXTURES, path.basename(url.pathname));
        if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end(); return; }
        send(req, res, fs.readFileSync(file), types[path.extname(file)] || 'application/octet-stream');
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    return { origin: `http://127.0.0.1:${server.address().port}`, log, close: () => server.close() };
}
// 返回数据 支持 Range (video 标签需要)
function send(req, res, data, type, headers = {}) {
    const range = /bytes=(\d+)-(\d*)/.exec(req.headers.range || '');
    if (range) {
        const start = Number(range[1]), end = range[2] ? Math.min(Number(range[2]), data.length - 1) : data.length - 1;
        res.writeHead(206, { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Content-Range': `bytes ${start}-${end}/${data.length}`, 'Content-Length': end - start + 1, ...headers });
        res.end(data.subarray(start, end + 1));
        return;
    }
    res.writeHead(200, { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Content-Length': data.length, ...headers });
    res.end(data);
}
const html = (res, text) => { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(`<!doctype html><html><head><meta charset="utf-8"><title>cat-catch test</title></head><body style="margin:0">${text}</body></html>`); return true; };
const fixture = (name) => fs.readFileSync(path.join(FIXTURES, name));

/**
 * 生成一个内容各不相同的 ts 切片: 真实的 ts 片段 + 若干空包 (PID 0x1FFF 解码器会忽略) 空包里写着编号
 * @param {Number} index 编号
 * @param {Number} size 追加的空包的大致字节数
 * @param {String} tag 区分不同资源的标记
 */
function segment(index, size = 1880, tag = '') {
    const count = Math.max(1, Math.round(size / 188));
    const packets = Buffer.alloc(count * 188, 0xff);
    for (let i = 0; i < count; i++) {
        packets.set([0x47, 0x1f, 0xff, 0x10], i * 188);
        packets.write(`${tag}#${index}#${i}`, i * 188 + 4, 'latin1');
    }
    return Buffer.concat([fixture('segment.ts'), packets]);
}

/**
 * 运行一组测试 负责启动和清理 输出结果 设置退出码
 * @param {String} name 名称
 * @param {Function} fn async (c) c.check(名称, 是否通过, 失败时输出的细节) c.skip(原因) c.defer(清理函数)
 */
async function test(name, fn) {
    const c = { total: 0, failed: 0, skipped: false, cleanup: [] };
    c.check = (title, ok, detail) => {
        c.total++;
        ok || c.failed++;
        console.log(`${ok ? 'PASS' : 'FAIL'}  ${title}${!ok && detail !== undefined ? '\n      ' + JSON.stringify(detail).slice(0, 1500) : ''}`);
    };
    c.skip = (reason) => { c.skipped = true; console.log(`SKIP  ${reason}`); };
    c.defer = (fn) => { c.cleanup.push(fn); };
    console.log(`== ${name} ==`);
    try {
        await fn(c);
    } catch (e) {
        c.check('运行没有异常', false, String(e.stack || e));
    }
    for (const fn of c.cleanup.reverse()) { try { await fn(); } catch (e) { } }
    console.log(c.skipped && !c.total ? '已跳过' : `${c.total - c.failed}/${c.total} 通过`);
    // 整组都跳过时退出码是 77 run.js 据此统计
    process.exit(c.failed ? 1 : (c.skipped && !c.total ? 77 : 0));
}

module.exports = { EXT, launch, serve, send, html, fixture, segment, test, sleep, until, sha256 };
