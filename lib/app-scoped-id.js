'use strict';

const crypto = require('crypto');

const PAIRWISE_PREFIX = 'gx_';
const DERIVATION_LABEL = 'galaxia-pairwise-v1';
const DEFAULT_APP_ID = 'galaxia';

const KNOWN_APP_IDS = Object.freeze([
  'galaxia',
  'nebula',
  'vida',
  'portal',
  'wallet',
  'id',
]);

function requireSecret(secret) {
  if (!secret || typeof secret !== 'string' || secret.length < 16) {
    throw new Error('PAIRWISE_ID_SECRET must be a string of at least 16 characters');
  }
  return secret;
}

function normalizeAppId(appId) {
  if (typeof appId !== 'string') {
    throw new Error('appId is required');
  }
  const normalized = appId.trim().toLowerCase();
  if (!/^[a-z][a-z0-9_-]{0,63}$/.test(normalized)) {
    throw new Error('appId must be a short lowercase identifier');
  }
  return normalized;
}

function normalizeInternalUserId(internalUserId) {
  if (internalUserId == null) {
    throw new Error('internalUserId is required');
  }
  const value = String(internalUserId).trim();
  if (!value) {
    throw new Error('internalUserId is required');
  }
  return value;
}

/**
 * Per-app key: HMAC(master, "app:" + appId). Apps never see the master secret,
 * and two apps cannot recompute each other's identifiers.
 */
function deriveAppKey(masterSecret, appId) {
  const secret = requireSecret(masterSecret);
  const app = normalizeAppId(appId);
  return crypto.createHmac('sha256', secret).update(`app:${app}`, 'utf8').digest();
}

/**
 * Pairwise pseudonymous ID for one (user, app) pair.
 * HMAC-SHA256(appKey, "galaxia-pairwise-v1:" + appId + ":" + internalUserId)
 */
function derivePairwiseId(internalUserId, appId, masterSecret) {
  const userId = normalizeInternalUserId(internalUserId);
  const app = normalizeAppId(appId);
  const appKey = deriveAppKey(masterSecret, app);
  const digest = crypto
    .createHmac('sha256', appKey)
    .update(`${DERIVATION_LABEL}:${app}:${userId}`, 'utf8')
    .digest('hex');
  return `${PAIRWISE_PREFIX}${digest}`;
}

function isPairwiseId(value) {
  return typeof value === 'string' && /^gx_[0-9a-f]{64}$/.test(value);
}

/**
 * Resolve a presented identifier during migration.
 * New clients send a pairwise ID. Existing sessions and stored records may
 * still present the internal user ID; that path stays valid.
 */
function resolvePresentedId(presentedId, { appId, masterSecret, lookupInternalByPairwise }) {
  if (presentedId == null) return null;
  const value = String(presentedId).trim();
  if (!value) return null;
  if (!isPairwiseId(value)) {
    return { kind: 'legacy', internalUserId: value, pairwiseId: null };
  }
  if (typeof lookupInternalByPairwise === 'function') {
    const internalUserId = lookupInternalByPairwise(value, normalizeAppId(appId || DEFAULT_APP_ID));
    if (internalUserId) {
      return { kind: 'pairwise', internalUserId, pairwiseId: value };
    }
  }
  return { kind: 'pairwise', internalUserId: null, pairwiseId: value };
}

function issueAppIdentity({ internalUserId, appId, masterSecret, includeLegacy = true }) {
  const app = normalizeAppId(appId || DEFAULT_APP_ID);
  const pairwiseId = derivePairwiseId(internalUserId, app, masterSecret);
  const identity = {
    appId: app,
    pairwiseId,
    subject: pairwiseId,
  };
  if (includeLegacy) {
    identity.legacyUserId = String(internalUserId);
  }
  return identity;
}

function getMasterSecret(env = process.env) {
  return env.PAIRWISE_ID_SECRET || env.JWT_SECRET || '';
}

module.exports = {
  PAIRWISE_PREFIX,
  DERIVATION_LABEL,
  DEFAULT_APP_ID,
  KNOWN_APP_IDS,
  deriveAppKey,
  derivePairwiseId,
  isPairwiseId,
  resolvePresentedId,
  issueAppIdentity,
  normalizeAppId,
  getMasterSecret,
};
