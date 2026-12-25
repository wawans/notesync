const ALPHABET = '0123456789abcdefghjkmnpqrstvwxyz';

/**
 * A 20-character random ID (100 bits). Uses getRandomValues because crypto.randomUUID does not
 * exist on plain-HTTP origins, where a self-hosted instance may well be opened.
 */
export function newId(): string {
  let id = '';
  for (const byte of crypto.getRandomValues(new Uint8Array(20))) id += ALPHABET[byte & 31];
  return id;
}
