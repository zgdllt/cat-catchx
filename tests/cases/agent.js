'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { test, serve, html, fixture } = require('../lib/harness.js');

const entry = path.resolve(__dirname, '../../.agents/skills/cat-catch/scripts/cat-catch.js');
const run = promisify(execFile);

test('Codex 入口：选片、下载和文件交付', async c => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'cat-catch-cli-'));
    c.defer(() => fs.rmSync(cwd, { recursive: true, force: true }));
    async function cli(...args) {
        let response;
        try {
            response = await run(process.execPath, [entry, ...args], { cwd });
        } catch (error) {
            if (error.code !== 1 || !error.stdout) { throw error; }
            response = error;
        }
        const result = JSON.parse(response.stdout);
        if (result.ok !== !response.code) { throw new Error('Inconsistent CLI status'); }
        return result;
    }
    const deps = await cli('doctor');
    if (!deps.ffmpeg || !deps.ffprobe) { return c.skip('需要 ffmpeg 和 ffprobe'); }
    let visit = 0;
    const site = await serve((req, res, url) => {
        if (url.pathname === '/page') {
            visit++;
            return html(res, [1, 2].map(n => `
                <video muted autoplay title="part${n}?token=secret" src="/video.mp4?episode=${n}&amp;sig=secret${visit}"></video>`).join(''));
        }
    });
    c.defer(site.close);
    const page = site.origin + '/page?token=secret';
    const scan = await cli('scan', page, '--wait', '1');
    c.check('扫描只返回候选，不写文件', scan.ok && scan.candidates.length === 2 && !fs.readdirSync(cwd).length);
    const first = await cli('download', page, '--wait', '1', '--out', 'ambiguous');
    c.check('多个资源不猜测，不输出签名', first.error === 'SELECTION' && first.candidates.length === 2 &&
        !JSON.stringify(first).includes('secret'), first.error);
    c.check('未下载时清理新建目录', !fs.existsSync(path.join(cwd, 'ambiguous')));
    const picked = scan.candidates.find(v => v.label === 'part2');
    const result = await cli('download', page, '--pick', picked.id, '--wait', '1', '--out', 'recording');
    const bytes = fixture('video.mp4');
    c.check('签名变化后仍选择指定分集，下载字节一致', result.ok && result.selected.label === 'part2' &&
        fs.readFileSync(result.file).equals(bytes), result.error);
    const manifest = fs.readFileSync(result.manifest, 'utf8');
    const { media, file } = JSON.parse(manifest);
    c.check('只生成视频和清单，路径可直接使用', path.isAbsolute(file) && file === result.file &&
        fs.readdirSync(result.dir).sort().join() === 'manifest.json,video.mp4');
    c.check('清单包含实测大小、时长和编码，不含签名', !manifest.includes('secret') && media.bytes === bytes.length &&
        media.seconds === 4 && media.codec === 'h264' && media.audio === null);
    const reuse = await cli('download', page, '--out', 'recording');
    c.check('拒绝覆盖现有目录', reuse.error === 'EEXIST' && fs.readFileSync(result.manifest, 'utf8') === manifest);
});
