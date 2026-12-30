'use strict';

function createMemoryStore() {
  const challenges = new Map();
  const credentials = new Map();
  const usersById = new Map();
  const usersByName = new Map();

  return {
    async saveChallenge(record) {
      challenges.set(record.challengeId, { ...record });
    },
    async consumeChallenge(challengeId) {
      const record = challenges.get(challengeId);
      if (!record) return null;
      challenges.delete(challengeId);
      return record;
    },
    async saveCredential(credential) {
      credentials.set(credential.credentialId, { ...credential });
    },
    async getCredential(credentialId) {
      const found = credentials.get(credentialId);
      return found ? { ...found } : null;
    },
    async listCredentialsByUser(userId) {
      return [...credentials.values()].filter((c) => c.userId === String(userId)).map((c) => ({ ...c }));
    },
    async updateCredentialCounter(credentialId, counter) {
      const found = credentials.get(credentialId);
      if (!found) return;
      found.counter = counter;
      credentials.set(credentialId, found);
    },
    async saveUser(user) {
      const stored = { ...user, id: String(user.id) };
      usersById.set(stored.id, stored);
      usersByName.set(stored.username.toLowerCase(), stored);
      return stored;
    },
    async getUserById(userId) {
      const found = usersById.get(String(userId));
      return found ? { ...found } : null;
    },
    async getUserByUsername(username) {
      if (!username) return null;
      const found = usersByName.get(String(username).toLowerCase());
      return found ? { ...found } : null;
    },
    _snapshot() {
      return {
        users: [...usersById.values()].map((u) => ({ ...u })),
        credentials: [...credentials.values()].map((c) => ({ ...c })),
      };
    },
  };
}

module.exports = { createMemoryStore };
