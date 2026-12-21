import crypto from 'crypto';

/**
 * Pure-Node/TypeScript implementation of:
 * 1. Minimal Protobuf encoder/decoder (matching Meta Muse's Noise RPC framing)
 * 2. Noise_XX_25519_AESGCM_SHA256 (Noise Protocol Framework Rev 34) using Node's native `crypto`
 *    (zero native addon compilation; works identically across Windows, macOS, and Linux Electron builds).
 */

export const MUSE_NOISE_PATTERN = 'Noise_XX_25519_AESGCM_SHA256';
export const MAX_NOISE_CHUNK_BYTES = 60_000;
export const SERVICE_DAEMON = 0;
export const SERVICE_SENTINEL = 1;

// ---------- Minimal Protobuf Writer / Decoder ----------

export class PbWriter {
  private chunks: number[] = [];

  private varint(value: number | bigint): void {
    let v = typeof value === 'bigint' ? value : BigInt(Math.max(0, Math.floor(value)));
    while (v > 0x7fn) {
      this.chunks.push(Number((v & 0x7fn) | 0x80n));
      v >>= 7n;
    }
    this.chunks.push(Number(v));
  }

  private tag(field: number, wire: number): void {
    this.varint((BigInt(field) << 3n) | BigInt(wire));
  }

  uint(field: number, value: number | bigint): this {
    this.tag(field, 0);
    this.varint(value);
    return this;
  }

  bool(field: number, value: boolean): this {
    return this.uint(field, value ? 1 : 0);
  }

  bytes(field: number, value: Uint8Array | Buffer): this {
    this.tag(field, 2);
    this.varint(value.length);
    for (let i = 0; i < value.length; i += 1) {
      this.chunks.push(value[i]);
    }
    return this;
  }

  string(field: number, value: string): this {
    return this.bytes(field, Buffer.from(value, 'utf8'));
  }

  finish(): Buffer {
    return Buffer.from(this.chunks);
  }
}

export interface PbField {
  field: number;
  int?: bigint;
  bytes?: Buffer;
}

export function pbDecode(buf: Uint8Array): PbField[] {
  const out: PbField[] = [];
  let pos = 0;
  const readVarint = (): bigint => {
    let res = 0n;
    let shift = 0n;
    while (true) {
      if (pos >= buf.length) throw new Error('pb: truncated varint');
      const b = buf[pos++];
      res |= BigInt(b & 0x7f) << shift;
      if ((b & 0x80) === 0) return res;
      shift += 7n;
      if (shift > 63n) throw new Error('pb: varint overflow');
    }
  };
  while (pos < buf.length) {
    const key = Number(readVarint());
    const field = key >>> 3;
    const wire = key & 7;
    if (field === 0) throw new Error('pb: field 0');
    if (wire === 0) {
      out.push({ field, int: readVarint() });
    } else if (wire === 2) {
      const len = Number(readVarint());
      if (pos + len > buf.length) throw new Error('pb: truncated bytes');
      out.push({ field, bytes: Buffer.from(buf.subarray(pos, pos + len)) });
      pos += len;
    } else if (wire === 1) {
      pos = Math.min(pos + 8, buf.length);
    } else if (wire === 5) {
      pos = Math.min(pos + 4, buf.length);
    } else {
      throw new Error(`pb: unsupported wire ${wire}`);
    }
  }
  return out;
}

export function pbGet(fields: PbField[], fieldNum: number): PbField | undefined {
  return fields.find((f) => f.field === fieldNum);
}

// ---------- Noise_XX_25519_AESGCM_SHA256 ----------

const X25519_PKCS8_PREFIX = Buffer.from('302e020100300506032b656e04220420', 'hex');
const X25519_SPKI_PREFIX = Buffer.from('302a300506032b656e032100', 'hex');

export interface X25519KeyPair {
  privateKey: Buffer; // 32 bytes
  publicKey: Buffer; // 32 bytes
}

export function generateX25519KeyPair(): X25519KeyPair {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('x25519');
  const pubDer = publicKey.export({ type: 'spki', format: 'der' });
  const privDer = privateKey.export({ type: 'pkcs8', format: 'der' });
  return {
    publicKey: Buffer.from(pubDer.subarray(pubDer.length - 32)),
    privateKey: Buffer.from(privDer.subarray(privDer.length - 32))
  };
}

export function x25519Dh(privateKeyRaw: Uint8Array, publicKeyRaw: Uint8Array): Buffer {
  if (privateKeyRaw.length !== 32 || publicKeyRaw.length !== 32) {
    throw new Error('Noise X25519 key must be 32 bytes');
  }
  const privKey = crypto.createPrivateKey({
    key: Buffer.concat([X25519_PKCS8_PREFIX, Buffer.from(privateKeyRaw)]),
    format: 'der',
    type: 'pkcs8'
  });
  const pubKey = crypto.createPublicKey({
    key: Buffer.concat([X25519_SPKI_PREFIX, Buffer.from(publicKeyRaw)]),
    format: 'der',
    type: 'spki'
  });
  return crypto.diffieHellman({ privateKey: privKey, publicKey: pubKey });
}

function sha256(data: Uint8Array): Buffer {
  return crypto.createHash('sha256').update(data).digest();
}

function hmacSha256(key: Uint8Array, data: Uint8Array): Buffer {
  return crypto.createHmac('sha256', key).update(data).digest();
}

function hkdf2(ck: Uint8Array, inputKeyMaterial: Uint8Array): [Buffer, Buffer] {
  const tempKey = hmacSha256(ck, inputKeyMaterial);
  const out1 = hmacSha256(tempKey, Buffer.from([1]));
  const out2 = hmacSha256(tempKey, Buffer.concat([out1, Buffer.from([2])]));
  return [out1, out2];
}

/**
 * Noise Spec Section 4.1 / 12.1:
 * For AESGCM, the 96-bit nonce is 32 bits of zeros followed by a 64-bit BIG-ENDIAN unsigned integer `n`.
 */
function buildAesGcmNonce(n: bigint): Buffer {
  const nonce = Buffer.alloc(12);
  nonce.writeBigUInt64BE(n, 4);
  return nonce;
}

export function aes256GcmEncrypt(
  key: Uint8Array,
  n: bigint,
  ad: Uint8Array,
  plaintext: Uint8Array
): Buffer {
  const nonce = buildAesGcmNonce(n);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, nonce);
  if (ad.length > 0) cipher.setAAD(ad);
  const ct = cipher.update(plaintext);
  const final = cipher.final();
  const tag = cipher.getAuthTag();
  return Buffer.concat([ct, final, tag]);
}

export function aes256GcmDecrypt(
  key: Uint8Array,
  n: bigint,
  ad: Uint8Array,
  ciphertextWithTag: Uint8Array
): Buffer {
  if (ciphertextWithTag.length < 16) {
    throw new Error('Noise AESGCM ciphertext too short');
  }
  const nonce = buildAesGcmNonce(n);
  const ct = ciphertextWithTag.subarray(0, ciphertextWithTag.length - 16);
  const tag = ciphertextWithTag.subarray(ciphertextWithTag.length - 16);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, nonce);
  if (ad.length > 0) decipher.setAAD(ad);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ct), decipher.final()]);
}

class CipherState {
  private k: Buffer | null = null;
  private n = 0n;

  initializeKey(key: Buffer | null): void {
    this.k = key ? Buffer.from(key) : null;
    this.n = 0n;
  }

  hasKey(): boolean {
    return this.k !== null;
  }

  encryptWithAd(ad: Uint8Array, plaintext: Uint8Array): Buffer {
    if (!this.k) return Buffer.from(plaintext);
    const out = aes256GcmEncrypt(this.k, this.n, ad, plaintext);
    this.n += 1n;
    return out;
  }

  decryptWithAd(ad: Uint8Array, ciphertext: Uint8Array): Buffer {
    if (!this.k) return Buffer.from(ciphertext);
    const out = aes256GcmDecrypt(this.k, this.n, ad, ciphertext);
    this.n += 1n;
    return out;
  }
}

class SymmetricState {
  private readonly cipher = new CipherState();
  private ck: Buffer;
  private h: Buffer;

  constructor(protocolName = MUSE_NOISE_PATTERN) {
    const nameBytes = Buffer.from(protocolName, 'utf8');
    if (nameBytes.length <= 32) {
      this.h = Buffer.alloc(32);
      nameBytes.copy(this.h);
    } else {
      this.h = sha256(nameBytes);
    }
    this.ck = Buffer.from(this.h);
    this.cipher.initializeKey(null);
  }

  mixKey(inputKeyMaterial: Uint8Array): void {
    const [nextCk, tempK] = hkdf2(this.ck, inputKeyMaterial);
    this.ck = nextCk;
    this.cipher.initializeKey(tempK);
  }

  mixHash(data: Uint8Array): void {
    this.h = sha256(Buffer.concat([this.h, Buffer.from(data)]));
  }

  encryptAndHash(plaintext: Uint8Array): Buffer {
    const ct = this.cipher.encryptWithAd(this.h, plaintext);
    this.mixHash(ct);
    return ct;
  }

  decryptAndHash(ciphertext: Uint8Array): Buffer {
    const pt = this.cipher.decryptWithAd(this.h, ciphertext);
    this.mixHash(ciphertext);
    return pt;
  }

  split(): [Buffer, Buffer] {
    return hkdf2(this.ck, Buffer.alloc(0));
  }

  hasKey(): boolean {
    return this.cipher.hasKey();
  }
}

export class NoiseTransport {
  private sendNonce = 0n;
  private recvNonce = 0n;

  constructor(
    private readonly sendKey: Buffer,
    private readonly recvKey: Buffer
  ) {}

  encryptMessage(plaintext: Uint8Array): Buffer {
    const out = aes256GcmEncrypt(this.sendKey, this.sendNonce, Buffer.alloc(0), plaintext);
    this.sendNonce += 1n;
    return out;
  }

  decryptMessage(ciphertext: Uint8Array): Buffer {
    const out = aes256GcmDecrypt(this.recvKey, this.recvNonce, Buffer.alloc(0), ciphertext);
    this.recvNonce += 1n;
    return out;
  }
}

/**
 * Initiator for Noise_XX_25519_AESGCM_SHA256:
 *   -> e
 *   <- e, ee, s, es
 *   -> s, se
 */
export class NoiseXXInitiator {
  private readonly ss: SymmetricState;
  private readonly s: X25519KeyPair;
  private e: X25519KeyPair | null = null;
  private re: Buffer | null = null;
  private rs: Buffer | null = null;
  private step = 0;

  constructor(localStatic?: X25519KeyPair, prologue: Uint8Array = Buffer.alloc(0)) {
    this.ss = new SymmetricState(MUSE_NOISE_PATTERN);
    this.ss.mixHash(prologue);
    this.s = localStatic || generateX25519KeyPair();
  }

  /** Step 1: -> e, payload */
  writeMessage1(payload: Uint8Array = Buffer.alloc(0)): Buffer {
    if (this.step !== 0) throw new Error('NoiseXXInitiator: invalid state for msg1');
    this.e = generateX25519KeyPair();
    this.ss.mixHash(this.e.publicKey);
    const encPayload = this.ss.encryptAndHash(payload);
    this.step = 1;
    return Buffer.concat([this.e.publicKey, encPayload]);
  }

  /** Step 2: <- e, ee, s, es, payload */
  readMessage2(message: Uint8Array): Buffer {
    if (this.step !== 1 || !this.e) throw new Error('NoiseXXInitiator: invalid state for msg2');
    if (message.length < 32 + 32 + 16) {
      throw new Error(`NoiseXXInitiator: msg2 too short (${message.length})`);
    }
    let offset = 0;
    this.re = Buffer.from(message.subarray(offset, offset + 32));
    offset += 32;
    this.ss.mixHash(this.re);

    // ee
    this.ss.mixKey(x25519Dh(this.e.privateKey, this.re));

    // s (encrypted because key is now set -> 32 + 16 bytes)
    const encRsLen = this.ss.hasKey() ? 48 : 32;
    const encRs = message.subarray(offset, offset + encRsLen);
    offset += encRsLen;
    this.rs = this.ss.decryptAndHash(encRs);

    // es: initiator e with responder s
    this.ss.mixKey(x25519Dh(this.e.privateKey, this.rs));

    const payload = this.ss.decryptAndHash(message.subarray(offset));
    this.step = 2;
    return payload;
  }

  /** Step 3: -> s, se, payload; returns msg3 bytes and ready NoiseTransport */
  writeMessage3(payload: Uint8Array = Buffer.alloc(0)): { message: Buffer; transport: NoiseTransport } {
    if (this.step !== 2 || !this.re) throw new Error('NoiseXXInitiator: invalid state for msg3');
    const encS = this.ss.encryptAndHash(this.s.publicKey);
    // se: initiator s with responder e
    this.ss.mixKey(x25519Dh(this.s.privateKey, this.re));
    const encPayload = this.ss.encryptAndHash(payload);
    const [c1, c2] = this.ss.split();
    this.step = 3;
    return {
      message: Buffer.concat([encS, encPayload]),
      transport: new NoiseTransport(c1, c2)
    };
  }
}

/**
 * Responder for Noise_XX_25519_AESGCM_SHA256 (used in local unit tests to verify handshake symmetry).
 */
export class NoiseXXResponder {
  private readonly ss: SymmetricState;
  private readonly s: X25519KeyPair;
  private e: X25519KeyPair | null = null;
  private re: Buffer | null = null;
  private rs: Buffer | null = null;
  private step = 0;

  constructor(localStatic?: X25519KeyPair, prologue: Uint8Array = Buffer.alloc(0)) {
    this.ss = new SymmetricState(MUSE_NOISE_PATTERN);
    this.ss.mixHash(prologue);
    this.s = localStatic || generateX25519KeyPair();
  }

  readMessage1(message: Uint8Array): Buffer {
    if (this.step !== 0) throw new Error('NoiseXXResponder: invalid state for msg1');
    if (message.length < 32) throw new Error('NoiseXXResponder: msg1 too short');
    this.re = Buffer.from(message.subarray(0, 32));
    this.ss.mixHash(this.re);
    const payload = this.ss.decryptAndHash(message.subarray(32));
    this.step = 1;
    return payload;
  }

  writeMessage2(payload: Uint8Array = Buffer.alloc(0)): Buffer {
    if (this.step !== 1 || !this.re) throw new Error('NoiseXXResponder: invalid state for msg2');
    this.e = generateX25519KeyPair();
    this.ss.mixHash(this.e.publicKey);
    this.ss.mixKey(x25519Dh(this.e.privateKey, this.re));
    const encS = this.ss.encryptAndHash(this.s.publicKey);
    this.ss.mixKey(x25519Dh(this.s.privateKey, this.re));
    const encPayload = this.ss.encryptAndHash(payload);
    this.step = 2;
    return Buffer.concat([this.e.publicKey, encS, encPayload]);
  }

  readMessage3(message: Uint8Array): { payload: Buffer; transport: NoiseTransport } {
    if (this.step !== 2 || !this.e) throw new Error('NoiseXXResponder: invalid state for msg3');
    const encRsLen = this.ss.hasKey() ? 48 : 32;
    this.rs = this.ss.decryptAndHash(message.subarray(0, encRsLen));
    this.ss.mixKey(x25519Dh(this.e.privateKey, this.rs));
    const payload = this.ss.decryptAndHash(message.subarray(encRsLen));
    const [c1, c2] = this.ss.split();
    this.step = 3;
    // Responder sends with c2 and receives with c1
    return {
      payload,
      transport: new NoiseTransport(c2, c1)
    };
  }
}

// ---------- Muse RPC Frame Encoding & Chunk Reassembly ----------

export type MuseStreamEvent =
  | { kind: 'response'; streamId: number; status: number; body: Buffer; endBody: boolean }
  | { kind: 'body_chunk'; streamId: number; data: Buffer; endBody: boolean }
  | { kind: 'reset'; streamId: number; code: number; reason: string };

export function encodeMuseRequestFrames(
  transport: NoiseTransport,
  streamId: number,
  service: number,
  verb: string,
  reqPath: string,
  body: Uint8Array = Buffer.alloc(0)
): Buffer[] {
  const app = new PbWriter()
    .string(1, verb)
    .string(2, reqPath)
    .bytes(3, new PbWriter().string(1, 'Accept-Encoding').string(2, 'identity').finish());
  if (verb !== 'GET' || body.length > 0) {
    app.bytes(3, new PbWriter().string(1, 'content-type').string(2, 'application/json').finish());
  }
  if (body.length > 0) {
    app.bytes(4, body);
  }
  const appBytes = app.bool(5, true).finish();
  const serviceFrame = new PbWriter().uint(1, streamId).bytes(2, appBytes).finish();
  const srWriter = new PbWriter();
  if (service !== 0) {
    srWriter.uint(1, service);
  }
  const serviceReq = srWriter.bytes(2, serviceFrame).finish();

  const total = Math.max(1, Math.ceil(serviceReq.length / MAX_NOISE_CHUNK_BYTES));
  const chunkId = crypto.randomBytes(6).readUIntBE(0, 6);
  const frames: Buffer[] = [];
  for (let i = 0; i < total; i += 1) {
    const start = i * MAX_NOISE_CHUNK_BYTES;
    const end = Math.min((i + 1) * MAX_NOISE_CHUNK_BYTES, serviceReq.length);
    const plain = new PbWriter()
      .uint(1, chunkId)
      .uint(2, i)
      .uint(3, total)
      .bytes(4, serviceReq.subarray(start, end))
      .finish();
    frames.push(transport.encryptMessage(plain));
  }
  return frames;
}

export class MuseChunkAssembler {
  private readonly pending = new Map<string, Map<number, Buffer>>();

  feedPlainFrame(plain: Uint8Array): MuseStreamEvent | null {
    let nf: PbField[];
    try {
      nf = pbDecode(plain);
    } catch {
      return null;
    }
    const chunkId = String(pbGet(nf, 1)?.int ?? 0n);
    const idx = Number(pbGet(nf, 2)?.int ?? 0n);
    const total = Math.max(1, Number(pbGet(nf, 3)?.int ?? 1n));
    const part = pbGet(nf, 4)?.bytes ?? Buffer.alloc(0);

    let whole: Buffer;
    if (total <= 1) {
      whole = part;
    } else {
      let bucket = this.pending.get(chunkId);
      if (!bucket) {
        bucket = new Map<number, Buffer>();
        this.pending.set(chunkId, bucket);
      }
      bucket.set(idx, part);
      if (bucket.size < total) return null;
      const parts: Buffer[] = [];
      for (let i = 0; i < total; i += 1) {
        const p = bucket.get(i);
        if (p) parts.push(p);
      }
      this.pending.delete(chunkId);
      whole = Buffer.concat(parts);
    }

    let sr: PbField[];
    try {
      sr = pbDecode(whole);
    } catch {
      return null;
    }
    const sfBytes = pbGet(sr, 1)?.bytes;
    if (!sfBytes) return null;

    let sf: PbField[];
    try {
      sf = pbDecode(sfBytes);
    } catch {
      return null;
    }
    const streamId = Number(pbGet(sf, 1)?.int ?? 0n);

    const respBytes = pbGet(sf, 3)?.bytes;
    if (respBytes) {
      try {
        const rf = pbDecode(respBytes);
        return {
          kind: 'response',
          streamId,
          status: Number(pbGet(rf, 1)?.int ?? 200n),
          body: pbGet(rf, 3)?.bytes ?? Buffer.alloc(0),
          endBody: (pbGet(rf, 4)?.int ?? 0n) !== 0n
        };
      } catch {
        return null;
      }
    }

    const bcBytes = pbGet(sf, 4)?.bytes;
    if (bcBytes) {
      try {
        const bf = pbDecode(bcBytes);
        return {
          kind: 'body_chunk',
          streamId,
          data: pbGet(bf, 1)?.bytes ?? Buffer.alloc(0),
          endBody: (pbGet(bf, 2)?.int ?? 0n) !== 0n
        };
      } catch {
        return null;
      }
    }

    const rstBytes = pbGet(sf, 5)?.bytes;
    if (rstBytes) {
      try {
        const rst = pbDecode(rstBytes);
        return {
          kind: 'reset',
          streamId,
          code: Number(pbGet(rst, 1)?.int ?? 0n),
          reason: (pbGet(rst, 2)?.bytes ?? Buffer.alloc(0)).toString('utf8')
        };
      } catch {
        return null;
      }
    }

    return null;
  }
}
