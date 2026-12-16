/* 浏览器端到端测试：真实 Chromium 打开页面，批量嵌入封面并解压验证下载结果 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFileSync } = require('child_process');
const { chromium } = require('playwright');

const root = path.resolve(__dirname, '..');
const assets = path.join(__dirname, 'assets');
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.mp3': 'audio/mpeg',
};

let failures = 0;
function check(cond, msg) {
  if (!cond) { failures++; console.error('  FAIL: ' + msg); }
  else console.log('  ok: ' + msg);
}

function startServer() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const urlPath = decodeURIComponent(req.url.split('?')[0]);
      const filePath = path.join(root, urlPath === '/' ? 'index.html' : urlPath);
      if (!filePath.startsWith(root) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        res.writeHead(404); res.end('not found'); return;
      }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(filePath)] || 'application/octet-stream' });
      fs.createReadStream(filePath).pipe(res);
    });
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

(async () => {
  const server = await startServer();
  const port = server.address().port;
  const url = 'http://127.0.0.1:' + port + '/';
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'covertag-'));

  // 使用已下载的完整 Chromium（镜像只提供完整版，不含 headless shell）
  const chromePath = path.join(os.homedir(), '.cache/ms-playwright/chromium-1148/chrome-linux/chrome');
  const launchOpts = { args: ['--no-sandbox', '--disable-dev-shm-usage', '--use-gl=swiftshader'] };
  if (fs.existsSync(chromePath)) launchOpts.executablePath = chromePath;
  const browser = await chromium.launch(launchOpts);
  const context = await browser.newContext({ acceptDownloads: true, viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();

  const consoleErrors = [];
  page.on('console', (msg) => { if (msg.type() === 'error') consoleErrors.push(msg.text()); });
  page.on('pageerror', (err) => consoleErrors.push('pageerror: ' + err.message));

  console.log('=== 1. 加载页面 ===');
  await page.goto(url, { waitUntil: 'load' });
  check(await page.title() === '音乐封面嵌入', '页面标题正确');
  check(await page.locator('#runBtn').isDisabled(), '初始状态下按钮禁用');
  check(await page.locator('#dropzone').isVisible(), '拖放区可见');
  await page.screenshot({ path: path.join(outDir, '01-empty.png') });

  console.log('\n=== 2. 选择封面 ===');
  await page.locator('#coverInput').setInputFiles(path.join(assets, 'cover.png'));
  await page.waitForSelector('#coverInfo:not([hidden])');
  check(await page.locator('#coverPreview').isVisible(), '封面预览显示');
  const dims = await page.locator('#coverDims').textContent();
  check(/400 × 400/.test(dims) && /PNG/.test(dims), '封面信息: ' + dims);
  check(await page.locator('#runBtn').isDisabled(), '只有封面没有文件时按钮仍禁用');

  console.log('\n=== 3. 添加多个不同格式文件 ===');
  const files = ['sample.mp3', 'sample.flac', 'sample.m4a', 'sample.ogg', 'sample.opus', 'sample.wav', 'withcover.mp3']
    .map((f) => path.join(assets, f)).filter((f) => fs.existsSync(f));
  await page.locator('#filesInput').setInputFiles(files);
  await page.waitForFunction((n) => document.querySelectorAll('#fileList .file-item').length === n, files.length);
  check(await page.locator('#fileCount').textContent() === String(files.length), '文件计数 ' + files.length);
  // 等待元数据读取完成
  await page.waitForFunction(() => {
    const els = document.querySelectorAll('.file-sub');
    return Array.from(els).every((e) => e.textContent.includes('·'));
  });
  const subs = await page.locator('.file-sub').allTextContents();
  console.log('  文件列表:', subs.join(' | '));
  check(subs.some((s) => s.includes('测试标题')), '读取到内嵌标题元数据');
  // withcover.mp3 应显示已有封面缩略图
  await page.waitForFunction(() => document.querySelectorAll('.file-thumb.has-cover').length >= 1);
  check(await page.locator('.file-thumb.has-cover').count() >= 1, '已有封面文件的缩略图显示');
  await page.screenshot({ path: path.join(outDir, '02-ready.png') });
  check(!(await page.locator('#runBtn').isDisabled()), '封面+文件齐备后按钮可用');

  console.log('\n=== 4. 嵌入并下载 ZIP ===');
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 30000 }),
    page.locator('#runBtn').click(),
  ]);
  const zipName = download.suggestedFilename();
  const zipPath = path.join(outDir, zipName);
  await download.saveAs(zipPath);
  check(/\.zip$/.test(zipName), '下载文件为 ZIP: ' + zipName);
  await page.waitForFunction(() => document.querySelectorAll('.file-status.is-done').length === document.querySelectorAll('#fileList .file-item').length);
  const summary = await page.locator('#runSummary').textContent();
  console.log('  汇总:', summary);
  check(summary.includes('完成') && summary.includes(String(files.length)), '完成汇总正确');
  await page.screenshot({ path: path.join(outDir, '03-done.png') });

  // 解压验证
  const unzipDir = path.join(outDir, 'unzipped');
  fs.mkdirSync(unzipDir);
  execFileSync('unzip', ['-q', '-o', zipPath, '-d', unzipDir]);
  const unzipped = fs.readdirSync(unzipDir).sort();
  check(unzipped.length === files.length, 'ZIP 内文件数正确 (' + unzipped.length + ')');
  const CoverTag = require('../js/cover-tag.js');
  const coverPng = new Uint8Array(fs.readFileSync(path.join(assets, 'cover.png')));
  for (const f of unzipped) {
    const b = new Uint8Array(fs.readFileSync(path.join(unzipDir, f)));
    const meta = CoverTag.readMetadata(b);
    check(meta.cover && Buffer.compare(Buffer.from(meta.cover.data), Buffer.from(coverPng)) === 0, 'ZIP 内 ' + f + ' 封面正确');
  }
  // 用 ffprobe 验证 ZIP 里的每个文件都能被解析且带封面
  for (const f of unzipped) {
    const p = path.join(unzipDir, f);
    const raw = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type:stream_disposition=attached_pic', '-of', 'json', p]).toString();
    const j = JSON.parse(raw);
    const has = j.streams.some((s) => s.codec_type === 'video' && s.disposition && s.disposition.attached_pic === 1);
    check(has, 'ffprobe 识别 ' + f + ' 的封面');
  }

  console.log('\n=== 5. 交互：移除、清空、更换封面 ===');
  const firstCount = await page.locator('#fileList .file-item').count();
  await page.locator('.file-remove').first().click();
  check(await page.locator('#fileList .file-item').count() === firstCount - 1, '移除单个文件');
  await page.locator('#clearFilesBtn').click();
  check(await page.locator('#fileList .file-item').count() === 0, '清空列表');
  check(await page.locator('#dropzone').isVisible(), '清空后拖放区重新出现');
  check(await page.locator('#runBtn').isDisabled(), '清空后按钮禁用');
  // 更换封面为 JPEG 并验证 mime 识别
  await page.locator('#coverInput').setInputFiles(path.join(assets, 'cover.jpg'));
  await page.waitForFunction(() => document.querySelector('#coverDims').textContent.includes('JPEG'));
  check(true, '更换封面为 JPEG 并更新信息');
  // 单文件流程
  await page.locator('#filesInput').setInputFiles([path.join(assets, 'sample.flac')]);
  await page.waitForFunction(() => document.querySelectorAll('#fileList .file-item').length === 1);
  await page.waitForTimeout(300);
  const [dl2] = await Promise.all([
    page.waitForEvent('download', { timeout: 30000 }),
    page.locator('#runBtn').click(),
  ]);
  const zipPath2 = path.join(outDir, 'single.zip');
  await dl2.saveAs(zipPath2);
  const unzip2 = path.join(outDir, 'unzipped2');
  fs.mkdirSync(unzip2);
  execFileSync('unzip', ['-q', '-o', zipPath2, '-d', unzip2]);
  const meta2 = CoverTag.readMetadata(new Uint8Array(fs.readFileSync(path.join(unzip2, 'sample.flac'))));
  const coverJpg = new Uint8Array(fs.readFileSync(path.join(assets, 'cover.jpg')));
  check(meta2.cover && meta2.cover.mime === 'image/jpeg' && Buffer.compare(Buffer.from(meta2.cover.data), Buffer.from(coverJpg)) === 0, '单文件 FLAC 使用 JPEG 封面成功');

  console.log('\n=== 6. 主题切换与深色模式截图 ===');
  await page.locator('#themeToggle').click();
  const theme = await page.evaluate(() => document.documentElement.getAttribute('data-theme'));
  check(theme === 'dark' || theme === 'light', '切换后主题属性存在: ' + theme);
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.evaluate(() => document.documentElement.removeAttribute('data-theme'));
  await page.screenshot({ path: path.join(outDir, '04-dark.png') });
  await page.emulateMedia({ colorScheme: 'light' });

  console.log('\n=== 7. 移动端布局截图 ===');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload({ waitUntil: 'load' });
  await page.screenshot({ path: path.join(outDir, '05-mobile.png'), fullPage: true });
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  check(overflow <= 1, '移动端无横向溢出 (scrollWidth-clientWidth=' + overflow + ')');
  await page.setViewportSize({ width: 1280, height: 900 });

  console.log('\n=== 8. 不支持的文件与错误处理 ===');
  await page.reload({ waitUntil: 'load' });
  const badFile = path.join(outDir, 'not-audio.txt');
  fs.writeFileSync(badFile, 'this is not audio');
  await page.locator('#filesInput').setInputFiles([badFile]);
  await page.waitForTimeout(300);
  check(await page.locator('.toast').count() >= 1, '不支持的文件给出提示');
  // 改后缀伪装成 mp3 的文本文件
  const fakeMp3 = path.join(outDir, 'fake.mp3');
  fs.writeFileSync(fakeMp3, 'not really an mp3 file at all');
  await page.locator('#coverInput').setInputFiles(path.join(assets, 'cover.png'));
  await page.locator('#filesInput').setInputFiles([fakeMp3]);
  await page.waitForFunction(() => document.querySelectorAll('#fileList .file-item').length === 1);
  await page.waitForTimeout(400);
  const st = await page.locator('.file-status').textContent();
  check(st.includes('无法识别'), '伪装文件被标记为无法识别: ' + st);

  console.log('\n=== 9. 保存到文件夹（模拟目录句柄）===');
  await page.reload({ waitUntil: 'load' });
  await page.evaluate(() => {
    window.__written = {};
    window.__slowWrite = (ms) => new Promise((r) => setTimeout(r, ms));
    window.showDirectoryPicker = async () => ({
      queryPermission: async () => 'granted',
      requestPermission: async () => 'granted',
      getFileHandle: async (name) => ({
        createWritable: async () => ({
          write: async (data) => {
            const bytes = data instanceof Uint8Array ? data : (data.buffer ? new Uint8Array(data.buffer) : new Uint8Array(data));
            window.__written[name] = Array.from(bytes);
          },
          close: async () => {},
        }),
      }),
    });
  });
  await page.locator('#coverInput').setInputFiles(path.join(assets, 'cover.png'));
  await page.locator('#filesInput').setInputFiles([path.join(assets, 'sample.mp3'), path.join(assets, 'sample.flac')]);
  await page.waitForFunction(() => document.querySelectorAll('#fileList .file-item').length === 2);
  await page.waitForTimeout(300);
  await page.locator('input[name="mode"][value="folder"]').check();
  await page.locator('#runBtn').click();
  await page.waitForFunction(() => document.querySelectorAll('.file-status.is-done').length === 2, null, { timeout: 15000 });
  const written = await page.evaluate(() => Object.keys(window.__written));
  check(written.sort().join(',') === 'sample.flac,sample.mp3', '写入目录的文件: ' + written.join(', '));
  for (const name of written) {
    const bytes = new Uint8Array(await page.evaluate((n) => window.__written[n], name));
    const meta = CoverTag.readMetadata(bytes);
    check(meta.cover && meta.cover.data.length === coverPng.length, '文件夹模式 ' + name + ' 封面正确');
  }
  const folderSummary = await page.locator('#runSummary').textContent();
  check(folderSummary.includes('已写入所选文件夹'), '文件夹模式汇总: ' + folderSummary);

  console.log('\n=== 10. 逐个下载模式 ===');
  await page.reload({ waitUntil: 'load' });
  await page.locator('#coverInput').setInputFiles(path.join(assets, 'cover.png'));
  await page.locator('#filesInput').setInputFiles([path.join(assets, 'sample.ogg'), path.join(assets, 'sample.m4a')]);
  await page.waitForFunction(() => document.querySelectorAll('#fileList .file-item').length === 2);
  await page.waitForTimeout(300);
  await page.locator('input[name="mode"][value="each"]').check();
  const downloadPromises = [];
  page.on('download', (d) => downloadPromises.push(d));
  await page.locator('#runBtn').click();
  await page.waitForFunction(() => document.querySelectorAll('.file-status.is-done').length === 2, null, { timeout: 15000 });
  // 等待下载事件
  for (let i = 0; i < 40 && downloadPromises.length < 2; i++) await page.waitForTimeout(150);
  check(downloadPromises.length === 2, '逐个下载产生 2 个下载 (' + downloadPromises.length + ')');
  const eachDir = path.join(outDir, 'each');
  fs.mkdirSync(eachDir, { recursive: true });
  for (const d of downloadPromises) {
    const fname = d.suggestedFilename();
    const p = path.join(eachDir, fname);
    await d.saveAs(p);
    const meta = CoverTag.readMetadata(new Uint8Array(fs.readFileSync(p)));
    check(meta.cover && meta.cover.data.length === coverPng.length, '逐个下载 ' + fname + ' 封面正确');
  }
  const eachSummary = await page.locator('#runSummary').textContent();
  check(eachSummary.includes('逐个开始下载'), '逐个下载汇总: ' + eachSummary);

  console.log('\n=== 11. 控制台错误检查 ===');
  check(consoleErrors.length === 0, '无控制台错误' + (consoleErrors.length ? ': ' + consoleErrors.join(' || ') : ''));

  await browser.close();
  server.close();
  console.log('\n截图与下载位于: ' + outDir);
  console.log('==============================');
  console.log(failures === 0 ? '浏览器测试全部通过' : ('失败项: ' + failures));
  process.exit(failures === 0 ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
