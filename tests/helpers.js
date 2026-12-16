/* 测试辅助函数 */
function stripId3v2(buf) {
  if (buf.length < 10) return buf;
  if (!(buf[0] === 0x49 && buf[1] === 0x44 && buf[2] === 0x33)) return buf;
  const size = ((buf[6] & 0x7F) << 21) | ((buf[7] & 0x7F) << 14) | ((buf[8] & 0x7F) << 7) | (buf[9] & 0x7F);
  let end = 10 + size;
  if (buf[5] & 0x10) end += 10;
  return buf.subarray(end);
}
module.exports = { stripId3v2 };
