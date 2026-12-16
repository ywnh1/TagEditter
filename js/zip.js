/*!
 * SimpleZip - 极简 ZIP 打包（仅 store 模式，不压缩）
 * 音频与图片本身已压缩，存储模式打包速度快且零依赖。
 */
(function (root) {
  'use strict';

  const CRC_TABLE = (function () {
    const table = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      let c = i;
      for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      table[i] = c >>> 0;
    }
    return table;
  })();

  function crc32(bytes) {
    let crc = 0xFFFFFFFF;
    for (let i = 0; i < bytes.length; i++) {
      crc = (crc >>> 8) ^ CRC_TABLE[(crc ^ bytes[i]) & 0xFF];
    }
    return (crc ^ 0xFFFFFFFF) >>> 0;
  }

  function dosTime(d) {
    return ((d.getHours() & 0x1F) << 11) | ((d.getMinutes() & 0x3F) << 5) | ((d.getSeconds() >> 1) & 0x1F);
  }
  function dosDate(d) {
    return (((d.getFullYear() - 1980) & 0x7F) << 9) | (((d.getMonth() + 1) & 0x0F) << 5) | (d.getDate() & 0x1F);
  }

  function u16(arr, off, v) { arr[off] = v & 0xFF; arr[off + 1] = (v >>> 8) & 0xFF; }
  function u32(arr, off, v) { arr[off] = v & 0xFF; arr[off + 1] = (v >>> 8) & 0xFF; arr[off + 2] = (v >>> 16) & 0xFF; arr[off + 3] = (v >>> 24) & 0xFF; }

  /**
   * @param {Array<{name: string, data: Uint8Array}>} entries
   * @returns {Uint8Array} 完整 ZIP 文件字节
   */
  function createZip(entries) {
    const enc = new TextEncoder();
    const now = new Date();
    const time = dosTime(now), date = dosDate(now);
    const localParts = [];
    const centralParts = [];
    let offset = 0;

    for (const entry of entries) {
      const nameBytes = enc.encode(entry.name);
      const data = entry.data;
      const crc = crc32(data);
      const size = data.length;
      if (size > 0xFFFFFFFE) throw new Error('文件过大，无法打包为 ZIP: ' + entry.name);

      const local = new Uint8Array(30 + nameBytes.length);
      local[0] = 0x50; local[1] = 0x4B; local[2] = 0x03; local[3] = 0x04;
      u16(local, 4, 20);              // version needed
      u16(local, 6, 0x0800);          // flags: UTF-8 文件名
      u16(local, 8, 0);               // method: store
      u16(local, 10, time);
      u16(local, 12, date);
      u32(local, 14, crc);
      u32(local, 18, size);
      u32(local, 22, size);
      u16(local, 26, nameBytes.length);
      u16(local, 28, 0);
      local.set(nameBytes, 30);
      localParts.push(local, data);

      const central = new Uint8Array(46 + nameBytes.length);
      central[0] = 0x50; central[1] = 0x4B; central[2] = 0x01; central[3] = 0x02;
      u16(central, 4, 20);            // version made by
      u16(central, 6, 20);            // version needed
      u16(central, 8, 0x0800);
      u16(central, 10, 0);
      u16(central, 12, time);
      u16(central, 14, date);
      u32(central, 16, crc);
      u32(central, 20, size);
      u32(central, 24, size);
      u16(central, 28, nameBytes.length);
      u16(central, 30, 0);
      u16(central, 32, 0);
      u16(central, 34, 0);
      u16(central, 36, 0);
      u32(central, 38, 0);
      u32(central, 42, offset);
      central.set(nameBytes, 46);
      centralParts.push(central);

      offset += local.length + size;
    }

    let centralSize = 0;
    for (const p of centralParts) centralSize += p.length;

    const eocd = new Uint8Array(22);
    eocd[0] = 0x50; eocd[1] = 0x4B; eocd[2] = 0x05; eocd[3] = 0x06;
    u16(eocd, 4, 0);
    u16(eocd, 6, 0);
    u16(eocd, 8, entries.length);
    u16(eocd, 10, entries.length);
    u32(eocd, 12, centralSize);
    u32(eocd, 16, offset);
    u16(eocd, 20, 0);

    const total = offset + centralSize + eocd.length;
    const out = new Uint8Array(total);
    let pos = 0;
    for (const p of localParts) { out.set(p, pos); pos += p.length; }
    for (const p of centralParts) { out.set(p, pos); pos += p.length; }
    out.set(eocd, pos);
    return out;
  }

  root.SimpleZip = { createZip, crc32 };
})(typeof globalThis !== 'undefined' ? globalThis : this);
