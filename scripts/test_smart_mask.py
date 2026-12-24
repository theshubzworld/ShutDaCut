"""Offline Smart Mask regressions. Only the neural network is stubbed."""
import base64
import contextlib
import io
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "native"))
import smart_mask_worker as worker

bundled = ROOT / "node_modules" / "ffmpeg-static" / "ffmpeg.exe"
FFMPEG = str(bundled) if bundled.exists() else shutil.which("ffmpeg")


class FixtureRunner:
    provider = "fixture"

    def __init__(self, _):
        pass

    def segment_image(self, img, points):
        # A black-to-white change at 0.4 source seconds tests actual frame selection.
        mask = worker.np.asarray(img.convert("L")).copy()
        mask[:, :img.width // 2] = 255
        return mask


@unittest.skipUnless(FFMPEG, "FFmpeg is required")
class WorkerTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.source = str(Path(tmp.name) / "input.mp4")
        self.output = str(Path(tmp.name) / "output.mp4")
        self.ffmpeg("-f", "lavfi", "-i",
                    "color=black:s=320x180:r=30:d=2,drawbox=color=white:t=fill:enable='gte(t,0.4)'",
                    "-c:v", "libx264", self.source)

    @staticmethod
    def ffmpeg(*args):
        return subprocess.check_output([FFMPEG, "-v", "error", *args])

    def invoke(self, mode, *args):
        argv = ["worker", "--mode", mode, "--ffmpeg", FFMPEG, "--video", self.source,
                "--duration-sec", "1", "--work-size", "320", "--track-fps", "12",
                "--output", self.output, *args]
        stdout = io.StringIO()
        with patch.object(sys, "argv", argv), patch.object(worker, "Sam2TinyRunner", FixtureRunner), \
                patch.object(worker, "probe_video_dims", return_value=(320, 180)), \
                contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(io.StringIO()):
            self.assertEqual(worker.main(), 0)
        return json.loads(stdout.getvalue())

    def test_preview_contains_alpha(self):
        url = self.invoke("preview")["maskDataUrl"]
        with worker.Image.open(io.BytesIO(base64.b64decode(url.split(",")[1]))) as image:
            self.assertEqual(image.getchannel("A").getextrema(), (0, 255))

    def test_track_uses_timeline_clock(self):
        for speed in (0.5, 2):
            with self.subTest(speed=speed):
                self.invoke("track", "--speed", str(speed), "--anchor-sec", "0.5")
                raw = self.ffmpeg("-i", self.output, "-pix_fmt", "gray", "-f", "rawvideo", "-")
                self.assertEqual(len(raw), 320 * 180 * 30)
                midpoint = raw[(15 * 180 + 90) * 320 + 240]
                self.assertEqual(midpoint > 128, speed == 2)


if __name__ == "__main__":
    unittest.main()
