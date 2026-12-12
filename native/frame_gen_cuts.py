"""ShutDaCut adapter for the optional NGX pack. Only active for timeline exports."""
from dataclasses import replace
from pathlib import Path
import json
import runpy
import sys


def main():
    runner, cut_file = sys.argv[1:3]
    sys.argv = [runner, *sys.argv[3:]]
    sys.path.insert(0, str(Path(runner).parent))
    entry = runpy.run_path(runner)
    cuts = set(json.loads(Path(cut_file).read_text(encoding="utf-8")))
    from src.frame_interpolation import processor

    # Use the pack's normal timestamp selector. Keep interpolation within each shot,
    # holding the preceding source picture only for generated samples across a cut.
    # No extra encode, no changes to the installed engine or the user's clips.
    writer = getattr(processor, "NearestTimestampWriter", None)
    frame = getattr(processor, "TimedFrame", None)
    if writer and hasattr(writer, "push") and hasattr(frame, "source_index"):
        class CutAwareWriter(writer):
            def push(self, current):
                previous = self.previous
                if (previous is not None and previous.source_index is not None
                        and previous.source_index + 1 in cuts and current.provenance == "DLSSG"):
                    current = replace(previous, timestamp=current.timestamp)
                super().push(current)

        processor.NearestTimestampWriter = CutAwareWriter
    else:
        print("WARNING: This NGX pack handles cuts with automatic scene detection only.", flush=True)

    entry["main"]()


if __name__ == "__main__":
    main()
