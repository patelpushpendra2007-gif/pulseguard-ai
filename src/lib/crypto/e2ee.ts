// Native Web Crypto API E2EE + exact 64-byte AES-256-GCM SMS frame.
// 36B packed telemetry + 12B IV + 16B auth tag = 64B = 88 Base64 characters.

import type { TriggerType } from '@/types/pulseguard';

const TRIGGER_FLAG_MAP: Record<TriggerType, number> = {
  MANUAL_SOS: 1,
  SAFEWORD_VOICE: 2,
  PPG_BIOMETRIC_DISTRESS: 3,
  AUTOMOTIVE_CRASH_OBD: 4,
  AUTOMOTIVE_ROLLOVER_IMU: 5,
  PULSEBOX_HARDWARE_SOS: 6,
};

export interface EphemeralEcdhSession {
  keyPair: CryptoKeyPair;
  publicKeyJwk: JsonWebKey;
  aesKey: CryptoKey;
  createdAtIso: string;
}

export interface PackedTelemetryInput {
  lat: number;
  lng: number;
  timestampSec?: number;
  medicalProfileSummary: string;
  hrBpm: number;
  spo2Pct: number;
  hrvRmssdMs: number;
  deviceUid: string;
  triggerType: TriggerType;
  offlineQueued: boolean;
}

export interface SealedEmergencyPacket {
  smsFrame64BBase64: string;
  smsFrameByteLength: number;
  smsBase64CharLength: number;
  gsm160HeadroomChars: number;
  encryptedPayloadBase64: string;
  payloadSha256Hex: string;
  deviceHashHex: string;
  gcmAuthTagHex: string;
  ephemeralPublicKeyJwk: JsonWebKey;
  ivHex: string;
  medicalHashHex: string;
  telemetryBreakdownHex: string;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64.trim());
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

/**
 * Generates a fresh ephemeral ECDH P-256 keypair and derives an AES-256-GCM session key.
 */
export async function createEphemeralEcdhSession(
  peerPublicKeyJwk?: JsonWebKey | null
): Promise<EphemeralEcdhSession> {
  const keyPair = await crypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    ['deriveBits']
  );

  const publicKeyJwk = await crypto.subtle.exportKey('jwk', keyPair.publicKey);

  // If peer public key is provided (e.g. responder/dispatch public key), derive shared ECDH secret with peer;
  // otherwise derive against a fresh companion P-256 ephemeral public key so ECDH P-256 DH derivation always executes cleanly.
  let peerPublicKey: CryptoKey;
  if (peerPublicKeyJwk && peerPublicKeyJwk.kty === 'EC') {
    peerPublicKey = await crypto.subtle.importKey(
      'jwk',
      peerPublicKeyJwk,
      { name: 'ECDH', namedCurve: 'P-256' },
      false,
      []
    );
  } else {
    const responderPair = await crypto.subtle.generateKey(
      { name: 'ECDH', namedCurve: 'P-256' },
      false,
      ['deriveBits']
    );
    peerPublicKey = responderPair.publicKey;
  }

  const sharedBits = await crypto.subtle.deriveBits(
    { name: 'ECDH', public: peerPublicKey },
    keyPair.privateKey,
    256
  );

  // Hash ECDH shared secret through SHA-256 for uniform 256-bit AES-GCM session key
  const sessionKeyMaterial = await crypto.subtle.digest('SHA-256', sharedBits);
  const aesKey = await crypto.subtle.importKey(
    'raw',
    sessionKeyMaterial,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );

  return {
    keyPair,
    publicKeyJwk,
    aesKey,
    createdAtIso: new Date().toISOString(),
  };
}

/**
 * Packs exact 36-byte binary telemetry ArrayBuffer:
 * - Bytes 0..3   (4B): Float32 Latitude (BE)
 * - Bytes 4..7   (4B): Float32 Longitude (BE)
 * - Bytes 8..11  (4B): Uint32 Unix Timestamp in seconds (BE)
 * - Bytes 12..19 (8B): Truncated SHA-256 Medical Profile Hash
 * - Byte  20     (1B): Uint8 Heart Rate BPM (0..255)
 * - Byte  21     (1B): Uint8 SpO2 % (0..100)
 * - Byte  22     (1B): Uint8 HRV RMSSD ms (clamped 0..255)
 * - Byte  23     (1B): Uint8 Status/Trigger Flags (low 4 bits = trigger, bit 4 = offline)
 * - Bytes 24..35 (12B): Truncated SHA-256 hash of the device UID
 */
export async function pack36ByteTelemetryBuffer(
  input: PackedTelemetryInput
): Promise<{ buffer: ArrayBuffer; medicalHashHex: string; deviceHashHex: string }> {
  if (!input.deviceUid.trim()) throw new Error('A device UID is required to seal telemetry.');
  const buf = new ArrayBuffer(36);
  const view = new DataView(buf);
  const bytes = new Uint8Array(buf);

  view.setFloat32(0, input.lat, false);
  view.setFloat32(4, input.lng, false);
  const tsSec = (input.timestampSec ?? Math.floor(Date.now() / 1000)) >>> 0;
  view.setUint32(8, tsSec, false);

  const medDigest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(input.medicalProfileSummary)
  );
  const medHash8 = new Uint8Array(medDigest).slice(0, 8);
  bytes.set(medHash8, 12);

  view.setUint8(20, Math.max(0, Math.min(255, Math.round(input.hrBpm))));
  view.setUint8(21, Math.max(0, Math.min(100, Math.round(input.spo2Pct))));
  view.setUint8(22, Math.max(0, Math.min(255, Math.round(input.hrvRmssdMs))));

  const triggerCode = TRIGGER_FLAG_MAP[input.triggerType] ?? 1;
  const flags = (triggerCode & 0x0f) | (input.offlineQueued ? 0x10 : 0x00);
  view.setUint8(23, flags);

  const deviceDigest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(input.deviceUid)
  );
  const deviceHash12 = new Uint8Array(deviceDigest).slice(0, 12);
  bytes.set(deviceHash12, 24);

  return {
    buffer: buf,
    medicalHashHex: bytesToHex(medHash8),
    deviceHashHex: bytesToHex(deviceHash12),
  };
}

/**
 * Encrypts the 36-byte binary telemetry buffer + rich incident payload with AES-256-GCM
 * using the incident's ephemeral ECDH-derived session key.
 * Produces an exact 64-byte binary frame (12B IV + 36B ciphertext + 16B GCM auth tag) = 88 Base64 chars.
 */
export async function sealEmergencyPacket(
  input: PackedTelemetryInput,
  richPayload: Record<string, unknown>,
  peerPublicKeyJwk?: JsonWebKey | null
): Promise<{ packet: SealedEmergencyPacket; session: EphemeralEcdhSession }> {
  const session = await createEphemeralEcdhSession(peerPublicKeyJwk);
  const { buffer: telemetry36, medicalHashHex, deviceHashHex } =
    await pack36ByteTelemetryBuffer(input);

  const iv = crypto.getRandomValues(new Uint8Array(12));
  const aad = new TextEncoder().encode('PG-SMS64-V1');
  const encryptedBuf = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: aad, tagLength: 128 },
    session.aesKey,
    telemetry36
  );

  // Web Crypto appends the 16-byte auth tag to the 36-byte ciphertext.
  const encryptedWithTag = new Uint8Array(encryptedBuf);
  const frame64 = new Uint8Array(64);
  frame64.set(iv, 0);
  frame64.set(encryptedWithTag, 12);

  const smsFrame64BBase64 = bytesToBase64(frame64);
  const gcmAuthTagHex = bytesToHex(encryptedWithTag.slice(-16));

  // Seal full rich JSON telemetry payload using a separate 12-byte IV
  const ivFull = crypto.getRandomValues(new Uint8Array(12));
  const fullPlain = new TextEncoder().encode(JSON.stringify(richPayload));
  const fullCipherBuf = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: ivFull, additionalData: new TextEncoder().encode('PG-FULL-V1'), tagLength: 128 },
    session.aesKey,
    fullPlain
  );
  const fullCipherBytes = new Uint8Array(fullCipherBuf);
  const combinedFull = new Uint8Array(12 + fullCipherBytes.length);
  combinedFull.set(ivFull, 0);
  combinedFull.set(fullCipherBytes, 12);

  const encryptedPayloadBase64 = bytesToBase64(combinedFull);
  const payloadDigest = await crypto.subtle.digest('SHA-256', frame64);

  return {
    packet: {
      smsFrame64BBase64,
      smsFrameByteLength: frame64.byteLength,
      smsBase64CharLength: smsFrame64BBase64.length,
      gsm160HeadroomChars: 160 - (`PG64:${smsFrame64BBase64}`).length,
      encryptedPayloadBase64,
      payloadSha256Hex: bytesToHex(new Uint8Array(payloadDigest)),
      deviceHashHex,
      gcmAuthTagHex,
      ephemeralPublicKeyJwk: session.publicKeyJwk,
      ivHex: bytesToHex(iv),
      medicalHashHex,
      telemetryBreakdownHex: bytesToHex(new Uint8Array(telemetry36)),
    },
    session,
  };
}

/**
 * Verifies & decrypts a 64-byte (88-char Base64) AES-256-GCM frame with the active session key.
 */
export async function verifyAndUnpack64ByteFrame(
  smsFrame64BBase64: string,
  aesKey: CryptoKey
): Promise<{
  lat: number;
  lng: number;
  timestampIso: string;
  medicalHashHex: string;
  hrBpm: number;
  spo2Pct: number;
  hrvRmssdMs: number;
  deviceHashHex: string;
  offlineFlag: boolean;
}> {
  const frame64 = base64ToBytes(smsFrame64BBase64);
  if (frame64.byteLength !== 64) {
    throw new Error(`Expected 64-byte frame, received ${frame64.byteLength} bytes`);
  }

  const iv = frame64.slice(0, 12);
  const ctAndTag = frame64.slice(12);
  const aad = new TextEncoder().encode('PG-SMS64-V1');

  const plainBuf = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv, additionalData: aad, tagLength: 128 },
    aesKey,
    ctAndTag
  );

  const view = new DataView(plainBuf);
  const bytes = new Uint8Array(plainBuf);
  return {
    lat: Number(view.getFloat32(0, false).toFixed(5)),
    lng: Number(view.getFloat32(4, false).toFixed(5)),
    timestampIso: new Date(view.getUint32(8, false) * 1000).toISOString(),
    medicalHashHex: bytesToHex(bytes.slice(12, 20)),
    hrBpm: view.getUint8(20),
    spo2Pct: view.getUint8(21),
    hrvRmssdMs: view.getUint8(22),
    deviceHashHex: bytesToHex(bytes.slice(24, 36)),
    offlineFlag: Boolean(view.getUint8(23) & 0x10),
  };
}

export function buildSmsFailoverUri(
  emergencyPhone: string | null | undefined,
  smsFrame64BBase64: string
): string {
  const cleanedPhone = (emergencyPhone || '112').replace(/[^+\d]/g, '') || '112';
  const body = `PG64:${smsFrame64BBase64}`;
  return `sms:${cleanedPhone}?body=${encodeURIComponent(body)}`;
}
