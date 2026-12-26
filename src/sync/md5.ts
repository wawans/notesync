const SHIFTS = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21];
const SINES = Array.from({ length: 64 }, (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 2 ** 32));

/**
 * The checksum that Drive has for every file. Browsers do not come with it, because it is no good
 * against attackers. Here it only tells whether two texts are the same.
 */
export function md5(text: string): string {
  const bytes = new TextEncoder().encode(text);
  const size = ((bytes.length + 8) >> 6) * 64 + 64;
  const data = new DataView(new ArrayBuffer(size));
  new Uint8Array(data.buffer).set(bytes);
  data.setUint8(bytes.length, 0x80);
  data.setUint32(size - 8, bytes.length * 8, true);
  data.setUint32(size - 4, bytes.length / 2 ** 29, true);

  const state = [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476];
  for (let start = 0; start < size; start += 64) {
    let [a = 0, b = 0, c = 0, d = 0] = state;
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
      const sum = (a + mixed + (SINES[i] ?? 0) + data.getUint32(start + (word % 16) * 4, true)) | 0;
      const shift = SHIFTS[round * 4 + (i % 4)] ?? 0;
      a = d;
      d = c;
      c = b;
      b = (b + ((sum << shift) | (sum >>> (32 - shift)))) | 0;
    }
    [a, b, c, d].forEach((value, i) => {
      state[i] = ((state[i] ?? 0) + value) | 0;
    });
  }

  const result = new DataView(new ArrayBuffer(16));
  state.forEach((value, i) => {
    result.setUint32(i * 4, value, true);
  });
  return Array.from(new Uint8Array(result.buffer), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('');
}
