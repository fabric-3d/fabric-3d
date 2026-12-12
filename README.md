# Fabric3D

Create, refine, and animate 3D scenes with AI in one desktop workspace.

Fabric3D brings together direct 3D editing, conversational agents, and visual
references. Work with Fabric Cloud or an installed Codex or Claude Code CLI,
then refine the result with the native modeling, material, animation, and render tools.

- **Scene conversations:** keep requests, references, and progress with each scene.
- **Visual references:** attach images, review generated concepts, and reuse them in later requests.
- **Direct editing:** inspect and refine geometry, materials, rigs, and animation in the same workspace.
- **Local exports:** export your scene without a cloud request.
- **Account controls:** manage usage, plans, credits, billing, and privacy in Settings → Account.
- **Autosave:** retain scene checkpoints and recover saved conversations.

<!-- Replace this comment with an actual Fabric3D product screenshot once a showcase scene is selected. -->

## Get started

The macOS desktop application can be built from source. Windows x64 and Linux x64
support is in development and will use the same Fabric interface.

See [build and development notes](fabric/README.md) for setup and
[the cloud protocol](fabric/CLOUD_PROTOCOL.md) for the public client contract.

Fabric Cloud connects at `https://cloud.fabric3d.ai`. Authentication configuration
is discovered from the server; existing installations retain their account and usage
when migrating from the previous public hostname.

## Contributing

Use [issues](https://github.com/fabric-3d/fabric-3d/issues) to report problems or
request features, and [pull requests](https://github.com/fabric-3d/fabric-3d/pulls)
to propose changes. Include reproduction steps and your operating system for bug reports.

## Code signing policy

See [code signing policy](CODE_SIGNING.md) for Windows signing status, release
verification, maintainers and [desktop privacy information](fabric/PRIVACY.md).

## License

See [COPYING](COPYING) for the project license. Included components retain
their original license and copyright notices.
