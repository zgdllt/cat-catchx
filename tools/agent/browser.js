// Chrome + Cat Catch via a private CDP pipe. Shared by the CLI and regression tests.
// 只依赖 Node 自带的模块 不需要 npm install
'use strict';
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const EXT = path.resolve(process.env.CAT_CATCH_EXT || path.join(__dirname, '..', '..'));
const LANG = process.env.CAT_CATCH_LANG || 'zh-CN';

function findChrome() {
    if (process.env.CHROME) {
        fs.accessSync(process.env.CHROME, fs.constants.X_OK);
        return process.env.CHROME;
    }
    const list = process.platform == 'win32' ? [
        `${process.env.PROGRAMFILES}\\Google\\Chrome\\Application\\chrome.exe`,
        `${process.env['PROGRAMFILES(X86)']}\\Google\\Chrome\\Application\\chrome.exe`,
        `${process.env.LOCALAPPDATA}\\Google\\Chrome\\Application\\chrome.exe`,
    ] : process.platform == 'darwin' ? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome']
        : ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/opt/google/chrome/chrome'];
    const found = list.find((file) => fs.existsSync(file));
    if (!found) { throw new Error('找不到 Chrome 用环境变量 CHROME 指定它的路径'); }
    return found;
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// 反复执行 fn 直到返回真值或超时 返回最后一次的结果
async function until(fn, timeout = 8000, step = 200) {
    const end = Date.now() + timeout;
    let last;
    while (Date.now() < end) {
        try { last = await fn(); if (last) { return last; } } catch (e) { last = undefined; }
        await sleep(step);
    }
    return last;
}

class CDP {
    constructor(proc) {
        this.id = 0;
        this.pending = new Map();
        this.handlers = new Set();
        this.out = proc.stdio[3];
        const disconnect = () => {
            this.closed = true;
            for (const { reject } of this.pending.values()) { reject(new Error('Chrome disconnected')); }
            this.pending.clear();
        };
        proc.once('error', disconnect);
        proc.once('exit', disconnect);
        this.out.on('error', disconnect);
        proc.stdio[4].on('error', disconnect);
        let chunks = [];
        proc.stdio[4].on('data', (chunk) => {
            let start = 0;
            for (let i = 0; i < chunk.length; i++) {
                if (chunk[i] !== 0) { continue; }
                chunks.push(chunk.subarray(start, i));
                const msg = JSON.parse(Buffer.concat(chunks).toString('utf8'));
                chunks = [];
                start = i + 1;
                if (msg.id && this.pending.has(msg.id)) {
                    const { resolve, reject, method } = this.pending.get(msg.id);
                    this.pending.delete(msg.id);
                    msg.error ? reject(new Error(`${method}: ${msg.error.message}`)) : resolve(msg.result);
                } else {
                    for (const handler of this.handlers) { handler(msg); }
                }
            }
            if (start < chunk.length) { chunks.push(chunk.subarray(start)); }
        });
    }
    send(method, params = {}, sessionId) {
        if (this.closed) { return Promise.reject(new Error('Chrome disconnected')); }
        const id = ++this.id;
        const msg = { id, method, params };
        if (sessionId) { msg.sessionId = sessionId; }
        let timer;
        return new Promise((resolve, reject) => {
            timer = setTimeout(() => reject(new Error(`${method} timed out`)), 45000);
            this.pending.set(id, { resolve, reject, method });
            this.out.write(JSON.stringify(msg) + '\0');
        }).finally(() => {
            this.pending.delete(id);
            clearTimeout(timer);
        });
    }
}
// 一个页面 / Service Worker
class Session {
    constructor(cdp, sessionId, targetId) {
        this.cdp = cdp;
        this.sessionId = sessionId;
        this.targetId = targetId;
        this.contexts = new Map();
        this.errors = [];   // 页面里没有捕获的异常
        cdp.handlers.add((msg) => {
            if (msg.sessionId !== sessionId) { return; }
            if (msg.method === 'Runtime.executionContextCreated') { this.contexts.set(msg.params.context.id, msg.params.context); }
            if (msg.method === 'Runtime.executionContextDestroyed') { this.contexts.delete(msg.params.executionContextId); }
            if (msg.method === 'Runtime.executionContextsCleared') { this.contexts.clear(); }
            if (msg.method === 'Runtime.exceptionThrown') { this.errors.push(msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text); }
        });
    }
    send(method, params) { return this.cdp.send(method, params, this.sessionId); }
    async init(page = true, width = 1320, height = 900) {
        if (page) {
            await this.send('Page.enable');
            await this.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
            await this.send('Emulation.setFocusEmulationEnabled', { enabled: true });
            const { frameTree } = await this.send('Page.getFrameTree');
            this.mainFrame = frameTree.frame.id;
        }
        await this.send('Runtime.enable');
        return this;
    }
    // 在页面里执行表达式 返回它的值 (Promise 会等待) contextId 不指定时是页面自己的环境
    async eval(expression, contextId) {
        const params = { expression, returnByValue: true, awaitPromise: true };
        if (contextId) { params.contextId = contextId; }
        const result = await this.send('Runtime.evaluate', params);
        if (result.exceptionDetails) { throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text); }
        return result.result.value;
    }
    // 扩展的 content-script 在主框架里的隔离环境
    isolated(extId) {
        for (const context of this.contexts.values()) {
            if (context.auxData?.type === 'isolated' && (context.origin || '').includes(extId) && context.auxData.frameId === this.mainFrame) { return context.id; }
        }
        return undefined;
    }
    async click(x, y) {
        await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
        await this.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
        await this.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 });
    }
    close() { return this.cdp.send('Target.closeTarget', { targetId: this.targetId }).catch(() => { }); }
}

/**
 * 启动浏览器并加载扩展
 * @param {Object} options { profile: 用户资料目录 (不指定时用临时目录 结束后删除), headed: 显示窗口 }
 */
async function launch(options = {}) {
    const chrome = findChrome();
    const profile = options.profile || fs.mkdtempSync(path.join(os.tmpdir(), 'cat-catch-'));
    const downloads = path.join(profile, 'downloads');
    fs.mkdirSync(path.join(profile, 'Default'), { recursive: true });
    fs.mkdirSync(downloads, { recursive: true });
    const preferences = path.join(profile, 'Default', 'Preferences');
    fs.existsSync(preferences) || fs.writeFileSync(preferences, JSON.stringify({ download: { default_directory: downloads, prompt_for_download: false } }));
    const args = [
        `--user-data-dir=${profile}`, '--remote-debugging-pipe', '--enable-unsafe-extension-debugging',
        '--no-first-run', '--no-default-browser-check', '--disable-search-engine-choice-screen',
        `--lang=${LANG}`, '--window-size=1320,1000', '--autoplay-policy=no-user-gesture-required',
        '--disable-features=Translate,OptimizationHints,MediaRouter', '--disable-sync', '--disable-component-update',
        '--mute-audio',
    ];
    if (!options.headed) { args.push('--headless=new'); }
    if (options.test) {
        args.push('--host-resolver-rules=MAP ffmpeg.bmmmd.com 127.0.0.1, MAP ffmpeg.94cat.com 127.0.0.1, MAP stream.bmmmd.com 127.0.0.1');
        // CI 容器例外仅适用于本地测试站点，不能用于访问外部网页。
        if (process.env.CI || process.getuid?.() === 0) { args.push('--no-sandbox', '--disable-dev-shm-usage'); }
    }
    args.push('about:blank');
    // Linux 上界面语言由环境变量决定
    const proc = spawn(chrome, args, { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'], env: { ...process.env, LANGUAGE: LANG.replace('-', '_') } });
    const exited = new Promise((resolve) => proc.once('close', resolve));
    const cdp = new CDP(proc);
    const attach = async (targetId, page = true, width, height) => {
        const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
        return new Session(cdp, sessionId, targetId).init(page, width, height);
    };
    const open = async (url, width, height) => attach((await cdp.send('Target.createTarget', { url })).targetId, true, width, height);
    const targets = async () => (await cdp.send('Target.getTargets')).targetInfos;
    const remove = () => { options.profile || fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); };
    // 正常关闭
    const close = async () => {
        const timer = setTimeout(() => proc.kill('SIGKILL'), 3000);
        cdp.send('Browser.close').catch(() => {});
        await exited;
        clearTimeout(timer);
        remove();
    };
    const kill = async () => {
        proc.kill('SIGKILL');
        await exited;
        await sleep(500);
    };
    try {
        await cdp.send('Browser.setDownloadBehavior', options.test
            ? { behavior: 'allow', downloadPath: downloads, eventsEnabled: true } : { behavior: 'deny' });
        const { id: extId } = await cdp.send('Extensions.loadUnpacked', { path: EXT });
        const worker = await until(async () => (await targets()).find((t) => t.type === 'service_worker' && t.url.includes(extId)), 10000);
        if (!worker) { throw new Error('扩展的后台没有启动'); }
        const sw = await attach(worker.targetId, false);
        if (!await until(() => sw.eval('G.initSyncComplete && G.initLocalComplete'), 8000)) {
            throw new Error('Cat Catch initialization timed out');
        }
        const browser = { cdp, extId, sw, attach, open, targets, close, kill, downloads, profile };
        browser.url = (page) => `chrome-extension://${extId}/${page}`;
        browser.tabId = (part) => until(() => sw.eval(`chrome.tabs.query({}).then(tabs => (tabs.find(tab => (tab.url || '').includes(${JSON.stringify(part)})) || {}).id)`), 5000);
        return browser;
    } catch (error) {
        await close();
        throw error;
    }
}

module.exports = { EXT, findChrome, launch, sleep, until };
