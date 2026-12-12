# Code signing policy

[Download Fabric3D](https://cloud.fabric3d.ai/invite).

## Current status

macOS releases are signed with Developer ID and notarized by Apple. Existing
Windows preview releases are unsigned. We are applying to SignPath Foundation
for free Windows code signing; the application has not yet been approved.
No current Windows preview should be treated as SignPath-signed.

If approved, the program attribution will be:

> Free code signing provided by SignPath.io, certificate by SignPath Foundation.

The certificate publisher will be SignPath Foundation. Fabric Studio LLC
maintains Fabric3D; it does not own the Foundation's signing certificate.

## Release process

Only Windows artifacts produced by the public repository's GitHub-hosted release
workflows are eligible for signing. The application, launcher, CPU-check helper,
uninstaller and final installer are checked separately. Upstream dependencies
retain their original signatures and license notices; we do not re-sign them
under Fabric3D's signing identity.

The source revision, native build revision, platform resource changes and file
hashes accompany each release. A designated maintainer must approve every
production signing request. An unsigned, untrusted, altered or incompletely
signed build must fail verification and must not reach the public update feed.
The separate OTA signature is generated after Authenticode signing is complete.

## Maintainers and signing roles

- Author and reviewer: [Ahmed Katary](https://github.com/akatary01).
- Production signing approver: Ahmed Katary, on behalf of Fabric Studio LLC.
- Additional contributors require maintainer review before their code is released.
- Maintainers with repository or signing access must use multi-factor authentication.

## Privacy

See the [desktop privacy notice](fabric/PRIVACY.md). It describes local storage,
network connections, selected cloud requests, training consent and account data
controls. Third-party services have their own privacy terms.

## Reporting a problem

Report release/signature problems in the
[issue tracker](https://github.com/fabric-3d/fabric-3d/issues). Include the build
number, download URL and verification error; do not include credentials or
private scene files in a public issue. If SignPath signing is approved, suspected
misuse of its certificate can also be reported through SignPath Foundation's
published abuse contact.
