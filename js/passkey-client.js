/**
 * Browser passkey helpers for Galaxia sign-in.
 * Uses the standard WebAuthn API. Fingerprint / face data stays on the device;
 * the page only sends a public-key credential and signatures.
 */
(function (root, factory) {
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = factory();
  } else {
    root.GalaxiaPasskey = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  function bufferToBase64Url(buffer) {
    var bytes = new Uint8Array(buffer);
    var str = '';
    for (var i = 0; i < bytes.length; i += 1) str += String.fromCharCode(bytes[i]);
    return btoa(str).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
  }

  function base64UrlToBuffer(value) {
    var padded = value.replace(/-/g, '+').replace(/_/g, '/');
    var pad = padded.length % 4 === 0 ? '' : '='.repeat(4 - (padded.length % 4));
    var str = atob(padded + pad);
    var bytes = new Uint8Array(str.length);
    for (var i = 0; i < str.length; i += 1) bytes[i] = str.charCodeAt(i);
    return bytes.buffer;
  }

  function apiBase() {
    if (typeof window !== 'undefined' && window.GALAXIA_API_BASE) {
      return window.GALAXIA_API_BASE.replace(/\/$/, '');
    }
    return '';
  }

  async function postJson(path, body, token) {
    var headers = { 'Content-Type': 'application/json' };
    if (token) headers.Authorization = 'Bearer ' + token;
    var res;
    try {
      res = await fetch(apiBase() + path, {
        method: 'POST',
        headers: headers,
        body: JSON.stringify(body || {}),
      });
    } catch (networkError) {
      var offline = new Error('Sign-in service is unavailable. Use password or Connect Wallet.');
      offline.fallback = 'password';
      throw offline;
    }
    var data = await res.json().catch(function () {
      return {};
    });
    if (!res.ok) {
      var err = new Error(
        data.error || 'Sign-in service is unavailable. Use password or Connect Wallet.'
      );
      err.status = res.status;
      err.fallback = data.fallback || 'password';
      throw err;
    }
    return data;
  }

  function publicKeySupported() {
    return typeof window !== 'undefined' && window.PublicKeyCredential && navigator.credentials;
  }

  function decodeCreationOptions(publicKey) {
    return {
      rp: publicKey.rp,
      user: {
        id: base64UrlToBuffer(publicKey.user.id),
        name: publicKey.user.name,
        displayName: publicKey.user.displayName,
      },
      challenge: base64UrlToBuffer(publicKey.challenge),
      pubKeyCredParams: publicKey.pubKeyCredParams,
      timeout: publicKey.timeout,
      attestation: publicKey.attestation,
      authenticatorSelection: publicKey.authenticatorSelection,
      excludeCredentials: (publicKey.excludeCredentials || []).map(function (c) {
        return { type: c.type, id: base64UrlToBuffer(c.id) };
      }),
    };
  }

  function decodeRequestOptions(publicKey) {
    return {
      challenge: base64UrlToBuffer(publicKey.challenge),
      rpId: publicKey.rpId,
      timeout: publicKey.timeout,
      userVerification: publicKey.userVerification,
      allowCredentials: (publicKey.allowCredentials || []).map(function (c) {
        return { type: c.type, id: base64UrlToBuffer(c.id) };
      }),
    };
  }

  function serializeAttestation(credential) {
    return {
      id: credential.id,
      rawId: bufferToBase64Url(credential.rawId),
      type: credential.type,
      response: {
        clientDataJSON: bufferToBase64Url(credential.response.clientDataJSON),
        attestationObject: bufferToBase64Url(credential.response.attestationObject),
      },
    };
  }

  function serializeAssertion(credential) {
    return {
      id: credential.id,
      rawId: bufferToBase64Url(credential.rawId),
      type: credential.type,
      response: {
        clientDataJSON: bufferToBase64Url(credential.response.clientDataJSON),
        authenticatorData: bufferToBase64Url(credential.response.authenticatorData),
        signature: bufferToBase64Url(credential.response.signature),
        userHandle: credential.response.userHandle
          ? bufferToBase64Url(credential.response.userHandle)
          : null,
      },
    };
  }

  function passkeyCancelledError() {
    var err = new Error('Passkey cancelled. Use password or Connect Wallet.');
    err.fallback = 'password';
    return err;
  }

  async function registerPasskey(token) {
    if (!publicKeySupported()) {
      throw new Error('This browser does not support passkeys. Use password or Connect Wallet.');
    }
    var options = await postJson('/api/auth/passkey/register/options', {}, token);
    var credential;
    try {
      credential = await navigator.credentials.create({
        publicKey: decodeCreationOptions(options.publicKey),
      });
    } catch (webauthnError) {
      throw passkeyCancelledError();
    }
    return postJson(
      '/api/auth/passkey/register/verify',
      { challengeId: options.challengeId, credential: serializeAttestation(credential) },
      token
    );
  }

  async function loginWithPasskey(username) {
    if (!publicKeySupported()) {
      throw new Error('This browser does not support passkeys. Use password or Connect Wallet.');
    }
    var options = await postJson('/api/auth/passkey/login/options', { username: username || undefined });
    var credential;
    try {
      credential = await navigator.credentials.get({
        publicKey: decodeRequestOptions(options.publicKey),
      });
    } catch (webauthnError) {
      throw passkeyCancelledError();
    }
    return postJson('/api/auth/passkey/login/verify', {
      challengeId: options.challengeId,
      credential: serializeAssertion(credential),
    });
  }

  async function loginWithPassword(username, password) {
    return postJson('/api/auth/login', { username: username, password: password });
  }

  return {
    publicKeySupported: publicKeySupported,
    registerPasskey: registerPasskey,
    loginWithPasskey: loginWithPasskey,
    loginWithPassword: loginWithPassword,
  };
});
