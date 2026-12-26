const SHIFTS = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21];
const SINES = Int32Array.from({ length: 64 }, (_, i) => Math.abs(Math.sin(i + 1)) * 2 ** 32);
/** How much is hashed before the page gets a chance to react to something else. */
const SLICE = 2 ** 20;

/**
 * The checksum that Drive has for every file. Browsers do not come with it, because it is no good
 * against attackers. Here it only tells whether two files are the same.
 */
class Md5 {
  readonly #state = Int32Array.of(0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476);
  readonly #words = new Int32Array(16);

  /** Takes whole blocks of 64 bytes. */
  add(bytes: Uint8Array): void {
    const words = this.#words;
    const state = this.#state;
    for (let start = 0; start < bytes.length; start += 64) {
      for (let i = 0, at = start; i < 16; i++, at += 4) {
        words[i] =
          (bytes[at] as number) |
          ((bytes[at + 1] as number) << 8) |
          ((bytes[at + 2] as number) << 16) |
          ((bytes[at + 3] as number) << 24);
      }
      let a = state[0] as number;
      let b = state[1] as number;
      let c = state[2] as number;
      let d = state[3] as number;
      for (let i = 0; i < 64; i++) {
        const round = i >> 4;
        let mixed = c ^ (b | ~d);
        let word = 7 * i;
        if (round === 0) {
          mixed = (b & c) | (~b & d);
          word = i;
        } else if (round === 1) {
          mixed = (b & d) | (c & ~d);
          word = 5 * i + 1;
        } else if (round === 2) {
          mixed = b ^ c ^ d;
          word = 3 * i + 5;
        }
        const sum = (a + mixed + (SINES[i] as number) + (words[word & 15] as number)) | 0;
        const shift = SHIFTS[round * 4 + (i & 3)] as number;
        a = d;
        d = c;
        c = b;
        b = (b + ((sum << shift) | (sum >>> (32 - shift)))) | 0;
      }
      state[0] = (state[0] as number) + a;
      state[1] = (state[1] as number) + b;
      state[2] = (state[2] as number) + c;
      state[3] = (state[3] as number) + d;
    }
  }

  /** Takes what is left, and how much there was altogether. */
  finish(rest: Uint8Array, length: number): string {
    const last = new Uint8Array(rest.length < 56 ? 64 : 128);
    last.set(rest);
    last[rest.length] = 0x80;
    const view = new DataView(last.buffer);
    view.setUint32(last.length - 8, (length * 8) >>> 0, true);
    view.setUint32(last.length - 4, Math.floor(length / 2 ** 29), true);
    this.add(last);

    const result = new DataView(new ArrayBuffer(16));
    this.#state.forEach((value, i) => {
      result.setInt32(i * 4, value, true);
    });
    return Array.from(new Uint8Array(result.buffer), (byte) =>
      byte.toString(16).padStart(2, '0'),
    ).join('');
  }
}

export function md5(content: string | Uint8Array): string {
  const bytes = typeof content === 'string' ? new TextEncoder().encode(content) : content;
  const whole = bytes.length - (bytes.length % 64);
  const hash = new Md5();
  hash.add(bytes.subarray(0, whole));
  return hash.finish(bytes.subarray(whole), bytes.length);
}

/** The same for files, which can be so large that the page would freeze in the meantime. */
export async function md5OfFile(bytes: Uint8Array): Promise<string> {
  const whole = bytes.length - (bytes.length % 64);
  const hash = new Md5();
  for (let start = 0; start < whole; start += SLICE) {
    if (start > 0) await new Promise((resolve) => setTimeout(resolve));
    hash.add(bytes.subarray(start, Math.min(start + SLICE, whole)));
  }
  return hash.finish(bytes.subarray(whole), bytes.length);
}
