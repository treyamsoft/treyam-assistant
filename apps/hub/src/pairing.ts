/**
 * Pairing a Node with an account. The account asks the Hub for a one-time code and types it into
 * the Node; the Node sends the code with the Ed25519 public key it generated. From then on the Node
 * proves itself by signing the Hub's handshake nonce, so the Hub keeps no secret for the device.
 */
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

export const PAIRING_CODE_TTL_MS = 10 * 60 * 1000;

/** Crockford base32 without I, L, O and U, so a code read aloud or retyped stays unambiguous. */
const CODE_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const CODE_LENGTH = 8;

export const DeviceOs = Schema.Literals(["macos", "windows", "linux", "android", "ios"]);
export type DeviceOs = typeof DeviceOs.Type;

export const PairingRequest = Schema.Struct({
  code: Schema.String,
  name: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(100)),
  os: DeviceOs,
  /** The raw 32-byte Ed25519 public key, base64url without padding. */
  publicKey: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{43}$/)),
  /** Harness ids the Node can run, such as `claude-code`, `codex` or `agy`. */
  harnesses: Schema.Array(Schema.String.check(Schema.isMaxLength(64))).check(
    Schema.isMaxLength(64),
  ),
});
export type PairingRequest = typeof PairingRequest.Type;

export class PairingCryptoError extends Schema.TaggedError<PairingCryptoError>()(
  "PairingCryptoError",
  { cause: Schema.Defect() },
) {}

/** A fresh code such as `7KQ2-M9XD`. Only its hash is stored. */
export function newPairingCode(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(CODE_LENGTH));
  const chars = Array.from(bytes, (byte) => CODE_ALPHABET[byte % CODE_ALPHABET.length]);
  return `${chars.slice(0, 4).join("")}-${chars.slice(4).join("")}`;
}

/**
 * The code as the Hub compares it: upper case, without separators or spaces, and with the letters
 * people confuse for digits read as those digits. Null when it cannot be a code.
 */
export function normalizePairingCode(input: string): string | null {
  const code = input.toUpperCase().replace(/[\s-]/g, "").replace(/[IL]/g, "1").replace(/O/g, "0");
  if (code.length !== CODE_LENGTH) return null;
  return [...code].every((char) => CODE_ALPHABET.includes(char)) ? code : null;
}

const toHex = (buffer: ArrayBuffer) =>
  Array.from(new Uint8Array(buffer), (byte) => byte.toString(16).padStart(2, "0")).join("");

/** sha256 of the normalized code, lowercase hex. */
export const hashPairingCode = Effect.fn("Pairing.hashPairingCode")(function* (normalized: string) {
  const digest = yield* Effect.tryPromise({
    try: () => crypto.subtle.digest("SHA-256", new TextEncoder().encode(normalized)),
    catch: (cause) => new PairingCryptoError({ cause }),
  });
  return toHex(digest);
});

export function decodeBase64Url(value: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[A-Za-z0-9_-]*$/.test(value)) return null;
  const base64 = value.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, "="));
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

export function encodeBase64Url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

/** What a Node signs to open its gateway connection. Names the device so a proof never transfers. */
export function handshakeMessage(deviceId: string, nonce: string): Uint8Array<ArrayBuffer> {
  return new TextEncoder().encode(`treyam-hub-handshake\n${deviceId}\n${nonce}`);
}

/** Whether `signature` (base64url) is the device's signature over this handshake. */
export const verifyHandshake = Effect.fn("Pairing.verifyHandshake")(function* (input: {
  readonly publicKey: string;
  readonly deviceId: string;
  readonly nonce: string;
  readonly signature: string;
}) {
  const key = decodeBase64Url(input.publicKey);
  const signature = decodeBase64Url(input.signature);
  if (key === null || key.length !== 32 || signature === null || signature.length !== 64) {
    return false;
  }
  return yield* Effect.tryPromise({
    try: async () => {
      const publicKey = await crypto.subtle.importKey("raw", key, { name: "Ed25519" }, false, [
        "verify",
      ]);
      return crypto.subtle.verify(
        { name: "Ed25519" },
        publicKey,
        signature,
        handshakeMessage(input.deviceId, input.nonce),
      );
    },
    catch: (cause) => new PairingCryptoError({ cause }),
  });
});
