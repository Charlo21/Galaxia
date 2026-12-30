'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const ids = require(path.join(__dirname, '..', 'lib', 'app-scoped-id.js'));

const SECRET = 'test-pairwise-secret-value';
const USER = '507f1f77bcf86cd799439011';

describe('app-scoped pairwise IDs', () => {
  it('derives a stable gx_ identifier for the same user and app', () => {
    const a = ids.derivePairwiseId(USER, 'nebula', SECRET);
    const b = ids.derivePairwiseId(USER, 'nebula', SECRET);
    assert.equal(a, b);
    assert.equal(ids.isPairwiseId(a), true);
  });

  it('gives Nebula and Vida different IDs for the same internal user', () => {
    const nebula = ids.derivePairwiseId(USER, 'nebula', SECRET);
    const vida = ids.derivePairwiseId(USER, 'vida', SECRET);
    assert.notEqual(nebula, vida);
  });

  it('does not let one app ID be recomputed from another without the master secret', () => {
    const nebula = ids.derivePairwiseId(USER, 'nebula', SECRET);
    const otherSecret = ids.derivePairwiseId(USER, 'nebula', 'another-pairwise-secret');
    assert.notEqual(nebula, otherSecret);
    assert.notEqual(nebula.includes(USER), true);
  });

  it('issues a migration payload that keeps the legacy internal ID', () => {
    const issued = ids.issueAppIdentity({
      internalUserId: USER,
      appId: 'galaxia',
      masterSecret: SECRET,
      includeLegacy: true,
    });
    assert.equal(issued.appId, 'galaxia');
    assert.equal(issued.legacyUserId, USER);
    assert.equal(issued.pairwiseId, ids.derivePairwiseId(USER, 'galaxia', SECRET));
    assert.equal(issued.subject, issued.pairwiseId);
  });

  it('treats a non-pairwise presented ID as a legacy identifier', () => {
    const resolved = ids.resolvePresentedId(USER, { appId: 'galaxia', masterSecret: SECRET });
    assert.equal(resolved.kind, 'legacy');
    assert.equal(resolved.internalUserId, USER);
  });

  it('rejects missing secrets and malformed app IDs', () => {
    assert.throws(() => ids.derivePairwiseId(USER, 'nebula', 'short'), /PAIRWISE_ID_SECRET/);
    assert.throws(() => ids.derivePairwiseId(USER, 'Nebula App', SECRET), /appId/);
  });
});
