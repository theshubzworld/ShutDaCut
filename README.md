# ShutDaCut

**Free video editing for Windows, with optional AI control of your timeline.** Cut, caption, color grade and export without an account or watermark. Connect your own assistant through MCP when you want help editing.

[**Download v0.8.8 for Windows x64**](https://github.com/theshubzworld/ShutDaCut/releases/download/v0.8.8/ShutDaCut.Setup.0.8.8.exe) · [Watch the 20-second demo](https://theshubzworld.github.io/ShutDaCut/#watch) · [Latest release](https://github.com/theshubzworld/ShutDaCut/releases/latest) · [Changelog](CHANGELOG.md)

[![ShutDaCut editing a sunset sequence with media bin, monitor, clip inspector and multitrack timeline](docs/assets/editor.jpg)](https://theshubzworld.github.io/ShutDaCut/)

## Make your first cut

1. Install ShutDaCut on **64-bit Windows 10 or 11**. The v0.8.8 installer is unsigned. [Check the SHA-256 before installing](https://theshubzworld.github.io/ShutDaCut/#verify).
2. Open **Sample Kit** for a ready-made timeline or drop footage into the Media Pool.
3. Press **Space** to play, **C** to split and **Ctrl+E** to open Export Studio. Find your finished MP4 under **Files & Exports**.

## Ask your assistant to edit

Open **MCP → Copy JSON** and add the configuration to a compatible desktop client. With a title on your timeline, send this to your assistant.

> Inspect my timeline. Move the first title half a second later and give it a 300 ms fade-in. Use preview_timeline_edits and wait for my approval. Do not apply changes or export.

Open **MCP** in ShutDaCut to inspect the proposed changes. Apply or discard the plan. One undo reverses the batch.

**Preview is optional.** The 33 tools also allow direct edits and access to project data and monitor frames. Choose a trusted client and check its data policy and pricing. ShutDaCut does not bundle a chat model.

[Connect an assistant and explore all 33 tools](guides/EDITOR.md#connect-an-assistant)

## What you can make

| Workflow | Tools |
| --- | --- |
| Rough cut | Multitrack editing, ripple trims, speed curves, proxy playback and grid layouts |
| Dialogue and music | Waveform sync, silence removal, beat detection, EQ and voice processing |
| Titles and captions | 100 motion titles, word accents on compatible templates and karaoke captions |
| Color | Color wheels, .cube LUTs and adjustment layers. [Compare a real shot](https://theshubzworld.github.io/ShutDaCut/#compare) |
| Workspace | Eight themes, docked and floating panels, four icon styles |
| Delivery | CPU and supported GPU export, saved presets, render history and Studio Sharp upscaling |

**Privacy.** Core editing and rendering run locally. [Local captions](guides/EDITOR.md#captions) require an installed Whisper engine and model. Optional Groq transcription sends selected audio to Groq. Translation sends caption text.

**Performance.** A 4m 58s 4K60 project exported in 2m 20.8s on an RTX 4050 Laptop GPU. Results depend on hardware and footage. The separate [NVIDIA engine pack](guides/EDITOR.md#rtx-enhancement) offers up to 4× upscaling and frame generation targets up to 240 fps. Some combinations fail even on RTX hardware. [See the sample results](guides/EDITOR.md#choosing-a-frame-generation-target).

## Guides and contributions

[Editor guide](guides/EDITOR.md) · [Keyboard shortcuts](guides/EDITOR.md#keyboard-shortcuts) · [Build from source](guides/EDITOR.md#building-from-source) · [Contribution terms](CONTRIBUTING.md) · [Report a bug](https://github.com/theshubzworld/ShutDaCut/issues)

## License

**Free for creators, including paid work.** You can edit client projects, run a studio and monetize videos. No royalty, watermark or credit in the finished video is required by ShutDaCut. Check the rights to your media separately.

- **Through [v0.8.8](https://github.com/theshubzworld/ShutDaCut/tree/v0.8.8)** the code remains available under [Apache 2.0](LICENSES/Apache-2.0.txt), including its commercial permissions.
- **New original material after v0.8.8** is source-available under the [ShutDaCut Source-Available License](LICENSE). Free noncommercial forks must keep the credit, share the covered source and clearly distinguish their builds. Commercial redistribution, paid rebrands and paid hosted editing services using this material require prior written permission.

Copyright (c) 2026 Shubam Kundal @theshubzworld. See [attribution](NOTICE), [name and logo use](TRADEMARKS.md) and [third-party terms](THIRD_PARTY.md). Contact [@theshubzworld](https://github.com/theshubzworld) for commercial licensing.

## More from Shubam Kundal

[More free apps](https://theshubzworld.github.io/ShutDaCut/#more-apps) · [Instagram](https://instagram.com/shubz.ai.labs) · [InstaDNA](https://theinstadna.com) · [Support development](https://buymeacoffee.com/shubzworld)
