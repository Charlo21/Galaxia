'use strict';

const express = require('express');
const jwt = require('jsonwebtoken');
const auth = require('../middleware/auth');
const store = require('../services/passkey-store');
const { createPasskeyService } = require('../../lib/passkey');
const { issueAppIdentity, getMasterSecret, DEFAULT_APP_ID } = require('../../lib/app-scoped-id');

const router = express.Router();

function rpConfig(req) {
  const originHeader = req.headers.origin;
  const origin = process.env.WEBAUTHN_ORIGIN || originHeader || 'http://localhost:3000';
  let rpId = process.env.WEBAUTHN_RP_ID;
  if (!rpId) {
    try {
      rpId = new URL(origin).hostname;
    } catch (err) {
      rpId = 'localhost';
    }
  }
  return { origin, rpId, rpName: process.env.WEBAUTHN_RP_NAME || 'Galaxia' };
}

function serviceFor(req) {
  return createPasskeyService({ store, ...rpConfig(req) });
}

function signSession(user) {
  return jwt.sign(
    { userId: user.id, username: user.username },
    process.env.JWT_SECRET,
    { expiresIn: '24h' }
  );
}

function sessionPayload(user, appId) {
  const secret = getMasterSecret();
  const identity = secret
    ? issueAppIdentity({
        internalUserId: user.id,
        appId: appId || DEFAULT_APP_ID,
        masterSecret: secret,
        includeLegacy: true,
      })
    : null;
  return {
    token: signSession(user),
    user: {
      username: user.username,
      pairwiseId: identity ? identity.pairwiseId : null,
      appId: identity ? identity.appId : DEFAULT_APP_ID,
      legacyUserId: user.id,
    },
  };
}

async function ensurePasskeyUser({ userId, username }) {
  const existing = (await store.getUserById(userId)) || (await store.getUserByUsername(username));
  if (existing) return existing;
  return store.saveUser({ id: String(userId), username });
}

router.post('/passkey/register/options', auth, async (req, res) => {
  try {
    const user = await ensurePasskeyUser({
      userId: req.user.userId,
      username: req.user.username,
    });
    const options = await serviceFor(req).registrationOptions({
      userId: user.id,
      username: user.username,
    });
    res.json(options);
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

router.post('/passkey/register/verify', auth, async (req, res) => {
  try {
    const result = await serviceFor(req).verifyRegistration({
      challengeId: req.body.challengeId,
      credential: req.body.credential,
    });
    if (String(result.userId) !== String(req.user.userId)) {
      return res.status(403).json({ error: 'Passkey registration user mismatch' });
    }
    res.json({ message: 'Passkey registered', credentialId: result.credentialId });
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

router.post('/passkey/login/options', async (req, res) => {
  try {
    const username = req.body && req.body.username;
    const options = await serviceFor(req).assertionOptions({ username });
    res.json(options);
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

router.post('/passkey/login/verify', async (req, res) => {
  try {
    const result = await serviceFor(req).verifyAssertion({
      challengeId: req.body.challengeId,
      credential: req.body.credential,
    });
    const user =
      (await store.getUserById(result.userId)) ||
      (await store.saveUser({ id: result.userId, username: result.username }));
    res.json({
      message: 'Passkey login successful',
      authMethod: 'passkey',
      ...sessionPayload(user, req.body.appId),
    });
  } catch (error) {
    res.status(401).json({
      error: error.message,
      fallback: 'password',
    });
  }
});

router.get('/pairwise-id', auth, async (req, res) => {
  try {
    const secret = getMasterSecret();
    if (!secret) {
      return res.status(500).json({ error: 'PAIRWISE_ID_SECRET or JWT_SECRET is required' });
    }
    const identity = issueAppIdentity({
      internalUserId: req.user.userId,
      appId: req.query.appId || DEFAULT_APP_ID,
      masterSecret: secret,
      includeLegacy: true,
    });
    res.json(identity);
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

module.exports = router;
