/*!
 * CoverTag - 浏览器端音频封面读写引擎
 * 支持: MP3 (ID3v2), FLAC (PICTURE / METADATA_BLOCK_PICTURE),
 *       M4A/MP4 (iTunes covr atom), OGG (Vorbis / Opus), WAV (ID3 chunk)
 * 纯 JavaScript，无第三方依赖，全部在本地处理。
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.CoverTag = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  // ============================================================
  // 基础工具
  // ============================================================
  const te = new TextEncoder();
  const tdUtf8 = new TextDecoder('utf-8');

  function concat(parts) {
    let total = 0;
    for (let i = 0; i < parts.length; i++) total += parts[i].length;
    const out = new Uint8Array(total);
    let off = 0;
    for (let i = 0; i < parts.length; i++) {
      out.set(parts[i], off);
      off += parts[i].length;
    }
    return out;
  }

  function u16be(b, o) { return (b[o] << 8) | b[o + 1]; }
  function u32be(b, o) { return ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0; }
  function u32le(b, o) { return (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0; }
  function w32be(b, o, v) {
    b[o] = (v >>> 24) & 0xFF; b[o + 1] = (v >>> 16) & 0xFF;
    b[o + 2] = (v >>> 8) & 0xFF; b[o + 3] = v & 0xFF;
  }
  function w32le(b, o, v) {
    b[o] = v & 0xFF; b[o + 1] = (v >>> 8) & 0xFF;
    b[o + 2] = (v >>> 16) & 0xFF; b[o + 3] = (v >>> 24) & 0xFF;
  }
  function u32leBytes(v) { const b = new Uint8Array(4); w32le(b, 0, v); return b; }
  function u32beBytes(v) { const b = new Uint8Array(4); w32be(b, 0, v); return b; }

  function syncsafe(b, o) {
    return ((b[o] & 0x7F) << 21) | ((b[o + 1] & 0x7F) << 14) | ((b[o + 2] & 0x7F) << 7) | (b[o + 3] & 0x7F);
  }
  function writeSyncsafe(b, o, v) {
    b[o] = (v >>> 21) & 0x7F; b[o + 1] = (v >>> 14) & 0x7F;
    b[o + 2] = (v >>> 7) & 0x7F; b[o + 3] = v & 0x7F;
  }

  function latin1Decode(bytes) {
    let s = '';
    for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
    return s;
  }
  function latin1Encode(str) {
    const out = new Uint8Array(str.length);
    for (let i = 0; i < str.length; i++) out[i] = str.charCodeAt(i) & 0xFF;
    return out;
  }

  function bytesToBase64(bytes) {
    let binary = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(binary);
  }
  function base64ToBytes(b64) {
    const clean = String(b64).replace(/\s+/g, '');
    const binary = atob(clean);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
    return out;
  }

  function bytesEqual(a, b) {
    if (!a || !b || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
  }

  function findBytes(hay, needle, from) {
    const n = needle.length;
    if (n === 0) return from || 0;
    outer: for (let i = from || 0; i + n <= hay.length; i++) {
      for (let j = 0; j < n; j++) if (hay[i + j] !== needle[j]) continue outer;
      return i;
    }
    return -1;
  }

  function sniffImageMime(bytes) {
    if (bytes.length >= 2 && bytes[0] === 0xFF && bytes[1] === 0xD8) return 'image/jpeg';
    if (bytes.length >= 4 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4E && bytes[3] === 0x47) return 'image/png';
    if (bytes.length >= 3 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) return 'image/gif';
    if (bytes.length >= 12 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
        bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return 'image/webp';
    if (bytes.length >= 2 && bytes[0] === 0x42 && bytes[1] === 0x4D) return 'image/bmp';
    return 'image/jpeg';
  }

  // ============================================================
  // 格式探测
  // ============================================================
  function detectFormat(buf) {
    if (!buf || buf.length < 12) return null;
    // FLAC
    if (buf[0] === 0x66 && buf[1] === 0x4C && buf[2] === 0x61 && buf[3] === 0x43) return 'flac';
    // OGG
    if (buf[0] === 0x4F && buf[1] === 0x67 && buf[2] === 0x67 && buf[3] === 0x53) return 'ogg';
    // WAV
    if (buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46 &&
        buf[8] === 0x57 && buf[9] === 0x41 && buf[10] === 0x56 && buf[11] === 0x45) return 'wav';
    // MP4 / M4A: offset 4 => 'ftyp'
    if (buf[4] === 0x66 && buf[5] === 0x74 && buf[6] === 0x79 && buf[7] === 0x70) return 'm4a';
    // MP3 with ID3v2
    if (buf[0] === 0x49 && buf[1] === 0x44 && buf[2] === 0x33) {
      // 确认不是其它带 ID3 头的容器：默认视为 MP3（WAV 中 ID3 位于 chunk 内，不在这里）
      return 'mp3';
    }
    // 裸 MP3（无 ID3）: 检查帧同步
    if (buf[0] === 0xFF && (buf[1] & 0xE0) === 0xE0 && parseMp3Header(buf, 0)) return 'mp3';
    return null;
  }

  // ============================================================
  // 封面数据结构: { mime, data: Uint8Array, type? }
  // ============================================================
  function normalizeCover(cover) {
    if (!cover || !cover.data || cover.data.length === 0) throw new Error('封面图片为空');
    const data = cover.data instanceof Uint8Array ? cover.data : new Uint8Array(cover.data);
    const mime = cover.mime || sniffImageMime(data);
    return { mime, data, type: cover.type == null ? 3 : cover.type, description: cover.description || '' };
  }

  // ============================================================
  // MP3 / ID3v2
  // ============================================================
  const MP3_BITRATES = {
    1: {
      1: [0, 32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448],
      2: [0, 32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384],
      3: [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320]
    },
    2: {
      1: [0, 32, 48, 56, 64, 80, 96, 112, 128, 144, 160, 176, 192, 224, 256],
      2: [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
      3: [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160]
    }
  };
  const MP3_SR = { 3: [44100, 48000, 32000], 2: [22050, 24000, 16000], 0: [11025, 12000, 8000] };

  function parseMp3Header(buf, off) {
    if (off + 4 > buf.length) return null;
    const b0 = buf[off], b1 = buf[off + 1], b2 = buf[off + 2], b3 = buf[off + 3];
    if (b0 !== 0xFF || (b1 & 0xE0) !== 0xE0) return null;
    const versionBits = (b1 >>> 3) & 0x03; // 3=MPEG1, 2=MPEG2, 0=MPEG2.5
    if (versionBits === 1) return null;
    const layerBits = (b1 >>> 1) & 0x03;
    if (layerBits === 0) return null;
    const layer = 4 - layerBits; // 1, 2, 3
    const bitrateIdx = (b2 >>> 4) & 0x0F;
    if (bitrateIdx === 0 || bitrateIdx === 15) return null;
    const srIdx = (b2 >>> 2) & 0x03;
    if (srIdx === 3) return null;
    const padding = (b2 >>> 1) & 0x01;
    const channelMode = (b3 >>> 6) & 0x03;
    const vKey = versionBits === 3 ? 1 : 2;
    const bitrate = (MP3_BITRATES[vKey][layer] || [])[bitrateIdx];
    if (!bitrate) return null;
    const sampleRate = MP3_SR[versionBits][srIdx];
    let frameLen;
    if (layer === 1) frameLen = (Math.floor(12 * bitrate * 1000 / sampleRate) + padding) * 4;
    else if (layer === 3 && versionBits !== 3) frameLen = Math.floor(72 * bitrate * 1000 / sampleRate) + padding;
    else frameLen = Math.floor(144 * bitrate * 1000 / sampleRate) + padding;
    if (frameLen < 24) return null;
    return { versionBits, layer, bitrate, sampleRate, padding, channelMode, frameLen };
  }

  function findMp3AudioStart(buf, start) {
    for (let i = start; i + 4 <= buf.length; i++) {
      if (buf[i] !== 0xFF || (buf[i + 1] & 0xE0) !== 0xE0) continue;
      const h = parseMp3Header(buf, i);
      if (!h) continue;
      const next = i + h.frameLen;
      if (next + 4 > buf.length) return i;
      if (parseMp3Header(buf, next)) return i;
    }
    return -1;
  }

  // ID3v2.2 帧 ID -> v2.3 帧 ID
  const ID3V22_MAP = {
    TT2: 'TIT2', TP1: 'TPE1', TAL: 'TALB', TYE: 'TYER', TRK: 'TRCK', TCO: 'TCON',
    COM: 'COMM', TXX: 'TXXX', TBP: 'TBPM', TPA: 'TPOS', TLA: 'TLAN', TCM: 'TCOM',
    TPB: 'TPUB', TSR: 'TSRC', TSS: 'TSSE', TT1: 'TIT1', TT3: 'TIT3', TOT: 'TOAL',
    TOA: 'TOPE', TOL: 'TOLY', TOR: 'TORY', TSI: 'TSIZ', TLE: 'TLEN', TEN: 'TENC',
    TDA: 'TDAT', TIM: 'TIME', TMT: 'TMED', TFT: 'TFLT', WXX: 'WXXX', WAF: 'WOAF',
    WAR: 'WOAR', WAS: 'WOAS', WCM: 'WCOM', WCP: 'WCOP', ULT: 'USLT', SLT: 'SYLT',
    GEO: 'GEOB'
  };

  function findUtf16Terminator(data, start) {
    for (let i = start; i + 1 < data.length; i += 2) {
      if (data[i] === 0 && data[i + 1] === 0) return i;
    }
    return -1;
  }

  function convertPicToApic(data) {
    if (data.length < 5) return null;
    const enc = data[0];
    const fmt = latin1Decode(data.subarray(1, 4)).toUpperCase();
    const mime = fmt === 'PNG' ? 'image/png' : (fmt === 'GIF' ? 'image/gif' : 'image/jpeg');
    let p = 4;
    const picType = data[p++];
    let image;
    if (enc === 1 || enc === 2) {
      const descEnd = findUtf16Terminator(data, p);
      if (descEnd < 0) return null;
      image = data.subarray(descEnd + 2);
    } else {
      const descEnd = data.indexOf(0, p);
      if (descEnd < 0) return null;
      image = data.subarray(descEnd + 1);
    }
    return concat([new Uint8Array([enc]), latin1Encode(mime), new Uint8Array([0, picType, 0]), image]);
  }

  function parseId3v2(buf) {
    if (buf.length < 10) return null;
    if (!(buf[0] === 0x49 && buf[1] === 0x44 && buf[2] === 0x33)) return null;
    const major = buf[3];
    if (major !== 2 && major !== 3 && major !== 4) return null;
    const flags = buf[5];
    const size = syncsafe(buf, 6);
    const footer = (major === 4 && (flags & 0x10)) ? 10 : 0;
    const end = 10 + size + footer;
    if (end > buf.length) return null;
    const frames = [];
    let p = 10;
    if (flags & 0x40) {
      if (major === 3) {
        const extSize = u32be(buf, p);
        p += 4 + extSize;
      } else if (major === 4) {
        const extSize = syncsafe(buf, p);
        if (extSize >= 6) p += extSize;
        else p += 6;
      }
    }
    while (p + 10 <= end) {
      if (buf[p] === 0) break; // 进入填充
      if (major === 2) {
        if (p + 6 > end) break;
        const id = latin1Decode(buf.subarray(p, p + 3));
        if (!/^[A-Z0-9]{3}$/.test(id)) break;
        const fsize = (buf[p + 3] << 16) | (buf[p + 4] << 8) | buf[p + 5];
        const dataStart = p + 6;
        const dataEnd = dataStart + fsize;
        if (dataEnd > end) break;
        let data = buf.subarray(dataStart, dataEnd).slice();
        const mapped = ID3V22_MAP[id];
        if (mapped) {
          if (id === 'PIC') {
            const apic = convertPicToApic(data);
            if (apic) frames.push({ id: 'APIC', data: apic });
          } else {
            frames.push({ id: mapped, data });
          }
        }
        p = dataEnd;
      } else {
        const id = latin1Decode(buf.subarray(p, p + 4));
        if (!/^[A-Z0-9]{4}$/.test(id)) break;
        let fsize = major === 4 ? syncsafe(buf, p + 4) : u32be(buf, p + 4);
        if (major === 4) {
          // 兼容把 v2.4 帧长度写成普通 32 位的非标准写入器
          const plain = u32be(buf, p + 4);
          if (plain !== fsize) {
            const candSync = p + 10 + fsize;
            const candPlain = p + 10 + plain;
            const okSync = candSync === end || (candSync < end && isValidFrameStart(buf, candSync, end));
            const okPlain = candPlain === end || (candPlain < end && isValidFrameStart(buf, candPlain, end));
            if (!okSync && okPlain) fsize = plain;
          }
        }
        const fflags = u16be(buf, p + 8);
        const dataStart = p + 10;
        const dataEnd = dataStart + fsize;
        if (dataEnd > end) break;
        let data = buf.subarray(dataStart, dataEnd).slice();
        let usable = true;
        if (major === 3) {
          if (fflags & 0x0040) usable = false; // 加密
          if (usable && (fflags & 0x0020)) data = data.subarray(1); // 分组标识
          if (usable && (fflags & 0x0080)) data = data.subarray(4); // 压缩（忽略）
        } else if (major === 4) {
          if (fflags & 0x0004) usable = false; // 加密
          if (usable && (fflags & 0x0040)) data = data.subarray(1); // 分组标识
          if (usable && (fflags & 0x0001)) data = data.subarray(4); // 数据长度指示
        }
        if (usable) frames.push({ id, data });
        p = dataEnd;
      }
    }
    return { major, flags, size, end, frames };
  }

  function isValidFrameStart(buf, pos, end) {
    if (pos >= end) return false;
    if (buf[pos] === 0) return true; // 填充
    if (pos + 4 > end) return false;
    return /^[A-Z0-9]{4}$/.test(latin1Decode(buf.subarray(pos, pos + 4)));
  }

  function parseApicFrame(data) {
    if (data.length < 4) return null;
    const enc = data[0];
    const mimeEnd = data.indexOf(0, 1);
    if (mimeEnd < 0) return null;
    let mime = latin1Decode(data.subarray(1, mimeEnd));
    let p = mimeEnd + 1;
    if (p >= data.length) return null;
    const picType = data[p++];
    let desc = '';
    if (enc === 1 || enc === 2) {
      let start = p;
      let le = true;
      if (p + 1 < data.length && data[p] === 0xFE && data[p + 1] === 0xFF) { le = false; start = p + 2; }
      else if (p + 1 < data.length && data[p] === 0xFF && data[p + 1] === 0xFE) { le = true; start = p + 2; }
      const descEnd = findUtf16Terminator(data, p);
      if (descEnd < 0) return null;
      const raw = data.subarray(start, descEnd);
      const evenLen = raw.length - (raw.length % 2);
      try {
        desc = new TextDecoder(le ? 'utf-16le' : 'utf-16be').decode(raw.subarray(0, evenLen));
      } catch (e) { desc = ''; }
      p = descEnd + 2;
    } else {
      const descEnd = data.indexOf(0, p);
      if (descEnd < 0) return null;
      const raw = data.subarray(p, descEnd);
      desc = enc === 3 ? tdUtf8.decode(raw) : latin1Decode(raw);
      p = descEnd + 1;
    }
    const image = data.subarray(p);
    if (image.length === 0) return null;
    if (!mime || mime === '-->') mime = sniffImageMime(image);
    return { mime, type: picType, description: desc, data: image };
  }

  function buildApicFrame(cover) {
    const c = normalizeCover(cover);
    const mimeBytes = latin1Encode(c.mime);
    return concat([
      new Uint8Array([0]),          // encoding: latin1
      mimeBytes,
      new Uint8Array([0, c.type, 0]), // mime 结束 + picture type + 空描述结束
      c.data
    ]);
  }

  function decodeId3Text(data) {
    if (!data || data.length < 1) return '';
    const enc = data[0];
    const body = data.subarray(1);
    const strip = (s) => s.replace(/\0+$/g, '').trim();
    try {
      if (enc === 0) return strip(latin1Decode(body));
      if (enc === 3) return strip(tdUtf8.decode(body));
      if (enc === 1 || enc === 2) {
        let p = 0, le = true;
        if (body.length >= 2 && body[0] === 0xFE && body[1] === 0xFF) { le = false; p = 2; }
        else if (body.length >= 2 && body[0] === 0xFF && body[1] === 0xFE) { le = true; p = 2; }
        let b = body.subarray(p);
        const even = b.length - (b.length % 2);
        return strip(new TextDecoder(le ? 'utf-16le' : 'utf-16be').decode(b.subarray(0, even)));
      }
    } catch (e) { /* ignore */ }
    return '';
  }

  function buildId3v2Tags(frames, opts) {
    const padding = (opts && opts.padding) || 0;
    const parts = [];
    for (const f of frames) {
      if (!/^[A-Z0-9]{4}$/.test(f.id)) continue;
      const hdr = new Uint8Array(10);
      hdr.set(latin1Encode(f.id), 0);
      w32be(hdr, 4, f.data.length); // v2.3: 普通 32 位长度
      parts.push(hdr, f.data);
    }
    if (padding > 0) parts.push(new Uint8Array(padding));
    const body = concat(parts);
    const header = new Uint8Array(10);
    header[0] = 0x49; header[1] = 0x44; header[2] = 0x33;
    header[3] = 3; header[4] = 0; header[5] = 0;
    writeSyncsafe(header, 6, body.length);
    return concat([header, body]);
  }

  function readId3v1(buf) {
    if (buf.length < 128) return null;
    const off = buf.length - 128;
    if (!(buf[off] === 0x54 && buf[off + 1] === 0x41 && buf[off + 2] === 0x47)) return null;
    const rd = (s, e) => {
      let end = off + e;
      while (end > off + s && buf[end - 1] === 0) end--;
      return latin1Decode(buf.subarray(off + s, end)).trim();
    };
    return { title: rd(3, 33), artist: rd(33, 63), album: rd(63, 93) };
  }

  function findId3Frame(frames, id) {
    for (const f of frames) if (f.id === id) return f;
    return null;
  }

  function readId3v2Cover(tag) {
    if (!tag) return null;
    let fallback = null;
    for (const f of tag.frames) {
      if (f.id !== 'APIC') continue;
      const pic = parseApicFrame(f.data);
      if (!pic) continue;
      if (pic.type === 3) return pic;
      if (!fallback) fallback = pic;
    }
    return fallback;
  }

  function readMp3(buf) {
    const tag = parseId3v2(buf);
    const meta = { format: 'mp3', title: '', artist: '', album: '', cover: null };
    if (tag) {
      const t = findId3Frame(tag.frames, 'TIT2');
      const a = findId3Frame(tag.frames, 'TPE1');
      const al = findId3Frame(tag.frames, 'TALB');
      if (t) meta.title = decodeId3Text(t.data);
      if (a) meta.artist = decodeId3Text(a.data);
      if (al) meta.album = decodeId3Text(al.data);
      const cover = readId3v2Cover(tag);
      if (cover) meta.cover = { mime: cover.mime, data: cover.data };
    }
    if (!meta.title || !meta.artist) {
      const v1 = readId3v1(buf);
      if (v1) {
        if (!meta.title) meta.title = v1.title;
        if (!meta.artist) meta.artist = v1.artist;
        if (!meta.album) meta.album = v1.album;
      }
    }
    return meta;
  }

  // ID3v2.3 只支持 latin1(0)/UTF-16(1)；v2.4 的 UTF-8(3) 帧在降级写回时必须重新编码，
  // 否则网易云等严格按 v2.3 解析的软件会因编码字节非法而整段跳过标签/APIC。
  function utf8ToUtf16Bom(bytes) {
    const s = tdUtf8.decode(bytes);
    const out = new Uint8Array(2 + s.length * 2);
    out[0] = 0xFF; out[1] = 0xFE;
    for (let i = 0; i < s.length; i++) {
      const code = s.charCodeAt(i);
      out[2 + i * 2] = code & 0xFF;
      out[3 + i * 2] = (code >>> 8) & 0xFF;
    }
    return out;
  }

  function convertV24FrameToV23(frame) {
    const d = frame.data;
    if (!d || d.length < 1 || d[0] !== 3) return frame;
    const id = frame.id;
    if (id === 'TXXX') {
      const descEnd = d.indexOf(0, 1);
      if (descEnd < 0) return frame;
      const desc = d.subarray(1, descEnd);
      const val = d.subarray(descEnd + 1).subarray(0, d.subarray(descEnd + 1).length);
      return { id, data: concat([
        new Uint8Array([1]), utf8ToUtf16Bom(desc), new Uint8Array([0, 0]),
        utf8ToUtf16Bom(val)
      ]) };
    }
    if (id === 'COMM' || id === 'USLT') {
      if (d.length < 5) return frame;
      const lang = d.subarray(1, 4);
      const descEnd = d.indexOf(0, 4);
      if (descEnd < 0) return frame;
      const desc = d.subarray(4, descEnd);
      const val = d.subarray(descEnd + 1);
      return { id, data: concat([
        new Uint8Array([1]), lang, utf8ToUtf16Bom(desc), new Uint8Array([0, 0]),
        utf8ToUtf16Bom(val)
      ]) };
    }
    if (id[0] === 'T') {
      return { id, data: concat([new Uint8Array([1]), utf8ToUtf16Bom(d.subarray(1))]) };
    }
    return frame;
  }

  function embedMp3(buf, cover) {
    const c = normalizeCover(cover);
    const tag = parseId3v2(buf);
    let audioStart;
    if (tag) {
      audioStart = tag.end;
      if (!(audioStart + 4 <= buf.length && parseMp3Header(buf, audioStart))) {
        const scan = findMp3AudioStart(buf, audioStart);
        if (scan > audioStart) audioStart = scan;
      }
    } else {
      audioStart = findMp3AudioStart(buf, 0);
      if (audioStart < 0) {
        audioStart = 0;
        // 无有效帧，仍写出标签（某些极短/异常文件）
      }
    }
    let frames = tag ? tag.frames.filter((f) => f.id !== 'APIC') : [];
    if (tag && tag.major === 4) frames = frames.map(convertV24FrameToV23);
    frames.unshift({ id: 'APIC', data: buildApicFrame(c) });
    const newTag = buildId3v2Tags(frames, { padding: 0 });
    return concat([newTag, buf.subarray(audioStart)]);
  }

  // ============================================================
  // FLAC
  // ============================================================
  function parseFlacBlocks(buf) {
    if (buf.length < 8 || !(buf[0] === 0x66 && buf[1] === 0x4C && buf[2] === 0x61 && buf[3] === 0x43)) return null;
    const blocks = [];
    let p = 4;
    while (p + 4 <= buf.length) {
      const h = buf[p];
      const last = (h & 0x80) !== 0;
      const type = h & 0x7F;
      const len = (buf[p + 1] << 16) | (buf[p + 2] << 8) | buf[p + 3];
      const dataStart = p + 4;
      const dataEnd = dataStart + len;
      if (dataEnd > buf.length) return null;
      blocks.push({ type, last, data: buf.subarray(dataStart, dataEnd), dataStart, dataEnd });
      p = dataEnd;
      if (last) break;
    }
    if (!blocks.length || blocks[blocks.length - 1].type !== 0 && blocks.length < 1) return null;
    return { blocks, audioStart: p };
  }

  function parseFlacPicture(data) {
    if (data.length < 32) return null;
    let p = 0;
    const type = u32be(data, p); p += 4;
    const mimeLen = u32be(data, p); p += 4;
    if (p + mimeLen > data.length) return null;
    const mime = latin1Decode(data.subarray(p, p + mimeLen)); p += mimeLen;
    if (p + 4 > data.length) return null;
    const descLen = u32be(data, p); p += 4;
    if (p + descLen + 20 > data.length) return null;
    p += descLen + 16; // 描述 + width/height/depth/colors
    const dataLen = u32be(data, p); p += 4;
    const image = data.subarray(p, p + dataLen);
    if (!image.length) return null;
    return { type, mime: mime || sniffImageMime(image), data: image };
  }

  function buildFlacPictureData(cover) {
    const c = normalizeCover(cover);
    const mimeBytes = latin1Encode(c.mime);
    const descBytes = te.encode(c.description || '');
    return concat([
      u32beBytes(c.type),
      u32beBytes(mimeBytes.length), mimeBytes,
      u32beBytes(descBytes.length), descBytes,
      u32beBytes(0), u32beBytes(0), u32beBytes(0), u32beBytes(0), // 宽、高、色深、颜色数
      u32beBytes(c.data.length), c.data
    ]);
  }

  function parseVorbisComment(data) {
    if (data.length < 8) return null;
    let p = 0;
    const vendorLen = u32le(data, p); p += 4;
    if (p + vendorLen > data.length) return null;
    const vendor = tdUtf8.decode(data.subarray(p, p + vendorLen)); p += vendorLen;
    if (p + 4 > data.length) return null;
    const count = u32le(data, p); p += 4;
    const comments = [];
    for (let i = 0; i < count && p + 4 <= data.length; i++) {
      const len = u32le(data, p); p += 4;
      if (p + len > data.length) break;
      comments.push(tdUtf8.decode(data.subarray(p, p + len))); p += len;
    }
    return { vendor, comments };
  }

  function buildVorbisComment(vc) {
    const vendorBytes = te.encode(vc.vendor || 'CoverTag');
    const parts = [u32leBytes(vendorBytes.length), vendorBytes, u32leBytes(vc.comments.length)];
    for (const c of vc.comments) {
      const b = te.encode(c);
      parts.push(u32leBytes(b.length), b);
    }
    return concat(parts);
  }

  function extractVorbisPicture(comments) {
    let fallback = null;
    for (const c of comments) {
      const eq = c.indexOf('=');
      if (eq < 0) continue;
      const key = c.slice(0, eq).toUpperCase();
      if (key !== 'METADATA_BLOCK_PICTURE') continue;
      try {
        const pic = parseFlacPicture(base64ToBytes(c.slice(eq + 1)));
        if (!pic) continue;
        if (pic.type === 3) return pic;
        if (!fallback) fallback = pic;
      } catch (e) { /* 忽略损坏的图片块 */ }
    }
    return fallback;
  }

  function filterPictureComments(comments) {
    return comments.filter((c) => !/^METADATA_BLOCK_PICTURE=/i.test(c) && !/^COVERART/i.test(c));
  }

  function readFlac(buf) {
    const parsed = parseFlacBlocks(buf);
    const meta = { format: 'flac', title: '', artist: '', album: '', cover: null };
    if (!parsed) return meta;
    let firstPic = null;
    for (const b of parsed.blocks) {
      if (b.type === 4) {
        const vc = parseVorbisComment(b.data);
        if (!vc) continue;
        for (const c of vc.comments) {
          const eq = c.indexOf('=');
          if (eq < 0) continue;
          const key = c.slice(0, eq).toUpperCase();
          const val = c.slice(eq + 1);
          if (key === 'TITLE' && !meta.title) meta.title = val;
          else if (key === 'ARTIST' && !meta.artist) meta.artist = val;
          else if (key === 'ALBUM' && !meta.album) meta.album = val;
        }
        if (!meta.cover) {
          const pic = extractVorbisPicture(vc.comments);
          if (pic) meta.cover = { mime: pic.mime, data: pic.data };
        }
      } else if (b.type === 6) {
        const pic = parseFlacPicture(b.data);
        if (pic) {
          if (pic.type === 3) { meta.cover = { mime: pic.mime, data: pic.data }; }
          else if (!firstPic) firstPic = pic;
        }
      }
    }
    if (!meta.cover && firstPic) meta.cover = { mime: firstPic.mime, data: firstPic.data };
    return meta;
  }

  function embedFlac(buf, cover) {
    const c = normalizeCover(cover);
    const parsed = parseFlacBlocks(buf);
    if (!parsed) throw new Error('无效的 FLAC 文件');
    const blocks = [];
    let hasVorbis = false;
    for (const b of parsed.blocks) {
      if (b.type === 1) continue; // 丢弃旧的 PADDING
      if (b.type === 6) continue; // 丢弃旧的 PICTURE
      if (b.type === 4 && !hasVorbis) {
        hasVorbis = true;
        const vc = parseVorbisComment(b.data) || { vendor: 'CoverTag', comments: [] };
        vc.comments = filterPictureComments(vc.comments);
        blocks.push({ type: 4, data: buildVorbisComment(vc) });
      } else {
        blocks.push({ type: b.type, data: b.data });
      }
    }
    if (!hasVorbis) {
      const vc = { vendor: 'CoverTag', comments: [] };
      blocks.splice(1, 0, { type: 4, data: buildVorbisComment(vc) });
    }
    // FLAC 规范以 PICTURE(6) 元数据块为标准封面位置（网易云/QQ 音乐/Android 媒体库只读这里）。
    // 以往只写 Vorbis Comment 的 METADATA_BLOCK_PICTURE，ffmpeg 能读但多数播放器读不到。
    blocks.push({ type: 6, data: buildFlacPictureData(c) });
    const parts = [new Uint8Array([0x66, 0x4C, 0x61, 0x43])];
    for (let i = 0; i < blocks.length; i++) {
      const b = blocks[i];
      const hdr = new Uint8Array(4);
      hdr[0] = (i === blocks.length - 1 ? 0x80 : 0) | b.type;
      hdr[1] = (b.data.length >>> 16) & 0xFF;
      hdr[2] = (b.data.length >>> 8) & 0xFF;
      hdr[3] = b.data.length & 0xFF;
      parts.push(hdr, b.data);
    }
    parts.push(buf.subarray(parsed.audioStart));
    return concat(parts);
  }

  // ============================================================
  // M4A / MP4
  // ============================================================
  function readBoxHeader(buf, p, end) {
    const limit = end == null ? buf.length : end;
    if (p + 8 > limit) return null;
    let size = u32be(buf, p);
    const type = latin1Decode(buf.subarray(p + 4, p + 8));
    let hdrLen = 8;
    if (size === 1) {
      if (p + 16 > limit) return null;
      const hi = u32be(buf, p + 8), lo = u32be(buf, p + 12);
      size = hi * 4294967296 + lo;
      hdrLen = 16;
    } else if (size === 0) {
      size = limit - p;
    }
    if (size < hdrLen || p + size > limit) return null;
    return { size, type, hdrLen, start: p, dataStart: p + hdrLen, end: p + size };
  }

  const MP4_CONTAINERS = new Set(['moov', 'udta', 'meta', 'trak', 'mdia', 'minf', 'stbl', 'edts', 'dinf', 'ilst', '----']);

  function isMp4Container(type) {
    if (MP4_CONTAINERS.has(type)) return true;
    return type.length === 4 && type.charCodeAt(0) === 0xA9;
  }

  function parseMp4Node(buf, start, end, forceContainer) {
    const hdr = readBoxHeader(buf, start, end);
    if (!hdr) return null;
    const node = { type: hdr.type, raw: buf.subarray(start, hdr.end) };
    let childStart = hdr.dataStart;
    if (hdr.type === 'meta') {
      // meta 通常是 FullBox（4 字节 version/flags + 子 box），但也可能是 QuickTime 风格无前缀
      let hasFull = true;
      if (hdr.dataStart + 8 <= hdr.end) {
        const first4 = u32be(buf, hdr.dataStart);
        const nextType = latin1Decode(buf.subarray(hdr.dataStart + 4, hdr.dataStart + 8));
        const looksLikeBox = /^[a-zA-Z©]{4}$/.test(nextType) && first4 >= 8 && hdr.dataStart + first4 <= hdr.end;
        if (first4 !== 0 && looksLikeBox) hasFull = false;
      }
      if (hasFull && hdr.dataStart + 4 <= hdr.end) {
        node.full = buf.subarray(hdr.dataStart, hdr.dataStart + 4);
        childStart = hdr.dataStart + 4;
      }
    }
    const asContainer = forceContainer || isMp4Container(hdr.type);
    if (asContainer) {
      const children = [];
      let p = childStart;
      while (p + 8 <= hdr.end) {
        const c = parseMp4Node(buf, p, hdr.end, hdr.type === 'ilst');
        if (!c) break;
        children.push(c);
        const cHdr = readBoxHeader(buf, p, hdr.end);
        p = cHdr ? cHdr.end : hdr.end;
      }
      node.children = children;
    }
    return node;
  }

  function buildMp4Box(type, payload) {
    const hdr = new Uint8Array(8);
    w32be(hdr, 0, payload.length + 8);
    hdr.set(latin1Encode(type), 4);
    return concat([hdr, payload]);
  }

  function serializeMp4Node(node) {
    if (!node.children) return node.raw;
    const parts = [];
    if (node.full) parts.push(node.full);
    for (const c of node.children) parts.push(serializeMp4Node(c));
    return buildMp4Box(node.type, concat(parts));
  }

  function findMp4Child(node, type) {
    if (!node || !node.children) return null;
    for (const c of node.children) if (c.type === type) return c;
    return null;
  }

  function findMp4Descendant(node, type) {
    if (!node) return null;
    if (node.type === type) return node;
    if (node.children) {
      for (const c of node.children) {
        const r = findMp4Descendant(c, type);
        if (r) return r;
      }
    }
    return null;
  }

  function parseTopMp4Boxes(buf) {
    const boxes = [];
    let p = 0;
    while (p + 8 <= buf.length) {
      const hdr = readBoxHeader(buf, p);
      if (!hdr) break;
      boxes.push(hdr);
      p = hdr.end;
    }
    return boxes;
  }

  function mp4DataValue(item) {
    if (!item || !item.children) return null;
    const dataNode = item.children.find((c) => c.type === 'data');
    if (!dataNode || !dataNode.raw || dataNode.raw.length < 16) return null;
    const typeIndicator = u32be(dataNode.raw, 8);
    return { typeIndicator, payload: dataNode.raw.subarray(16) };
  }

  function readMp4(buf) {
    const meta = { format: 'm4a', title: '', artist: '', album: '', cover: null };
    const top = parseTopMp4Boxes(buf);
    const moovHdr = top.find((b) => b.type === 'moov');
    if (!moovHdr) return meta;
    const moov = parseMp4Node(buf, moovHdr.start, moovHdr.end, false);
    const ilst = findMp4Descendant(moov, 'ilst');
    if (!ilst || !ilst.children) return meta;
    const get = (key) => {
      const item = ilst.children.find((c) => c.type === key);
      return mp4DataValue(item);
    };
    const t = get('©nam'); if (t) meta.title = tdUtf8.decode(t.payload);
    const a = get('©ART'); if (a) meta.artist = tdUtf8.decode(a.payload);
    const al = get('©alb'); if (al) meta.album = tdUtf8.decode(al.payload);
    const covr = get('covr');
    if (covr && covr.payload.length) {
      let mime = 'image/jpeg';
      if (covr.typeIndicator === 14) mime = 'image/png';
      else if (covr.typeIndicator === 13) mime = 'image/jpeg';
      else mime = sniffImageMime(covr.payload);
      meta.cover = { mime, data: covr.payload };
    }
    return meta;
  }

  function buildMp4CovrBox(cover) {
    const c = normalizeCover(cover);
    let dataType = 13;
    if (c.mime === 'image/png') dataType = 14;
    else if (c.mime === 'image/bmp') dataType = 27;
    const hdr = new Uint8Array(16);
    w32be(hdr, 0, 16 + c.data.length);
    hdr.set(latin1Encode('data'), 4);
    w32be(hdr, 8, dataType);
    w32be(hdr, 12, 0);
    return buildMp4Box('covr', concat([hdr, c.data]));
  }

  function adjustStcoOffsets(node, minOffset, delta) {
    if (!node) return;
    if ((node.type === 'stco' || node.type === 'co64') && node.raw && !node.children) {
      const raw = node.raw.slice(); // 拷贝后修改，避免污染输入缓冲
      if (node.type === 'stco' && raw.length >= 16) {
        const count = u32be(raw, 12);
        for (let i = 0; i < count; i++) {
          const off = 16 + i * 4;
          if (off + 4 > raw.length) break;
          const val = u32be(raw, off);
          if (val >= minOffset) w32be(raw, off, val + delta);
        }
      } else if (node.type === 'co64' && raw.length >= 16) {
        const count = u32be(raw, 12);
        for (let i = 0; i < count; i++) {
          const off = 16 + i * 8;
          if (off + 8 > raw.length) break;
          const hi = u32be(raw, off), lo = u32be(raw, off + 4);
          const val = hi * 4294967296 + lo;
          if (val >= minOffset) {
            const nv = val + delta;
            w32be(raw, off, Math.floor(nv / 4294967296));
            w32be(raw, off + 4, nv >>> 0);
          }
        }
      }
      node.raw = raw;
    }
    if (node.children) for (const c of node.children) adjustStcoOffsets(c, minOffset, delta);
  }

  function embedMp4(buf, cover) {
    const c = normalizeCover(cover);
    const top = parseTopMp4Boxes(buf);
    const moovHdr = top.find((b) => b.type === 'moov');
    if (!moovHdr) throw new Error('无效的 M4A 文件（缺少 moov）');
    const oldMoovSize = moovHdr.end - moovHdr.start;
    const moov = parseMp4Node(buf, moovHdr.start, moovHdr.end, false);
    if (!moov || !moov.children) throw new Error('无效的 moov 结构');

    // 定位/创建 moov > udta > meta > ilst
    let udta = findMp4Child(moov, 'udta');
    if (!udta) {
      udta = { type: 'udta', children: [] };
      moov.children.push(udta);
    }
    if (!udta.children) udta.children = [];
    let metaBox = findMp4Child(udta, 'meta');
    if (!metaBox) {
      // 新建 meta 时必须自带 hdlr(mdir)，否则多数播放器（含网易云）会忽略整个 ilst
      const hdlrPayload = new Uint8Array(25);
      hdlrPayload.set(latin1Encode('mdir'), 8);
      const hdlrBox = buildMp4Box('hdlr', hdlrPayload);
      const hdlrNode = parseMp4Node(hdlrBox, 0, hdlrBox.length, false);
      metaBox = { type: 'meta', full: new Uint8Array([0, 0, 0, 0]), children: hdlrNode ? [hdlrNode] : [] };
      udta.children.push(metaBox);
    }
    if (!metaBox.children) metaBox.children = [];
    let ilst = findMp4Child(metaBox, 'ilst');
    if (!ilst) {
      ilst = { type: 'ilst', children: [] };
      metaBox.children.push(ilst);
    }
    if (!ilst.children) ilst.children = [];
    ilst.children = ilst.children.filter((n) => n.type !== 'covr');

    const covrRaw = buildMp4CovrBox(c);
    const covrHdr = readBoxHeader(covrRaw, 0);
    const covrNode = parseMp4Node(covrRaw, 0, covrRaw.length, false);
    // 直接使用完整 raw 作为 covr 节点（包含 data 子盒）
    ilst.children.unshift(covrNode || { type: 'covr', raw: covrRaw });
    if (!covrNode && covrHdr) { /* 不会到这里 */ }

    let newMoov = serializeMp4Node(moov);
    const delta = newMoov.length - oldMoovSize;
    if (delta !== 0) {
      adjustStcoOffsets(moov, moovHdr.end, delta);
      newMoov = serializeMp4Node(moov);
    }
    return concat([buf.subarray(0, moovHdr.start), newMoov, buf.subarray(moovHdr.end)]);
  }

  // ============================================================
  // OGG (Vorbis / Opus)
  // ============================================================
  const OGG_CRC_TABLE = (function () {
    const table = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      let r = i << 24;
      for (let j = 0; j < 8; j++) {
        r = (r & 0x80000000) ? ((r << 1) ^ 0x04C11DB7) : (r << 1);
      }
      table[i] = r >>> 0;
    }
    return table;
  })();

  function oggCrc(bytes) {
    let crc = 0;
    for (let i = 0; i < bytes.length; i++) {
      crc = ((crc << 8) ^ OGG_CRC_TABLE[((crc >>> 24) & 0xFF) ^ bytes[i]]) >>> 0;
    }
    return crc >>> 0;
  }

  function readU64le(buf, off) {
    let big = 0n;
    for (let i = 7; i >= 0; i--) big = (big << 8n) | BigInt(buf[off + i]);
    return big;
  }
  function writeU64le(arr, off, value) {
    let big = typeof value === 'bigint' ? value : BigInt(value);
    const mask = (1n << 64n) - 1n;
    big = ((big % (1n << 64n)) + (1n << 64n)) & mask;
    for (let i = 0; i < 8; i++) {
      arr[off + i] = Number((big >> BigInt(8 * i)) & 0xFFn);
    }
  }

  function parseOggPages(buf) {
    const pages = [];
    let p = 0;
    let idx = 0;
    while (p + 27 <= buf.length) {
      if (!(buf[p] === 0x4F && buf[p + 1] === 0x67 && buf[p + 2] === 0x67 && buf[p + 3] === 0x53)) {
        // 向后寻找下一个 "OggS"
        const sig = [0x4F, 0x67, 0x67, 0x53];
        const next = findBytes(buf, sig, p + 1);
        if (next < 0) break;
        p = next;
        continue;
      }
      const segCount = buf[p + 26];
      const segEnd = p + 27 + segCount;
      if (segEnd > buf.length) break;
      let bodyLen = 0;
      for (let i = 0; i < segCount; i++) bodyLen += buf[p + 27 + i];
      const end = segEnd + bodyLen;
      if (end > buf.length) break;
      pages.push({
        idx: idx++,
        start: p,
        end,
        headerType: buf[p + 5],
        granule: readU64le(buf, p + 6),
        serial: u32le(buf, p + 14),
        seq: u32le(buf, p + 18),
        segCount,
        segTable: buf.subarray(p + 27, segEnd),
        bodyStart: segEnd,
        bodyLen
      });
      p = end;
    }
    return pages;
  }

  function makeOggPage(headerType, granule, serial, seq, lacing, body) {
    const segCount = lacing.length;
    let bodyLen = 0;
    for (let i = 0; i < segCount; i++) bodyLen += lacing[i];
    if (bodyLen !== body.length) bodyLen = body.length; // 安全兜底
    const page = new Uint8Array(27 + segCount + body.length);
    page[0] = 0x4F; page[1] = 0x67; page[2] = 0x67; page[3] = 0x53;
    page[4] = 0;
    page[5] = headerType & 0xFF;
    writeU64le(page, 6, granule);
    w32le(page, 14, serial);
    w32le(page, 18, seq);
    w32le(page, 22, 0);
    page[26] = segCount;
    for (let i = 0; i < segCount; i++) page[27 + i] = lacing[i];
    page.set(body, 27 + segCount);
    w32le(page, 22, oggCrc(page));
    return page;
  }

  function packetPages(packet, serial, seqStart, firstHeaderType, granule) {
    const lacing = [];
    let rem = packet.length;
    while (rem >= 255) { lacing.push(255); rem -= 255; }
    lacing.push(rem);
    const pages = [];
    let seq = seqStart;
    let segIdx = 0;
    let bodyPos = 0;
    while (segIdx < lacing.length) {
      const chunk = lacing.slice(segIdx, segIdx + 255);
      const isLast = segIdx + chunk.length >= lacing.length;
      let bodyLen = 0;
      for (let i = 0; i < chunk.length; i++) bodyLen += chunk[i];
      const body = packet.subarray(bodyPos, bodyPos + bodyLen);
      bodyPos += bodyLen;
      let hType = 0;
      if (seq === seqStart) hType |= firstHeaderType;
      else hType |= 0x01; // 延续包
      pages.push(makeOggPage(hType, isLast ? granule : -1n, serial, seq, chunk, body));
      seq++;
      segIdx += chunk.length;
    }
    return { pages, nextSeq: seq };
  }

  function firstPacketOfPage(buf, pg) {
    const chunks = [];
    let segOff = 0;
    for (let i = 0; i < pg.segTable.length; i++) {
      const len = pg.segTable[i];
      chunks.push(buf.subarray(pg.bodyStart + segOff, pg.bodyStart + segOff + len));
      segOff += len;
      if (len < 255) return concat(chunks);
    }
    return concat(chunks);
  }

  function identifyOggStream(buf, pages) {
    const seenSerials = new Set();
    for (const pg of pages) {
      if (seenSerials.has(pg.serial)) continue;
      seenSerials.add(pg.serial);
      if (!(pg.headerType & 0x02)) continue; // 非 BOS 页
      const first = firstPacketOfPage(buf, pg);
      if (first.length >= 7 && first[0] === 0x01 &&
          first[1] === 0x76 && first[2] === 0x6F && first[3] === 0x72 && first[4] === 0x62 && first[5] === 0x69 && first[6] === 0x73) {
        return { serial: pg.serial, codec: 'vorbis' };
      }
      if (first.length >= 8 && latin1Decode(first.subarray(0, 8)) === 'OpusHead') {
        return { serial: pg.serial, codec: 'opus' };
      }
    }
    // 没有 BOS 标志的异常文件：尝试直接看首个包特征
    for (const pg of pages) {
      const first = firstPacketOfPage(buf, pg);
      if (first.length >= 8 && latin1Decode(first.subarray(0, 8)) === 'OpusHead') return { serial: pg.serial, codec: 'opus' };
      if (first.length >= 7 && first[0] === 0x01 && latin1Decode(first.subarray(1, 7)) === 'vorbis') {
        return { serial: pg.serial, codec: 'vorbis' };
      }
    }
    return null;
  }

  function locateHeaderPackets(buf, streamPages, headerCount) {
    const packets = [];
    let cur = [];
    for (const pg of streamPages) {
      let segOff = 0;
      for (let i = 0; i < pg.segTable.length; i++) {
        const len = pg.segTable[i];
        cur.push(buf.subarray(pg.bodyStart + segOff, pg.bodyStart + segOff + len));
        segOff += len;
        if (len < 255) {
          packets.push(concat(cur));
          cur = [];
          if (packets.length === headerCount) {
            return { packets, endPage: pg, endSeg: i };
          }
        }
      }
    }
    throw new Error('OGG 头信息不完整');
  }

  function parseVorbisCommentPacket(data, prefixLen) {
    if (data.length < prefixLen + 8) return null;
    let p = prefixLen;
    const vendorLen = u32le(data, p); p += 4;
    if (p + vendorLen > data.length) return null;
    const vendor = tdUtf8.decode(data.subarray(p, p + vendorLen)); p += vendorLen;
    const count = u32le(data, p); p += 4;
    const comments = [];
    for (let i = 0; i < count && p + 4 <= data.length; i++) {
      const len = u32le(data, p); p += 4;
      if (p + len > data.length) break;
      comments.push(tdUtf8.decode(data.subarray(p, p + len))); p += len;
    }
    return { vendor, comments };
  }

  function buildVorbisCommentPacket(codec, vendor, comments) {
    const prefix = codec === 'vorbis'
      ? concat([new Uint8Array([0x03]), latin1Encode('vorbis')])
      : latin1Encode('OpusTags');
    const vendorBytes = te.encode(vendor || 'CoverTag');
    const parts = [prefix, u32leBytes(vendorBytes.length), vendorBytes, u32leBytes(comments.length)];
    for (const c of comments) {
      const b = te.encode(c);
      parts.push(u32leBytes(b.length), b);
    }
    if (codec === 'vorbis') parts.push(new Uint8Array([0x01])); // framing bit
    return concat(parts);
  }

  function readOgg(buf) {
    const meta = { format: 'ogg', title: '', artist: '', album: '', cover: null };
    const pages = parseOggPages(buf);
    if (!pages.length) return meta;
    const info = identifyOggStream(buf, pages);
    if (!info) return meta;
    meta.format = info.codec === 'opus' ? 'opus' : 'ogg';
    const streamPages = pages.filter((p) => p.serial === info.serial);
    const headerCount = info.codec === 'vorbis' ? 3 : 2;
    let loc;
    try { loc = locateHeaderPackets(buf, streamPages, headerCount); } catch (e) { return meta; }
    const prefixLen = info.codec === 'vorbis' ? 7 : 8;
    const vc = parseVorbisCommentPacket(loc.packets[1], prefixLen);
    if (!vc) return meta;
    for (const c of vc.comments) {
      const eq = c.indexOf('=');
      if (eq < 0) continue;
      const key = c.slice(0, eq).toUpperCase();
      const val = c.slice(eq + 1);
      if (key === 'TITLE' && !meta.title) meta.title = val;
      else if (key === 'ARTIST' && !meta.artist) meta.artist = val;
      else if (key === 'ALBUM' && !meta.album) meta.album = val;
    }
    const pic = extractVorbisPicture(vc.comments);
    if (pic) meta.cover = { mime: pic.mime, data: pic.data };
    return meta;
  }

  function embedOgg(buf, cover) {
    const c = normalizeCover(cover);
    const pages = parseOggPages(buf);
    if (!pages.length) throw new Error('无效的 OGG 文件');
    const info = identifyOggStream(buf, pages);
    if (!info) throw new Error('未在 OGG 中找到 Vorbis 或 Opus 音频流');
    const streamPages = pages.filter((p) => p.serial === info.serial);
    const headerCount = info.codec === 'vorbis' ? 3 : 2;
    const loc = locateHeaderPackets(buf, streamPages, headerCount);
    const prefixLen = info.codec === 'vorbis' ? 7 : 8;
    const oldVc = parseVorbisCommentPacket(loc.packets[1], prefixLen) || { vendor: 'CoverTag', comments: [] };
    const comments = filterPictureComments(oldVc.comments);
    comments.push('METADATA_BLOCK_PICTURE=' + bytesToBase64(buildFlacPictureData(c)));
    const newComment = buildVorbisCommentPacket(info.codec, oldVc.vendor, comments);

    const newPackets = info.codec === 'vorbis'
      ? [loc.packets[0], newComment, loc.packets[2]]
      : [loc.packets[0], newComment];

    let seq = streamPages[0].seq;
    const outParts = [];
    for (let i = 0; i < newPackets.length; i++) {
      const r = packetPages(newPackets[i], info.serial, seq, i === 0 ? 0x02 : 0, 0n);
      for (const pg of r.pages) outParts.push(pg);
      seq = r.nextSeq;
    }

    const endPage = loc.endPage;
    // 如果 header 包结束的页还有剩余段（后续音频包的数据），把这些段保留为一页
    if (loc.endSeg + 1 < endPage.segTable.length) {
      const restLacing = endPage.segTable.slice(loc.endSeg + 1);
      let bodyStart = endPage.bodyStart;
      for (let i = 0; i <= loc.endSeg; i++) bodyStart += endPage.segTable[i];
      let bodyLen = 0;
      for (const v of restLacing) bodyLen += v;
      const body = buf.subarray(bodyStart, bodyStart + bodyLen);
      const hType = endPage.headerType & ~0x02; // 去掉 BOS
      outParts.push(makeOggPage(hType, endPage.granule, info.serial, seq, restLacing, body));
      seq++;
    }

    for (const pg of pages) {
      if (pg.serial === info.serial) {
        if (pg.idx <= endPage.idx) continue; // 旧的 header 页全部丢弃
        outParts.push(makeOggPage(pg.headerType, pg.granule, pg.serial, seq++,
          pg.segTable, buf.subarray(pg.bodyStart, pg.end)));
      } else {
        outParts.push(buf.subarray(pg.start, pg.end)); // 其他逻辑流原样保留
      }
    }
    return concat(outParts);
  }

  // ============================================================
  // WAV (ID3 chunk)
  // ============================================================
  function parseWavChunks(buf) {
    if (buf.length < 12) return null;
    if (!(buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46)) return null;
    if (!(buf[8] === 0x57 && buf[9] === 0x41 && buf[10] === 0x56 && buf[11] === 0x45)) return null;
    const chunks = [];
    let p = 12;
    while (p + 8 <= buf.length) {
      const id = latin1Decode(buf.subarray(p, p + 4));
      let size = u32le(buf, p + 4);
      const dataStart = p + 8;
      let dataEnd = dataStart + size;
      if (dataEnd > buf.length || size === 0xFFFFFFFF || (id === 'data' && size === 0)) dataEnd = buf.length;
      chunks.push({ id, size, start: p, dataStart, dataEnd });
      p = dataEnd + ((dataEnd - dataStart) & 1);
    }
    return chunks;
  }

  function makeWavChunk(id, payload) {
    const pad = payload.length & 1;
    const out = new Uint8Array(8 + payload.length + pad);
    out.set(latin1Encode(id), 0);
    w32le(out, 4, payload.length);
    out.set(payload, 8);
    return out;
  }

  function readWav(buf) {
    const meta = { format: 'wav', title: '', artist: '', album: '', cover: null };
    const chunks = parseWavChunks(buf);
    if (!chunks) return meta;
    for (const c of chunks) {
      if (c.id === 'ID3 ' || c.id === 'id3 ') {
        const tag = parseId3v2(buf.subarray(c.dataStart, c.dataEnd));
        if (!tag) continue;
        const t = findId3Frame(tag.frames, 'TIT2');
        const a = findId3Frame(tag.frames, 'TPE1');
        const al = findId3Frame(tag.frames, 'TALB');
        if (t) meta.title = decodeId3Text(t.data);
        if (a) meta.artist = decodeId3Text(a.data);
        if (al) meta.album = decodeId3Text(al.data);
        const cover = readId3v2Cover(tag);
        if (cover) meta.cover = { mime: cover.mime, data: cover.data };
      } else if (c.id === 'LIST') {
        const payload = buf.subarray(c.dataStart, c.dataEnd);
        if (payload.length < 4 || latin1Decode(payload.subarray(0, 4)) !== 'INFO') continue;
        let p = 4;
        while (p + 8 <= payload.length) {
          const id = latin1Decode(payload.subarray(p, p + 4));
          const size = u32le(payload, p + 4);
          const ds = p + 8, de = Math.min(ds + size, payload.length);
          let val = latin1Decode(payload.subarray(ds, de)).replace(/\0+$/, '').trim();
          try {
            // LIST/INFO 常以本地代码页存储，这里尽量按 UTF-8 解码中文
            const utf = tdUtf8.decode(payload.subarray(ds, de)).replace(/\0+$/, '').trim();
            if (utf.indexOf('\uFFFD') < 0) val = utf;
          } catch (e) { /* ignore */ }
          if (id === 'INAM' && !meta.title) meta.title = val;
          else if (id === 'IART' && !meta.artist) meta.artist = val;
          else if (id === 'IPRD' && !meta.album) meta.album = val;
          p = de + (size & 1);
        }
      }
    }
    return meta;
  }

  function embedWav(buf, cover) {
    const c = normalizeCover(cover);
    const chunks = parseWavChunks(buf);
    if (!chunks) throw new Error('无效的 WAV 文件');
    const id3Tag = buildId3v2Tags([{ id: 'APIC', data: buildApicFrame(c) }], { padding: 0 });
    const parts = [];
    for (const ch of chunks) {
      if (ch.id === 'ID3 ' || ch.id === 'id3 ') continue;
      const payload = buf.subarray(ch.dataStart, ch.dataEnd);
      parts.push(makeWavChunk(ch.id, payload));
    }
    parts.push(makeWavChunk('ID3 ', id3Tag));
    let bodyLen = 4; // 'WAVE'
    for (const p of parts) bodyLen += p.length;
    const riff = new Uint8Array(12);
    riff.set(latin1Encode('RIFF'), 0);
    w32le(riff, 4, bodyLen);
    riff.set(latin1Encode('WAVE'), 8);
    return concat([riff, ...parts]);
  }

  // ============================================================
  // 统一入口
  // ============================================================
  function readMetadata(input) {
    const buf = input instanceof Uint8Array ? input : new Uint8Array(input);
    const format = detectFormat(buf);
    if (!format) return { format: null, title: '', artist: '', album: '', cover: null };
    try {
      if (format === 'mp3') return readMp3(buf);
      if (format === 'flac') return readFlac(buf);
      if (format === 'm4a') return readMp4(buf);
      if (format === 'ogg') return readOgg(buf);
      if (format === 'wav') return readWav(buf);
    } catch (e) {
      return { format: format, title: '', artist: '', album: '', cover: null, error: e.message };
    }
    return { format: null, title: '', artist: '', album: '', cover: null };
  }

  function embedCover(input, cover) {
    const buf = input instanceof Uint8Array ? input : new Uint8Array(input);
    const format = detectFormat(buf);
    if (!format) throw new Error('不支持的文件格式');
    let out;
    if (format === 'mp3') out = embedMp3(buf, cover);
    else if (format === 'flac') out = embedFlac(buf, cover);
    else if (format === 'm4a') out = embedMp4(buf, cover);
    else if (format === 'ogg') out = embedOgg(buf, cover);
    else if (format === 'wav') out = embedWav(buf, cover);
    else throw new Error('不支持的文件格式');
    return { data: out, format };
  }

  return {
    detectFormat,
    readMetadata,
    embedCover,
    sniffImageMime,
    // 导出内部工具便于测试
    _internal: {
      parseId3v2, parseFlacBlocks, parseOggPages, parseWavChunks, parseTopMp4Boxes,
      oggCrc, parseMp3Header
    }
  };
});
