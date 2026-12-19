# 音乐封面嵌入

[![Deploy to GitHub Pages](https://github.com/ywnh1/TagEditter/actions/workflows/pages.yml/badge.svg)](https://github.com/ywnh1/TagEditter/actions/workflows/pages.yml)

在线使用：**https://ywnh1.github.io/TagEditter/**

浏览器里使用的批量封面嵌入工具：选一张封面图片，把多个音乐文件的封面一次写好，全程在本机完成，文件不会上传到任何服务器。

![界面截图](docs/screenshot-done.png)

## 使用方法

直接在线打开上面的链接，或下载本仓库后双击 `index.html`（也可以放到任意静态服务器）。无需安装、无需联网。

1. 左侧点击封面框选择一张图片（支持 JPG、PNG、WebP、GIF、BMP），也可以把图片拖进去。
2. 右侧添加或拖入音乐文件，可以一次选多个。
3. 选择保存方式：
   - **打包为 ZIP 下载**（默认）：所有处理后的文件打成一个压缩包下载；
   - **保存到文件夹**：选择电脑上的一个文件夹，直接把结果写进去（需要 Chrome / Edge 等支持文件系统访问的桌面浏览器）；
   - **逐个下载**：每个文件单独触发浏览器下载。
4. 点击「嵌入封面并保存」。

补充说明：

- 已有封面的文件会被新封面替换，不会叠加；
- 列表里会显示每个文件是否已有封面，处理过程中的状态（读取中 / 处理中 / 已嵌入 / 失败）都会实时更新；
- 读取到标题 / 艺术家信息的文件会在文件名下方显示；
- 右上角按钮切换浅色 / 深色外观，默认跟随系统；
- 不支持或伪装成音频的文件会被标记为「无法识别的音频内容」，不影响其它文件的处理。

## 支持格式

| 格式 | 写入方式 |
| --- | --- |
| MP3 | ID3v2.3 `APIC` 帧（无 ID3 的裸 MP3 会新建标签；ID3v1 标题信息保留可读） |
| FLAC | 标准 `PICTURE`(type 6) 元数据块（清理旧 PICTURE / PADDING 块与注释里的重复封面） |
| M4A / MP4 | `moov > udta > meta > ilst > covr` atom，自动修正 chunk 偏移 |
| OGG（Vorbis） | `METADATA_BLOCK_PICTURE` 注释，重写头信息页并重新计算 Ogg CRC |
| Opus（.opus） | 同 OGG，保留 OpusTags 头部 |
| WAV | 追加 `ID3 ` chunk（RIFF 长度同步更新） |

所有格式都会保留原有的标题、艺术家、专辑等元数据；每种格式的测试都验证过解码后的音频 PCM 与处理前完全一致。

## 浏览器兼容

- Chrome / Edge / Firefox / Safari 新版均可使用（ZIP 与逐个下载模式）；
- 「保存到文件夹」依赖 File System Access API，目前桌面 Chrome / Edge 支持，其他浏览器会自动禁用该选项并给出提示。

## 文件结构

```
index.html          页面
css/styles.css      样式（浅色 / 深色双主题）
js/cover-tag.js     封面读写引擎（纯 JS，无依赖）
js/zip.js           极简 ZIP 打包器（store 模式）
js/app.js           界面逻辑
tests/              自动化测试脚本
```

`js/cover-tag.js` 也可以单独在 Node.js 中 `require` 使用：

```js
const CoverTag = require('./js/cover-tag.js');
const fs = require('fs');
const src = new Uint8Array(fs.readFileSync('song.mp3'));
const cover = new Uint8Array(fs.readFileSync('cover.jpg'));
const meta = CoverTag.readMetadata(src);                  // { format, title, artist, album, cover }
const { data } = CoverTag.embedCover(src, { mime: 'image/jpeg', data: cover });
fs.writeFileSync('song_with_cover.mp3', data);
```

## 运行测试

测试需要 Node.js 与 ffmpeg / ffprobe（用于生成样本和校验）。浏览器测试另外需要 Playwright 与 Chromium。

```bash
npm test              # 依次运行 run.js 与 edge.js
npm run test:browser  # 真实 Chromium 端到端测试（需先运行 npm test 生成样本）
```

浏览器测试默认使用 Playwright 自带的 Chromium（`npx playwright install chromium`），也可以用环境变量 `CHROME_PATH` 指定本机已有的 Chromium 可执行文件。

## 开源协议

[MIT](LICENSE)

## 已知限制

- MP3 标签以 ID3v2.3 写出；APEv2、WMA、AIFF 等其他格式暂不支持；
- 封面图片以 JPEG/PNG 写入，WebP/GIF/BMP 会自动转成 JPEG，超过 1500 px 的图会等比缩小；
- 同一张封面写入全部文件，暂不支持为不同文件指定不同封面。
