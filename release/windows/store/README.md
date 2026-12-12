# Fabric3D Microsoft Store release

Status: latest-code release requested; submit only the verified release artifact. Git pushes still need explicit approval.

- Product: Fabric3D; Store ID `9PFPPW3P2K20`.
- Package identity and publisher are recorded from Partner Center in `product.json`.
- Initial MSIX version: `5.4.1.0`; increase the third component for later releases and leave the final component zero.
- Application resources use latest local main `a1017c244223b4695b0e4e8716d807eabd45d48f`, including the wide required Google account and agent setup, browser access, rich chat and durable Cloud task recovery. The verified native runtime comes from CI run 48906016464. Every binary input has a pinned SHA256. The reviewed Windows overlay preserves these common features.
- The offline WebView2 runtime is bundled so first launch does not need a separate prerequisite installer. Its license was approved for this preparation.
- The Store-only launcher selects the bundled runtime and a writable per-user browser profile.
- The Store variant removes WinSparkle and the direct EXE update feed. Its Help menu opens its Store page; the Store manages application updates.

## Build and verification

`.github/workflows/fabric-windows-store.yml` builds on Windows with MSVC and the Windows SDK. It runs portable packaging tests, the actual launcher/background Blender smoke test, MakeAppx validation, and packed-file checks. It retains the unsigned `.msix` and `store-release-manifest.json` as an Actions artifact. No signing credential is needed: Microsoft signs the package after Store certification. An unsigned preparation artifact must not be presented as a trusted public installer.

The workflow has no Store credentials or publish step. It runs on the preparation branch or through workflow_dispatch. Git push still requires explicit approval.

## Submission draft

Title: Fabric3D

Short description: Create, edit and animate 3D scenes with Fabric3D.

Description: Fabric3D brings a conversational workflow to 3D creation. Describe changes to your scene, refine geometry and materials, and work with modeling and animation tools. Setup requires Google sign-in to a Fabric account and a verified agent selection. Cloud features require connectivity and may require paid usage.

Features:
- Conversational editing of 3D scenes.
- Modeling, materials, rendering and animation tools.
- Local project files with Store-managed application updates.

Before submission, complete the Store listing, screenshots, age rating, privacy-policy URL, and certification access instructions. Preserve the included open-source licenses and corresponding-source access. Include required Microsoft WebView2 privacy/SmartScreen notices in the published privacy policy and applicable license terms.

Keep the existing Windows download link until this listing is published and verified. The prepared target is `https://apps.microsoft.com/detail/9PFPPW3P2K20`. Updating that link is a separate release step after publication is authorized.
