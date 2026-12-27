const TABLE = new Int32Array(256)
for (let i = 0; i < 256; i++) {
  let c = i
  for (let bit = 0; bit < 8; bit++) {
    c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1
  }
  TABLE[i] = c
}

/** The CRC-32 that gzip, PNG and CRAM use, as an unsigned integer. */
export function crc32(bytes: Uint8Array) {
  const { length } = bytes
  let crc = -1
  for (let i = 0; i < length; i++) {
    crc = TABLE[(crc ^ bytes[i]!) & 0xff]! ^ (crc >>> 8)
  }
  return ~crc >>> 0
}
