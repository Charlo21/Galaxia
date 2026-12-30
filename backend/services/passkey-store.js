'use strict';

const fs = require('fs');
const path = require('path');
const { createMemoryStore } = require('../../lib/passkey-memory-store');

/**
 * Passkey store for the game backend.
 * Password accounts stay in Mongo. Passkey public keys are kept in a local
 * JSON file so a process restart does not drop registered credentials.
 * Existing JWT sessions are unchanged.
 */
const DATA_DIR = path.join(__dirname, '..', 'data');
const DATA_FILE = path.join(DATA_DIR, 'passkeys.json');

function createPersistentStore() {
  const memory = createMemoryStore();
  let loaded = false;

  async function load() {
    if (loaded) return;
    loaded = true;
    try {
      const raw = fs.readFileSync(DATA_FILE, 'utf8');
      const parsed = JSON.parse(raw);
      for (const user of parsed.users || []) {
        await memory.saveUser(user);
      }
      for (const cred of parsed.credentials || []) {
        await memory.saveCredential(cred);
      }
    } catch (err) {
      if (err.code !== 'ENOENT') {
        console.error('Passkey store load failed:', err.message);
      }
    }
  }

  async function persist() {
    const users = [];
    const credentials = [];
    // Memory store has no list-all; persist from the last snapshot we keep.
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const snapshot = memory._snapshot ? memory._snapshot() : { users, credentials };
    fs.writeFileSync(DATA_FILE, JSON.stringify(snapshot, null, 2));
  }

  return {
    async saveChallenge(record) {
      await load();
      return memory.saveChallenge(record);
    },
    async consumeChallenge(challengeId) {
      await load();
      return memory.consumeChallenge(challengeId);
    },
    async saveCredential(credential) {
      await load();
      await memory.saveCredential(credential);
      await persist();
    },
    async getCredential(credentialId) {
      await load();
      return memory.getCredential(credentialId);
    },
    async listCredentialsByUser(userId) {
      await load();
      return memory.listCredentialsByUser(userId);
    },
    async updateCredentialCounter(credentialId, counter) {
      await load();
      await memory.updateCredentialCounter(credentialId, counter);
      await persist();
    },
    async saveUser(user) {
      await load();
      const saved = await memory.saveUser(user);
      await persist();
      return saved;
    },
    async getUserById(userId) {
      await load();
      return memory.getUserById(userId);
    },
    async getUserByUsername(username) {
      await load();
      return memory.getUserByUsername(username);
    },
  };
}

module.exports = createPersistentStore();
