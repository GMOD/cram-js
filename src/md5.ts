// MD5, written from RFC 1321. WebCrypto has no MD5, so there is no platform
// version to call in a browser.

const K = new Int32Array(64)
for (let i = 0; i < 64; i++) {
  K[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 2 ** 32)
}

/** Mix the 64-byte blocks in `bytes[0, end)` into `state`. */
function addBlocks(state: Int32Array, bytes: Uint8Array, end: number) {
  const w = new Int32Array(16)
  let a = state[0]!
  let b = state[1]!
  let c = state[2]!
  let d = state[3]!
  for (let offset = 0; offset < end; offset += 64) {
    for (let i = 0, p = offset; i < 16; i++, p += 4) {
      w[i] =
        bytes[p]! |
        (bytes[p + 1]! << 8) |
        (bytes[p + 2]! << 16) |
        (bytes[p + 3]! << 24)
    }
    const a0 = a
    const b0 = b
    const c0 = c
    const d0 = d
    let x: number
    // Four steps per iteration, so the RFC's rotation of a, b, c, d through the
    // steps is in the names rather than in moves
    for (let i = 0; i < 16; i += 4) {
      x = (a + (d ^ (b & (c ^ d))) + w[i]! + K[i]!) | 0
      a = (b + ((x << 7) | (x >>> 25))) | 0
      x = (d + (c ^ (a & (b ^ c))) + w[i + 1]! + K[i + 1]!) | 0
      d = (a + ((x << 12) | (x >>> 20))) | 0
      x = (c + (b ^ (d & (a ^ b))) + w[i + 2]! + K[i + 2]!) | 0
      c = (d + ((x << 17) | (x >>> 15))) | 0
      x = (b + (a ^ (c & (d ^ a))) + w[i + 3]! + K[i + 3]!) | 0
      b = (c + ((x << 22) | (x >>> 10))) | 0
    }
    for (let i = 16; i < 32; i += 4) {
      x = (a + (c ^ (d & (b ^ c))) + w[(5 * i + 1) & 15]! + K[i]!) | 0
      a = (b + ((x << 5) | (x >>> 27))) | 0
      x = (d + (b ^ (c & (a ^ b))) + w[(5 * i + 6) & 15]! + K[i + 1]!) | 0
      d = (a + ((x << 9) | (x >>> 23))) | 0
      x = (c + (a ^ (b & (d ^ a))) + w[(5 * i + 11) & 15]! + K[i + 2]!) | 0
      c = (d + ((x << 14) | (x >>> 18))) | 0
      x = (b + (d ^ (a & (c ^ d))) + w[(5 * i) & 15]! + K[i + 3]!) | 0
      b = (c + ((x << 20) | (x >>> 12))) | 0
    }
    for (let i = 32; i < 48; i += 4) {
      x = (a + (b ^ c ^ d) + w[(3 * i + 5) & 15]! + K[i]!) | 0
      a = (b + ((x << 4) | (x >>> 28))) | 0
      x = (d + (a ^ b ^ c) + w[(3 * i + 8) & 15]! + K[i + 1]!) | 0
      d = (a + ((x << 11) | (x >>> 21))) | 0
      x = (c + (d ^ a ^ b) + w[(3 * i + 11) & 15]! + K[i + 2]!) | 0
      c = (d + ((x << 16) | (x >>> 16))) | 0
      x = (b + (c ^ d ^ a) + w[(3 * i + 14) & 15]! + K[i + 3]!) | 0
      b = (c + ((x << 23) | (x >>> 9))) | 0
    }
    for (let i = 48; i < 64; i += 4) {
      x = (a + (c ^ (b | ~d)) + w[(7 * i) & 15]! + K[i]!) | 0
      a = (b + ((x << 6) | (x >>> 26))) | 0
      x = (d + (b ^ (a | ~c)) + w[(7 * i + 7) & 15]! + K[i + 1]!) | 0
      d = (a + ((x << 10) | (x >>> 22))) | 0
      x = (c + (a ^ (d | ~b)) + w[(7 * i + 14) & 15]! + K[i + 2]!) | 0
      c = (d + ((x << 15) | (x >>> 17))) | 0
      x = (b + (d ^ (c | ~a)) + w[(7 * i + 5) & 15]! + K[i + 3]!) | 0
      b = (c + ((x << 21) | (x >>> 11))) | 0
    }
    a = (a + a0) | 0
    b = (b + b0) | 0
    c = (c + c0) | 0
    d = (d + d0) | 0
  }
  state[0] = a
  state[1] = b
  state[2] = c
  state[3] = d
}

/** The MD5 of `bytes`, as lowercase hex. */
export function md5(bytes: Uint8Array) {
  const { length } = bytes
  const state = new Int32Array([0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476])
  const remainder = length % 64
  addBlocks(state, bytes, length - remainder)

  // the leftover bytes, a 0x80, zeros, then the length in bits
  const tail = new Uint8Array(remainder < 56 ? 64 : 128)
  tail.set(bytes.subarray(length - remainder))
  tail[remainder] = 0x80
  const tailView = new DataView(tail.buffer)
  tailView.setUint32(tail.length - 8, length * 8, true)
  tailView.setUint32(tail.length - 4, Math.floor(length / 2 ** 29), true)
  addBlocks(state, tail, tail.length)

  const digest = new DataView(new ArrayBuffer(16))
  let hex = ''
  for (let i = 0; i < 4; i++) {
    digest.setInt32(i * 4, state[i]!, true)
    hex += digest
      .getUint32(i * 4)
      .toString(16)
      .padStart(8, '0')
  }
  return hex
}
