# Third-party software and release checks

The ShutDaCut license applies only to material its rights holders can license. Third-party programs and assets, including the components below, keep their own permissions. The app's resale and hosting restrictions do not apply to those components.

## Windows distributions

- **Electron and Chromium** ship with their own license and credits in `LICENSE.electron.txt` and `LICENSES.chromium.html` next to the application.
- **JavaScript packages, fonts and icons** include React, the MCP SDK, Lucide, Phosphor and Fontsource fonts. The packaging step collects installed licenses and notices in `resources/legal/THIRD_PARTY_NOTICES.txt`. This inventory includes production dependencies and selected bundled development dependencies. Some listed packages may be used only during the build.
- **FFmpeg and FFprobe** are external command-line programs produced by the [FFmpeg project](https://ffmpeg.org/). The Windows executables inspected for this branch are FFmpeg 6.1.1 (Gyan essentials, upstream revision e38092ef93) and FFprobe 4.0.2 (Zeranoe). Both report GPL and version 3 enabled. See `resources/legal/FFmpeg-GPL-3.0.txt` and `resources/legal/FFmpeg-build.txt` in a Windows package. The MIT license of the ffprobe-static JavaScript wrapper does not cover the FFprobe executables. The ffmpeg-static JavaScript wrapper is separately licensed under GPL-3.0-or-later.
- **Optional components** such as NVIDIA NGX, local Whisper models, user fonts and imported media have independent terms. Availability through a link or a separate installer does not confer redistribution rights.

## Before distributing a build

1. Check the exact shipped executables, architectures and versions. Account for both Windows FFprobe copies if both ship. Preserve upstream notices. Inspect the generated inventory, bundled runtime credits and any additional source or assets copied into the release.
2. Verify rights and obligations for each component. Review the direct use of the GPL-licensed ffmpeg-static JavaScript wrapper separately from launching command-line processes. Do not assume the whole package is a mere aggregate based only on process boundaries.
3. For a download relying on [GPLv3 section 6(d)](https://opensource.org/license/gpl-3.0), offer the complete corresponding source for each GPL binary with equivalent access at no added charge. Provide clear links beside the binary download, including the applicable dependencies, patches and build scripts. Keep the source accessible while the binary is offered. A link to upstream HEAD or a version number alone does not verify a match. See [FFmpeg licensing](https://ffmpeg.org/legal.html).
4. Confirm the exact optional engine's redistribution permissions separately. Do not assume the main application license covers the engine.

The notices build step does not supply or certify matching source bundles. Review existing downloads as well as the next release.
