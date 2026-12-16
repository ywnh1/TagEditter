/* 测试脚本：生成多格式样本 → 嵌入封面 → 读取校验 → 音频数据一致性校验 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const CoverTag = require('../js/cover-tag.js');

const dir = path.join(__dirname, 'assets');
fs.mkdirSync(dir, { recursive: true });

function run(cmd, args) {
  return execFileSync(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
}

// 1. 生成封面图片（JPEG + PNG）
const coverJpg = path.join(dir, 'cover.jpg');
const coverPng = path.join(dir, 'cover.png');
run('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=0x2f6f5e:s=600x600', '-frames:v', '1', coverJpg]);
run('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=0x8a3b12:s=400x400', '-frames:v', '1', coverPng]);
const jpgBytes = new Uint8Array(fs.readFileSync(coverJpg));
const pngBytes = new Uint8Array(fs.readFileSync(coverPng));

// 2. 生成音频样本（带标题/艺术家元数据，时长 2 秒）
const samples = [
  { name: 'sample.mp3', args: ['-c:a', 'libmp3lame', '-b:a', '128k', '-id3v2_version', '3'] },
  { name: 'sample.flac', args: ['-c:a', 'flac'] },
  { name: 'sample.m4a', args: ['-c:a', 'aac', '-b:a', '96k'] },
  { name: 'sample.ogg', args: ['-c:a', 'libvorbis', '-q:a', '4'] },
  { name: 'sample.opus', args: ['-c:a', 'libopus', '-b:a', '64k'] },
  { name: 'sample.wav', args: ['-c:a', 'pcm_s16le'] },
];
for (const s of samples) {
  const out = path.join(dir, s.name);
  run('ffmpeg', [
    '-y', '-loglevel', 'error',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2',
    '-metadata', 'title=测试标题 Test Song',
    '-metadata', 'artist=测试艺术家',
    '-metadata', 'album=测试专辑',
    ...s.args, out,
  ]);
}

// 3. 检查现有封面（ffmpeg 写入的样本 m4a 无封面）
function ffprobeCover(file) {
  const out = run('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_name,codec_type:stream_disposition=attached_pic', '-of', 'json', file]).toString();
  const j = JSON.parse(out);
  const audio = j.streams.find((s) => s.codec_type === 'audio');
  const video = j.streams.find((s) => s.codec_type === 'video');
  return { audioCodec: audio && audio.codec_name, hasCover: !!(video && video.disposition && video.disposition.attached_pic === 1) };
}

function audioMd5(file) {
  // 解码为 PCM 后取 md5，验证音频内容未被破坏
  return run('ffmpeg', ['-v', 'error', '-i', file, '-map', '0:a:0', '-f', 'md5', '-']).toString().trim();
}

let failures = 0;
function check(cond, msg) {
  if (!cond) { failures++; console.error('  FAIL: ' + msg); }
  else console.log('  ok: ' + msg);
}

for (const s of samples) {
  const src = path.join(dir, s.name);
  const buf = new Uint8Array(fs.readFileSync(src));
  console.log('\n=== ' + s.name + ' (' + buf.length + ' bytes) ===');
  const fmt = CoverTag.detectFormat(buf);
  check(!!fmt, 'detectFormat => ' + fmt);
  const before = CoverTag.readMetadata(buf);
  check(before.title === '测试标题 Test Song', '读取标题: ' + JSON.stringify(before.title));
  check(before.artist === '测试艺术家', '读取艺术家: ' + JSON.stringify(before.artist));
  check(before.album === '测试专辑', '读取专辑: ' + JSON.stringify(before.album));
  check(!before.cover, '原本无封面');

  const pcmBefore = audioMd5(src);

  for (const [label, coverBytes, mime] of [['JPEG', jpgBytes, 'image/jpeg'], ['PNG', pngBytes, 'image/png']]) {
    const res = CoverTag.embedCover(buf, { mime, data: coverBytes });
    const outFile = path.join(dir, s.name.replace(/\./, '_cover.' + label.toLowerCase() + '.'));
    // 注意：扩展名需保持真实格式以便 ffprobe 识别
    const ext = path.extname(s.name);
    const realOut = path.join(dir, path.basename(s.name, ext) + '_' + label.toLowerCase() + ext);
    fs.writeFileSync(realOut, res.data);

    const after = CoverTag.readMetadata(res.data);
    check(after.cover && after.cover.data.length === coverBytes.length, label + ' 封面长度一致 (' + (after.cover ? after.cover.data.length : 0) + ')');
    check(after.cover && Buffer.compare(Buffer.from(after.cover.data), Buffer.from(coverBytes)) === 0, label + ' 封面字节完全一致');
    check(after.title === '测试标题 Test Song', label + ' 标题保留');
    check(after.artist === '测试艺术家', label + ' 艺术家保留');
    check(after.album === '测试专辑', label + ' 专辑保留');

    // 二次嵌入：换封面并确保不留旧封面
    const other = label === 'JPEG' ? pngBytes : jpgBytes;
    const res2 = CoverTag.embedCover(res.data, { mime: label === 'JPEG' ? 'image/png' : 'image/jpeg', data: other });
    const after2 = CoverTag.readMetadata(res2.data);
    check(after2.cover && Buffer.compare(Buffer.from(after2.cover.data), Buffer.from(other)) === 0, label + ' 二次替换封面正确');

    // ffprobe 校验
    let probe;
    try { probe = ffprobeCover(realOut); } catch (e) { probe = { error: e.message }; }
    check(!probe.error, label + ' ffprobe 可解析 ' + (probe.error || ''));
    if (!probe.error) check(probe.hasCover, label + ' ffprobe 识别到内嵌封面');
    // 音频解码一致
    let pcmAfter;
    try { pcmAfter = audioMd5(realOut); } catch (e) { pcmAfter = 'ERR ' + e.message; }
    check(pcmAfter === pcmBefore, label + ' 解码后音频 PCM 完全一致');
  }
}

console.log('\n==============================');
console.log(failures === 0 ? '全部测试通过' : ('失败项: ' + failures));
process.exit(failures === 0 ? 0 : 1);
