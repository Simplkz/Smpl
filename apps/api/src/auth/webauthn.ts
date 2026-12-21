// WebAuthn Level 2 relying-party checks for passkeys (M2, ADR-0003), on node:crypto only.
// No own cryptography: signatures are checked by node:crypto (ECDSA P-256 with SHA-256, Ed25519, RSA PKCS#1 v1.5 with
// SHA-256). This file only decodes the WebAuthn structures (a bounded CBOR subset) and applies the steps of
// https://www.w3.org/TR/webauthn-2/#sctn-registering-a-new-credential and #sctn-verifying-assertion.
// Attestation is not required (we ask for "none"); the statement is ignored, as the specification allows.
import { BadRequestException } from '@nestjs/common';
import { createHash, createPublicKey, timingSafeEqual, verify, type KeyObject } from 'node:crypto';

export const passkeyAlgorithms = [-7, -8, -257] as const; // ES256, EdDSA (Ed25519), RS256
export type PasskeyAlgorithm = typeof passkeyAlgorithms[number];

const reject = (detail: string) => new BadRequestException(`Passkey check failed: ${detail}`);

// ---------- base64url ----------
export function fromBase64url(value: unknown, what: string, max: number): Buffer {
  if (typeof value !== 'string' || value.length === 0 || value.length > Math.ceil(max * 4 / 3) || !/^[A-Za-z0-9_-]+$/.test(value)) {
    throw reject(`${what} is not base64url`);
  }
  const bytes = Buffer.from(value, 'base64url');
  if (bytes.length > max || bytes.toString('base64url') !== value) throw reject(`${what} is not canonical base64url`);
  return bytes;
}

// ---------- CBOR (RFC 8949), the subset WebAuthn uses ----------
type Cbor = number | bigint | Buffer | string | boolean | null | Cbor[] | Map<Cbor, Cbor>;

function decodeCbor(bytes: Buffer, start: number, depth = 0): { value: Cbor; end: number } {
  if (depth > 8) throw reject('CBOR nests too deep');
  const need = (at: number, length: number) => { if (at + length > bytes.length) throw reject('CBOR is cut short'); };
  need(start, 1);
  const head = bytes[start];
  const major = head >> 5;
  const info = head & 0x1f;
  let at = start + 1;
  let argument: number;
  if (info < 24) argument = info;
  else if (info === 24) { need(at, 1); argument = bytes[at]; at += 1; }
  else if (info === 25) { need(at, 2); argument = bytes.readUInt16BE(at); at += 2; }
  else if (info === 26) { need(at, 4); argument = bytes.readUInt32BE(at); at += 4; }
  else throw reject('CBOR item is too large or indefinite');

  switch (major) {
    case 0: return { value: argument, end: at };
    case 1: return { value: -1 - argument, end: at };
    case 2: need(at, argument); return { value: bytes.subarray(at, at + argument), end: at + argument };
    case 3: {
      need(at, argument);
      const text = bytes.subarray(at, at + argument).toString('utf8');
      return { value: text, end: at + argument };
    }
    case 4: {
      if (argument > 64) throw reject('CBOR array is too long');
      const items: Cbor[] = [];
      for (let i = 0; i < argument; i += 1) {
        const item = decodeCbor(bytes, at, depth + 1);
        items.push(item.value);
        at = item.end;
      }
      return { value: items, end: at };
    }
    case 5: {
      if (argument > 64) throw reject('CBOR map is too long');
      const map = new Map<Cbor, Cbor>();
      for (let i = 0; i < argument; i += 1) {
        const key = decodeCbor(bytes, at, depth + 1);
        if (typeof key.value !== 'number' && typeof key.value !== 'string') throw reject('CBOR map key is not a number or text');
        if (map.has(key.value)) throw reject('CBOR map repeats a key');
        const item = decodeCbor(bytes, key.end, depth + 1);
        map.set(key.value, item.value);
        at = item.end;
      }
      return { value: map, end: at };
    }
    case 7:
      if (info === 20) return { value: false, end: at };
      if (info === 21) return { value: true, end: at };
      if (info === 22) return { value: null, end: at };
      throw reject('CBOR simple value or float is not expected');
    default:
      throw reject('CBOR tags are not expected');
  }
}

function decodeWhole(bytes: Buffer): Cbor {
  const { value, end } = decodeCbor(bytes, 0);
  if (end !== bytes.length) throw reject('CBOR has trailing bytes');
  return value;
}

// ---------- COSE public keys (RFC 9053) ----------
function coseToKey(cose: Cbor): { key: KeyObject; algorithm: PasskeyAlgorithm } {
  if (!(cose instanceof Map)) throw reject('the public key is not a COSE map');
  const field = (label: number) => cose.get(label);
  const bytesOf = (label: number, length?: number) => {
    const value = field(label);
    if (!Buffer.isBuffer(value) || (length !== undefined && value.length !== length)) throw reject('the public key has a wrong field');
    return value.toString('base64url');
  };
  const kty = field(1);
  const alg = field(3);
  if (alg === -7 && kty === 2 && field(-1) === 1) {
    return { algorithm: -7, key: createPublicKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', x: bytesOf(-2, 32), y: bytesOf(-3, 32) } }) };
  }
  if (alg === -8 && kty === 1 && field(-1) === 6) {
    return { algorithm: -8, key: createPublicKey({ format: 'jwk', key: { kty: 'OKP', crv: 'Ed25519', x: bytesOf(-2, 32) } }) };
  }
  if (alg === -257 && kty === 3) {
    const key = createPublicKey({ format: 'jwk', key: { kty: 'RSA', n: bytesOf(-1), e: bytesOf(-2) } });
    if ((key.asymmetricKeyDetails?.modulusLength ?? 0) < 2048) throw reject('the RSA key is shorter than 2048 bits');
    return { algorithm: -257, key };
  }
  throw reject('the key algorithm is not supported');
}

export function verifySignature(algorithm: number, publicKeyDer: Buffer, data: Buffer, signature: Buffer): boolean {
  const key = createPublicKey({ key: publicKeyDer, format: 'der', type: 'spki' });
  try {
    if (algorithm === -7) return verify('sha256', data, { key, dsaEncoding: 'der' }, signature);
    if (algorithm === -257) return verify('sha256', data, key, signature);
    if (algorithm === -8) return verify(null, data, key, signature);
  } catch {
    return false;
  }
  return false;
}

// ---------- authenticator data ----------
const FLAG_UP = 0x01;
const FLAG_UV = 0x04;
const FLAG_BS = 0x10;
const FLAG_AT = 0x40;
const FLAG_ED = 0x80;

interface AuthenticatorData {
  rpIdHash: Buffer;
  flags: number;
  signCount: number;
  credentialId?: Buffer;
  credentialKey?: Cbor;
}

function parseAuthenticatorData(bytes: Buffer): AuthenticatorData {
  if (bytes.length < 37) throw reject('authenticator data is too short');
  const flags = bytes[32];
  const result: AuthenticatorData = { rpIdHash: bytes.subarray(0, 32), flags, signCount: bytes.readUInt32BE(33) };
  let at = 37;
  if (flags & FLAG_AT) {
    if (bytes.length < at + 18) throw reject('attested credential data is cut short');
    const idLength = bytes.readUInt16BE(at + 16);
    at += 18;
    if (idLength < 16 || idLength > 1023 || bytes.length < at + idLength) throw reject('credential id has a wrong length');
    result.credentialId = bytes.subarray(at, at + idLength);
    at += idLength;
    const key = decodeCbor(bytes, at);
    result.credentialKey = key.value;
    at = key.end;
  }
  if (flags & FLAG_ED) {
    at = decodeCbor(bytes, at).end; // extensions are read past and not used
  }
  if (at !== bytes.length) throw reject('authenticator data has trailing bytes');
  return result;
}

function sameBytes(a: Buffer, b: Buffer) {
  return a.length === b.length && timingSafeEqual(a, b);
}

// ---------- the two ceremonies ----------
export interface RelyingParty {
  id: string; // host name of APP_ORIGIN
  origin: string; // APP_ORIGIN
}

function checkClientData(clientDataJSON: Buffer, type: 'webauthn.create' | 'webauthn.get', challenge: string, party: RelyingParty) {
  let data: { type?: unknown; challenge?: unknown; origin?: unknown; crossOrigin?: unknown };
  try {
    data = JSON.parse(clientDataJSON.toString('utf8'));
  } catch {
    throw reject('client data is not JSON');
  }
  if (data.type !== type) throw reject('client data has a wrong type');
  if (data.challenge !== challenge) throw reject('the challenge does not match');
  if (data.origin !== party.origin) throw reject('the origin does not match');
  if (data.crossOrigin === true) throw reject('a cross-origin call is not allowed');
}

function checkFlags(auth: AuthenticatorData, party: RelyingParty) {
  if (!sameBytes(auth.rpIdHash, createHash('sha256').update(party.id).digest())) throw reject('the site does not match');
  if (!(auth.flags & FLAG_UP)) throw reject('the user was not present');
  if (!(auth.flags & FLAG_UV)) throw reject('the user was not verified');
}

export interface NewPasskey {
  credentialId: Buffer;
  publicKey: Buffer; // SubjectPublicKeyInfo, DER
  algorithm: PasskeyAlgorithm;
  signCount: number;
  backedUp: boolean;
}

/** Registration: checks the client data and the authenticator data and returns the new public key. */
export function verifyRegistration(input: { clientDataJSON: Buffer; attestationObject: Buffer; rawId: Buffer },
  challenge: string, party: RelyingParty): NewPasskey {
  checkClientData(input.clientDataJSON, 'webauthn.create', challenge, party);
  const attestation = decodeWhole(input.attestationObject);
  if (!(attestation instanceof Map) || typeof attestation.get('fmt') !== 'string' || !Buffer.isBuffer(attestation.get('authData'))) {
    throw reject('the attestation object is malformed');
  }
  const auth = parseAuthenticatorData(attestation.get('authData') as Buffer);
  checkFlags(auth, party);
  if (!auth.credentialId || auth.credentialKey === undefined) throw reject('no new credential in the answer');
  if (!sameBytes(auth.credentialId, input.rawId)) throw reject('the credential id does not match');
  const { key, algorithm } = coseToKey(auth.credentialKey);
  return {
    credentialId: Buffer.from(auth.credentialId),
    publicKey: key.export({ format: 'der', type: 'spki' }),
    algorithm,
    signCount: auth.signCount,
    backedUp: Boolean(auth.flags & FLAG_BS),
  };
}

/** Sign-in: checks an assertion against a stored key; returns the new signature counter. */
export function verifyAssertion(input: { clientDataJSON: Buffer; authenticatorData: Buffer; signature: Buffer },
  challenge: string, party: RelyingParty, stored: { publicKey: Buffer; algorithm: number; signCount: number }) {
  checkClientData(input.clientDataJSON, 'webauthn.get', challenge, party);
  const auth = parseAuthenticatorData(input.authenticatorData);
  checkFlags(auth, party);
  if (auth.credentialId) throw reject('an assertion must not carry a new credential');
  const signed = Buffer.concat([input.authenticatorData, createHash('sha256').update(input.clientDataJSON).digest()]);
  if (!verifySignature(stored.algorithm, stored.publicKey, signed, input.signature)) throw reject('the signature is not valid');
  // A counter that does not grow means a cloned authenticator (spec step 21); 0 and 0 means the authenticator keeps none.
  const cloned = (auth.signCount !== 0 || stored.signCount !== 0) && auth.signCount <= stored.signCount;
  return { signCount: auth.signCount, backedUp: Boolean(auth.flags & FLAG_BS), cloned };
}

export function relyingParty(): RelyingParty {
  const isProduction = process.env.NODE_ENV === 'production';
  const origin = process.env.APP_ORIGIN ?? (isProduction ? '' : 'http://127.0.0.1:3001');
  const url = new URL(origin);
  return { id: url.hostname, origin: url.origin };
}
