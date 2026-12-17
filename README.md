# Cat Catch X · Codex 视频获取

[项目主页](https://zgdllt.github.io/cat-catchx/) · [Skill 说明](.agents/skills/cat-catch/SKILL.md) · 基于 [猫抓](https://github.com/xifangczy/cat-catch) 的独立分叉

将网页视频下载为本地文件，交付路径和媒体信息。后续如何使用视频由智能体决定。

## 一句话安装

把下面这句话发给 Codex：

```text
请克隆 https://github.com/zgdllt/cat-catchx 并保留完整仓库，按 README 将 cat-catch 安装为用户级 Codex Skill，补齐依赖并运行 doctor 验证。
```

安装后新开对话，试试：`用 $cat-catch 下载这个视频并返回本地路径：<网页链接>`。

### 安装约定

1. 将完整仓库克隆到用户目录下的持久位置，例如 `~/.local/share/cat-catchx`。已有同源仓库可复用，不覆盖其他目录或未提交的改动。
2. 创建 `~/.agents/skills/`，将仓库中的 `.agents/skills/cat-catch` 以**绝对路径**链接为 `~/.agents/skills/cat-catch`（Windows 可用目录联接）。已有正确链接时跳过，遇到其他同名内容先询问。不要只复制 Skill 子目录，它依赖仓库里的 `tools/` 和浏览器扩展。
3. 检查并补齐 Node.js 18+、Chrome、FFmpeg（含 ffprobe）和 yt-dlp。无需模型密钥，不修改 Codex 的供应商或认证。若无法安装某个依赖，明确报告缺项。
4. 在仓库外运行 `node ~/.agents/skills/cat-catch/scripts/cat-catch.js doctor`。确认 `chrome` 和 `streamDownloader` 非空、`ffmpeg` 和 `ffprobe` 都为 `true`，不能只看 `ok`。

## 命令行

在仓库根目录运行。只下载你有权保存的视频。

```bash
node tools/cat-catch.js doctor
node tools/cat-catch.js download "$URL"
node tools/cat-catch.js scan "$URL"    # 只列出候选
node tools/cat-catch.js download "$URL" --pick "$ID" --out ./recording
```

- 需要 Node.js 18+、FFmpeg 和 ffprobe。访问网页还需要支持加载解压扩展的 Chrome（可用 `CHROME` 指定路径）。默认启动独立临时浏览器；交互播放可加 `--headed --wait 30`。不会复用现有浏览器的登录状态。
- 直链下载使用浏览器，公开 HLS、DASH 和 B 站普通视频另需 `yt-dlp`，可预先运行 `uvx yt-dlp --version` 缓存。B 站保留分 P 参数，通常不需要 `--pick`。终端代理失效时可用 `--no-proxy` 仅对本次 yt-dlp 禁用代理。已识别的加密或直播内容不支持下载。
- 命令输出 JSON，失败返回非零退出码。出现 `SELECTION` 时从 `candidates` 里按 `id` 选择，分离的音轨可加 `--audio ID`。省略 `--out` 时创建 `.cat-catch/run-*`，不会覆盖旧目录。
- `download` 成功后提供本地视频 `file` 和清单 `manifest` 的绝对路径。`media` 包含大小、时长、分辨率及音视频编码；`media.audio` 为 `null` 表示未检测到音轨。

# 原版猫抓浏览器扩展

以下商店链接和其他语言文档对应上游扩展，不包含本分叉的 Codex Skill。

<p>[中文] | [<a href="README_en.md">English</a>] | [<a href="README_es.md">Español</a>] | [<a href="README_ru.md">Русский</a>]</p>

## 🐴Chrome

https://chromewebstore.google.com/detail/cat-catch/jfedfbgedapdagkghmgibemcoggfppbb

## 🦄Edge

https://microsoftedge.microsoft.com/addons/detail/oohmdefbjalncfplafanlagojlakmjci

## 🦊Firefox

https://addons.mozilla.org/addon/cat-catch/ 😂需非国区IP访问

## 📱Edge Android

<img src="https://raw.githubusercontent.com/xifangczy/cat-catch/master/README/edgeqrcode.png" width="20%" />

💔猫抓是开源的，任何人都可以下载修改上架到应用商店，已经有不少加上广告代码后上架的伪猫抓，请注意自己的数据安全。所有安装地址以github和用户文档为准。

# 📒用户文档

https://cat-catch.94cat.com/

# 📘安装方法

## 应用商店安装

通过安装地址的链接到官方扩展商店即可安装。

## 源码安装

1. Git Clone 代码。
2. 扩展管理页面 打开 "开发者模式"。
3. 点击 "加载已解压的扩展程序" 选中扩展文件夹即可。

## crx安装

1. [Releases](https://github.com/xifangczy/cat-catch/releases) **右键另存为**下载crx文件。
2. 扩展管理页面 打开 "开发者模式"。
3. 将crx文件拖入扩展程序页面即可。

# 📚兼容性说明

1.0.17版本之后需要Chromium内核版本93以上。
低于93请使用1.0.16版本。
要体验完整功能，请使用104版本以上。

# 🔍界面

![popup界面](https://raw.githubusercontent.com/xifangczy/cat-catch/master/README/popup.png)
![m3u8解析器界面](https://raw.githubusercontent.com/xifangczy/cat-catch/master/README/m3u8.png)

# 🤚🏻免责

本扩展仅供下载用户拥有版权或已获授权的视频，禁止用于下载受版权保护且未经授权的内容。用户需自行承担使用本工具的全部法律责任，开发者不对用户的任何行为负责。本工具按“原样”提供，开发者不承担任何直接或间接责任。

# 🚫版权保护与拒绝抓取声明

我们尊重所有网站的内容版权和运营方的合法权益。
如果您不允许本工具运行在您的网站上，请遵循以下流程向我们提交请求，我们将会把您的域名加入本项目的“避免抓取列表”中。

- 在本仓库创建一个新的 Issue
- Issue 标题请使用格式： `[Opt-Out Request] 您的网站域名`

在 Issue 正文中，请提供以下信息以便我们核实：

- 网站域名：（例如：`example.com`）
- 联系人邮箱：（用于必要时核实身份）

我们承诺在收到有效请求后，将在后续版本更新中尊重您的意愿。请注意，本项目是一个开源项目，更新和发布需要一定的周期。感谢您的理解与合作。

# 🔒隐私政策

本扩展收集所有信息都在本地储存处理，不会发送到远程服务器，不包含任何跟踪器。

# 💖鸣谢

- [hls.js](https://github.com/video-dev/hls.js)
- [jQuery](https://github.com/jquery/jquery)
- [mux.js](https://github.com/videojs/mux.js)
- [jquery.json-viewer](https://github.com/abodelot/jquery.json-viewer)
- [Momo707577045](https://github.com/Momo707577045)
- [mpd-parser](https://github.com/videojs/mpd-parser)
- [StreamSaver.js](https://github.com/jimmywarting/StreamSaver.js)
- [MQTT.js](https://github.com/mqttjs/MQTT.js)

# 📜License

GPL-3.0 license

1.0版 使用 MIT许可

2.0版 更改为GPL v3许可

为了资源嗅探扩展有良好发展，希望使用猫抓源码的扩展仍然保持开源。
