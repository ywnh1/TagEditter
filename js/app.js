/* 音乐封面嵌入 - 界面逻辑 */
(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);

  const SUPPORTED_EXT = new Set(['mp3', 'flac', 'm4a', 'mp4', 'ogg', 'oga', 'opus', 'wav']);
  const FORMAT_LABEL = { mp3: 'MP3', flac: 'FLAC', m4a: 'M4A', ogg: 'OGG', opus: 'Opus', wav: 'WAV' };
  const IMAGE_RE = /\.(jpe?g|png|webp|gif|bmp)$/i;

  const state = {
    cover: null,          // { bytes, mime, name, width, height }
    coverUrl: null,
    files: [],            // { id, file, name, size, ext, format, existingCoverUrl, hasCover, status, message, el, ... }
    nextId: 1,
    running: false,
    dirHandle: null,
    folderSupported: typeof window.showDirectoryPicker === 'function',
  };

  // ---------- DOM ----------
  const coverDrop = $('coverDrop');
  const coverInput = $('coverInput');
  const coverEmpty = $('coverEmpty');
  const coverPreview = $('coverPreview');
  const coverImg = $('coverImg');
  const coverInfo = $('coverInfo');
  const coverName = $('coverName');
  const coverDims = $('coverDims');
  const coverChange = $('coverChange');
  const coverRemove = $('coverRemove');
  const filesInput = $('filesInput');
  const addFilesBtn = $('addFilesBtn');
  const clearFilesBtn = $('clearFilesBtn');
  const dropzone = $('dropzone');
  const dropzonePick = $('dropzonePick');
  const fileList = $('fileList');
  const fileCount = $('fileCount');
  const runBtn = $('runBtn');
  const runSummary = $('runSummary');
  const dragOverlay = $('dragOverlay');
  const toasts = $('toasts');
  const themeToggle = $('themeToggle');
  const folderOption = $('folderOption');
  const folderSub = $('folderSub');

  // ---------- 工具 ----------
  function formatSize(n) {
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
    return (n / 1024 / 1024).toFixed(2) + ' MB';
  }

  function extOf(name) {
    const i = name.lastIndexOf('.');
    return i < 0 ? '' : name.slice(i + 1).toLowerCase();
  }

  function toast(msg, kind) {
    const el = document.createElement('div');
    el.className = 'toast' + (kind ? ' is-' + kind : '');
    el.textContent = msg;
    toasts.appendChild(el);
    setTimeout(() => {
      el.style.transition = 'opacity .2s ease';
      el.style.opacity = '0';
      setTimeout(() => el.remove(), 220);
    }, 3600);
  }

  function setSummary(msg, kind) {
    runSummary.textContent = msg || '';
    runSummary.classList.toggle('is-ok', kind === 'ok');
    runSummary.classList.toggle('is-err', kind === 'err');
  }

  // ---------- 主题 ----------
  function applyTheme(theme) {
    if (theme === 'light' || theme === 'dark') {
      document.documentElement.setAttribute('data-theme', theme);
      try { localStorage.setItem('covertag-theme', theme); } catch (e) { /* ignore */ }
    } else {
      document.documentElement.removeAttribute('data-theme');
    }
  }
  try {
    const saved = localStorage.getItem('covertag-theme');
    if (saved === 'light' || saved === 'dark') applyTheme(saved);
  } catch (e) { /* ignore */ }
  themeToggle.addEventListener('click', () => {
    const current = document.documentElement.getAttribute('data-theme');
    let next;
    if (current === 'dark' || current === 'light') {
      next = current === 'dark' ? 'light' : 'dark';
    } else {
      next = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'light' : 'dark';
    }
    applyTheme(next);
  });

  // ---------- 封面 ----------
  async function setCoverFromFile(file) {
    if (!file) return;
    if (!/^image\//.test(file.type) && !IMAGE_RE.test(file.name)) {
      toast('请选择图片文件作为封面', 'warn');
      return;
    }
    try {
      let bytes = new Uint8Array(await file.arrayBuffer());
      if (!bytes.length) { toast('图片文件为空', 'err'); return; }
      let mime = CoverTag.sniffImageMime(bytes);
      // 网易云等播放器不支持 APIC/covr 内的 WebP/GIF/BMP，统一转成 JPEG；过大的图缩到 1500px
      const needsConvert = mime !== 'image/jpeg' && mime !== 'image/png';
      const rawUrl = URL.createObjectURL(file);
      const rawDims = await loadImageDims(rawUrl).catch(() => null);
      const tooBig = rawDims && Math.max(rawDims.w, rawDims.h) > 1500;
      if (needsConvert || tooBig) {
        const bitmap = await createImageBitmap(new Blob([bytes], { type: mime }));
        const scale = 1500 / Math.max(bitmap.width, bitmap.height);
        const w = tooBig ? Math.max(1, Math.round(bitmap.width * scale)) : bitmap.width;
        const h = tooBig ? Math.max(1, Math.round(bitmap.height * scale)) : bitmap.height;
        const canvas = document.createElement('canvas');
        canvas.width = w; canvas.height = h;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#ffffff';
        if (needsConvert) ctx.fillRect(0, 0, w, h);
        ctx.drawImage(bitmap, 0, 0, w, h);
        const outType = needsConvert ? 'image/jpeg' : (mime === 'image/png' ? 'image/png' : 'image/jpeg');
        const blob = await new Promise((r) => canvas.toBlob(r, outType, 0.92));
        if (!blob) throw new Error('图片转换失败');
        bytes = new Uint8Array(await blob.arrayBuffer());
        mime = outType;
      }
      const url = URL.createObjectURL(new Blob([bytes], { type: mime }));
      URL.revokeObjectURL(rawUrl);
      const dims = await loadImageDims(url).catch(() => null);
      if (state.coverUrl) URL.revokeObjectURL(state.coverUrl);
      state.coverUrl = url;
      state.cover = { bytes, mime, name: file.name, width: dims && dims.w, height: dims && dims.h };
      renderCover();
      updateRunButton();
    } catch (e) {
      toast('读取封面失败：' + e.message, 'err');
    }
  }

  function loadImageDims(url) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve({ w: img.naturalWidth, h: img.naturalHeight });
      img.onerror = () => reject(new Error('无法解码图片'));
      img.src = url;
    });
  }

  function clearCover() {
    if (state.coverUrl) URL.revokeObjectURL(state.coverUrl);
    state.cover = null;
    state.coverUrl = null;
    coverInput.value = '';
    renderCover();
    updateRunButton();
  }

  function renderCover() {
    const has = !!state.cover;
    coverEmpty.hidden = has;
    coverPreview.hidden = !has;
    coverInfo.hidden = !has;
    coverDrop.classList.toggle('has-image', has);
    if (has) {
      coverImg.src = state.coverUrl;
      coverImg.alt = '封面预览：' + state.cover.name;
      coverName.textContent = state.cover.name;
      const sizeText = formatSize(state.cover.bytes.length);
      const dimText = state.cover.width ? state.cover.width + ' × ' + state.cover.height + ' px' : '';
      const mimeText = state.cover.mime.replace('image/', '').toUpperCase();
      coverDims.textContent = [dimText, mimeText, sizeText].filter(Boolean).join(' · ');
    } else {
      coverImg.removeAttribute('src');
    }
  }

  coverDrop.addEventListener('click', () => coverInput.click());
  coverDrop.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); coverInput.click(); }
  });
  coverInput.addEventListener('change', () => {
    const f = coverInput.files && coverInput.files[0];
    if (f) setCoverFromFile(f);
    coverInput.value = '';
  });
  coverChange.addEventListener('click', (e) => { e.stopPropagation(); coverInput.click(); });
  coverRemove.addEventListener('click', (e) => { e.stopPropagation(); clearCover(); });

  // 封面区拖放（阻止冒泡到全局拖放）
  coverDrop.addEventListener('dragover', (e) => {
    if (!hasFiles(e.dataTransfer)) return;
    e.preventDefault();
    e.stopPropagation();
    coverDrop.classList.add('drag-over');
  });
  coverDrop.addEventListener('dragleave', (e) => {
    e.stopPropagation();
    coverDrop.classList.remove('drag-over');
  });
  coverDrop.addEventListener('drop', (e) => {
    if (!hasFiles(e.dataTransfer)) return;
    e.preventDefault();
    e.stopPropagation();
    coverDrop.classList.remove('drag-over');
    hideOverlay();
    const imgs = filesFromDataTransfer(e.dataTransfer).filter((f) => /^image\//.test(f.type) || IMAGE_RE.test(f.name));
    if (imgs.length) setCoverFromFile(imgs[0]);
  });

  // ---------- 文件列表 ----------
  function isSupportedFile(file) {
    return SUPPORTED_EXT.has(extOf(file.name));
  }

  function addFiles(fileListLike) {
    const incoming = Array.from(fileListLike || []);
    const supported = [];
    const rejected = [];
    for (const f of incoming) {
      if (isSupportedFile(f)) supported.push(f);
      else rejected.push(f.name);
    }
    if (!supported.length) {
      if (incoming.length) toast('没有可识别的音频文件（支持 MP3、FLAC、M4A、OGG、Opus、WAV）', 'warn');
      return;
    }
    if (rejected.length) {
      toast('已跳过 ' + rejected.length + ' 个不支持的文件：' + rejected.slice(0, 3).join('、') + (rejected.length > 3 ? ' 等' : ''), 'warn');
    }
    const existingKeys = new Set(state.files.map((f) => f.name + '|' + f.size + '|' + f.file.lastModified));
    let added = 0;
    for (const file of supported) {
      const key = file.name + '|' + file.size + '|' + file.lastModified;
      if (existingKeys.has(key)) continue;
      existingKeys.add(key);
      const item = {
        id: state.nextId++,
        file,
        name: file.name,
        size: file.size,
        ext: extOf(file.name),
        format: null,
        hasCover: false,
        coverUrl: null,
        title: '',
        artist: '',
        status: 'pending', // pending | working | done | error
        message: '',
        el: null,
      };
      state.files.push(item);
      createFileItemEl(item);
      added++;
    }
    renderFileList();
    updateRunButton();
    // 异步读取元数据（串行队列，避免大文件一次性占满内存）
    for (const item of state.files) {
      if (item.status === 'pending' && !item.metaLoaded && !item.metaLoading) queueMetadata(item);
    }
    if (added === 0 && supported.length) toast('这些文件已经在列表里了', 'warn');
  }

  const metaQueue = [];
  let metaBusy = false;
  function queueMetadata(item) {
    item.metaLoading = true;
    metaQueue.push(item);
    pumpMetaQueue();
  }
  async function pumpMetaQueue() {
    if (metaBusy) return;
    metaBusy = true;
    while (metaQueue.length) {
      const item = metaQueue.shift();
      if (!state.files.includes(item)) continue;
      try {
        const buf = new Uint8Array(await item.file.arrayBuffer());
        const meta = CoverTag.readMetadata(buf);
        item.metaLoaded = true;
        item.format = meta.format;
        item.title = meta.title || '';
        item.artist = meta.artist || '';
        if (meta.cover && meta.cover.data && meta.cover.data.length) {
          item.hasCover = true;
          const blob = new Blob([meta.cover.data], { type: meta.cover.mime });
          item.coverUrl = URL.createObjectURL(blob);
        }
        if (!meta.format) {
          item.unreadable = true;
          if (!state.running) {
            item.status = 'error';
            item.message = '无法识别的音频内容';
          }
        }
      } catch (e) {
        item.status = 'error';
        item.message = '读取失败';
      }
      item.metaLoading = false;
      updateFileItemEl(item);
    }
    metaBusy = false;
  }

  function createFileItemEl(item) {
    const li = document.createElement('li');
    li.className = 'file-item';
    li.dataset.id = String(item.id);

    const thumb = document.createElement('div');
    thumb.className = 'file-thumb';
    thumb.textContent = (FORMAT_LABEL[item.ext] || (item.ext || '?').toUpperCase()).slice(0, 4);

    const main = document.createElement('div');
    main.className = 'file-main';
    const nameEl = document.createElement('div');
    nameEl.className = 'file-name';
    nameEl.textContent = item.name;
    nameEl.title = item.name;
    const subEl = document.createElement('div');
    subEl.className = 'file-sub';
    main.append(nameEl, subEl);

    const statusEl = document.createElement('span');
    statusEl.className = 'file-status';

    const removeBtn = document.createElement('button');
    removeBtn.className = 'file-remove';
    removeBtn.type = 'button';
    removeBtn.setAttribute('aria-label', '移除 ' + item.name);
    removeBtn.title = '移除';
    removeBtn.innerHTML = '<svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';
    removeBtn.addEventListener('click', () => removeFile(item));

    li.append(thumb, main, statusEl, removeBtn);
    item.el = { li, thumb, subEl, statusEl, removeBtn };
    fileList.appendChild(li);
    updateFileItemEl(item);
  }

  function updateFileItemEl(item) {
    const el = item.el;
    if (!el) return;
    const label = FORMAT_LABEL[item.format || item.ext] || (item.format || item.ext || '').toUpperCase();
    // 缩略图
    if (item.hasCover && item.coverUrl) {
      el.thumb.innerHTML = '';
      const img = document.createElement('img');
      img.src = item.coverUrl;
      img.alt = '';
      el.thumb.appendChild(img);
      el.thumb.classList.add('has-cover');
      el.thumb.title = '当前已有封面';
    } else {
      el.thumb.textContent = label.slice(0, 4);
      el.thumb.classList.remove('has-cover');
      el.thumb.title = '';
    }
    // 副标题：格式 · 大小 · 标题/艺术家信息
    const parts = [];
    if (label) parts.push(label);
    parts.push(formatSize(item.size));
    const tagText = [item.artist, item.title].filter(Boolean).join(' - ');
    const subText = parts.join(' · ') + (tagText ? ' · ' + tagText : '');
    el.subEl.textContent = subText;
    el.subEl.title = subText;

    // 状态
    const statusEl = el.statusEl;
    statusEl.className = 'file-status';
    statusEl.innerHTML = '';
    if (item.status === 'pending') {
      statusEl.classList.add('is-pending');
      statusEl.textContent = item.hasCover ? '已有封面' : (item.metaLoaded ? '暂无封面' : '读取中…');
    } else if (item.status === 'working') {
      statusEl.classList.add('is-working');
      statusEl.innerHTML = '<span class="spinner" aria-hidden="true"></span>处理中';
    } else if (item.status === 'done') {
      statusEl.classList.add('is-done');
      statusEl.textContent = '已嵌入';
      statusEl.title = item.message || '';
    } else if (item.status === 'error') {
      statusEl.classList.add('is-error');
      statusEl.textContent = item.message || '失败';
      statusEl.title = item.message || '';
    }
    el.removeBtn.disabled = state.running;
  }

  function removeFile(item) {
    if (state.running) return;
    const idx = state.files.indexOf(item);
    if (idx < 0) return;
    state.files.splice(idx, 1);
    if (item.coverUrl) URL.revokeObjectURL(item.coverUrl);
    if (item.el) item.el.li.remove();
    renderFileList();
    updateRunButton();
    // 状态被移除后重置汇总
    if (!state.files.length) setSummary('');
  }

  function renderFileList() {
    const n = state.files.length;
    fileCount.textContent = String(n);
    fileList.hidden = n === 0;
    dropzone.hidden = n > 0;
    clearFilesBtn.disabled = n === 0 || state.running;
    // 正在处理时不能添加/移除
    addFilesBtn.disabled = state.running;
    dropzonePick.disabled = state.running;
  }

  function clearFiles() {
    if (state.running) return;
    for (const item of state.files) {
      if (item.coverUrl) URL.revokeObjectURL(item.coverUrl);
    }
    state.files = [];
    fileList.innerHTML = '';
    metaQueue.length = 0;
    renderFileList();
    updateRunButton();
    setSummary('');
  }

  filesInput.addEventListener('change', () => {
    addFiles(filesInput.files);
    filesInput.value = '';
  });
  addFilesBtn.addEventListener('click', () => filesInput.click());
  dropzonePick.addEventListener('click', () => filesInput.click());
  clearFilesBtn.addEventListener('click', clearFiles);

  // ---------- 拖放（页面级） ----------
  let dragDepth = 0;
  function hasFiles(dt) {
    if (!dt || !dt.types) return false;
    for (let i = 0; i < dt.types.length; i++) if (dt.types[i] === 'Files') return true;
    return false;
  }
  function filesFromDataTransfer(dt) {
    return dt && dt.files ? Array.from(dt.files) : [];
  }
  function showOverlay() { dragOverlay.hidden = false; }
  function hideOverlay() { dragDepth = 0; dragOverlay.hidden = true; dropzone.classList.remove('drag-over'); }

  window.addEventListener('dragenter', (e) => {
    if (!hasFiles(e.dataTransfer)) return;
    e.preventDefault();
    dragDepth++;
    if (!e.target.closest || !e.target.closest('#coverDrop')) showOverlay();
  });
  window.addEventListener('dragover', (e) => {
    if (!hasFiles(e.dataTransfer)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  });
  window.addEventListener('dragleave', (e) => {
    if (!hasFiles(e.dataTransfer)) return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) hideOverlay();
  });
  window.addEventListener('drop', (e) => {
    if (!hasFiles(e.dataTransfer)) return;
    e.preventDefault();
    hideOverlay();
    if (state.running) { toast('正在处理中，请稍候', 'warn'); return; }
    const incoming = filesFromDataTransfer(e.dataTransfer);
    const images = incoming.filter((f) => /^image\//.test(f.type) || IMAGE_RE.test(f.name));
    const audios = incoming.filter((f) => !images.includes(f));
    if (images.length) setCoverFromFile(images[0]);
    if (audios.length) addFiles(audios);
  });

  // ---------- 保存方式 ----------
  function getMode() {
    const el = document.querySelector('input[name="mode"]:checked');
    return el ? el.value : 'zip';
  }

  function updateRunButton() {
    const ready = !!state.cover && state.files.length > 0 && !state.running;
    runBtn.disabled = !ready;
    if (!folderOption.classList.contains('is-disabled')) {
      folderOption.title = '';
    }
  }

  if (!state.folderSupported) {
    const radio = folderOption.querySelector('input[type="radio"]');
    radio.disabled = true;
    folderOption.classList.add('is-disabled');
    folderSub.textContent = '当前浏览器不支持，请使用 ZIP 方式（Chrome、Edge 等桌面浏览器支持）';
    folderOption.title = '当前浏览器不支持直接写入文件夹';
  }

  async function pickDirectory() {
    if (!state.folderSupported) throw new Error('浏览器不支持文件夹写入');
    const handle = await window.showDirectoryPicker({ mode: 'readwrite' });
    let perm = 'granted';
    if (handle.queryPermission) {
      perm = await handle.queryPermission({ mode: 'readwrite' });
      if (perm !== 'granted' && handle.requestPermission) {
        perm = await handle.requestPermission({ mode: 'readwrite' });
      }
    }
    if (perm !== 'granted') throw new Error('没有获得文件夹写入权限');
    return handle;
  }

  // ---------- 处理流程 ----------
  function triggerDownload(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  }

  function timestampName() {
    const d = new Date();
    const p = (n) => String(n).padStart(2, '0');
    return '音乐封面_' + d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes()) + '.zip';
  }

  async function run() {
    if (state.running) return;
    if (!state.cover) { toast('请先选择封面图片', 'warn'); return; }
    if (!state.files.length) return;
    const mode = getMode();

    state.running = true;
    updateRunButton();
    renderFileList();
    setSummary('');
    for (const item of state.files) {
      if (item.unreadable) {
        item.status = 'error';
        item.message = '无法识别的音频内容';
      } else {
        item.status = 'pending';
        item.message = '';
      }
      updateFileItemEl(item);
    }

    let dirHandle = null;
    try {
      if (mode === 'folder') {
        dirHandle = await pickDirectory();
      }
    } catch (e) {
      state.running = false;
      updateRunButton();
      renderFileList();
      if (e && e.name === 'AbortError') {
        toast('已取消选择文件夹', 'warn');
      } else {
        toast('无法写入文件夹：' + (e && e.message ? e.message : e), 'err');
      }
      return;
    }

    const cover = { mime: state.cover.mime, data: state.cover.bytes };
    const entries = [];
    let okCount = 0, failCount = 0;
    const total = state.files.length;

    for (let i = 0; i < state.files.length; i++) {
      const item = state.files[i];
      // 跳过读取阶段已判定无法识别的文件
      if (item.unreadable) {
        item.status = 'error';
        item.message = '无法识别的音频内容';
        failCount++;
        updateFileItemEl(item);
        continue;
      }
      item.status = 'working';
      updateFileItemEl(item);
      await tick();

      try {
        const buf = new Uint8Array(await item.file.arrayBuffer());
        const res = CoverTag.embedCover(buf, cover);
        item.status = 'done';
        item.message = '';
        item.hasCover = true;
        if (item.coverUrl) URL.revokeObjectURL(item.coverUrl);
        item.coverUrl = URL.createObjectURL(new Blob([cover.data], { type: cover.mime }));
        okCount++;
        const outName = item.name;
        if (mode === 'zip') {
          entries.push({ name: outName, data: res.data });
        } else if (mode === 'folder') {
          const fh = await dirHandle.getFileHandle(outName, { create: true });
          const w = await fh.createWritable();
          await w.write(res.data);
          await w.close();
        } else {
          triggerDownload(new Blob([res.data], { type: item.file.type || 'application/octet-stream' }), outName);
          await sleep(180);
        }
      } catch (e) {
        item.status = 'error';
        item.message = '处理失败';
        console.error('处理失败:', item.name, e);
        failCount++;
      }
      updateFileItemEl(item);
      setSummary('正在处理 ' + (i + 1) + ' / ' + total + '…');
      await tick();
    }

    if (mode === 'zip' && entries.length) {
      try {
        setSummary('正在打包 ' + entries.length + ' 个文件…');
        await tick();
        const zipBytes = SimpleZip.createZip(entries);
        const blob = new Blob([zipBytes], { type: 'application/zip' });
        triggerDownload(blob, timestampName());
      } catch (e) {
        failCount += entries.length;
        okCount -= entries.length;
        toast('打包 ZIP 失败：' + e.message, 'err');
      }
    }

    state.running = false;
    updateRunButton();
    renderFileList();
    for (const item of state.files) updateFileItemEl(item);

    if (failCount === 0) {
      setSummary('完成：' + okCount + ' 个文件已嵌入封面' +
        (mode === 'zip' ? '，ZIP 已开始下载' : mode === 'folder' ? '，已写入所选文件夹' : '，已逐个开始下载'), 'ok');
      toast('全部完成，共 ' + okCount + ' 个文件', 'ok');
    } else if (okCount > 0) {
      setSummary('完成 ' + okCount + ' 个，失败 ' + failCount + ' 个，详情见文件列表', 'err');
      toast(okCount + ' 个成功，' + failCount + ' 个失败', 'warn');
    } else {
      setSummary('全部失败（' + failCount + ' 个），请检查文件格式', 'err');
      toast('处理失败，请查看文件列表中的错误信息', 'err');
    }
  }

  function tick() { return new Promise((r) => setTimeout(r, 0)); }
  function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

  runBtn.addEventListener('click', run);

  // 处理期间离开页面提醒
  window.addEventListener('beforeunload', (e) => {
    if (state.running) { e.preventDefault(); e.returnValue = ''; }
  });

  // 初始化
  renderCover();
  renderFileList();
  updateRunButton();
})();
