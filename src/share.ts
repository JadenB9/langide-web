// Shareable links: the program goes in the URL hash, deflated and
// base64url-encoded, so nothing is ever sent to a server.
//   #code=<deflate-raw, base64url>   (normal)
//   #src=<utf-8, base64url>          (browser without CompressionStream)

function toBase64Url(bytes: Uint8Array): string {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(s: string): Uint8Array {
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - s.length % 4) % 4);
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

// The longest program a link may hold, unpacked. A few thousand characters of address can
// otherwise unpack to gigabytes.
export const MAX_SHARED = 1_000_000;

async function pipe(bytes: Uint8Array, stream: GenericTransformStream, limit = Infinity): Promise<Uint8Array> {
  const reader = new Blob([bytes as Uint8Array<ArrayBuffer>]).stream().pipeThrough(stream).getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    size += value.length;
    if (size > limit) {
      reader.cancel().catch(() => {});
      throw new Error('too long');
    }
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

export async function encodeShareHash(source: string): Promise<string> {
  const bytes = new TextEncoder().encode(source);
  if (typeof CompressionStream === 'undefined') return '#src=' + toBase64Url(bytes);
  const packed = await pipe(bytes, new CompressionStream('deflate-raw'));
  return '#code=' + toBase64Url(packed);
}

// The program in `hash`, or null when it doesn't carry one or it's damaged
export async function decodeShareHash(hash: string): Promise<string | null> {
  const m = /^#(code|src)=([A-Za-z0-9_-]+)$/.exec(hash);
  if (!m) return null;
  try {
    let bytes = fromBase64Url(m[2]);
    if (m[1] === 'code') {
      if (typeof DecompressionStream === 'undefined') return null;
      bytes = await pipe(bytes, new DecompressionStream('deflate-raw'), MAX_SHARED);
    }
    return new TextDecoder().decode(bytes);
  } catch {
    return null;
  }
}
