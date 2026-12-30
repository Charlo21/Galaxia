# Privacy note

This repository is the Galaxia game prototype. Canonical Galaxia ID, Portal, and Wallet sign-in live in other Charlo21 repositories (`galaxia-id`, `galaxia-portal`, `galaxia-wallet`). The notes below describe the sign-in privacy controls added **in this repo**.

## Passkeys

You can sign in with a passkey (WebAuthn), including a platform authenticator such as a device fingerprint or face unlock when the browser and device offer one.

- The fingerprint, face scan, or other biometric stays on the device. This app never receives it and never stores it.
- The server stores a public key and a credential ID so it can check later signatures.
- Username and password remain available if a passkey is missing, cancelled, or unsupported.
- Wallet connect on Sepolia is unchanged and still available.

Passkeys here are ordinary WebAuthn. They are not a claim of extra certification.

## App-scoped IDs

Each Galaxia app can receive a pairwise ID derived from the internal user ID:

`HMAC-SHA256(per-app key, user id)`

Nebula and Vida therefore see different IDs for the same person, so those apps cannot join records on a shared identifier.

- The game backend still uses the internal user ID inside its own session token, so existing sessions keep working.
- Login responses also include `pairwiseId` for this app and `legacyUserId` during migration.
- Other apps should be given the pairwise ID for that app, not the internal ID.

A wallet address shown after Connect Wallet is still the chain address. That address is public on-chain and is separate from the pairwise ID.

## Secrets

Set `PAIRWISE_ID_SECRET` (or fall back to `JWT_SECRET`) on the backend. Optional WebAuthn settings: `WEBAUTHN_RP_ID`, `WEBAUTHN_ORIGIN`, `WEBAUTHN_RP_NAME`.
