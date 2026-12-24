#!/usr/bin/env python3
"""
ShutDaCut AI Smart Mask Worker (ONNX Runtime DirectML / CUDA / CPU)
Clean-room open-source video masking engine supporting:
  - sam2_tiny : Meta SAM 2.1 Hiera Tiny FP16 ONNX (Apache 2.0, ~74 MB) — Click (+ / -) Object Mask + Optical-Flow Guided Tracking
  - ben3      : PramaLLC BEN2 FP16 ONNX (MIT, ~209 MB) — 1-Click Soft-Alpha Subject / Background Cutout
  - sam3_text : Local ComfyUI SAM 3.1 Multiplex FP16 bridge (text prompts like "cream suit:1")

Communicates progress via stderr lines: `PROGRESS|<phase>|<percent>|<message>`
and final JSON payload on stdout.
"""
import argparse
import base64
import io
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
import math
from pathlib import Path

import numpy as np
from PIL import Image


def emit_progress(phase: str, percent: float, message: str) -> None:
    sys.stderr.write(f"PROGRESS|{phase}|{int(max(0, min(100, round(percent))))}|{message}\n")
    sys.stderr.flush()


def get_ort_providers():
    import onnxruntime as ort
    avail = ort.get_available_providers()
    ordered = []
    for p in ("DmlExecutionProvider", "CUDAExecutionProvider", "CPUExecutionProvider"):
        if p in avail:
            ordered.append(p)
    return ordered or avail


def make_session(onnx_path: str):
    import onnxruntime as ort
    opts = ort.SessionOptions()
    opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
    providers = get_ort_providers()
    try:
        return ort.InferenceSession(onnx_path, sess_options=opts, providers=providers), providers[0]
    except Exception:
        return ort.InferenceSession(onnx_path, sess_options=opts, providers=["CPUExecutionProvider"]), "CPUExecutionProvider"


def extract_single_frame(ffmpeg_bin: str, video_path: str, time_sec: float) -> Image.Image:
    cmd = [
        ffmpeg_bin, "-hide_banner", "-loglevel", "error",
        "-ss", f"{max(0.0, time_sec):.3f}",
        "-i", video_path,
        "-frames:v", "1",
        "-f", "image2pipe", "-vcodec", "png", "-"
    ]
    raw = subprocess.check_output(cmd, timeout=30)
    return Image.open(io.BytesIO(raw)).convert("RGB")


def extract_clip_frames(
    ffmpeg_bin: str,
    video_path: str,
    src_start_sec: float,
    src_span_sec: float,
    track_fps: float,
    work_width: int,
    tmp_dir: str,
    duration_sec: float,
    time_expr: str,
) -> list[Path]:
    out_pat = os.path.join(tmp_dir, "frame_%05d.jpg")
    count = max(1, math.ceil(duration_sec * track_fps))
    vf = (f"setpts='{time_expr}',tpad=stop_mode=clone:stop_duration={duration_sec:.5f},"
          f"fps={track_fps:.3f},scale={work_width}:-2:flags=lanczos")
    cmd = [
        ffmpeg_bin, "-y", "-hide_banner", "-loglevel", "error",
        "-ss", f"{max(0.0, src_start_sec):.3f}",
        "-t", f"{max(0.1, src_span_sec):.3f}",
        "-i", video_path,
        "-vf", vf, "-frames:v", str(count),
        "-q:v", "3",
        out_pat
    ]
    subprocess.run(cmd, check=True, timeout=180)
    return sorted(Path(tmp_dir).glob("frame_*.jpg"))


def probe_video_dims(ffprobe_bin: str, video_path: str) -> tuple[int, int]:
    try:
        raw = subprocess.check_output([
            ffprobe_bin, "-v", "error", "-select_streams", "v:0",
            "-show_entries", "stream=width,height", "-of", "csv=p=0:s=x", video_path
        ], timeout=15).decode("utf-8").strip()
        w, h = raw.split("x")
        return int(w), int(h)
    except Exception:
        return 1920, 1080


# ── Engine 1: SAM 2.1 Hiera Tiny FP16 ONNX (Click-to-Mask + Guided Video Tracking) ──

class Sam2TinyRunner:
    def __init__(self, model_dir: str):
        enc_path = os.path.join(model_dir, "vision_encoder_fp16.onnx")
        dec_path = os.path.join(model_dir, "prompt_encoder_mask_decoder_fp16.onnx")
        if not os.path.exists(enc_path) or not os.path.exists(dec_path):
            raise FileNotFoundError("SAM 2.1 Tiny ONNX files not found. Download model first.")
        self.enc_sess, self.provider = make_session(enc_path)
        self.dec_sess, _ = make_session(dec_path)
        self.enc_inputs = [i.name for i in self.enc_sess.get_inputs()]
        self.enc_input_dtype = np.float16 if "float16" in str(self.enc_sess.get_inputs()[0].type) else np.float32
        self.dec_inputs = {i.name: i for i in self.dec_sess.get_inputs()}

    def _preprocess(self, img: Image.Image) -> np.ndarray:
        resized = img.resize((1024, 1024), Image.BILINEAR)
        arr = np.asarray(resized, dtype=np.float32) / 255.0
        mean = np.array([0.485, 0.456, 0.406], dtype=np.float32)
        std = np.array([0.229, 0.224, 0.225], dtype=np.float32)
        arr = (arr - mean) / std
        arr = np.transpose(arr, (2, 0, 1))[None, ...]
        return arr.astype(self.enc_input_dtype)

    def segment_image(self, img: Image.Image, points: list[dict]) -> np.ndarray:
        orig_w, orig_h = img.size
        pix = self._preprocess(img)
        enc_outs = self.enc_sess.run(None, {self.enc_inputs[0]: pix})
        enc_names = [o.name for o in self.enc_sess.get_outputs()]
        enc_map = dict(zip(enc_names, enc_outs))

        if not points:
            points = [{"x": 0.5, "y": 0.5, "label": 1}]

        coords = np.array([[[p["x"] * 1024.0, p["y"] * 1024.0] for p in points]], dtype=np.float32)
        labels = np.array([[int(p.get("label", 1)) for p in points]], dtype=np.int64)

        feed = {}
        for name, meta in self.dec_inputs.items():
            dt = np.float16 if "float16" in str(meta.type) else (np.int64 if "int64" in str(meta.type) else np.float32)
            if name in enc_map:
                feed[name] = enc_map[name].astype(dt)
            elif "point" in name and "coord" in name:
                # Some SAM2 ONNX exports expect 4D [B, 1, N, 2] and others 3D [B, N, 2]
                rank = len(meta.shape)
                c = coords[:, None, :, :] if rank == 4 else coords
                feed[name] = c.astype(dt)
            elif "point" in name and "label" in name:
                rank = len(meta.shape)
                l = labels[:, None, :] if rank == 3 else labels
                feed[name] = l.astype(dt)
            elif "box" in name:
                rank = len(meta.shape)
                shape = (1, 0, 4) if rank == 3 else (1, 1, 0, 4)
                feed[name] = np.zeros(shape, dtype=dt)
            elif "mask_input" in name or "input_mask" in name:
                feed[name] = np.zeros((1, 1, 256, 256), dtype=dt)
            elif "has_mask" in name:
                feed[name] = np.zeros((1,), dtype=dt)
            elif "orig" in name:
                feed[name] = np.array([orig_h, orig_w], dtype=dt)

        dec_outs = self.dec_sess.run(None, feed)
        dec_names = [o.name for o in self.dec_sess.get_outputs()]
        dec_map = dict(zip(dec_names, dec_outs))

        scores = None
        masks = None
        for n, val in dec_map.items():
            if "iou" in n or "score" in n:
                scores = np.asarray(val, dtype=np.float32).reshape(-1)
            elif "mask" in n and val.ndim >= 3:
                masks = np.asarray(val, dtype=np.float32)
        if masks is None:
            masks = np.asarray(dec_outs[0], dtype=np.float32)

        # Collapse leading batch dims -> (K, H, W)
        while masks.ndim > 3:
            masks = masks[0]
        best_idx = int(np.argmax(scores)) if scores is not None and len(scores) == masks.shape[0] else 0
        logits = masks[min(best_idx, masks.shape[0] - 1)]
        prob = 1.0 / (1.0 + np.exp(-np.clip(logits, -12.0, 12.0)))
        mask_u8 = np.clip(prob * 255.0, 0, 255).astype(np.uint8)
        mask_pil = Image.fromarray(mask_u8, mode="L").resize((orig_w, orig_h), Image.BILINEAR)
        return np.asarray(mask_pil, dtype=np.uint8)


def sample_next_points(prev_mask: np.ndarray, orig_points: list[dict], prev_gray=None, cur_gray=None) -> list[dict]:
    """Propagate user points via OpenCV Lucas-Kanade optical flow + interior mask anchor stabilization."""
    h, w = prev_mask.shape[:2]
    next_pts = []
    used_flow = False
    if prev_gray is not None and cur_gray is not None:
        try:
            import cv2
            p0 = np.array([[[p["x"] * w, p["y"] * h]] for p in orig_points], dtype=np.float32)
            p1, st, _ = cv2.calcOpticalFlowPyrLK(
                prev_gray, cur_gray, p0, None,
                winSize=(21, 21), maxLevel=3,
                criteria=(cv2.TERM_CRITERIA_EPS | cv2.TERM_CRITERIA_COUNT, 20, 0.03)
            )
            if p1 is not None and st is not None:
                for i, p in enumerate(orig_points):
                    if st[i][0] == 1:
                        nx = float(np.clip(p1[i][0][0] / w, 0.01, 0.99))
                        ny = float(np.clip(p1[i][0][1] / h, 0.01, 0.99))
                        next_pts.append({"x": nx, "y": ny, "label": p["label"]})
                    else:
                        next_pts.append(dict(p))
                used_flow = True
        except Exception:
            used_flow = False

    if not used_flow:
        next_pts = [dict(p) for p in orig_points]

    # Reinforce with interior distance-transform peak if positive mask is healthy
    ys, xs = np.where(prev_mask > 140)
    if len(xs) > 40:
        cx = float(np.clip(np.mean(xs) / w, 0.02, 0.98))
        cy = float(np.clip(np.mean(ys) / h, 0.02, 0.98))
        if prev_mask[int(cy * (h - 1)), int(cx * (w - 1))] > 140:
            # Keep user negatives intact and gently anchor center
            if not any(p["label"] == 1 and abs(p["x"] - cx) < 0.06 and abs(p["y"] - cy) < 0.06 for p in next_pts):
                next_pts.append({"x": cx, "y": cy, "label": 1})
    return next_pts[:8]


# ── Engine 2: BEN2 FP16 ONNX (1-Click MIT Soft-Alpha Subject Cutout) ──────────

class BenRunner:
    def __init__(self, model_dir: str):
        model_path = os.path.join(model_dir, "ben2_fp16.onnx")
        if not os.path.exists(model_path):
            raise FileNotFoundError("BEN2 FP16 ONNX model not found. Download model first.")
        self.sess, self.provider = make_session(model_path)
        inp = self.sess.get_inputs()[0]
        self.in_name = inp.name
        self.in_dtype = np.float16 if "float16" in str(inp.type) else np.float32
        shape = inp.shape
        self.size = int(shape[2]) if len(shape) >= 4 and isinstance(shape[2], int) and shape[2] > 0 else 1024

    def segment_image(self, img: Image.Image) -> np.ndarray:
        orig_w, orig_h = img.size
        resized = img.resize((self.size, self.size), Image.BILINEAR)
        arr = np.asarray(resized, dtype=np.float32) / 255.0
        mean = np.array([0.485, 0.456, 0.406], dtype=np.float32)
        std = np.array([0.229, 0.224, 0.225], dtype=np.float32)
        arr = (arr - mean) / std
        arr = np.transpose(arr, (2, 0, 1))[None, ...].astype(self.in_dtype)
        out = np.asarray(self.sess.run(None, {self.in_name: arr})[0], dtype=np.float32)
        while out.ndim > 2:
            out = out[0]
        if out.min() < -0.05 or out.max() > 1.05:
            out = 1.0 / (1.0 + np.exp(-np.clip(out, -12.0, 12.0)))
        mask_u8 = np.clip(out * 255.0, 0, 255).astype(np.uint8)
        mask_pil = Image.fromarray(mask_u8, mode="L").resize((orig_w, orig_h), Image.BILINEAR)
        return np.asarray(mask_pil, dtype=np.uint8)


# ── Engine 3: Local ComfyUI SAM 3.1 Text-Prompt Bridge (Optional) ─────────────

class Sam3Runner:
    """Run local SAM 3.1 in this process without a server or custom nodes."""
    def __init__(self, args):
        if not args.prompt.strip():
            raise ValueError("Enter a subject to track.")
        if not os.path.isfile(args.checkpoint) or not os.path.isfile(
                os.path.join(args.comfy_root, "comfy_extras", "nodes_sam3.py")):
            raise FileNotFoundError("SAM 3.1 needs a checkpoint and a compatible ComfyUI runtime.")
        os.environ["HF_HUB_OFFLINE"] = "1"
        os.environ["TRANSFORMERS_OFFLINE"] = "1"
        sys.path.insert(0, args.comfy_root)
        import torch
        import comfy.sd
        from comfy_extras.nodes_sam3 import SAM3_Detect, SAM3_VideoTrack, SAM3_TrackToMask
        self.torch = torch
        self.detect, self.track, self.unpack = SAM3_Detect, SAM3_VideoTrack, SAM3_TrackToMask
        with torch.inference_mode():
            self.model, clip, *_ = comfy.sd.load_checkpoint_guess_config(args.checkpoint, output_vae=False)
            self.conditioning = clip.encode_from_tokens_scheduled(clip.tokenize(args.prompt.strip()))

    def masks(self, paths):
        # Limit resident decoded frames and tracker memory for long clips.
        for start in range(0, len(paths), 48):
            batch = paths[start:start + 48]
            images = [np.asarray(Image.open(p).convert("RGB")) for p in batch]
            with self.torch.inference_mode():
                pixels = self.torch.from_numpy(np.stack(images)).float().div_(255)
                if len(batch) == 1:
                    out = self.detect.execute(self.model, pixels, conditioning=self.conditioning,
                                              refine_iterations=1)[0]
                else:
                    tracks = self.track.execute(pixels, self.model, conditioning=self.conditioning,
                                                detect_interval=1)[0]
                    out = self.unpack.execute(tracks)[0]
                    del tracks
                result = out.clamp(0, 1).mul(255).byte().cpu().numpy()
            yield from result


def encode_matte_video(
    ffmpeg_bin: str,
    mask_dir: str,
    track_fps: float,
    out_fps: float,
    out_w: int,
    out_h: int,
    out_path: str,
    duration_sec: float,
    feather_px: float = 0.0,
) -> None:
    in_pat = os.path.join(mask_dir, "mask_%05d.png")
    vf_parts = [f"scale={out_w}:{out_h}:flags=lanczos"]
    if feather_px > 0.3:
        vf_parts.append(f"gblur=sigma={feather_px:.2f}")
    # Smooth temporal blend back to timeline FPS when tracking at 10-12 fps
    if out_fps > track_fps + 0.5:
        vf_parts.append(f"framerate=fps={out_fps:.3f}:interp_start=0:interp_end=255:scene=100")
    vf_parts.extend(["tpad=stop_mode=clone:stop_duration=1", f"fps={out_fps:.5f}", "format=yuv420p"])
    cmd = [
        ffmpeg_bin, "-y", "-hide_banner", "-loglevel", "error",
        "-framerate", f"{track_fps:.3f}",
        "-i", in_pat,
        "-vf", ",".join(vf_parts),
        "-frames:v", str(max(1, round(duration_sec * out_fps))),
        "-c:v", "libx264", "-preset", "fast", "-crf", "16",
        "-an", "-movflags", "+faststart",
        out_path
    ]
    subprocess.run(cmd, check=True, timeout=180)


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--mode", required=True, choices=["probe", "preview", "track"])
    parser.add_argument("--engine", default="sam2_tiny", choices=["sam2_tiny", "ben3", "rvm", "sam3_text"])
    parser.add_argument("--model-dir", default="")
    parser.add_argument("--ffmpeg", default="ffmpeg")
    parser.add_argument("--ffprobe", default="ffprobe")
    parser.add_argument("--video", default="")
    parser.add_argument("--time-sec", type=float, default=0.0)
    parser.add_argument("--source-start-sec", type=float, default=0.0)
    parser.add_argument("--duration-sec", type=float, default=4.0)
    parser.add_argument("--speed", type=float, default=1.0)
    parser.add_argument("--fps", type=float, default=30.0)
    parser.add_argument("--track-fps", type=float, default=12.0)
    parser.add_argument("--work-size", type=int, default=512)
    parser.add_argument("--feather-px", type=float, default=1.2)
    parser.add_argument("--points-json", default="[]")
    parser.add_argument("--prompt", default="")
    parser.add_argument("--output", default="")
    parser.add_argument("--checkpoint", default="")
    parser.add_argument("--comfy-root", default="")
    parser.add_argument("--time-expr", default="")
    parser.add_argument("--anchor-sec", type=float, default=0)
    args = parser.parse_args()

    t0 = time.perf_counter()

    if args.mode == "probe":
        ort_ok = False
        providers = []
        try:
            import onnxruntime as ort
            ort_ok = True
            providers = ort.get_available_providers()
        except Exception:
            pass
        cuda_ok = "CUDAExecutionProvider" in providers
        dml_ok = "DmlExecutionProvider" in providers
        print(json.dumps({
            "ok": True,
            "onnxRuntimeAvailable": ort_ok,
            "directMlAvailable": dml_ok,
            "cudaAvailable": cuda_ok,
            "providers": providers,
        }))
        return 0

    points = json.loads(args.points_json) if args.points_json else []

    if args.mode == "preview":
        emit_progress("loading", 20, "Extracting frame…")
        img = extract_single_frame(args.ffmpeg, args.video, args.time_sec)
        if args.engine == "sam2_tiny":
            runner = Sam2TinyRunner(os.path.join(args.model_dir, "sam2_tiny"))
            emit_progress("tracking", 60, f"Segmenting ({runner.provider})…")
            mask = runner.segment_image(img, points)
        elif args.engine in ("ben3", "rvm"):
            runner = BenRunner(os.path.join(args.model_dir, "ben3"))
            emit_progress("tracking", 60, f"Matting ({runner.provider})…")
            mask = runner.segment_image(img)
        else:
            print(json.dumps({"ok": False, "error": "Text-prompt single-frame preview uses Track Prompt directly (or open ComfyUI SAM3)."}))
            return 0

        buf = io.BytesIO()
        preview = Image.new("RGBA", img.size, (255, 255, 255, 0))
        preview.putalpha(Image.fromarray(mask))
        preview.save(buf, format="PNG")
        b64 = "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode("ascii")
        elapsed_ms = int((time.perf_counter() - t0) * 1000)
        print(json.dumps({
            "ok": True,
            "maskDataUrl": b64,
            "width": img.width,
            "height": img.height,
            "elapsedMs": elapsed_ms,
        }))
        return 0

    if args.mode == "track":
        tmp_root = tempfile.mkdtemp(prefix="sdc_smartmask_")
        try:
            frames_dir = os.path.join(tmp_root, "frames")
            masks_dir = os.path.join(tmp_root, "masks")
            os.makedirs(frames_dir, exist_ok=True)
            os.makedirs(masks_dir, exist_ok=True)

            out_w, out_h = probe_video_dims(args.ffprobe, args.video)
            speed = max(0.01, args.speed)
            src_span = args.duration_sec * speed
            work_w = max(320, min(1024, args.work_size))
            track_fps = max(6.0, min(30.0, args.track_fps))

            emit_progress("loading", 8, f"Extracting frames at {track_fps:.0f} fps…")
            frame_paths = extract_clip_frames(
                args.ffmpeg, args.video, args.source_start_sec, src_span, track_fps, work_w, frames_dir,
                args.duration_sec, args.time_expr or f"(PTS-STARTPTS)/{speed:.8f}"
            )
            if not frame_paths:
                print(json.dumps({"ok": False, "error": "No video frames could be extracted from clip."}))
                return 0

            if args.engine == "sam3_text":
                emit_progress("loading", 18, "Loading SAM 3.1.")
                sam3 = Sam3Runner(args)
                text_masks = sam3.masks(frame_paths)
                engine_label = "SAM 3.1 Text"
            elif args.engine == "sam2_tiny":
                emit_progress("loading", 18, "Loading SAM 2.1 Tiny ONNX…")
                runner = Sam2TinyRunner(os.path.join(args.model_dir, "sam2_tiny"))
                engine_label = f"SAM 2.1 Tiny ({runner.provider})"
            else:
                emit_progress("loading", 18, "Loading BEN2 FP16 ONNX…")
                runner = BenRunner(os.path.join(args.model_dir, "ben3"))
                engine_label = f"BEN2 Auto Subject ({runner.provider})"

            cur_pts = points if points else [{"x": 0.5, "y": 0.5, "label": 1}]
            prev_gray = None
            prev_mask = None
            total = len(frame_paths)

            anchor = min(total - 1, max(0, round(args.anchor_sec * track_fps))) if args.engine == "sam2_tiny" else 0
            order = list(range(anchor, total)) + list(range(anchor - 1, -1, -1))
            detected = False
            for step, idx in enumerate(order):
                fp = frame_paths[idx]
                if idx == anchor - 1:
                    prev_gray, prev_mask, cur_pts = anchor_state
                img = Image.open(fp).convert("RGB")
                cur_gray = np.asarray(img.convert("L"), dtype=np.uint8)
                if args.engine == "sam2_tiny":
                    if prev_mask is not None:
                        cur_pts = sample_next_points(prev_mask, cur_pts, prev_gray, cur_gray)
                    mask = runner.segment_image(img, cur_pts)
                    if idx == anchor:
                        anchor_state = cur_gray, mask, cur_pts
                elif args.engine == "sam3_text":
                    mask = next(text_masks)
                    detected |= bool(mask.any())
                else:
                    mask = runner.segment_image(img)

                # Light temporal smoothing (20% previous frame) to eliminate edge jitter
                if prev_mask is not None and prev_mask.shape == mask.shape:
                    mask = np.clip(0.82 * mask.astype(np.float32) + 0.18 * prev_mask.astype(np.float32), 0, 255).astype(np.uint8)

                Image.fromarray(mask, mode="L").save(os.path.join(masks_dir, f"mask_{idx + 1:05d}.png"))
                prev_gray = cur_gray
                prev_mask = mask
                pct = 20.0 + (step + 1) / max(1, total) * 65.0
                emit_progress("tracking", pct, f"Tracking frame {step + 1}/{total}…")

            if args.engine == "sam3_text" and not detected:
                raise ValueError("No matching subject found. Try a different text prompt.")
            emit_progress("encoding", 88, "Encoding synchronized Luma Matte MP4…")
            os.makedirs(os.path.dirname(os.path.abspath(args.output)), exist_ok=True)
            encode_matte_video(
                args.ffmpeg, masks_dir, track_fps, args.fps, out_w, out_h, args.output, args.duration_sec, args.feather_px
            )
            emit_progress("done", 100, "Smart Matte ready")
            elapsed_ms = int((time.perf_counter() - t0) * 1000)
            print(json.dumps({
                "ok": True,
                "mattePath": args.output,
                "durationMs": int(round(args.duration_sec * 1000)),
                "elapsedMs": elapsed_ms,
                "engineLabel": engine_label,
            }))
            return 0
        finally:
            shutil.rmtree(tmp_root, ignore_errors=True)

    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception as exc:
        print(json.dumps({"ok": False, "error": str(exc)}))
        raise SystemExit(1)
