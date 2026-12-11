# Automatic updates

## Windows x64

Windows releases from build 2026120905 include WinSparkle 0.9.4. Existing Preview 2
users must install this updater-enabled release once. Help → Check for Fabric3D
Updates checks manually. Help → Automatically Check for Updates controls background
checks, with the user's choice retained in Windows Registry. WinSparkle asks for
permission on the first run and checks every six hours when enabled.

The public feed is `https://cloud.fabric3d.ai/updates/windows/x64/appcast.xml`.
WinSparkle verifies Ed25519 archive signatures using the embedded Fabric3D public
key before an installer can run. Signing uses the existing private update key in
macOS Keychain; no private key is included in the app, DLL, repository, or feed.
The cloud update route sends no account credentials.

Clicking Install Update uses Fabric's normal checkpointed shutdown. The verified
installer waits up to two minutes for the old app process to exit before writing
files. Failed saves keep the app open and abort installation when the wait expires;
the updater never kills Fabric3D. Setup then presents its normal installation UI.

`fabric/tools/package_windows.py` overlays the current GUI onto an existing verified
Windows engine, adds the pinned WinSparkle SDK and updater configuration, then
builds the NSIS installer. This is appropriate for changes confined to Python and
web resources. Native engine changes require a fresh native Windows build first.
Use a new increasing build number for every release. The packaging tool never
publishes, signs, pushes, or claims an interactive Windows upgrade test.

Publish immutable installers before atomically replacing the appcast. Enclosures
must include `sparkle:edSignature`, `sparkle:os="windows-x64"`, the increasing build
version and a display version. Archive signatures provide updater trust; Windows
Authenticode publisher signing is a separate step. Preview installers currently
have no Authenticode signature. Validate a genuine older/newer pair on Windows
before describing a release as production OTA tested.

## macOS

Fabric3D macOS releases use Sparkle 2.10.1. The app checks every six hours,
downloads verified updates in the background, and installs when it closes.
Normal shutdown saves dirty conversations first. Updates do not force a restart
while the user is editing. The Fabric3D application menu provides **Check for
Updates…** and **Automatically Update Fabric3D**. Turning the latter off disables
both automatic checks and downloads; manual checks remain available.

The old installer has no updater. Users must install this first updater-enabled
release manually once. Subsequent releases can arrive automatically.

## Trust and signing

Both appcasts and update archives require Ed25519 signatures. Archives are
verified before extraction. App bundles and Sparkle's nested helper programs
also receive the Fabric3D Developer ID signature and Apple notarization.
The public update key is embedded in Info.plist. Its private key stays in macOS
Keychain under the `com.fabric3d.fabric3d` Sparkle account; it is never embedded
in the app, repository, feed, or command-line arguments. Keep a secure backup of
that Keychain item before moving release machines. Losing it requires a reviewed
key-rotation or manual reinstall strategy.

The app sends no Fabric account credentials to the update host. Sparkle system
profiling and JavaScript release notes are disabled. This release supports Apple
Silicon on macOS 13 and later; it does not enable updates for Windows or Linux.

## Build

Install the reviewed SDK outside the checkout using Python 3.12 or later:

```sh
python3 fabric/tools/prepare_sparkle.py "$HOME/Library/Caches/Fabric3D/Sparkle-2.10.1"
```

The download is pinned by SHA256. CMake never downloads dependencies automatically.
Configure the normal native build with:

```sh
cmake -S . -B ../fabric-3d-main-build \
  -DWITH_FABRIC_UPDATER=ON \
  -DFABRIC_SPARKLE_ROOT="$HOME/Library/Caches/Fabric3D/Sparkle-2.10.1" \
  -DFABRIC_BUILD_VERSION=2026120901
cmake --build ../fabric-3d-main-build --target blender --parallel 4
cmake --install ../fabric-3d-main-build --prefix ../fabric-3d-main-build/bin
```

`FABRIC_BUILD_VERSION` is an increasing integer: allocate a new value for every
released build, even if the displayed application version stays the same. Local
development builds default to `WITH_FABRIC_UPDATER=OFF`, with no SDK dependency.

Use `fabric/tools/sign_macos_app.py` on a staged app, submit the signed DMG using
`xcrun notarytool submit --keychain-profile <profile>`, and wait for Accepted.
Staple and validate the app, recreate/sign the DMG if the app contents changed,
and notarize/staple the final DMG. Verify Gatekeeper and archive signatures before
generating the public feed. Never modify a published signed file in place.

## Create the public feed

Only run this after the final DMG has been signed, notarized, stapled and verified:

```sh
python3 fabric/tools/make_appcast.py \
  --app /path/to/staged/Fabric3D.app \
  --artifact /path/to/public/Fabric3D-2026120901-macOS-arm64.dmg \
  --sdk "$HOME/Library/Caches/Fabric3D/Sparkle-2.10.1" \
  --base-url https://cloud.fabric3d.ai/updates/macos/arm64 \
  --output /path/to/public/appcast.xml \
  --notes 'Gemini CLI support and automatic updates.'
```

For subsequent releases, supply `--previous-feed /path/to/previous/appcast.xml`.
The tool verifies the previous feed, rejects repeated/decreasing build numbers,
keeps historical entries, and verifies the final archive and feed signatures.
It does not publish or push anything.

## Hosting

Serve the DMG and signed `appcast.xml` from:

`https://cloud.fabric3d.ai/updates/macos/arm64/`

This path must be public HTTPS static hosting, outside Fabric account/auth
middleware. It must return the actual XML/DMG bytes, not a login page, JSON auth
error, or HTML app fallback. No tokens belong in these URLs. The initial route
returned HTTP 401 during setup, so hosting must be enabled before calling OTA
updates live.

With nginx, place this before the proxy location for the cloud API:

```nginx
location ^~ /updates/macos/arm64/ {
    alias /srv/fabric3d-updates/macos/arm64/;
    auth_basic off;
    auth_request off;
    autoindex off;
    limit_except GET HEAD { deny all; }
    types { application/rss+xml xml; application/x-apple-diskimage dmg; }
    add_header X-Content-Type-Options nosniff always;
    add_header Cache-Control "public, max-age=300" always;
}
```

Adapt the static-file configuration to the deployed web server; the path must
bypass authentication at every reverse-proxy layer. Upload immutable DMGs first,
then atomically replace the signed feed. Serve XML as `application/rss+xml` or
`application/xml`; permit GET and HEAD, and support range downloads for DMGs.
Verify both URLs externally without an Authorization header before publishing.
A missing or unauthorized feed must report a check error; it must never cause an
unsigned or unverified installation.

## Release validation

Run portable regression tests, native scene/autosave tests, and isolated GUI
checks. Exercise a genuine older/newer updater-enabled pair in a disposable
profile: verify discovery, signature failures, background download, checkpointed
shutdown, installation and relaunch. Use real release archives for delta testing.
The first release cannot validate a production upgrade from the old installer,
which did not contain Sparkle. Do not claim production OTA validation until the
public feed and a subsequent version are available.

References: [Sparkle integration](https://sparkle-project.org/documentation/),
[configuration](https://sparkle-project.org/documentation/customization/),
[publishing](https://sparkle-project.org/documentation/publishing/).
