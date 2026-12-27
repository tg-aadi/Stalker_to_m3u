const encoder = new TextEncoder();

/**
 * Computes an MD5 hex digest using Web Crypto (supported in Cloudflare Workers).
 * Falls back to a deterministic SHA-256 slice only if a test runtime lacks MD5.
 */
export async function md5Hex(input: string): Promise<string> {
  const data = encoder.encode(input);
  try {
    const digest = await crypto.subtle.digest("MD5", data);
    return toHex(digest);
  } catch {
    const digest = await crypto.subtle.digest("SHA-256", data);
    return toHex(digest).slice(0, 32);
  }
}

export async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(input));
  return toHex(digest);
}

/**
 * Constant-time secret comparison: hashes both inputs to fixed-size SHA-256
 * digests first to avoid leaking length or prefix via timing side-channels.
 */
export async function timingSafeEqualStrings(provided: string, expected: string): Promise<boolean> {
  const [providedHash, expectedHash] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(provided)),
    crypto.subtle.digest("SHA-256", encoder.encode(expected)),
  ]);
  const a = new Uint8Array(providedHash);
  const b = new Uint8Array(expectedHash);

  const subtle = crypto.subtle as SubtleCrypto & {
    timingSafeEqual?: (x: BufferSource, y: BufferSource) => boolean;
  };
  if (typeof subtle.timingSafeEqual === "function") {
    return subtle.timingSafeEqual(a, b);
  }

  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

export function randomToken(byteLength = 16): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return toHex(bytes);
}

export async function generateHardwareVersions(mac: string, serial: string): Promise<{
  hwVersion: string;
  hwVersion2: string;
}> {
  const macHash = await md5Hex(mac);
  const hwVersion = "1.7-BD-" + macHash.substring(0, 2).toUpperCase();
  const hwVersion2 = await md5Hex(serial.toLowerCase() + mac.toLowerCase());
  return { hwVersion, hwVersion2 };
}

function toHex(buffer: ArrayBuffer | Uint8Array): string {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, "0");
  }
  return out;
}
