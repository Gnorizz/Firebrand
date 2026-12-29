/**
 * FIREBRAND — Incremental O(1)-Memory FIPS 180-4 SHA-256Hasher.
 *
 * Pure TypeScript with zero dependencies on Node `node:crypto` or DOM APIs,
 * enabling streaming cryptographic integrity verification over multi-gigabyte
 * streams in Browser Web Workers, Node.js, and Bun without buffering chunks.
 */

const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

const INITIAL_H = new Uint32Array([
  0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
]);

function rotr(x: number, n: number): number {
  return (x >>> n) | (x << (32 - n));
}

export class StreamingSha256 {
  private readonly state = new Uint32Array(INITIAL_H);
  private readonly block = new Uint8Array(64);
  private readonly w = new Uint32Array(64);
  private blockOffset = 0;
  private totalBytes = 0;
  private finalizedDigest: string | null = null;

  public update(chunk: Uint8Array): this {
    if (this.finalizedDigest !== null) {
      throw new Error('Cannot update StreamingSha256 after digest() has been finalized.');
    }

    let offset = 0;
    const len = chunk.length;
    this.totalBytes += len;

    while (offset < len) {
      const space = 64 - this.blockOffset;
      const copyLen = Math.min(space, len - offset);
      this.block.set(chunk.subarray(offset, offset + copyLen), this.blockOffset);
      this.blockOffset += copyLen;
      offset += copyLen;

      if (this.blockOffset === 64) {
        this.compressBlock(this.block, 0);
        this.blockOffset = 0;
      }
    }

    return this;
  }

  public updateUtf8(text: string): this {
    return this.update(new TextEncoder().encode(text));
  }

  public digestHex(): string {
    if (this.finalizedDigest !== null) {
      return this.finalizedDigest;
    }

    const totalBits = this.totalBytes * 8;
    const highBits = Math.floor(totalBits / 0x100000000) >>> 0;
    const lowBits = totalBits >>> 0;

    // Append 0x80
    this.block[this.blockOffset] = 0x80;
    this.blockOffset += 1;

    if (this.blockOffset > 56) {
      this.block.fill(0, this.blockOffset, 64);
      this.compressBlock(this.block, 0);
      this.blockOffset = 0;
    }

    this.block.fill(0, this.blockOffset, 56);

    // Big-endian 64-bit length at bytes 56..63
    this.block[56] = (highBits >>> 24) & 0xff;
    this.block[57] = (highBits >>> 16) & 0xff;
    this.block[58] = (highBits >>> 8) & 0xff;
    this.block[59] = highBits & 0xff;
    this.block[60] = (lowBits >>> 24) & 0xff;
    this.block[61] = (lowBits >>> 16) & 0xff;
    this.block[62] = (lowBits >>> 8) & 0xff;
    this.block[63] = lowBits & 0xff;

    this.compressBlock(this.block, 0);

    let hex = '';
    for (let i = 0; i < 8; i += 1) {
      hex += (this.state[i] >>> 0).toString(16).padStart(8, '0');
    }
    this.finalizedDigest = hex;
    return hex;
  }

  private compressBlock(buf: Uint8Array, base: number): void {
    const w = this.w;
    for (let i = 0; i < 16; i += 1) {
      const idx = base + i * 4;
      w[i] =
        ((buf[idx] << 24) | (buf[idx + 1] << 16) | (buf[idx + 2] << 8) | buf[idx + 3]) >>> 0;
    }
    for (let i = 16; i < 64; i += 1) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = this.state[0];
    let b = this.state[1];
    let c = this.state[2];
    let d = this.state[3];
    let e = this.state[4];
    let f = this.state[5];
    let g = this.state[6];
    let h = this.state[7];

    for (let i = 0; i < 64; i += 1) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    this.state[0] = (this.state[0] + a) >>> 0;
    this.state[1] = (this.state[1] + b) >>> 0;
    this.state[2] = (this.state[2] + c) >>> 0;
    this.state[3] = (this.state[3] + d) >>> 0;
    this.state[4] = (this.state[4] + e) >>> 0;
    this.state[5] = (this.state[5] + f) >>> 0;
    this.state[6] = (this.state[6] + g) >>> 0;
    this.state[7] = (this.state[7] + h) >>> 0;
  }
}

export function computeSha256Hex(bytes: Uint8Array): string {
  return new StreamingSha256().update(bytes).digestHex();
}
