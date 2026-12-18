# Fabric3D Microsoft Store

Store ID: `9PFPPW3P2K20`. Target version: `5.4.7.0`.

| Resource | Purpose |
| --- | --- |
| `product.json` | Store identity, current application revision and pinned binary inputs |
| `launcher.cc` | Starts Fabric with the bundled WebView2 runtime and a writable browser profile |
| `windows_updater.py` | Opens the Store; this edition uses Store-managed updates |
| `PRIVACY.md` | Store-specific privacy and WebView2 notices |
| `../../../fabric/tools/package_windows_store.py` | Validates the retained MSIX base, applies current resources and packages a new MSIX |
| `../../../.github/workflows/fabric-windows-store.yml` | Windows build, launcher smoke test, packaged-resource checks and SDK validation |

Microsoft signs the MSIX after certification. The build workflow retains preparation artifacts and never submits them. Each release pins a verified prior MSIX; the original native build provenance remains recorded in `product.json`. Increase the version and leave its final component zero.
