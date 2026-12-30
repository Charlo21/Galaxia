'use strict';

const crypto = require('crypto');
const { encode, decode, mapGet } = require('./cbor');

const CHALLENGE_TTL_MS = 5 * 60 * 1000;
const FLAG_UP = 0x01;
const FLAG_UV = 0x04;
const FLAG_AT = 0x40;

function b64urlEncode(buf) {
  return Buffer.from(buf)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function b64urlDecode(value) {
  if (Buffer.isBuffer(value)) return value;
  if (value instanceof Uint8Array) return Buffer.from(value);
  if (typeof value !== 'string' || !value) {
    throw new Error('Expected base64url string');
  }
  const padded = value.replace(/-/g, '+').replace(/_/g, '/');
  const pad = padded.length % 4 === 0 ? '' : '='.repeat(4 - (padded.length % 4));
  return Buffer.from(padded + pad, 'base64');
}

function sha256(data) {
  return crypto.createHash('sha256').update(data).digest();
}

function randomId(bytes = 16) {
  return b64urlEncode(crypto.randomBytes(bytes));
}

function parseClientData(clientDataJSON) {
  const raw = typeof clientDataJSON === 'string' ? b64urlDecode(clientDataJSON) : Buffer.from(clientDataJSON);
  let parsed;
  try {
    parsed = JSON.parse(raw.toString('utf8'));
  } catch (err) {
    throw new Error('clientDataJSON is not valid JSON');
  }
  return { raw, parsed };
}

function coseToPublicKey(coseBytes) {
  const { value } = decode(coseBytes);
  const kty = mapGet(value, 1);
  const alg = mapGet(value, 3);
  const crv = mapGet(value, -1);
  const x = mapGet(value, -2);
  const y = mapGet(value, -3);
  if (kty !== 2 || alg !== -7 || crv !== 1 || !x || !y) {
    throw new Error('Only ES256 P-256 passkeys are supported');
  }
  const jwk = {
    kty: 'EC',
    crv: 'P-256',
    x: b64urlEncode(x),
    y: b64urlEncode(y),
  };
  return crypto.createPublicKey({ key: jwk, format: 'jwk' });
}

function publicKeyToCose(publicKey) {
  const jwk = publicKey.export({ format: 'jwk' });
  const map = new Map();
  map.set(1, 2);
  map.set(3, -7);
  map.set(-1, 1);
  map.set(-2, b64urlDecode(jwk.x));
  map.set(-3, b64urlDecode(jwk.y));
  return encode(map);
}

function parseAuthData(authData) {
  const buf = Buffer.from(authData);
  if (buf.length < 37) throw new Error('authenticatorData is too short');
  const rpIdHash = buf.subarray(0, 32);
  const flags = buf[32];
  const counter = buf.readUInt32BE(33);
  const result = { rpIdHash, flags, counter, attested: null, raw: buf };
  if (flags & FLAG_AT) {
    if (buf.length < 55) throw new Error('attested credential data is truncated');
    const aaguid = buf.subarray(37, 53);
    const credIdLen = buf.readUInt16BE(53);
    const credIdStart = 55;
    const credIdEnd = credIdStart + credIdLen;
    if (buf.length < credIdEnd) throw new Error('credential id is truncated');
    const credentialId = buf.subarray(credIdStart, credIdEnd);
    const cosePublicKey = buf.subarray(credIdEnd);
    result.attested = { aaguid, credentialId, cosePublicKey };
  }
  return result;
}

function assertClientData({ parsed, expectedType, expectedChallenge, expectedOrigin }) {
  if (parsed.type !== expectedType) {
    throw new Error(`Unexpected clientData type: ${parsed.type}`);
  }
  if (parsed.challenge !== expectedChallenge) {
    throw new Error('Challenge mismatch');
  }
  if (parsed.origin !== expectedOrigin) {
    throw new Error('Origin mismatch');
  }
}

function assertRpId(authData, rpId) {
  const expected = sha256(Buffer.from(rpId, 'utf8'));
  if (!crypto.timingSafeEqual(authData.rpIdHash, expected)) {
    throw new Error('RP ID hash mismatch');
  }
}

function assertUserPresent(authData) {
  if (!(authData.flags & FLAG_UP)) {
    throw new Error('User presence flag is missing');
  }
}

function verifyEs256(publicKey, data, signature) {
  const ok = crypto.verify(
    'sha256',
    data,
    { key: publicKey, dsaEncoding: 'der' },
    signature
  );
  if (!ok) throw new Error('Passkey signature verification failed');
}

function createPasskeyService(options) {
  const store = options.store;
  const rpId = options.rpId || 'localhost';
  const rpName = options.rpName || 'Galaxia';
  const origin = options.origin || 'http://localhost:3000';
  const now = options.now || (() => Date.now());

  async function saveChallenge(partial) {
    const challenge = b64urlEncode(crypto.randomBytes(32));
    const challengeId = randomId(16);
    const record = {
      challengeId,
      challenge,
      createdAt: now(),
      expiresAt: now() + CHALLENGE_TTL_MS,
      ...partial,
    };
    await store.saveChallenge(record);
    return record;
  }

  async function takeChallenge(challengeId, expectedType) {
    const record = await store.consumeChallenge(challengeId);
    if (!record) throw new Error('Unknown or already used challenge');
    if (record.expiresAt < now()) throw new Error('Challenge expired');
    if (record.type !== expectedType) throw new Error('Challenge type mismatch');
    return record;
  }

  async function registrationOptions({ userId, username }) {
    if (!userId || !username) throw new Error('userId and username are required');
    const existing = await store.listCredentialsByUser(userId);
    const challenge = await saveChallenge({
      type: 'create',
      userId: String(userId),
      username,
    });
    return {
      challengeId: challenge.challengeId,
      publicKey: {
        rp: { id: rpId, name: rpName },
        user: {
          id: b64urlEncode(Buffer.from(String(userId), 'utf8')),
          name: username,
          displayName: username,
        },
        challenge: challenge.challenge,
        pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
        timeout: 60000,
        attestation: 'none',
        authenticatorSelection: {
          residentKey: 'preferred',
          userVerification: 'preferred',
          authenticatorAttachment: 'platform',
        },
        excludeCredentials: existing.map((c) => ({
          type: 'public-key',
          id: c.credentialId,
        })),
      },
    };
  }

  async function verifyRegistration({ challengeId, credential }) {
    if (!credential || !credential.response) {
      throw new Error('Missing attestation credential');
    }
    const challenge = await takeChallenge(challengeId, 'create');
    const { raw, parsed } = parseClientData(credential.response.clientDataJSON);
    assertClientData({
      parsed,
      expectedType: 'webauthn.create',
      expectedChallenge: challenge.challenge,
      expectedOrigin: origin,
    });

    const attestationObject = b64urlDecode(credential.response.attestationObject);
    const { value: attestation } = decode(attestationObject);
    const fmt = mapGet(attestation, 'fmt');
    const authDataBuf = mapGet(attestation, 'authData');
    const attStmt = mapGet(attestation, 'attStmt') || new Map();
    if (!authDataBuf) throw new Error('attestationObject missing authData');

    const authData = parseAuthData(authDataBuf);
    assertRpId(authData, rpId);
    assertUserPresent(authData);
    if (!authData.attested) throw new Error('Attested credential data missing');

    const publicKey = coseToPublicKey(authData.attested.cosePublicKey);
    const clientDataHash = sha256(raw);

    if (fmt === 'packed') {
      const sig = mapGet(attStmt, 'sig');
      if (!sig) throw new Error('Packed attestation missing signature');
      verifyEs256(publicKey, Buffer.concat([authData.raw, clientDataHash]), Buffer.from(sig));
    } else if (fmt !== 'none') {
      throw new Error(`Unsupported attestation format: ${fmt}`);
    }

    const credentialId = b64urlEncode(authData.attested.credentialId);
    const existing = await store.getCredential(credentialId);
    if (existing) throw new Error('Credential already registered');

    const stored = {
      credentialId,
      userId: challenge.userId,
      username: challenge.username,
      publicKeyJwk: publicKey.export({ format: 'jwk' }),
      counter: authData.counter,
      createdAt: now(),
    };
    await store.saveCredential(stored);
    return {
      credentialId,
      userId: stored.userId,
      username: stored.username,
    };
  }

  async function assertionOptions({ username } = {}) {
    let allowCredentials = [];
    let userId = null;
    if (username) {
      const user = await store.getUserByUsername(username);
      if (user) {
        userId = user.id;
        const creds = await store.listCredentialsByUser(user.id);
        allowCredentials = creds.map((c) => ({ type: 'public-key', id: c.credentialId }));
      }
    }
    const challenge = await saveChallenge({
      type: 'get',
      userId,
      username: username || null,
    });
    return {
      challengeId: challenge.challengeId,
      publicKey: {
        challenge: challenge.challenge,
        rpId,
        timeout: 60000,
        userVerification: 'preferred',
        allowCredentials,
      },
    };
  }

  async function verifyAssertion({ challengeId, credential }) {
    if (!credential || !credential.response) {
      throw new Error('Missing assertion credential');
    }
    const challenge = await takeChallenge(challengeId, 'get');
    const credentialId = credential.id || credential.rawId;
    if (!credentialId) throw new Error('Missing credential id');
    const stored = await store.getCredential(
      typeof credentialId === 'string' ? credentialId : b64urlEncode(credentialId)
    );
    if (!stored) throw new Error('Unknown passkey');

    if (challenge.userId && challenge.userId !== stored.userId) {
      throw new Error('Passkey does not belong to this user');
    }

    const { raw, parsed } = parseClientData(credential.response.clientDataJSON);
    assertClientData({
      parsed,
      expectedType: 'webauthn.get',
      expectedChallenge: challenge.challenge,
      expectedOrigin: origin,
    });

    const authData = parseAuthData(b64urlDecode(credential.response.authenticatorData));
    assertRpId(authData, rpId);
    assertUserPresent(authData);

    const publicKey = crypto.createPublicKey({ key: stored.publicKeyJwk, format: 'jwk' });
    const clientDataHash = sha256(raw);
    const signature = b64urlDecode(credential.response.signature);
    verifyEs256(publicKey, Buffer.concat([authData.raw, clientDataHash]), signature);

    if (stored.counter > 0 && authData.counter > 0 && authData.counter <= stored.counter) {
      throw new Error('Passkey counter did not increase');
    }
    await store.updateCredentialCounter(stored.credentialId, authData.counter);

    return {
      credentialId: stored.credentialId,
      userId: stored.userId,
      username: stored.username,
      userVerified: Boolean(authData.flags & FLAG_UV),
    };
  }

  return {
    rpId,
    origin,
    registrationOptions,
    verifyRegistration,
    assertionOptions,
    verifyAssertion,
  };
}

/**
 * In-process authenticator used by tests. Produces standard WebAuthn
 * registration and assertion payloads with ES256. Biometric data is never
 * part of this flow; only a public key and signatures leave the device.
 */
function createSoftwareAuthenticator({ rpId, origin }) {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const credentialId = crypto.randomBytes(16);
  let counter = 0;

  function authData({ attested }) {
    counter += 1;
    const rpIdHash = sha256(Buffer.from(rpId, 'utf8'));
    const flags = Buffer.from([FLAG_UP | FLAG_UV | (attested ? FLAG_AT : 0)]);
    const count = Buffer.alloc(4);
    count.writeUInt32BE(counter, 0);
    if (!attested) {
      return Buffer.concat([rpIdHash, flags, count]);
    }
    const aaguid = Buffer.alloc(16);
    const credLen = Buffer.alloc(2);
    credLen.writeUInt16BE(credentialId.length, 0);
    const cose = publicKeyToCose(publicKey);
    return Buffer.concat([rpIdHash, flags, count, aaguid, credLen, credentialId, cose]);
  }

  function clientData(type, challenge) {
    return Buffer.from(
      JSON.stringify({
        type,
        challenge,
        origin,
        crossOrigin: false,
      }),
      'utf8'
    );
  }

  function sign(data) {
    return crypto.sign('sha256', data, { key: privateKey, dsaEncoding: 'der' });
  }

  return {
    credentialId: b64urlEncode(credentialId),
    create(challenge) {
      const clientDataJSON = clientData('webauthn.create', challenge);
      const authDataBuf = authData({ attested: true });
      const attestation = new Map();
      attestation.set('fmt', 'none');
      attestation.set('attStmt', new Map());
      attestation.set('authData', authDataBuf);
      return {
        id: b64urlEncode(credentialId),
        rawId: b64urlEncode(credentialId),
        type: 'public-key',
        response: {
          clientDataJSON: b64urlEncode(clientDataJSON),
          attestationObject: b64urlEncode(encode(attestation)),
        },
      };
    },
    get(challenge) {
      const clientDataJSON = clientData('webauthn.get', challenge);
      const authDataBuf = authData({ attested: false });
      const signature = sign(Buffer.concat([authDataBuf, sha256(clientDataJSON)]));
      return {
        id: b64urlEncode(credentialId),
        rawId: b64urlEncode(credentialId),
        type: 'public-key',
        response: {
          clientDataJSON: b64urlEncode(clientDataJSON),
          authenticatorData: b64urlEncode(authDataBuf),
          signature: b64urlEncode(signature),
          userHandle: null,
        },
      };
    },
  };
}

module.exports = {
  createPasskeyService,
  createSoftwareAuthenticator,
  b64urlEncode,
  b64urlDecode,
  parseAuthData,
  CHALLENGE_TTL_MS,
};
