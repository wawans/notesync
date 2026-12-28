/*
 * The same design as server/seal.ts, written for WebCrypto, which is what Cloudflare Workers have
 * instead of node:crypto: AES-256-GCM, with a key that HKDF-SHA-256 derives from the secret.
 *
 * The sealed text has the same layout as the one from the Node version (IV, tag, then the
 * encrypted text), so both open what the other has sealed. A deployment does not depend on that.
 */

const IV_BYTES = 12;
const TAG_BYTES = 16;
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

function fromBase64Url(text: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[\w-]*$/.test(text)) return null;
  try {
    const binary = atob(text.replaceAll('-', '+').replaceAll('_', '/'));
    return Uint8Array.from(binary, (char) => char.charCodeAt(0));
  } catch {
    return null;
  }
}

/** Encrypts short strings so they can live in a cookie the browser can neither read nor alter. */
export class Sealer {
  readonly #secret: string;
  #key: Promise<CryptoKey> | undefined;

  constructor(secret: string) {
    this.#secret = secret;
  }

  /** Derived on first use, so that a failure comes with the request that needs the key. */
  #getKey(): Promise<CryptoKey> {
    this.#key ??= crypto.subtle
      .importKey('raw', encoder.encode(this.#secret), 'HKDF', false, ['deriveKey'])
      .then((material) =>
        crypto.subtle.deriveKey(
          {
            name: 'HKDF',
            hash: 'SHA-256',
            salt: new Uint8Array(0),
            info: encoder.encode('notesync/session/v1'),
          },
          material,
          { name: 'AES-GCM', length: 256 },
          false,
          ['encrypt', 'decrypt'],
        ),
      );
    return this.#key;
  }

  async seal(plain: string): Promise<string> {
    const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
    const encrypted = new Uint8Array(
      await crypto.subtle.encrypt(
        { name: 'AES-GCM', iv, tagLength: TAG_BYTES * 8 },
        await this.#getKey(),
        encoder.encode(plain),
      ),
    );
    // WebCrypto puts the tag behind the text. The Node version puts it in front.
    const body = encrypted.subarray(0, encrypted.length - TAG_BYTES);
    const tag = encrypted.subarray(encrypted.length - TAG_BYTES);
    const sealed = new Uint8Array(IV_BYTES + TAG_BYTES + body.length);
    sealed.set(iv, 0);
    sealed.set(tag, IV_BYTES);
    sealed.set(body, IV_BYTES + TAG_BYTES);
    return toBase64Url(sealed);
  }

  /** Returns null for anything this server did not seal with the current key. */
  async open(sealed: string): Promise<string | null> {
    const raw = fromBase64Url(sealed);
    if (!raw || raw.length <= IV_BYTES + TAG_BYTES) return null;
    const iv = raw.subarray(0, IV_BYTES);
    const tag = raw.subarray(IV_BYTES, IV_BYTES + TAG_BYTES);
    const body = raw.subarray(IV_BYTES + TAG_BYTES);
    const encrypted = new Uint8Array(body.length + TAG_BYTES);
    encrypted.set(body, 0);
    encrypted.set(tag, body.length);
    try {
      const plain = await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv, tagLength: TAG_BYTES * 8 },
        await this.#getKey(),
        encrypted,
      );
      return decoder.decode(plain);
    } catch {
      return null;
    }
  }
}
