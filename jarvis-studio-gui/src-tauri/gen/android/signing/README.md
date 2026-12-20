# Persistent NEX community signing identity

This directory deliberately contains a **PUBLIC private key**, at the owner's
request, for stable community/debug builds. It is NOT a secret or a safe
production signing identity: anyone with repository access can sign an APK that
Android will accept as an update to this identity. Do not use this key for an app
whose update authenticity must be protected. A private production key belongs in
protected external signing infrastructure, never in source control.

- File: `nex-stable-debug.keystore` (JKS)
- Alias: `androiddebugkey`
- Store and key passwords: `android`
- RSA 3072 / SHA256withRSA, certificate validity: 36,500 days from creation
- Certificate SHA-256: `certificate.sha256` (also checked against every CI APK)

The app Gradle configuration uses this exact file for **both debug and release**,
with an explicit named `release` signing configuration. The historical `-debug`
filename is retained deliberately: it is the existing permanent key, not a key
created by the runner. Do not replace it with a freshly generated
`nex-stable.keystore` just to change its name. Both signing configurations explicitly
enable APK v1, v2, and v3. The verifier fails if any required scheme or the pinned
certificate is missing from the delivered APK.
It ignores machine-local debug keys, old `keystore.properties`, and signing
secrets, deliberately preventing per-runner or per-build-type identity changes.
Do not regenerate, replace or delete this file. Back up the file and its pinned
fingerprint. A missing file fails configuration instead of generating a new key.

## Existing installations: one-time migration caveat

A new permanent key **cannot** update an APK signed with a different old key.
This does not retroactively fix previously installed random-debug-key builds.
For those, retain the original signing key or back up/export data and perform a
one-time migration. Do not uninstall blindly: Android removes private app data.
Once a build signed by this key is installed, later builds with the same
application ID, certificate, and a compatible/non-decreasing version code can
update it without uninstalling. Switching release to debug can still be rejected
as a version-code downgrade. This change does not bypass Android's update policy.

## Verification

From the repository root:

```sh
python3 scripts/verify-stable-signing.py
python3 scripts/verify-stable-signing.py --apk path/to/app.apk --apksigner "$ANDROID_HOME/build-tools/35.0.0/apksigner"
```

The latter checks both APK cryptographic verification and the actual signing
certificate SHA-256, not merely the forgeable subject `CN=Android Debug`.
