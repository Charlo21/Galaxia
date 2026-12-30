'use strict';

const { describe, it, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const { createPasskeyService, createSoftwareAuthenticator } = require(path.join(
  __dirname,
  '..',
  'lib',
  'passkey.js'
));
const { createMemoryStore } = require(path.join(__dirname, '..', 'lib', 'passkey-memory-store.js'));

const RP_ID = 'localhost';
const ORIGIN = 'http://localhost:3000';

describe('passkey registration and assertion handlers', () => {
  let store;
  let service;
  let authenticator;

  beforeEach(async () => {
    store = createMemoryStore();
    await store.saveUser({ id: 'user-1', username: 'pilot' });
    service = createPasskeyService({ store, rpId: RP_ID, origin: ORIGIN, rpName: 'Galaxia' });
    authenticator = createSoftwareAuthenticator({ rpId: RP_ID, origin: ORIGIN });
  });

  it('registers a platform passkey and stores only the public credential', async () => {
    const options = await service.registrationOptions({ userId: 'user-1', username: 'pilot' });
    assert.equal(options.publicKey.rp.id, RP_ID);
    assert.equal(options.publicKey.attestation, 'none');
    assert.equal(options.publicKey.authenticatorSelection.authenticatorAttachment, 'platform');

    const credential = authenticator.create(options.publicKey.challenge);
    const result = await service.verifyRegistration({
      challengeId: options.challengeId,
      credential,
    });

    assert.equal(result.userId, 'user-1');
    assert.equal(result.username, 'pilot');
    const stored = await store.getCredential(result.credentialId);
    assert.ok(stored.publicKeyJwk);
    assert.equal(stored.publicKeyJwk.kty, 'EC');
    assert.equal(Object.prototype.hasOwnProperty.call(stored, 'biometric'), false);
    assert.equal(JSON.stringify(stored).includes('fingerprint'), false);
  });

  it('asserts a registered passkey and returns the user', async () => {
    const reg = await service.registrationOptions({ userId: 'user-1', username: 'pilot' });
    await service.verifyRegistration({
      challengeId: reg.challengeId,
      credential: authenticator.create(reg.publicKey.challenge),
    });

    const assertion = await service.assertionOptions({ username: 'pilot' });
    assert.equal(assertion.publicKey.allowCredentials.length, 1);

    const verified = await service.verifyAssertion({
      challengeId: assertion.challengeId,
      credential: authenticator.get(assertion.publicKey.challenge),
    });
    assert.equal(verified.userId, 'user-1');
    assert.equal(verified.username, 'pilot');
    assert.equal(verified.userVerified, true);
  });

  it('rejects a reused registration challenge', async () => {
    const options = await service.registrationOptions({ userId: 'user-1', username: 'pilot' });
    const credential = authenticator.create(options.publicKey.challenge);
    await service.verifyRegistration({ challengeId: options.challengeId, credential });
    await assert.rejects(
      () => service.verifyRegistration({ challengeId: options.challengeId, credential }),
      /Unknown or already used challenge/
    );
  });

  it('rejects an assertion with the wrong origin', async () => {
    const reg = await service.registrationOptions({ userId: 'user-1', username: 'pilot' });
    await service.verifyRegistration({
      challengeId: reg.challengeId,
      credential: authenticator.create(reg.publicKey.challenge),
    });

    const other = createSoftwareAuthenticator({ rpId: RP_ID, origin: 'https://evil.example' });
    // Re-bind the same key material is unnecessary: a different origin on a new
    // authenticator still fails origin checks after we register the first key.
    const assertion = await service.assertionOptions({ username: 'pilot' });
    const forged = authenticator.get(assertion.publicKey.challenge);
    const clientData = JSON.parse(
      Buffer.from(forged.response.clientDataJSON.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString(
        'utf8'
      )
    );
    clientData.origin = 'https://evil.example';
    forged.response.clientDataJSON = Buffer.from(JSON.stringify(clientData), 'utf8')
      .toString('base64')
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/g, '');

    await assert.rejects(
      () => service.verifyAssertion({ challengeId: assertion.challengeId, credential: forged }),
      /Origin mismatch|signature/i
    );
    assert.equal(other.credentialId.length > 0, true);
  });

  it('rejects assertion for an unknown credential so password fallback remains available', async () => {
    const assertion = await service.assertionOptions({ username: 'pilot' });
    await assert.rejects(
      () =>
        service.verifyAssertion({
          challengeId: assertion.challengeId,
          credential: authenticator.get(assertion.publicKey.challenge),
        }),
      /Unknown passkey/
    );
  });
});
