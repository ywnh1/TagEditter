/* 边界情况测试：裸 MP3、ID3v1、已有封面覆盖、大封面跨页、多流 OGG */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const CoverTag = require('../js/cover-tag.js');

const dir = path.join(__dirname, 'assets');
fs.mkdirSync(dir, { recursive: true });
const run = (cmd, args) => execFileSync(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });

function check(cond, msg) {
  if (!cond) { failures++; console.error('  FAIL: ' + msg); }
  else console.log('  ok: ' + msg);
}
let failures = 0;
function audioMd5(file) {
  return run('ffmpeg', ['-v', 'error', '-i', file, '-map', '0:a:0', '-f', 'md5', '-']).toString().trim();
}
function ffprobeHasCover(file) {
  const out = run('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type:stream_disposition=attached_pic', '-of', 'json', file]).toString();
  const j = JSON.parse(out);
  return j.streams.some((s) => s.codec_type === 'video' && s.disposition && s.disposition.attached_pic === 1);
}

const png = new Uint8Array(fs.readFileSync(path.join(dir, 'cover.png')));
const jpg = new Uint8Array(fs.readFileSync(path.join(dir, 'cover.jpg')));

// 生成一张大 PNG（约 300KB+，噪声图，确保跨多个 OGG 页）
const bigPng = path.join(dir, 'big.png');
run('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'nullsrc=s=900x900,geq=random(1)*255:128:128', '-frames:v', '1', bigPng]);
const bigBytes = new Uint8Array(fs.readFileSync(bigPng));
console.log('大封面 PNG 大小:', bigBytes.length);

// ---------- 1. 裸 MP3（无任何 ID3） ----------
console.log('\n=== 裸 MP3（无 ID3）===');
{
  const f = path.join(dir, 'bare.mp3');
  run('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=frequency=330:duration=2', '-c:a', 'libmp3lame', '-b:a', '128k', '-write_id3v2', '0', '-write_xing', '0', f]);
  const rawBuf = new Uint8Array(fs.readFileSync(f));
  // ffmpeg 的 mp3 muxer 总会写一个 ID3v2 头（至少含 TSSE），这里手动剥掉以得到真正裸 MP3
  const stripId3 = require('./helpers').stripId3v2;
  const buf = stripId3(rawBuf);
  check(buf[0] !== 0x49 && buf.length < rawBuf.length, '样本确实无 ID3 头');
  check(CoverTag.detectFormat(buf) === 'mp3', '探测为 mp3');
  const md5 = audioMd5(f);
  const res = CoverTag.embedCover(buf, { mime: 'image/jpeg', data: jpg });
  const out = path.join(dir, 'bare_out.mp3');
  fs.writeFileSync(out, res.data);
  const meta = CoverTag.readMetadata(res.data);
  check(meta.cover && meta.cover.data.length === jpg.length, '写入后可读回封面');
  check(audioMd5(out) === md5, '音频 PCM 一致');
  check(ffprobeHasCover(out), 'ffprobe 识别封面');
}

// ---------- 2. 带 ID3v1 尾部的 MP3 ----------
console.log('\n=== 带 ID3v1 的 MP3 ===');
{
  const f = path.join(dir, 'v1.mp3');
  run('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=frequency=330:duration=2', '-c:a', 'libmp3lame', '-b:a', '128k', '-id3v2_version', '0', '-write_id3v1', '1', '-metadata', 'title=ID3v1 标题', '-metadata', 'artist=V1 艺术家', f]);
  const helpers = require('./helpers');
  const bodyBuf = helpers.stripId3v2(new Uint8Array(fs.readFileSync(f)));
  const v1 = new Uint8Array(128);
  v1.set(Buffer.from('TAG', 'latin1'), 0);
  v1.set(Buffer.from('ID3v1 Title', 'latin1'), 3);
  v1.set(Buffer.from('V1 Artist', 'latin1'), 33);
  v1.set(Buffer.from('V1 Album', 'latin1'), 63);
  v1[125] = 0; v1[126] = 7; // track
  v1[127] = 0;
  const buf = new Uint8Array(bodyBuf.length + 128);
  buf.set(bodyBuf, 0); buf.set(v1, bodyBuf.length);
  const tail = buf.subarray(buf.length - 128, buf.length - 125);
  check(String.fromCharCode(...tail) === 'TAG', '存在 ID3v1 尾部');
  const md5 = audioMd5(f);
  const res = CoverTag.embedCover(buf, { mime: 'image/jpeg', data: jpg });
  const out = path.join(dir, 'v1_out.mp3');
  fs.writeFileSync(out, res.data);
  const meta = CoverTag.readMetadata(res.data);
  check(meta.cover && meta.cover.data.length === jpg.length, '封面写入成功');
  check(meta.title === 'ID3v1 Title', 'ID3v1 标题保留: ' + JSON.stringify(meta.title));
  check(meta.artist === 'V1 Artist', 'ID3v1 艺术家保留');
  // 新写的 ID3v2 标签不含 TIT2/TPE1，读取应回退到 ID3v1；再写一次不应破坏 ID3v1
  const res2 = CoverTag.embedCover(res.data, { mime: 'image/png', data: png });
  const meta2 = CoverTag.readMetadata(res2.data);
  check(meta2.title === 'ID3v1 Title' && meta2.cover && meta2.cover.data.length === png.length, '重复嵌入后 ID3v1 与封面均正常');
  check(audioMd5(out) === md5, '音频 PCM 一致');
}

// ---------- 3. MP3 已有 ID3v2.3 封面（ffmpeg 生成）→ 覆盖替换 ----------
console.log('\n=== 已有封面的 MP3（覆盖替换）===');
{
  const f = path.join(dir, 'withcover.mp3');
  run('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=frequency=330:duration=2', '-i', path.join(dir, 'cover.png'), '-map', '0:a', '-map', '1:v', '-c:a', 'libmp3lame', '-b:a', '128k', '-c:v', 'png', '-disposition:v', 'attached_pic', '-id3v2_version', '3', '-metadata', 'title=有封面', f]);
  const buf = new Uint8Array(fs.readFileSync(f));
  const before = CoverTag.readMetadata(buf);
  check(before.cover && before.cover.data.length === png.length, '读到已有封面 (' + (before.cover ? before.cover.data.length : 0) + ')');
  const md5 = audioMd5(f);
  const res = CoverTag.embedCover(buf, { mime: 'image/jpeg', data: jpg });
  const out = path.join(dir, 'withcover_out.mp3');
  fs.writeFileSync(out, res.data);
  const meta = CoverTag.readMetadata(res.data);
  check(meta.cover && Buffer.compare(Buffer.from(meta.cover.data), Buffer.from(jpg)) === 0, '封面已替换为新的 JPEG');
  check(meta.title === '有封面', '标题保留');
  check(audioMd5(out) === md5, '音频 PCM 一致');
  check(ffprobeHasCover(out), 'ffprobe 识别新封面');
  // 反复替换 3 次，确认不累积
  let cur = res.data;
  for (let i = 0; i < 3; i++) cur = CoverTag.embedCover(cur, { mime: i % 2 ? 'image/jpeg' : 'image/png', data: i % 2 ? jpg : png }).data;
  const sizes = CoverTag.readMetadata(cur);
  check(sizes.cover && Buffer.compare(Buffer.from(sizes.cover.data), Buffer.from(png)) === 0, '多次替换后封面为最后一次写入的 PNG');
  check(cur.length < buf.length + jpg.length + png.length + 4096, '体积未累积膨胀 (' + cur.length + ')');
}

// ---------- 4. 已有封面的 FLAC / M4A / OGG（ffmpeg 生成）----------
for (const spec of [
  { ext: 'flac', args: ['-c:a', 'flac', '-c:v', 'png', '-disposition:v', 'attached_pic'] },
  { ext: 'm4a', args: ['-c:a', 'aac', '-b:a', '96k', '-c:v', 'png', '-disposition:v', 'attached_pic'] },
  { ext: 'ogg', args: ['-c:a', 'libvorbis', '-q:a', '4', '-c:v', 'png', '-disposition:v', 'attached_pic'] },
]) {
  console.log('\n=== 已有封面的 ' + spec.ext.toUpperCase() + '（覆盖替换）===');
  const f = path.join(dir, 'withcover.' + spec.ext);
  let buf;
  try {
    run('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2', '-i', path.join(dir, 'cover.png'), '-map', '0:a', '-map', '1:v', ...spec.args, '-metadata', 'title=已有封面', f]);
    buf = new Uint8Array(fs.readFileSync(f));
  } catch (e) {
    console.log('  (ffmpeg 无法直接生成带封面的 ' + spec.ext + '，改为用引擎先写入 PNG 作为已有封面)');
    const base = path.join(dir, 'sample.' + spec.ext);
    buf = CoverTag.embedCover(new Uint8Array(fs.readFileSync(base)), { mime: 'image/png', data: png }).data;
    fs.writeFileSync(f, buf);
  }
  const before = CoverTag.readMetadata(buf);
  check(before.cover && before.cover.data.length === png.length, '读到 ffmpeg 写入的封面 (' + (before.cover ? before.cover.data.length : 0) + ')');
  const md5 = audioMd5(f);
  const res = CoverTag.embedCover(buf, { mime: 'image/jpeg', data: jpg });
  const out = path.join(dir, 'withcover_out.' + spec.ext);
  fs.writeFileSync(out, res.data);
  const meta = CoverTag.readMetadata(res.data);
  check(meta.cover && Buffer.compare(Buffer.from(meta.cover.data), Buffer.from(jpg)) === 0, '封面已替换为 JPEG');
  check(meta.title === '已有封面' || meta.title === '测试标题 Test Song', '标题保留: ' + JSON.stringify(meta.title));
  check(audioMd5(out) === md5, '音频 PCM 一致');
  check(ffprobeHasCover(out), 'ffprobe 识别新封面');
  const res2 = CoverTag.embedCover(res.data, { mime: 'image/png', data: png });
  const meta2 = CoverTag.readMetadata(res2.data);
  check(meta2.cover && Buffer.compare(Buffer.from(meta2.cover.data), Buffer.from(png)) === 0, '二次替换封面为 PNG');
  check(meta2.cover && meta2.cover.mime === 'image/png', 'MIME 正确: ' + (meta2.cover && meta2.cover.mime));
}

// ---------- 5. 大封面（跨多个 OGG 页）----------
console.log('\n=== 大封面（' + bigBytes.length + ' 字节）跨页 OGG/Opus ===');
for (const ext of ['ogg', 'opus']) {
  const f = path.join(dir, 'sample.' + ext);
  const buf = new Uint8Array(fs.readFileSync(f));
  const md5 = audioMd5(f);
  const res = CoverTag.embedCover(buf, { mime: 'image/png', data: bigBytes });
  const out = path.join(dir, 'big_' + ext + '.' + ext);
  fs.writeFileSync(out, res.data);
  const meta = CoverTag.readMetadata(res.data);
  check(meta.cover && Buffer.compare(Buffer.from(meta.cover.data), Buffer.from(bigBytes)) === 0, ext + ' 大封面写入/读回一致');
  check(audioMd5(out) === md5, ext + ' 音频 PCM 一致');
  check(ffprobeHasCover(out), ext + ' ffprobe 识别封面');
  // 连续再替换一次
  const res2 = CoverTag.embedCover(res.data, { mime: 'image/jpeg', data: jpg });
  const meta2 = CoverTag.readMetadata(res2.data);
  check(meta2.cover && meta2.cover.data.length === jpg.length && res2.data.length < res.data.length, ext + ' 大封面替换为小封面后体积回落');
  check(audioMd5(out) === md5, ext + ' 音频仍一致');
}

// ---------- 6. 大封面 MP3/FLAC/M4A/WAV ----------
for (const ext of ['mp3', 'flac', 'm4a', 'wav']) {
  const f = path.join(dir, 'sample.' + ext);
  const buf = new Uint8Array(fs.readFileSync(f));
  const md5 = audioMd5(f);
  const res = CoverTag.embedCover(buf, { mime: 'image/png', data: bigBytes });
  const out = path.join(dir, 'big.' + ext);
  fs.writeFileSync(out, res.data);
  const meta = CoverTag.readMetadata(res.data);
  check(meta.cover && Buffer.compare(Buffer.from(meta.cover.data), Buffer.from(bigBytes)) === 0, ext + ' 大封面 OK');
  check(audioMd5(out) === md5, ext + ' 音频 PCM 一致');
}

// ---------- 7. 不支持的文件 / 空输入 ----------
console.log('\n=== 异常输入 ===');
{
  const txt = new Uint8Array(Buffer.from('hello world, not audio'));
  check(CoverTag.detectFormat(txt) === null, '文本文件探测为 null');
  const meta = CoverTag.readMetadata(txt);
  check(meta.format === null && meta.cover === null, '文本文件读取安全返回');
  let threw = false;
  try { CoverTag.embedCover(txt, { mime: 'image/jpeg', data: jpg }); } catch (e) { threw = true; }
  check(threw, '给文本文件嵌入封面抛出错误');
}

console.log('\n==============================');
console.log(failures === 0 ? '边界测试全部通过' : ('失败项: ' + failures));
process.exit(failures === 0 ? 0 : 1);
