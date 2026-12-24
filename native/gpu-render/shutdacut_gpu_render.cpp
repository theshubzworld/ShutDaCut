// ShutDaCut Native Zero-Copy GPU Render Engine v2.0 (Phase 2 — Premiere Mercury-Style)
// Pipeline: MFSourceReader (NVDEC D3D11VA) + WIC GPU Image Loader -> ID3D11Texture2D (VRAM)
//        -> HLSL Fused Compositor (Keyframed Transform/Flip/Crop/RoundedRect + BlurBg + ChromaKey + Feathered Masks
//           + Blend Modes + Speed Curves + Clip Animations + 16-bit 3D LUT + 3-Way Color Wheels + Gradients
//           + Creative FX: Grain/DreamGlow/RGBSplit/VHS/Sharpen/CinemaBars/Vignette)
//        -> Direct2D 1.1 + DirectWrite GPU Captions, Custom Fonts & Word-Level Hormozi/Karaoke Highlight (VRAM)
//        -> ID3D11VideoProcessor (GPU BGRA->NV12 Rec.709)
//        -> MFSinkWriter (Direct D3D11 NVENC H.264/HEVC MFT) -> MP4
// Zero uncompressed 4K frames ever touch CPU RAM or PCIe!

#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <wrl/client.h>
#include <d3d11.h>
#include <d3d11_1.h>
#include <dxgi1_2.h>
#include <d3dcompiler.h>
#include <d2d1_1.h>
#include <dwrite_3.h>
#include <wincodec.h>
#include <mfapi.h>
#include <mfidl.h>
#include <mfreadwrite.h>
#include <mferror.h>
#include <strmif.h>
#include <codecapi.h>

#include <algorithm>
#include <atomic>
#include <chrono>
#include <cmath>
#include <condition_variable>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <deque>
#include <fstream>
#include <iostream>
#include <mutex>
#include <sstream>
#include <string>
#include <thread>
#include <unordered_map>
#include <utility>
#include <vector>
#include <timeapi.h>

#pragma comment(lib, "d3d11.lib")
#pragma comment(lib, "winmm.lib")
#pragma comment(lib, "dxgi.lib")
#pragma comment(lib, "d3dcompiler.lib")
#pragma comment(lib, "d2d1.lib")
#pragma comment(lib, "dwrite.lib")
#pragma comment(lib, "windowscodecs.lib")
#pragma comment(lib, "mfplat.lib")
#pragma comment(lib, "mfreadwrite.lib")
#pragma comment(lib, "mfuuid.lib")
#pragma comment(lib, "ole32.lib")
#pragma comment(lib, "oleaut32.lib")
#pragma comment(lib, "strmiids.lib")

using Microsoft::WRL::ComPtr;

static std::wstring utf8ToWide(const std::string& s) {
    if (s.empty()) return L"";
    int n = MultiByteToWideChar(CP_UTF8, 0, s.c_str(), (int)s.size(), nullptr, 0);
    std::wstring w(n, L'\0');
    MultiByteToWideChar(CP_UTF8, 0, s.c_str(), (int)s.size(), w.data(), n);
    return w;
}

static std::vector<std::string> splitLine(const std::string& s, char delim) {
    std::vector<std::string> out;
    size_t start = 0;
    while (true) {
        size_t pos = s.find(delim, start);
        if (pos == std::string::npos) {
            out.push_back(s.substr(start));
            break;
        }
        out.push_back(s.substr(start, pos - start));
        start = pos + 1;
    }
    return out;
}

static void parseHexColor(const std::string& raw, float& r, float& g, float& b, float* aOut = nullptr) {
    // Trim whitespace
    size_t s = raw.find_first_not_of(" \t\r\n");
    if (s == std::string::npos) {
        r = g = b = 0.0f;
        if (aOut) *aOut = 0.0f;
        return;
    }
    size_t e = raw.find_last_not_of(" \t\r\n");
    std::string h = raw.substr(s, e - s + 1);
    std::string low = h;
    std::transform(low.begin(), low.end(), low.begin(), [](unsigned char c) { return (char)std::tolower(c); });

    if (low == "transparent" || low == "none") {
        r = g = b = 0.0f;
        if (aOut) *aOut = 0.0f;
        return;
    }

    // Support CSS rgba(r, g, b, a) and rgb(r, g, b)
    if (low.rfind("rgba(", 0) == 0 || low.rfind("rgb(", 0) == 0) {
        size_t lp = low.find('(');
        size_t rp = low.find(')');
        if (lp != std::string::npos && rp != std::string::npos && rp > lp) {
            std::string body = low.substr(lp + 1, rp - lp - 1);
            float cr = 0, cg = 0, cb = 0, ca = 1.0f;
            int matched = sscanf_s(body.c_str(), " %f , %f , %f , %f", &cr, &cg, &cb, &ca);
            if (matched >= 3) {
                r = std::clamp(cr / 255.0f, 0.0f, 1.0f);
                g = std::clamp(cg / 255.0f, 0.0f, 1.0f);
                b = std::clamp(cb / 255.0f, 0.0f, 1.0f);
                if (aOut) *aOut = (matched >= 4) ? std::clamp(ca, 0.0f, 1.0f) : 1.0f;
                return;
            }
        }
    }

    if (!h.empty() && h[0] == '#') h = h.substr(1);
    if (h.size() >= 2 && h[0] == '0' && (h[1] == 'x' || h[1] == 'X')) h = h.substr(2);

    // Support #RGB and #RGBA shorthand
    if (h.size() == 3 || h.size() == 4) {
        std::string exp;
        for (char ch : h) { exp.push_back(ch); exp.push_back(ch); }
        h = exp;
    }

    unsigned int v = 0;
    if (h.size() == 8) {
        sscanf_s(h.c_str(), "%x", &v);
        r = ((v >> 24) & 0xFF) / 255.0f;
        g = ((v >> 16) & 0xFF) / 255.0f;
        b = ((v >> 8) & 0xFF) / 255.0f;
        if (aOut) *aOut = (v & 0xFF) / 255.0f;
        return;
    }
    if (h.size() == 6) {
        sscanf_s(h.c_str(), "%x", &v);
        r = ((v >> 16) & 0xFF) / 255.0f;
        g = ((v >> 8) & 0xFF) / 255.0f;
        b = (v & 0xFF) / 255.0f;
        if (aOut) *aOut = 1.0f;
        return;
    }
    r = g = b = 0.0f;
    if (aOut) *aOut = 0.0f;
}

static int parseBlendMode(const std::string& s) {
    if (s == "screen") return 1;
    if (s == "add") return 2;
    if (s == "multiply") return 3;
    if (s == "overlay") return 4;
    if (s == "lighten") return 5;
    return 0;
}

static int parseGradientId(const std::string& s) {
    if (s == "noir_bottom") return 1;
    if (s == "teal_cinema") return 2;
    if (s == "sunset") return 3;
    if (s == "amber_glow") return 4;
    return 0;
}

static int parseMaskShape(const std::string& s) {
    if (s == "circle") return 1;
    if (s == "rectangle") return 2;
    if (s == "linear") return 3;
    if (s == "matte") return 4;
    return 0;
}

static int parseChromaMode(const std::string& s) {
    if (s == "chroma") return 1;
    if (s == "luma_dark") return 2;
    if (s == "luma_light") return 3;
    return 0;
}

// ── Exact Speed Curve Integral (matches shared/speedCurves.ts, including curveWindow & custom points) ──
static double mapSpeedCurveBase(
    double uRaw,
    const std::string& curveId,
    const std::vector<std::pair<double, double>>& customPts) {
    double u = std::clamp(uRaw, 0.0, 1.0);
    if (curveId.empty() || curveId == "none") return u;
    std::vector<std::pair<double, double>> pts;
    if (curveId == "custom") {
        if (customPts.size() < 2) return u;
        pts = customPts;
        std::sort(pts.begin(), pts.end(), [](const auto& a, const auto& b) { return a.first < b.first; });
        if (pts.front().first > 0.0) pts.insert(pts.begin(), { 0.0, pts.front().second });
        if (pts.back().first < 1.0) pts.push_back({ 1.0, pts.back().second });
    }
    else if (curveId == "montage") pts = { {0,0.7},{0.25,1.9},{0.5,1.5},{0.75,0.45},{1,1.1} };
    else if (curveId == "hero") pts = { {0,1.8},{0.25,0.45},{0.5,1.65},{0.75,0.45},{1,1.8} };
    else if (curveId == "bullet") pts = { {0,1.45},{0.3,1.35},{0.5,0.35},{0.7,1.35},{1,1.45} };
    else if (curveId == "jump_cut") pts = { {0,0.85},{0.25,0.85},{0.5,2.3},{0.75,0.85},{1,0.85} };
    else if (curveId == "flash_in") pts = { {0,2.2},{0.35,1.2},{0.7,0.6},{1,0.55} };
    else if (curveId == "flash_out") pts = { {0,0.55},{0.3,0.6},{0.65,1.25},{1,2.2} };
    else return u;

    auto integrate = [&](double limit) {
        double area = 0.0;
        for (size_t i = 0; i + 1 < pts.size(); ++i) {
            double u0 = pts[i].first, v0 = pts[i].second;
            double u1 = pts[i + 1].first, v1 = pts[i + 1].second;
            if (limit <= u0) break;
            double segEnd = std::min(limit, u1);
            double du = std::max(0.0, segEnd - u0);
            double frac = (u1 > u0) ? (segEnd - u0) / (u1 - u0) : 0.0;
            double vEnd = v0 + (v1 - v0) * frac;
            area += 0.5 * (v0 + vEnd) * du;
        }
        return area;
    };
    double total = integrate(1.0);
    if (total <= 1e-6) return u;
    return std::clamp(integrate(u) / total, 0.0, 1.0);
}

static double mapTimelineToSourceProgress(
    double uRaw,
    const std::string& curveId,
    double winLo = 0.0,
    double winHi = 1.0,
    const std::vector<std::pair<double, double>>& customPts = {}) {
    double u = std::clamp(uRaw, 0.0, 1.0);
    if (curveId.empty() || curveId == "none") return u;
    if (winLo > 1e-6 || winHi < 1.0 - 1e-6) {
        double lo = std::clamp(winLo, 0.0, 1.0);
        double hi = std::clamp(winHi, lo, 1.0);
        double from = mapSpeedCurveBase(lo, curveId, customPts);
        double span = mapSpeedCurveBase(hi, curveId, customPts) - from;
        double t = lo + u * (hi - lo);
        if (span > 1e-9) {
            return std::clamp((mapSpeedCurveBase(t, curveId, customPts) - from) / span, 0.0, 1.0);
        }
    }
    return mapSpeedCurveBase(u, curveId, customPts);
}

struct KeyframePt {
    double timeMs = 0.0;
    float value = 1.0f;
};

struct ClipSpec {
    bool isImage = false;
    std::string filePath;
    int srcWHint = 0;
    int srcHHint = 0;
    double srcFpsHint = 0.0;
    std::string codecHint;
    bool forceFfmpegPipe = false;
    bool smoothSlowMo = false;
    double tlStartMs = 0.0;
    double durMs = 0.0;
    double srcStartMs = 0.0;
    double speed = 1.0;
    std::string speedCurve = "none";
    double curveWinLo = 0.0;
    double curveWinHi = 1.0;
    std::vector<std::pair<double, double>> customCurvePts;

    float scale = 1.0f;
    float boxScaleX = 1.0f;
    float boxScaleY = 1.0f;
    float x = 0.0f;
    float y = 0.0f;
    float rotDeg = 0.0f;
    float opacity = 1.0f;
    bool fitCover = true;
    bool flipH = false;
    bool flipV = false;
    float cropTop = 0.0f, cropBottom = 0.0f, cropLeft = 0.0f, cropRight = 0.0f;
    float borderRadiusPx = 0.0f;
    float borderWidthPx = 0.0f;
    float borderR = 0.047f, borderG = 0.051f, borderB = 0.059f;
    float faceCropBias = 0.0f;
    int blendMode = 0;

    double fadeInMs = 0.0;
    double fadeOutMs = 0.0;
    std::string trType = "none";
    double trDurMs = 0.0;
    std::string outTailType = "none";
    double outTailMs = 0.0;

    std::vector<KeyframePt> scaleKf;
    std::vector<KeyframePt> xKf;
    std::vector<KeyframePt> yKf;
    std::vector<KeyframePt> rotKf;
    std::vector<KeyframePt> opacityKf;

    // Color & 3D LUT & 3-Way Wheels & Gradient
    bool colorEnabled = false;
    float brightness = 0.0f;
    float contrast = 1.0f;
    float saturation = 1.0f;
    float temp = 0.0f;
    float tint = 0.0f;
    float vignette = 0.0f;
    float sharpen = 0.0f;
    float liftR = 0.0f, liftG = 0.0f, liftB = 0.0f;
    float gammaR = 0.0f, gammaG = 0.0f, gammaB = 0.0f;
    float gainR = 0.0f, gainG = 0.0f, gainB = 0.0f;
    int gradientType = 0;
    float gradientOpacity = 0.0f;
    std::string lutPath;
    float lutIntensity = 1.0f;

    // Video FX
    bool blurBg = false;
    float blurBgStrength = 0.65f;
    float filmGrain = 0.0f;
    float dreamGlow = 0.0f;
    float rgbSplit = 0.0f;
    float vhsRetro = 0.0f;
    float cinemaBars = 0.0f;
    float mosaic = 0.0f;
    float tiltShift = 0.0f;
    float oldFilm = 0.0f;
    float lightLeak = 0.0f;
    float halation = 0.0f;
    float prismEdge = 0.0f;
    float anamorphicFlare = 0.0f;
    float colorDensity = 0.0f;

    // Chroma Key
    int chromaMode = 0;
    float chromaR = 0.0f, chromaG = 0.82f, chromaB = 0.27f;
    float chromaSim = 0.22f;
    float chromaSmooth = 0.08f;
    float chromaSpill = 0.5f;

    // Mask
    int maskShape = 0;
    float maskX = 0.0f, maskY = 0.0f;
    float maskW = 0.5f, maskH = 0.5f;
    float maskFeather = 0.05f;
    float maskRotDeg = 0.0f;
    bool maskInvert = false;
    std::string mattePath;
    bool matteIsImage = false;
    float matteChoke = 0.0f;
    double matteOffsetMs = 0.0;
    int matteMode = 0; // 0 = luma, 1 = alpha
    std::vector<KeyframePt> maskXKf;
    std::vector<KeyframePt> maskYKf;
    std::vector<KeyframePt> maskWKf;
    std::vector<KeyframePt> maskHKf;
    std::vector<KeyframePt> maskRotKf;

    // Clip Animation
    std::string animIn = "none";
    double animInMs = 450.0;
    std::string animOut = "none";
    double animOutMs = 450.0;
    std::string animCombo = "none";
    float animComboIntensity = 0.65f;

    double effectiveEndMs() const { return tlStartMs + durMs + outTailMs; }
};

struct GradeSpec {
    bool enabled = false;
    double tlStartMs = 0.0;
    double tlEndMs = 1e12;
    std::string lutPath;
    float lutIntensity = 1.0f;
    float vignette = 0.0f;
    float brightness = 0.0f;
    float contrast = 1.0f;
    float saturation = 1.0f;
    float temp = 0.0f;
    float tint = 0.0f;
    float sharpen = 0.0f;
    float liftR = 0.0f, liftG = 0.0f, liftB = 0.0f;
    float gammaR = 0.0f, gammaG = 0.0f, gammaB = 0.0f;
    float gainR = 0.0f, gainG = 0.0f, gainB = 0.0f;
    int gradientType = 0;
    float gradientOpacity = 0.0f;
    float filmGrain = 0.0f;
    float dreamGlow = 0.0f;
    float rgbSplit = 0.0f;
    float vhsRetro = 0.0f;
    float cinemaBars = 0.0f;
    float mosaic = 0.0f;
    float tiltShift = 0.0f;
    float oldFilm = 0.0f;
    float lightLeak = 0.0f;
    float halation = 0.0f;
    float prismEdge = 0.0f;
    float anamorphicFlare = 0.0f;
    float colorDensity = 0.0f;
    int afterClipCount = -1; // -1 => after all clips (legacy); >=0 => apply after first N clips in Z-order
};

struct CaptionWordSpec {
    double startMs = 0.0;
    double endMs = 0.0;
    std::string word;
};

struct TextSpec {
    double tlStartMs = 0.0;
    double durMs = 0.0;
    float xPos = 0.5f;
    float yPos = 0.88f;
    float fontSize = 28.0f;
    float r = 1.0f, g = 1.0f, b = 1.0f;
    float accR = 0.95f, accG = 0.55f, accB = 0.16f;
    bool hasBg = false;
    float bgR = 0.0f, bgG = 0.0f, bgB = 0.0f, bgA = 0.0f;
    bool bold = true;
    int align = 0; // 0=center, -1=left, 1=right
    std::string preset = "cinema";
    float letterSpacingEm = 0.0f;
    double fadeInMs = 0.0;
    double fadeOutMs = 0.0;
    std::string fontFamily = "Segoe UI";
    std::string fontFilePath;
    std::string text;
    std::vector<CaptionWordSpec> words;
};

struct RgbaOverlaySpec {
    std::string ffmpegPath;
    std::string mkvPath;
    double tlStartMs = 0.0;
    double durMs = 0.0;
    int w = 0;
    int h = 0;
    int fps = 60;
};

struct RenderJob {
    std::string outputPath;
    int width = 3840;
    int height = 2160;
    int fps = 60;
    uint32_t bitrateBps = 55000000;
    bool hevc = false;
    int gopFrames = 90;
    int qualityVsSpeed = 75;
    float bgR = 0.03f, bgG = 0.035f, bgB = 0.045f;
    double rangeStartMs = 0.0;
    double rangeEndMs = 0.0;
    std::string ffmpegPath;
    std::vector<ClipSpec> clips;
    std::vector<GradeSpec> grades;
    std::vector<TextSpec> texts;
    std::vector<RgbaOverlaySpec> overlays;
};

static float evalKeyframes(const std::vector<KeyframePt>& kfs, double localMs, float defVal) {
    if (kfs.empty()) return defVal;
    if (kfs.size() == 1 || localMs <= kfs.front().timeMs) return kfs.front().value;
    if (localMs >= kfs.back().timeMs) return kfs.back().value;
    for (size_t i = 0; i + 1 < kfs.size(); ++i) {
        if (localMs >= kfs[i].timeMs && localMs <= kfs[i + 1].timeMs) {
            double span = std::max(0.001, kfs[i + 1].timeMs - kfs[i].timeMs);
            float t = (float)((localMs - kfs[i].timeMs) / span);
            float s = t * t * (3.0f - 2.0f * t);
            return kfs[i].value + (kfs[i + 1].value - kfs[i].value) * s;
        }
    }
    return defVal;
}

static std::string unescapeNewlines(std::string s) {
    size_t nl = 0;
    while ((nl = s.find("\\n", nl)) != std::string::npos) {
        s.replace(nl, 2, "\n");
        nl += 1;
    }
    return s;
}

static bool loadRenderManifest(const std::string& path, RenderJob& job) {
    std::ifstream in(path);
    if (!in.is_open()) return false;
    std::string line;
    while (std::getline(in, line)) {
        if (!line.empty() && line.back() == '\r') line.pop_back();
        if (line.empty() || line[0] == '#') continue;
        auto p = splitLine(line, '|');
        if (p.empty()) continue;

        if (p[0] == "OUT" && p.size() >= 11) {
            job.outputPath = p[1];
            job.width = std::stoi(p[2]);
            job.height = std::stoi(p[3]);
            job.fps = std::stoi(p[4]);
            job.bitrateBps = (uint32_t)std::stoul(p[5]);
            job.hevc = (p[6] == "hevc");
            job.gopFrames = std::stoi(p[7]);
            parseHexColor(p[8], job.bgR, job.bgG, job.bgB);
            job.rangeStartMs = std::stod(p[9]);
            job.rangeEndMs = std::stod(p[10]);
            if (p.size() >= 12) job.qualityVsSpeed = std::clamp(std::stoi(p[11]), 10, 100);
        } else if (p[0] == "FFMPEG" && p.size() >= 2) {
            job.ffmpegPath = p[1];
        } else if ((p[0] == "CLIP" || p[0] == "IMG") && p.size() >= 18) {
            ClipSpec c;
            c.isImage = (p[0] == "IMG");
            c.filePath = p[1];
            c.tlStartMs = std::stod(p[2]);
            c.durMs = std::stod(p[3]);
            c.srcStartMs = std::stod(p[4]);
            c.speed = std::stod(p[5]);
            c.scale = std::stof(p[6]);
            c.x = std::stof(p[7]);
            c.y = std::stof(p[8]);
            c.rotDeg = std::stof(p[9]);
            c.opacity = std::stof(p[10]);
            c.fitCover = (p[11] != "contain");
            c.fadeInMs = std::stod(p[12]);
            c.fadeOutMs = std::stod(p[13]);
            c.trType = p[14];
            c.trDurMs = std::stod(p[15]);
            c.outTailType = p[16];
            c.outTailMs = std::stod(p[17]);
            job.clips.push_back(c);
        } else if (p[0] == "CLIP_MEDIA" && p.size() >= 7) {
            int idx = std::stoi(p[1]);
            if (idx >= 0 && idx < (int)job.clips.size()) {
                auto& c = job.clips[idx];
                c.srcWHint = std::stoi(p[2]);
                c.srcHHint = std::stoi(p[3]);
                c.srcFpsHint = std::stod(p[4]);
                c.codecHint = p[5];
                c.forceFfmpegPipe = (std::stoi(p[6]) != 0);
                if (p.size() >= 8) c.smoothSlowMo = (std::stoi(p[7]) != 0);
            }
        } else if (p[0] == "CLIP_XFORM" && p.size() >= 12) {
            int idx = std::stoi(p[1]);
            if (idx >= 0 && idx < (int)job.clips.size()) {
                auto& c = job.clips[idx];
                c.boxScaleX = std::stof(p[2]);
                c.boxScaleY = std::stof(p[3]);
                c.flipH = (p[4] == "1");
                c.flipV = (p[5] == "1");
                c.cropTop = std::stof(p[6]);
                c.cropBottom = std::stof(p[7]);
                c.cropLeft = std::stof(p[8]);
                c.cropRight = std::stof(p[9]);
                c.borderRadiusPx = std::stof(p[10]);
                c.blendMode = parseBlendMode(p[11]);
                if (p.size() >= 13) c.speedCurve = p[12];
                if (p.size() >= 14) c.borderWidthPx = std::max(0.0f, std::stof(p[13]));
                if (p.size() >= 15 && !p[14].empty()) parseHexColor(p[14], c.borderR, c.borderG, c.borderB);
                if (p.size() >= 16) c.faceCropBias = std::clamp(std::stof(p[15]), -0.35f, 0.35f);
            }
        } else if (p[0] == "CLIP_CURVEWIN" && p.size() >= 4) {
            int idx = std::stoi(p[1]);
            if (idx >= 0 && idx < (int)job.clips.size()) {
                double lo = std::clamp(std::stod(p[2]), 0.0, 1.0);
                double hi = std::clamp(std::stod(p[3]), lo, 1.0);
                job.clips[idx].curveWinLo = lo;
                job.clips[idx].curveWinHi = hi;
            }
        } else if (p[0] == "CLIP_CURVEPTS" && p.size() >= 3) {
            int idx = std::stoi(p[1]);
            if (idx >= 0 && idx < (int)job.clips.size()) {
                auto& dst = job.clips[idx].customCurvePts;
                dst.clear();
                auto pts = splitLine(p[2], ',');
                for (auto& pt : pts) {
                    auto kv = splitLine(pt, ':');
                    if (kv.size() == 2) {
                        dst.push_back({ std::clamp(std::stod(kv[0]), 0.0, 1.0), std::clamp(std::stod(kv[1]), 0.1, 8.0) });
                    }
                }
            }
        } else if ((p[0] == "KF_SCALE" || p[0] == "KF_X" || p[0] == "KF_Y" || p[0] == "KF_ROT" || p[0] == "KF_OPACITY" ||
                    p[0] == "KF_MASK_X" || p[0] == "KF_MASK_Y" || p[0] == "KF_MASK_W" || p[0] == "KF_MASK_H" || p[0] == "KF_MASK_ROT") && p.size() >= 3) {
            int idx = std::stoi(p[1]);
            if (idx >= 0 && idx < (int)job.clips.size()) {
                auto& dst = (p[0] == "KF_SCALE") ? job.clips[idx].scaleKf
                          : (p[0] == "KF_X") ? job.clips[idx].xKf
                          : (p[0] == "KF_Y") ? job.clips[idx].yKf
                          : (p[0] == "KF_ROT") ? job.clips[idx].rotKf
                          : (p[0] == "KF_OPACITY") ? job.clips[idx].opacityKf
                          : (p[0] == "KF_MASK_X") ? job.clips[idx].maskXKf
                          : (p[0] == "KF_MASK_Y") ? job.clips[idx].maskYKf
                          : (p[0] == "KF_MASK_W") ? job.clips[idx].maskWKf
                          : (p[0] == "KF_MASK_H") ? job.clips[idx].maskHKf
                          : job.clips[idx].maskRotKf;
                auto pts = splitLine(p[2], ',');
                for (auto& pt : pts) {
                    auto kv = splitLine(pt, ':');
                    if (kv.size() == 2) dst.push_back({ std::stod(kv[0]), std::stof(kv[1]) });
                }
                std::sort(dst.begin(), dst.end(), [](const KeyframePt& a, const KeyframePt& b) { return a.timeMs < b.timeMs; });
            }
        } else if (p[0] == "CLIP_COLOR" && p.size() >= 8) {
            int idx = std::stoi(p[1]);
            if (idx >= 0 && idx < (int)job.clips.size()) {
                auto& c = job.clips[idx];
                c.colorEnabled = true;
                c.brightness = std::stof(p[2]);
                c.contrast = std::stof(p[3]);
                c.saturation = std::stof(p[4]);
                c.temp = std::stof(p[5]);
                c.tint = std::stof(p[6]);
                c.vignette = std::stof(p[7]);
                if (p.size() >= 9) c.sharpen = std::stof(p[8]);
                if (p.size() >= 18) {
                    c.liftR = std::stof(p[9]);  c.liftG = std::stof(p[10]);  c.liftB = std::stof(p[11]);
                    c.gammaR = std::stof(p[12]); c.gammaG = std::stof(p[13]); c.gammaB = std::stof(p[14]);
                    c.gainR = std::stof(p[15]);  c.gainG = std::stof(p[16]);  c.gainB = std::stof(p[17]);
                }
                if (p.size() >= 20) {
                    c.gradientType = parseGradientId(p[18]);
                    c.gradientOpacity = std::stof(p[19]);
                }
                if (p.size() >= 22) {
                    c.lutPath = p[20];
                    c.lutIntensity = std::stof(p[21]);
                }
                if (p.size() >= 23) {
                    c.colorDensity = std::clamp(std::stof(p[22]), -0.5f, 1.0f);
                }
            }
        } else if (p[0] == "CLIP_FX" && p.size() >= 9) {
            int idx = std::stoi(p[1]);
            if (idx >= 0 && idx < (int)job.clips.size()) {
                auto& c = job.clips[idx];
                c.blurBg = (p[2] == "1");
                c.blurBgStrength = std::stof(p[3]);
                c.filmGrain = std::stof(p[4]);
                c.dreamGlow = std::stof(p[5]);
                c.rgbSplit = std::stof(p[6]);
                c.vhsRetro = std::stof(p[7]);
                c.cinemaBars = std::stof(p[8]);
                if (p.size() >= 13) {
                    c.mosaic = std::stof(p[9]);
                    c.tiltShift = std::stof(p[10]);
                    c.oldFilm = std::stof(p[11]);
                    c.lightLeak = std::stof(p[12]);
                }
                if (p.size() >= 16) {
                    c.halation = std::stof(p[13]);
                    c.prismEdge = std::stof(p[14]);
                    c.anamorphicFlare = std::stof(p[15]);
                }
            }
        } else if (p[0] == "CLIP_CHROMA" && p.size() >= 7) {
            int idx = std::stoi(p[1]);
            if (idx >= 0 && idx < (int)job.clips.size()) {
                auto& c = job.clips[idx];
                c.chromaMode = parseChromaMode(p[2]);
                parseHexColor(p[3], c.chromaR, c.chromaG, c.chromaB);
                c.chromaSim = std::stof(p[4]);
                c.chromaSmooth = std::stof(p[5]);
                c.chromaSpill = std::stof(p[6]);
            }
        } else if (p[0] == "CLIP_MASK" && p.size() >= 10) {
            int idx = std::stoi(p[1]);
            if (idx >= 0 && idx < (int)job.clips.size()) {
                auto& c = job.clips[idx];
                c.maskShape = parseMaskShape(p[2]);
                c.maskX = std::stof(p[3]);
                c.maskY = std::stof(p[4]);
                c.maskW = std::stof(p[5]);
                c.maskH = std::stof(p[6]);
                c.maskFeather = std::stof(p[7]);
                c.maskRotDeg = std::stof(p[8]);
                c.maskInvert = (p[9] == "1");
            }
        } else if (p[0] == "CLIP_MATTE" && p.size() >= 6) {
            int idx = std::stoi(p[1]);
            if (idx >= 0 && idx < (int)job.clips.size()) {
                auto& c = job.clips[idx];
                c.mattePath = p[2];
                c.matteChoke = std::clamp(std::stof(p[3]), -1.0f, 1.0f);
                c.matteOffsetMs = std::stod(p[4]);
                c.matteMode = (p[5] == "alpha") ? 1 : 0;
                std::string lp = c.mattePath;
                std::transform(lp.begin(), lp.end(), lp.begin(), [](unsigned char ch) { return (char)std::tolower(ch); });
                c.matteIsImage = (lp.size() >= 4 && (
                    lp.rfind(".png") == lp.size() - 4 ||
                    lp.rfind(".jpg") == lp.size() - 4 ||
                    lp.rfind(".bmp") == lp.size() - 4 ||
                    (lp.size() >= 5 && (lp.rfind(".jpeg") == lp.size() - 5 || lp.rfind(".webp") == lp.size() - 5))
                ));
            }
        } else if (p[0] == "CLIP_ANIM" && p.size() >= 8) {
            int idx = std::stoi(p[1]);
            if (idx >= 0 && idx < (int)job.clips.size()) {
                auto& c = job.clips[idx];
                c.animIn = p[2];
                c.animInMs = std::stod(p[3]);
                c.animOut = p[4];
                c.animOutMs = std::stod(p[5]);
                c.animCombo = p[6];
                c.animComboIntensity = std::stof(p[7]);
            }
        } else if (p[0] == "LUT" && p.size() >= 9) {
            GradeSpec g;
            g.enabled = true;
            g.lutPath = p[1];
            g.lutIntensity = std::stof(p[2]);
            g.vignette = std::stof(p[3]);
            g.brightness = std::stof(p[4]);
            g.contrast = std::stof(p[5]);
            g.saturation = std::stof(p[6]);
            g.temp = std::stof(p[7]);
            g.tint = std::stof(p[8]);
            if (p.size() >= 11) {
                g.tlStartMs = std::stod(p[9]);
                g.tlEndMs = std::stod(p[10]);
            }
            if (p.size() >= 12) g.sharpen = std::stof(p[11]);
            if (p.size() >= 21) {
                g.liftR = std::stof(p[12]);  g.liftG = std::stof(p[13]);  g.liftB = std::stof(p[14]);
                g.gammaR = std::stof(p[15]); g.gammaG = std::stof(p[16]); g.gammaB = std::stof(p[17]);
                g.gainR = std::stof(p[18]);  g.gainG = std::stof(p[19]);  g.gainB = std::stof(p[20]);
            }
            if (p.size() >= 23) {
                g.gradientType = parseGradientId(p[21]);
                g.gradientOpacity = std::stof(p[22]);
            }
            if (p.size() >= 28) {
                g.filmGrain = std::stof(p[23]);
                g.dreamGlow = std::stof(p[24]);
                g.rgbSplit = std::stof(p[25]);
                g.vhsRetro = std::stof(p[26]);
                g.cinemaBars = std::stof(p[27]);
            }
            if (p.size() >= 32) {
                g.mosaic = std::stof(p[28]);
                g.tiltShift = std::stof(p[29]);
                g.oldFilm = std::stof(p[30]);
                g.lightLeak = std::stof(p[31]);
            }
            if (p.size() >= 33 && !p[32].empty()) {
                g.afterClipCount = std::stoi(p[32]);
            }
            if (p.size() >= 36) {
                g.halation = std::stof(p[33]);
                g.prismEdge = std::stof(p[34]);
                g.anamorphicFlare = std::stof(p[35]);
            }
            if (p.size() >= 37) {
                g.colorDensity = std::clamp(std::stof(p[36]), -0.5f, 1.0f);
            }
            job.grades.push_back(g);
        } else if (p[0] == "TEXT" && p.size() >= 11) {
            TextSpec t;
            t.tlStartMs = std::stod(p[1]);
            t.durMs = std::stod(p[2]);
            t.yPos = std::stof(p[3]);
            t.fontSize = std::stof(p[4]);
            parseHexColor(p[5], t.r, t.g, t.b);
            t.bold = (p[6] == "1");
            t.fadeInMs = std::stod(p[7]);
            t.fadeOutMs = std::stod(p[8]);
            t.fontFamily = p[9].empty() ? "Segoe UI" : p[9];
            t.text = p[10];
            for (size_t k = 11; k < p.size(); ++k) t.text += "|" + p[k];
            t.text = unescapeNewlines(t.text);
            job.texts.push_back(t);
        } else if (p[0] == "TEXTX" && p.size() >= 12) {
            TextSpec t;
            t.tlStartMs = std::stod(p[1]);
            t.durMs = std::stod(p[2]);
            t.xPos = std::stof(p[3]);
            t.yPos = std::stof(p[4]);
            t.fontSize = std::stof(p[5]);
            parseHexColor(p[6], t.r, t.g, t.b);
            t.bold = (p[7] == "1");
            t.fadeInMs = std::stod(p[8]);
            t.fadeOutMs = std::stod(p[9]);
            t.fontFamily = p[10].empty() ? "Segoe UI" : p[10];
            t.text = p[11];
            for (size_t k = 12; k < p.size(); ++k) t.text += "|" + p[k];
            t.text = unescapeNewlines(t.text);
            job.texts.push_back(t);
        } else if (p[0] == "TEXTPRO" && p.size() >= 18) {
            TextSpec t;
            t.tlStartMs = std::stod(p[1]);
            t.durMs = std::stod(p[2]);
            t.xPos = std::stof(p[3]);
            t.yPos = std::stof(p[4]);
            t.fontSize = std::stof(p[5]);
            parseHexColor(p[6], t.r, t.g, t.b);
            parseHexColor(p[7], t.accR, t.accG, t.accB);
            if (!p[8].empty() && p[8] != "none") {
                float ba = 0.72f;
                parseHexColor(p[8], t.bgR, t.bgG, t.bgB, &ba);
                t.bgA = ba;
                t.hasBg = (ba > 0.02f);
            }
            t.bold = (p[9] == "1");
            t.align = (p[10] == "left") ? -1 : (p[10] == "right") ? 1 : 0;
            t.preset = p[11];
            t.letterSpacingEm = std::stof(p[12]);
            t.fadeInMs = std::stod(p[13]);
            t.fadeOutMs = std::stod(p[14]);
            t.fontFamily = p[15].empty() ? "Segoe UI" : p[15];
            t.fontFilePath = p[16];
            t.text = p[17];
            for (size_t k = 18; k < p.size(); ++k) t.text += "|" + p[k];
            t.text = unescapeNewlines(t.text);
            job.texts.push_back(t);
        } else if (p[0] == "OVERLAY_RGBA" && p.size() >= 8) {
            RgbaOverlaySpec ov;
            ov.ffmpegPath = p[1];
            ov.mkvPath = p[2];
            ov.tlStartMs = std::stod(p[3]);
            ov.durMs = std::stod(p[4]);
            ov.w = std::stoi(p[5]);
            ov.h = std::stoi(p[6]);
            ov.fps = std::stoi(p[7]);
            job.overlays.push_back(ov);
        } else if (p[0] == "TEXTW" && p.size() >= 5) {
            int ti = std::stoi(p[1]);
            if (ti >= 0 && ti < (int)job.texts.size()) {
                CaptionWordSpec w;
                w.startMs = std::stod(p[2]);
                w.endMs = std::stod(p[3]);
                w.word = p[4];
                for (size_t k = 5; k < p.size(); ++k) w.word += "|" + p[k];
                job.texts[ti].words.push_back(w);
            }
        }
    }
    return !job.outputPath.empty() && job.rangeEndMs > job.rangeStartMs;
}

// ── HLSL Shaders (100% GPU VRAM — Full Phase 2 Feature Parity) ───────────────
static const char* HLSL_COMMON_VS = R"(
struct VSOut {
    float4 pos : SV_POSITION;
    float2 uv  : TEXCOORD0;
};
VSOut mainVS(uint vid : SV_VertexID) {
    VSOut o;
    float2 p = float2((vid << 1) & 2, vid & 2);
    o.pos = float4(p * float2(2.0, -2.0) + float2(-1.0, 1.0), 0.0, 1.0);
    o.uv  = p;
    return o;
}
)";

// Unified Layer Compositor PS:
// Supports NV12 Video + BGRA Images, Flip/Crop/RoundedCorners/BoxScale, BlurBg pass,
// ChromaKey (chroma/luma_dark/luma_light), Feathered Masks (circle/rect/linear),
// Full Color + 3-Way Color Wheels + Per-Clip 3D LUT + Gradient Overlays +
// Creative FX (Sharpen/RGBSplit/DreamGlow/VHS/FilmGrain/CinemaBars) + True Blend Modes!
static const char* HLSL_LAYER_PS_A = R"(
Texture2D<float>  texY         : register(t0);
Texture2D<float2> texUV        : register(t1);
Texture2D<float4> texRgba      : register(t2);
Texture3D<float4> lutTex       : register(t3);
Texture2D<float4> dstBgTex     : register(t4);
Texture2D<float>  prevTexY     : register(t5);
Texture2D<float2> prevTexUV    : register(t6);
Texture2D<float>  matteTexY    : register(t7);
Texture2D<float4> matteTexRgba : register(t8);
SamplerState      linSmp       : register(s0);

cbuffer LayerCB : register(b0) {
    float4 transform0; // x=scaleX, y=scaleY, z=offsetX, w=offsetY
    float4 transform1; // x=cosR, y=sinR, z=outAspect, w=srcAspect
    float4 params0;    // x=alpha, y=dipBlackAmt, z=dipWhiteAmt, w=fitCover(1/0)
    float4 params1;    // x=wipeMode, y=wipeProgress, z=srcW/texW, w=srcH/texH
    float4 params2;    // x=isRgba(1/0), y=flipH(1/0), z=flipV(1/0), w=borderRadiusNorm
    float4 crop;       // x=left, y=top, z=right, w=bottom
    float4 color0;     // x=brightness, y=contrast, z=saturation, w=vignetteAngle
    float4 color1;     // x=temp, y=tint, z=colorEnabled, w=sharpen
    float4 liftVec;    // xyz=liftRGB, w=hasLut(1/0)
    float4 gammaVec;   // xyz=gammaRGB, w=lutSize
    float4 gainVec;    // xyz=gainRGB, w=lutIntensity
    float4 gradParams; // x=gradType, y=gradOpacity, z=blendMode, w=blurPassStrength(>0 => blur pass)
    float4 fxParams;   // x=filmGrain, y=dreamGlow, z=rgbSplit, w=vhsRetro
    float4 fxParams2;  // x=cinemaBars, y=timeSec, z=invOutW, w=invOutH
    float4 chroma0;    // x=mode(0..3), y=sim, z=smooth, w=spill
    float4 chroma1;    // xyz=keyRGB, w=faceCropBias
    float4 mask0;      // x=shape(0..4: 4=matte), y=cx, z=cy, w=feather
    float4 mask1;      // x=w, y=h, z=cosRot, w=sinRot
    float4 mask2;      // x=invert(1/0), y=animBlur, z=burnAlpha, w=glitchAmt
    float4 fxParams3;  // x=mosaic, y=tiltShift, z=oldFilm, w=lightLeak
    float4 borderParams; // xyz=borderRGB, w=borderWidthPx
    float4 slowMoParams; // x=prevFrameWeight, y=matteChoke(-1..1), z=matteIsRgba(0/1), w=matteMode(0=luma,1=alpha)
    float4 fxParams4;  // x=halation, y=prismEdge, z=anamorphicFlare, w=colorDensity
};

struct VSOut {
    float4 pos : SV_POSITION;
    float2 uv  : TEXCOORD0;
};

float3 decodeNv12(float yVal, float2 uvVal) {
    float Y = (yVal - (16.0 / 255.0)) * (255.0 / 219.0);
    float Cb = (uvVal.x - (128.0 / 255.0)) * (255.0 / 224.0);
    float Cr = (uvVal.y - (128.0 / 255.0)) * (255.0 / 224.0);
    float3 rgb;
    rgb.r = Y + 1.5748 * Cr;
    rgb.g = Y - 0.187324 * Cb - 0.468124 * Cr;
    rgb.b = Y + 1.8556 * Cb;
    return saturate(rgb);
}

float4 sampleSourceRaw(float2 suv) {
    float2 sampleUv = saturate(suv) * params1.zw;
    if (params2.x > 0.5) {
        return texRgba.Sample(linSmp, sampleUv);
    }
    float3 rgb = decodeNv12(texY.Sample(linSmp, sampleUv), texUV.Sample(linSmp, sampleUv));
    if (slowMoParams.x > 0.005) {
        float3 prevRgb = decodeNv12(prevTexY.Sample(linSmp, sampleUv), prevTexUV.Sample(linSmp, sampleUv));
        rgb = lerp(rgb, prevRgb, saturate(slowMoParams.x));
    }
    return float4(rgb, 1.0);
}

float hash12(float2 p) {
    float3 p3 = frac(float3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return frac((p3.x + p3.y) * p3.z);
}

float3 applyGradientOverlay(float3 rgb, float2 uv, int gType, float gOp) {
    if (gType <= 0 || gOp <= 0.005) return rgb;
    float3 gc = float3(0, 0, 0);
    float ga = 0.0;
    if (gType == 1) { // noir_bottom
        float t = saturate((uv.y - 0.45) / 0.55);
        ga = t * 0.92 * gOp;
    } else if (gType == 2) { // teal_cinema
        float t = saturate((uv.x + uv.y) * 0.5);
        gc = lerp(float3(14, 165, 233) / 255.0, float3(242, 140, 40) / 255.0, t);
        ga = 0.42 * gOp;
    } else if (gType == 3) { // sunset
        float t = saturate((uv.x + uv.y) * 0.5);
        if (t < 0.55) {
            float u = t / 0.55;
            gc = lerp(float3(249, 115, 22) / 255.0, float3(236, 72, 153) / 255.0, u);
            ga = lerp(0.5, 0.3, u) * gOp;
        } else {
            float u = (t - 0.55) / 0.45;
            gc = lerp(float3(236, 72, 153) / 255.0, float3(15, 23, 42) / 255.0, u);
            ga = lerp(0.3, 0.42, u) * gOp;
        }
    } else if (gType == 4) { // amber_glow
        float d = saturate(length(uv - float2(0.2, 0.15)) / 0.9);
        if (d < 0.55) {
            float u = d / 0.55;
            gc = lerp(float3(255, 190, 118) / 255.0, float3(242, 140, 40) / 255.0, u);
            ga = lerp(0.65, 0.24, u) * gOp;
        } else {
            float u = (d - 0.55) / 0.45;
            gc = float3(242, 140, 40) / 255.0;
            ga = lerp(0.24, 0.0, u) * gOp;
        }
    }
    return lerp(rgb, gc, saturate(ga));
}

float3 applyBlendMode(float3 dst, float3 src, int mode) {
    if (mode == 1) return 1.0 - (1.0 - dst) * (1.0 - src); // screen
    if (mode == 2) return saturate(dst + src);              // add
    if (mode == 3) return dst * src;                        // multiply
    if (mode == 4) {                                        // overlay
        float3 lo = 2.0 * dst * src;
        float3 hi = 1.0 - 2.0 * (1.0 - dst) * (1.0 - src);
        return lerp(lo, hi, step(0.5, dst));
    }
    if (mode == 5) return max(dst, src);                    // lighten
    return src;
}

float4 mainPS(VSOut i) : SV_TARGET {
    float asp = transform1.z;
    float srcAsp = transform1.w;

    // Fast GPU Blur-BG pass (13-tap Gaussian-weighted radial blur covering full frame, honoring flip & basic color!)
    if (gradParams.w > 0.01) {
        float2 suv = i.uv - float2(0.5, 0.5);
        float arRatio = asp / max(0.001, srcAsp);
        if (arRatio > 1.0) suv.y /= arRatio;
        else               suv.x *= arRatio;
        suv += float2(0.5, 0.5);
        if (params2.y > 0.5) suv.x = 1.0 - suv.x;
        if (params2.z > 0.5) suv.y = 1.0 - suv.y;

        float rad = gradParams.w * 0.032;
        static const float2 kOffs[12] = {
            float2(1, 0), float2(-1, 0), float2(0, 1), float2(0, -1),
            float2(0.707, 0.707), float2(-0.707, 0.707), float2(0.707, -0.707), float2(-0.707, -0.707),
            float2(0.45, 0.18), float2(-0.45, -0.18), float2(-0.18, 0.45), float2(0.18, -0.45)
        };
        float3 acc = sampleSourceRaw(suv).rgb * 0.16;
        for (int k = 0; k < 12; ++k) {
            float w = (k < 8) ? 0.065 : 0.08;
            acc += sampleSourceRaw(suv + kOffs[k] * rad * float2(1.0, srcAsp)).rgb * w;
        }
        if (color1.z > 0.5) {
            acc = (acc - 0.5) * color0.y + 0.5 + color0.x;
            float luma = dot(acc, float3(0.2126, 0.7152, 0.0722));
            acc = lerp(float3(luma, luma, luma), acc, color0.z);
            acc.r += color1.x * 0.08;
            acc.b -= color1.x * 0.08;
            acc.g -= color1.y * 0.06;
        }
        return float4(saturate(acc * 0.78), saturate(params0.x));
    }

    // Aspect-corrected inverse affine transform around canvas center
    float2 p = i.uv - float2(0.5, 0.5) - float2(transform0.z * 0.5, transform0.w * 0.5);
    p.x *= asp;
    float2 r = float2(p.x * transform1.x + p.y * transform1.y, -p.x * transform1.y + p.y * transform1.x);
    r.x /= asp;
    r /= max(float2(0.001, 0.001), transform0.xy);

    // Cover / Contain source aspect mapping (honors independent boxScaleX/Y split-screen aspect & faceCropBias)
    float boxAsp = asp * (transform0.x / max(0.001, transform0.y));
    // Track mattes and their pictures use the same cropped viewport as Canvas.
    bool trackMatte = mask0.x > 3.5;
    float2 span = max(float2(0.01, 0.01), 1.0 - crop.xy - crop.zw);
    float fitAsp = trackMatte ? srcAsp * span.x / span.y : srcAsp;
    float arRatio = boxAsp / max(0.001, fitAsp);
    float2 suv = r;
    if (params0.w > 0.5) {
        if (abs(r.x) > 0.5 || abs(r.y) > 0.5) discard;
        if (arRatio > 1.0) {
            suv.y = r.y / arRatio + 0.5 - clamp(chroma1.w, -0.35, 0.35) * (1.0 - 1.0 / arRatio);
            suv.x = r.x + 0.5;
        } else {
            suv.x = r.x * arRatio + 0.5;
            suv.y = r.y + 0.5;
        }
    } else {
        if (arRatio > 1.0) suv.x *= arRatio;
        else               suv.y /= arRatio;
        suv += float2(0.5, 0.5);
    }

    // Flip around the displayed box before the cover crop for face-biased framing.
    if (params2.y > 0.5) suv.x = 1.0 - suv.x;
    if (params2.z > 0.5) {
        suv.y = 1.0 - suv.y;
        if (trackMatte && params0.w > 0.5 && arRatio > 1.0)
            suv.y -= 2.0 * clamp(chroma1.w, -0.35, 0.35) * (1.0 - 1.0 / arRatio);
    }
    if (trackMatte) suv = crop.xy + span * suv;

    // Crop bounds check
    if (suv.x < crop.x || suv.x > (1.0 - crop.z) || suv.y < crop.y || suv.y > (1.0 - crop.w)) {
        discard;
    }

    // Optional Pixel Mosaic UV quantization & RGB Glitch Cut slice offset
    float2 sampleUv = suv;
    if (fxParams3.x > 0.01) {
        float blocks = max(8.0, 220.0 * (1.0 - fxParams3.x * 0.88));
        float2 grid = float2(blocks, max(6.0, blocks / max(0.25, srcAsp)));
        sampleUv = (floor(sampleUv * grid) + 0.5) / grid;
    }
    if (mask2.w > 0.02) {
        float sliceY = floor(i.uv.y * 18.0);
        float j = (hash12(float2(sliceY, floor(fxParams2.y * 30.0))) - 0.5) * 0.09 * mask2.w;
        sampleUv.x = saturate(sampleUv.x + j);
    }

    // Sample base frame (with optional animation focus_pull / blur_out / transition radial blur!)
    float4 raw = sampleSourceRaw(sampleUv);
    float3 rgb = raw.rgb;
    float a = raw.a * saturate(params0.x);

    if (mask2.w > 0.02) {
        float goff = mask2.w * 0.022;
        rgb.r = sampleSourceRaw(sampleUv + float2(goff, 0)).r;
        rgb.b = sampleSourceRaw(sampleUv - float2(goff, 0)).b;
    }

    if (mask2.y > 0.01) {
        float br = mask2.y * 0.018;
        float3 bAcc = rgb * 0.20;
        bAcc += sampleSourceRaw(sampleUv + float2( br, 0)).rgb * 0.10;
        bAcc += sampleSourceRaw(sampleUv + float2(-br, 0)).rgb * 0.10;
        bAcc += sampleSourceRaw(sampleUv + float2(0,  br * srcAsp)).rgb * 0.10;
        bAcc += sampleSourceRaw(sampleUv + float2(0, -br * srcAsp)).rgb * 0.10;
        bAcc += sampleSourceRaw(sampleUv + float2( br * 0.707,  br * 0.707 * srcAsp)).rgb * 0.10;
        bAcc += sampleSourceRaw(sampleUv + float2(-br * 0.707,  br * 0.707 * srcAsp)).rgb * 0.10;
        bAcc += sampleSourceRaw(sampleUv + float2( br * 0.707, -br * 0.707 * srcAsp)).rgb * 0.10;
        bAcc += sampleSourceRaw(sampleUv + float2(-br * 0.707, -br * 0.707 * srcAsp)).rgb * 0.10;
        rgb = saturate(bAcc);
    }

    // Tilt-Shift Selective Bokeh (sharp center focus band, smooth edge blur)
    if (fxParams3.y > 0.01) {
        float band = smoothstep(0.11, 0.42, abs(i.uv.y - 0.5));
        float tsAmt = band * fxParams3.y;
        if (tsAmt > 0.01) {
            float tr = tsAmt * 0.018;
            float3 tAcc = rgb * 0.20;
            tAcc += sampleSourceRaw(sampleUv + float2( tr, 0)).rgb * 0.10;
            tAcc += sampleSourceRaw(sampleUv + float2(-tr, 0)).rgb * 0.10;
            tAcc += sampleSourceRaw(sampleUv + float2(0,  tr * srcAsp)).rgb * 0.10;
            tAcc += sampleSourceRaw(sampleUv + float2(0, -tr * srcAsp)).rgb * 0.10;
            tAcc += sampleSourceRaw(sampleUv + float2( tr * 0.707,  tr * 0.707 * srcAsp)).rgb * 0.10;
            tAcc += sampleSourceRaw(sampleUv + float2(-tr * 0.707,  tr * 0.707 * srcAsp)).rgb * 0.10;
            tAcc += sampleSourceRaw(sampleUv + float2( tr * 0.707, -tr * 0.707 * srcAsp)).rgb * 0.10;
            tAcc += sampleSourceRaw(sampleUv + float2(-tr * 0.707, -tr * 0.707 * srcAsp)).rgb * 0.10;
            rgb = lerp(rgb, saturate(tAcc), saturate(tsAmt * 0.92));
        }
    }

    // Sharpen (5-tap unsharp mask)
    if (color1.w > 0.02) {
        float2 px = float2(fxParams2.z, fxParams2.w) * 1.3;
        float3 n = sampleSourceRaw(sampleUv + float2(0, -px.y)).rgb
                 + sampleSourceRaw(sampleUv + float2(0,  px.y)).rgb
                 + sampleSourceRaw(sampleUv + float2(-px.x, 0)).rgb
                 + sampleSourceRaw(sampleUv + float2( px.x, 0)).rgb;
        rgb = saturate(rgb + (rgb - n * 0.25) * (color1.w * 1.5));
    }

    // RGB Split (chromatic aberration)
    if (fxParams.z > 0.01) {
        float off = fxParams.z * 0.009;
        rgb.r = sampleSourceRaw(sampleUv + float2(off, 0)).r;
        rgb.b = sampleSourceRaw(sampleUv - float2(off, 0)).b;
    }

    // Dream Glow (highlight bloom / halation)
    if (fxParams.y > 0.01) {
        float rad = 0.008 + fxParams.y * 0.014;
        float3 bl = 0;
        bl += max(0, sampleSourceRaw(sampleUv + float2(rad, 0)).rgb - 0.55);
        bl += max(0, sampleSourceRaw(sampleUv - float2(rad, 0)).rgb - 0.55);
        bl += max(0, sampleSourceRaw(sampleUv + float2(0, rad * asp)).rgb - 0.55);
        bl += max(0, sampleSourceRaw(sampleUv - float2(0, rad * asp)).rgb - 0.55);
        bl += max(0, sampleSourceRaw(sampleUv + float2(rad * 0.7, rad * 0.7 * asp)).rgb - 0.55);
        bl += max(0, sampleSourceRaw(sampleUv - float2(rad * 0.7, rad * 0.7 * asp)).rgb - 0.55);
        rgb = saturate(rgb + bl * (fxParams.y * 0.34));
    }
)";
static const char* HLSL_LAYER_PS_A2 = R"(
    // True Ruby Film Halation (thresholded >0.82 specular red-orange bleed — zero sky/skin haze)
    if (fxParams4.x > 0.01) {
        float hal = fxParams4.x;
        float hRad = 0.0045 + hal * 0.011;
        static const float2 kHal[8] = {
            float2(1, 0), float2(-1, 0), float2(0, 1), float2(0, -1),
            float2(0.707, 0.707), float2(-0.707, 0.707), float2(0.707, -0.707), float2(-0.707, -0.707)
        };
        float peakSum = 0.0;
        for (int hk = 0; hk < 8; ++hk) {
            float3 hs = sampleSourceRaw(sampleUv + kHal[hk] * hRad * float2(1.0, asp)).rgb;
            float hl = dot(hs, float3(0.2126, 0.7152, 0.0722));
            peakSum += max(0.0, hl - 0.82) * 5.55;
        }
        float3 ruby = float3(1.0, 0.24, 0.06) * saturate((peakSum / 8.0) * hal * 1.15);
        rgb = 1.0 - (1.0 - rgb) * (1.0 - ruby);
    }

    // Glass Prism Edge Refraction (sharp center, optical RGB dispersion & soft ghosting at edges)
    if (fxParams4.y > 0.01) {
        float pr = fxParams4.y;
        float2 centered = i.uv - float2(0.5, 0.5);
        float edge = smoothstep(0.28, 0.72, length(centered * float2(1.15, 1.0)));
        if (edge > 0.005) {
            float2 dir = normalize(centered + float2(1e-5, 0.0));
            float disp = edge * pr * 0.014;
            float3 refr;
            refr.r = sampleSourceRaw(sampleUv + dir * disp).r;
            refr.g = rgb.g;
            refr.b = sampleSourceRaw(sampleUv - dir * disp).b;
            float3 ghost = sampleSourceRaw(sampleUv - dir * (edge * pr * 0.032)).rgb;
            rgb = lerp(rgb, refr, saturate(edge * pr * 0.85));
            rgb = 1.0 - (1.0 - rgb) * (1.0 - ghost * (edge * pr * 0.26));
        }
    }

    // Anamorphic Streak Flares (warm champagne horizontal optical streaks on bright lights)
    if (fxParams4.z > 0.01) {
        float af = fxParams4.z;
        float dx = 0.011 + af * 0.022;
        float streak = 0.0;
        for (int ak = -5; ak <= 5; ++ak) {
            if (ak == 0) continue;
            float3 as = sampleSourceRaw(sampleUv + float2(dx * (float)ak, 0.0)).rgb;
            float al = dot(as, float3(0.2126, 0.7152, 0.0722));
            float w = exp(-abs((float)ak) * 0.34);
            streak += max(0.0, al - 0.80) * 5.0 * w;
        }
        float3 flare = float3(1.0, 0.78, 0.42) * saturate((streak / 5.2) * af * 0.95);
        rgb = 1.0 - (1.0 - rgb) * (1.0 - flare);
    }

    // VHS Retro (scanlines + subtle tracking jitter + analog warmth)
    if (fxParams.w > 0.01) {
        float v = fxParams.w;
        float scan = sin(i.uv.y * 620.0 + fxParams2.y * 12.0) * 0.5 + 0.5;
        float drift = 0.0035 * v;
        rgb.r = lerp(rgb.r, sampleSourceRaw(sampleUv + float2(drift, 0)).r, 0.7);
        rgb.b = lerp(rgb.b, sampleSourceRaw(sampleUv - float2(drift, 0)).b, 0.7);
        rgb *= (1.0 - v * 0.14 * scan);
        rgb = saturate(rgb * float3(1.0 + 0.06 * v, 1.0, 1.0 - 0.05 * v));
    }

    // Chroma / Luma Keying
    int ckMode = (int)(chroma0.x + 0.5);
    if (ckMode > 0) {
        float sim = max(0.02, chroma0.y);
        float sm = max(0.005, chroma0.z);
        if (ckMode == 1) {
            float3 diff = rgb - chroma1.rgb;
            float dist = length(diff);
            float keyA = smoothstep(sim, sim + sm, dist);
            a *= keyA;
            if (chroma0.w > 0.01) {
                // Green/Blue spill suppression
                float luma = dot(rgb, float3(0.2126, 0.7152, 0.0722));
                float spillAmt = saturate(1.0 - dist / (sim * 2.2)) * chroma0.w;
                rgb = lerp(rgb, float3(luma, luma, luma), spillAmt * 0.65);
            }
        } else if (ckMode == 2) { // luma_dark
            float luma = dot(rgb, float3(0.2126, 0.7152, 0.0722));
            a *= smoothstep(sim, sim + sm, luma);
        } else if (ckMode == 3) { // luma_light
            float luma = dot(rgb, float3(0.2126, 0.7152, 0.0722));
            a *= smoothstep(sim, sim + sm, 1.0 - luma);
        }
    }

    // Per-Clip Color Grading + 3-Way Color Wheels + Per-Clip 3D LUT + Vignette + Gradient
)";
static const char* HLSL_LAYER_PS_B = R"(
    if (color1.z > 0.5) {
        rgb = (rgb - 0.5) * color0.y + 0.5 + color0.x;
        float luma = dot(rgb, float3(0.2126, 0.7152, 0.0722));
        rgb = lerp(float3(luma, luma, luma), rgb, color0.z);
        rgb.r += color1.x * 0.08;
        rgb.b -= color1.x * 0.08;
        rgb.g -= color1.y * 0.06;

        // 3-Way Color Wheels (Shadows/Lift, Midtones/Gamma, Highlights/Gain)
        float shW = pow(saturate(1.0 - luma), 2.0);
        float hiW = pow(saturate(luma), 2.0);
        float midW = saturate(1.0 - abs(luma - 0.5) * 2.0);
        rgb += liftVec.xyz * (shW * 0.45) + gammaVec.xyz * (midW * 0.45) + gainVec.xyz * (hiW * 0.45);
        rgb = saturate(rgb);

        // Subtractive 35mm Film Color Density (deepens saturated colors without affecting neutrals)
        if (abs(fxParams4.w) > 0.01) {
            float cMax = max(rgb.r, max(rgb.g, rgb.b));
            float cMin = min(rgb.r, min(rgb.g, rgb.b));
            float chroma = cMax - cMin;
            float densScale = clamp(1.0 - fxParams4.w * chroma * 0.44, 0.42, 1.38);
            rgb = saturate(rgb * densScale);
            float dLuma = dot(rgb, float3(0.2126, 0.7152, 0.0722));
            rgb = saturate(lerp(float3(dLuma, dLuma, dLuma), rgb, 1.0 + fxParams4.w * 0.14));
        }

        if (liftVec.w > 0.5 && gainVec.w > 0.01) {
            float n = gammaVec.w;
            float3 coord = (rgb * (n - 1.0) + 0.5) / n;
            float3 graded = lutTex.SampleLevel(linSmp, coord, 0).rgb;
            rgb = lerp(rgb, graded, gainVec.w);
        }
        if (color0.w > 0.01) {
            float2 dxy = suv - float2(0.5, 0.5);
            float d = min(1.0, length(dxy) / 0.70710678);
            float cs = cos(d * color0.w);
            rgb *= (cs * cs * cs * cs);
        }
        int gType = (int)(gradParams.x + 0.5);
        rgb = applyGradientOverlay(rgb, suv, gType, gradParams.y);
    }

    // Film Grain (35mm organic animated noise)
    if (fxParams.x > 0.01) {
        float g = (hash12(i.uv * float2(1920.0, 1080.0) + frac(fxParams2.y * 37.13)) - 0.5) * (fxParams.x * 0.22);
        rgb = saturate(rgb + g);
    }

    // Vintage 8mm / Old Film (sepia archival matrix + vertical scratches + gate flicker + vignette)
    if (fxParams3.z > 0.01) {
        float of = fxParams3.z;
        float3 sep = float3(
            dot(rgb, float3(0.393, 0.769, 0.189)),
            dot(rgb, float3(0.349, 0.686, 0.168)),
            dot(rgb, float3(0.272, 0.534, 0.131))
        );
        rgb = lerp(rgb, saturate(sep), of * 0.76);
        float fTick = floor(fxParams2.y * 24.0);
        float flick = 1.0 + 0.045 * of * sin(fTick * 1.9 + cos(fTick * 0.7) * 2.1);
        rgb *= flick;
        float s1 = hash12(float2(fTick, 1.37));
        float s2 = hash12(float2(fTick, 7.91));
        float scratch = smoothstep(0.0022, 0.0, abs(i.uv.x - s1)) + smoothstep(0.0018, 0.0, abs(i.uv.x - s2)) * 0.7;
        rgb = saturate(rgb + float3(0.95, 0.90, 0.78) * (scratch * 0.28 * of));
        float d = length((i.uv - 0.5) * float2(1.2, 1.0));
        rgb *= saturate(1.0 - smoothstep(0.35, 0.95, d) * 0.62 * of);
    }

    // Procedural Optical Anamorphic Light Leak (warm amber/crimson screen bloom)
    if (fxParams3.w > 0.01) {
        float ll = fxParams3.w;
        float tS = fxParams2.y;
        float2 p1 = float2(0.08 + 0.14 * sin(tS * 1.15), 0.28 + 0.22 * cos(tS * 0.85));
        float2 p2 = float2(0.92 - 0.12 * cos(tS * 0.92), 0.68 + 0.18 * sin(tS * 1.05));
        float pulse = 0.78 + 0.22 * sin(tS * 2.4);
        float d1 = saturate(1.0 - length((i.uv - p1) * float2(1.0, 0.78)) / 0.68);
        float d2 = saturate(1.0 - length((i.uv - p2) * float2(1.0, 0.82)) / 0.54);
        float3 leak1 = lerp(float3(0.86, 0.15, 0.15), float3(1.0, 0.88, 0.58), d1) * (d1 * d1 * 0.74 * ll * pulse);
        float3 leak2 = lerp(float3(0.92, 0.28, 0.60), float3(1.0, 0.78, 0.48), d2) * (d2 * d2 * 0.52 * ll);
        float3 leak = saturate(leak1 + leak2);
        rgb = 1.0 - (1.0 - rgb) * (1.0 - leak);
    }

    // Smooth anti-aliased Rounded Corners SDF + Per-Clip Border Stroke / Split-Screen Divider
    if (params2.w > 0.001 || borderParams.w > 0.3) {
        float2 boxPx = transform0.xy / max(float2(1e-6, 1e-6), fxParams2.zw);
        float2 halfPx = boxPx * 0.5;
        float2 posPx = r * boxPx;
        float outH = 1.0 / max(1e-6, fxParams2.w);
        float radPx = (params2.w > 0.001) ? min(params2.w * outH, min(halfPx.x, halfPx.y)) : 0.0;
        float2 qPx = abs(posPx) - (halfPx - radPx);
        float sdfPx = length(max(qPx, 0.0)) + min(max(qPx.x, qPx.y), 0.0) - radPx;
        if (params2.w > 0.001) {
            a *= saturate(1.0 - smoothstep(-0.75, 0.75, sdfPx));
        }
        if (borderParams.w > 0.3) {
            float bwPx = borderParams.w;
            float borderAmt = smoothstep(-bwPx - 0.75, -bwPx + 0.75, sdfPx);
            rgb = lerp(rgb, borderParams.xyz, borderAmt);
        }
    }

    // Feathered Masks (circle / rectangle / linear) + Native GPU Track Matte (mShape == 4)
    int mShape = (int)(mask0.x + 0.5);
    if (mShape == 4) {
        float2 muv = saturate(suv);
        float mRad = max(0.0, mask0.w) * 0.036;
        float mVal = 0.0;
        if (mRad > 0.0004) {
            static const float2 kMatteOffs[8] = {
                float2(1, 0), float2(-1, 0), float2(0, 1), float2(0, -1),
                float2(0.707, 0.707), float2(-0.707, 0.707), float2(0.707, -0.707), float2(-0.707, -0.707)
            };
            float2 stepUv = float2(mRad, mRad * asp);
            float accM = 0.0;
            if (slowMoParams.z > 0.5) {
                float4 c0 = matteTexRgba.SampleLevel(linSmp, muv, 0);
                accM = ((slowMoParams.w > 0.5) ? c0.a : dot(c0.rgb, float3(0.2126, 0.7152, 0.0722))) * 0.24;
                for (int mk = 0; mk < 8; ++mk) {
                    float4 ck = matteTexRgba.SampleLevel(linSmp, saturate(muv + kMatteOffs[mk] * stepUv), 0);
                    float vk = (slowMoParams.w > 0.5) ? ck.a : dot(ck.rgb, float3(0.2126, 0.7152, 0.0722));
                    accM += vk * 0.095;
                }
            } else {
                float y0 = saturate((matteTexY.SampleLevel(linSmp, muv, 0) - (16.0 / 255.0)) * (255.0 / 219.0));
                accM = y0 * 0.24;
                for (int mk = 0; mk < 8; ++mk) {
                    float yk = saturate((matteTexY.SampleLevel(linSmp, saturate(muv + kMatteOffs[mk] * stepUv), 0) - (16.0 / 255.0)) * (255.0 / 219.0));
                    accM += yk * 0.095;
                }
            }
            mVal = saturate(accM);
        } else {
            if (slowMoParams.z > 0.5) {
                float4 c0 = matteTexRgba.SampleLevel(linSmp, muv, 0);
                mVal = (slowMoParams.w > 0.5) ? c0.a : dot(c0.rgb, float3(0.2126, 0.7152, 0.0722));
            } else {
                mVal = saturate((matteTexY.SampleLevel(linSmp, muv, 0) - (16.0 / 255.0)) * (255.0 / 219.0));
            }
        }
        float choke = clamp(slowMoParams.y, -1.0, 1.0);
        float mAlpha = mVal;
        if (abs(choke) > 0.005) {
            float shift = choke * 0.45;
            float lo = saturate(0.08 - shift);
            float hi = saturate(0.92 - shift);
            mAlpha = smoothstep(lo, max(lo + 0.025, hi), mVal);
        }
        if (mask2.x > 0.5) mAlpha = 1.0 - mAlpha;
        a *= saturate(mAlpha);
    } else if (mShape > 0) {
        float2 mp = (i.uv - float2(0.5 + mask0.y, 0.5 + mask0.z)) * float2(asp, 1.0);
        float2 mr = float2(mp.x * mask1.z + mp.y * mask1.w, -mp.x * mask1.w + mp.y * mask1.z);
        mr.x /= asp;
        float feather = max(0.002, mask0.w);
        float mAlpha = 1.0;
        if (mShape == 1) { // circle / ellipse
            float d = length(mr / max(float2(0.01, 0.01), float2(mask1.x * 0.5, mask1.y * 0.5)));
            mAlpha = 1.0 - smoothstep(1.0 - feather, 1.0 + feather, d);
        } else if (mShape == 2) { // rectangle
            float2 d = abs(mr) - float2(mask1.x * 0.5, mask1.y * 0.5);
            float sdf = length(max(d, 0.0)) + min(max(d.x, d.y), 0.0);
            mAlpha = 1.0 - smoothstep(-feather * 0.5, feather * 0.5, sdf);
        } else if (mShape == 3) { // linear split
            mAlpha = 1.0 - smoothstep(-feather * 0.5, feather * 0.5, mr.y);
        }
        if (mask2.x > 0.5) mAlpha = 1.0 - mAlpha;
        a *= saturate(mAlpha);
    }

    // Dip-to-black / Dip-to-white / Optical Film Burn transition flash
    rgb = lerp(rgb, float3(0.0, 0.0, 0.0), saturate(params0.y));
    rgb = lerp(rgb, float3(1.0, 1.0, 1.0), saturate(params0.z));
    if (mask2.z > 0.005) {
        float bd = saturate(1.0 - length((i.uv - 0.5) * float2(1.0, 0.85)) / 0.85);
        float3 burnCol = lerp(float3(0.85, 0.22, 0.08), float3(1.0, 0.96, 0.78), bd) * saturate(mask2.z * (0.65 + 0.55 * bd));
        rgb = 1.0 - (1.0 - rgb) * (1.0 - saturate(burnCol));
    }

    // Wipes
    int wMode = (int)(params1.x + 0.5);
    if (wMode == 1 && i.uv.x > params1.y) a = 0.0;
    else if (wMode == 2 && i.uv.x < (1.0 - params1.y)) a = 0.0;
    else if (wMode == 3) {
        float dist = length((i.uv - 0.5) * float2(asp, 1.0));
        if (dist > params1.y * length(float2(asp, 1.0)) * 0.55) a = 0.0;
    } else if (wMode == 4) {
        if (abs(i.uv.y - 0.5) > params1.y * 0.5) a = 0.0;
    }

    // Cinema 2.39:1 letterbox bars
    if (fxParams2.x > 0.01) {
        float barH = 0.125 * fxParams2.x;
        if (i.uv.y < barH || i.uv.y > (1.0 - barH)) rgb = float3(0, 0, 0);
    }

    // True Premiere Blend Modes when blendMode > 0 (blended against dstBgTex snapshot!)
    int bMode = (int)(gradParams.z + 0.5);
    if (bMode > 0) {
        float4 dst = dstBgTex.Sample(linSmp, i.uv);
        float3 blended = applyBlendMode(dst.rgb, rgb, bMode);
        return float4(lerp(dst.rgb, blended, saturate(a)), 1.0);
    }

    return float4(saturate(rgb), saturate(a));
}
)";

// Global Fused Adjustment / Grade Shader (16-bit 3D LUT + 3-Way Wheels + Gradients + FX + Vignette)
static const char* HLSL_GRADE_PS = R"(
Texture2D<float4> srcTex : register(t0);
Texture3D<float4> lutTex : register(t1);
SamplerState      linSmp : register(s0);

cbuffer GradeCB : register(b0) {
    float4 lutParams;   // x=hasLut, y=lutSize, z=lutIntensity, w=vignetteAngle
    float4 colorParams; // x=brightness, y=contrast, z=saturation, w=hasVignette
    float4 wbParams;    // x=temp, y=tint, z=sharpen, w=cinemaBars
    float4 liftVec;     // xyz=liftRGB, w=gradType
    float4 gammaVec;    // xyz=gammaRGB, w=gradOpacity
    float4 gainVec;     // xyz=gainRGB, w=timeSec
    float4 fxParams;    // x=filmGrain, y=dreamGlow, z=rgbSplit, w=vhsRetro
    float4 texInfo;     // x=invOutW, y=invOutH, z=outAspect, w=0
    float4 fxParams3;   // x=mosaic, y=tiltShift, z=oldFilm, w=lightLeak
    float4 fxParams4;   // x=halation, y=prismEdge, z=anamorphicFlare, w=0
};

struct VSOut {
    float4 pos : SV_POSITION;
    float2 uv  : TEXCOORD0;
};

float hash12(float2 p) {
    float3 p3 = frac(float3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return frac((p3.x + p3.y) * p3.z);
}

float4 mainPS(VSOut i) : SV_TARGET {
    float2 sampleUv = i.uv;
    if (fxParams3.x > 0.01) {
        float blocks = max(8.0, 220.0 * (1.0 - fxParams3.x * 0.88));
        float2 grid = float2(blocks, max(6.0, blocks / max(0.25, texInfo.z)));
        sampleUv = (floor(sampleUv * grid) + 0.5) / grid;
    }
    float3 rgb = srcTex.Sample(linSmp, sampleUv).rgb;

    if (fxParams3.y > 0.01) {
        float band = smoothstep(0.11, 0.42, abs(i.uv.y - 0.5));
        float tsAmt = band * fxParams3.y;
        if (tsAmt > 0.01) {
            float tr = tsAmt * 0.018;
            float asp = texInfo.z;
            float3 tAcc = rgb * 0.20;
            tAcc += srcTex.Sample(linSmp, sampleUv + float2( tr, 0)).rgb * 0.10;
            tAcc += srcTex.Sample(linSmp, sampleUv + float2(-tr, 0)).rgb * 0.10;
            tAcc += srcTex.Sample(linSmp, sampleUv + float2(0,  tr * asp)).rgb * 0.10;
            tAcc += srcTex.Sample(linSmp, sampleUv + float2(0, -tr * asp)).rgb * 0.10;
            tAcc += srcTex.Sample(linSmp, sampleUv + float2( tr * 0.707,  tr * 0.707 * asp)).rgb * 0.10;
            tAcc += srcTex.Sample(linSmp, sampleUv + float2(-tr * 0.707,  tr * 0.707 * asp)).rgb * 0.10;
            tAcc += srcTex.Sample(linSmp, sampleUv + float2( tr * 0.707, -tr * 0.707 * asp)).rgb * 0.10;
            tAcc += srcTex.Sample(linSmp, sampleUv + float2(-tr * 0.707, -tr * 0.707 * asp)).rgb * 0.10;
            rgb = lerp(rgb, saturate(tAcc), saturate(tsAmt * 0.92));
        }
    }

    if (wbParams.z > 0.02) {
        float2 px = float2(texInfo.x, texInfo.y) * 1.3;
        float3 n = srcTex.Sample(linSmp, sampleUv + float2(0, -px.y)).rgb
                 + srcTex.Sample(linSmp, sampleUv + float2(0,  px.y)).rgb
                 + srcTex.Sample(linSmp, sampleUv + float2(-px.x, 0)).rgb
                 + srcTex.Sample(linSmp, sampleUv + float2( px.x, 0)).rgb;
        rgb = saturate(rgb + (rgb - n * 0.25) * (wbParams.z * 1.5));
    }

    if (fxParams.z > 0.01) {
        float off = fxParams.z * 0.009;
        rgb.r = srcTex.Sample(linSmp, sampleUv + float2(off, 0)).r;
        rgb.b = srcTex.Sample(linSmp, sampleUv - float2(off, 0)).b;
    }

    if (fxParams.y > 0.01) {
        float rad = 0.008 + fxParams.y * 0.014;
        float asp = texInfo.z;
        float3 bl = 0;
        bl += max(0, srcTex.Sample(linSmp, sampleUv + float2(rad, 0)).rgb - 0.55);
        bl += max(0, srcTex.Sample(linSmp, sampleUv - float2(rad, 0)).rgb - 0.55);
        bl += max(0, srcTex.Sample(linSmp, sampleUv + float2(0, rad * asp)).rgb - 0.55);
        bl += max(0, srcTex.Sample(linSmp, sampleUv - float2(0, rad * asp)).rgb - 0.55);
        rgb = saturate(rgb + bl * (fxParams.y * 0.45));
    }

    if (fxParams4.x > 0.01) {
        float hal = fxParams4.x;
        float hRad = 0.0045 + hal * 0.011;
        float asp = texInfo.z;
        static const float2 kHalG[8] = {
            float2(1, 0), float2(-1, 0), float2(0, 1), float2(0, -1),
            float2(0.707, 0.707), float2(-0.707, 0.707), float2(0.707, -0.707), float2(-0.707, -0.707)
        };
        float peakSum = 0.0;
        for (int hk = 0; hk < 8; ++hk) {
            float3 hs = srcTex.Sample(linSmp, sampleUv + kHalG[hk] * hRad * float2(1.0, asp)).rgb;
            float hl = dot(hs, float3(0.2126, 0.7152, 0.0722));
            peakSum += max(0.0, hl - 0.82) * 5.55;
        }
        float3 ruby = float3(1.0, 0.24, 0.06) * saturate((peakSum / 8.0) * hal * 1.15);
        rgb = 1.0 - (1.0 - rgb) * (1.0 - ruby);
    }

    if (fxParams4.y > 0.01) {
        float pr = fxParams4.y;
        float2 centered = i.uv - float2(0.5, 0.5);
        float edge = smoothstep(0.28, 0.72, length(centered * float2(1.15, 1.0)));
        if (edge > 0.005) {
            float2 dir = normalize(centered + float2(1e-5, 0.0));
            float disp = edge * pr * 0.014;
            float3 refr;
            refr.r = srcTex.Sample(linSmp, sampleUv + dir * disp).r;
            refr.g = rgb.g;
            refr.b = srcTex.Sample(linSmp, sampleUv - dir * disp).b;
            float3 ghost = srcTex.Sample(linSmp, sampleUv - dir * (edge * pr * 0.032)).rgb;
            rgb = lerp(rgb, refr, saturate(edge * pr * 0.85));
            rgb = 1.0 - (1.0 - rgb) * (1.0 - ghost * (edge * pr * 0.26));
        }
    }

    if (fxParams4.z > 0.01) {
        float af = fxParams4.z;
        float dx = 0.011 + af * 0.022;
        float streak = 0.0;
        for (int ak = -5; ak <= 5; ++ak) {
            if (ak == 0) continue;
            float3 as = srcTex.Sample(linSmp, sampleUv + float2(dx * (float)ak, 0.0)).rgb;
            float al = dot(as, float3(0.2126, 0.7152, 0.0722));
            float w = exp(-abs((float)ak) * 0.34);
            streak += max(0.0, al - 0.80) * 5.0 * w;
        }
        float3 flare = float3(1.0, 0.78, 0.42) * saturate((streak / 5.2) * af * 0.95);
        rgb = 1.0 - (1.0 - rgb) * (1.0 - flare);
    }

    if (fxParams.w > 0.01) {
        float v = fxParams.w;
        float scan = sin(i.uv.y * 620.0 + gainVec.w * 12.0) * 0.5 + 0.5;
        rgb *= (1.0 - v * 0.14 * scan);
    }

    rgb = (rgb - 0.5) * colorParams.y + 0.5 + colorParams.x;
    float luma = dot(rgb, float3(0.2126, 0.7152, 0.0722));
    rgb = lerp(float3(luma, luma, luma), rgb, colorParams.z);
    rgb.r += wbParams.x * 0.08;
    rgb.b -= wbParams.x * 0.08;
    rgb.g -= wbParams.y * 0.06;

    float shW = pow(saturate(1.0 - luma), 2.0);
    float hiW = pow(saturate(luma), 2.0);
    float midW = saturate(1.0 - abs(luma - 0.5) * 2.0);
    rgb += liftVec.xyz * (shW * 0.45) + gammaVec.xyz * (midW * 0.45) + gainVec.xyz * (hiW * 0.45);
    rgb = saturate(rgb);

    if (abs(fxParams4.w) > 0.01) {
        float cMax = max(rgb.r, max(rgb.g, rgb.b));
        float cMin = min(rgb.r, min(rgb.g, rgb.b));
        float chroma = cMax - cMin;
        float densScale = clamp(1.0 - fxParams4.w * chroma * 0.44, 0.42, 1.38);
        rgb = saturate(rgb * densScale);
        float dLuma = dot(rgb, float3(0.2126, 0.7152, 0.0722));
        rgb = saturate(lerp(float3(dLuma, dLuma, dLuma), rgb, 1.0 + fxParams4.w * 0.14));
    }

    if (lutParams.x > 0.5 && lutParams.z > 0.01) {
        float n = lutParams.y;
        float3 coord = (rgb * (n - 1.0) + 0.5) / n;
        float3 graded = lutTex.SampleLevel(linSmp, coord, 0).rgb;
        rgb = lerp(rgb, graded, lutParams.z);
    }

    if (colorParams.w > 0.5) {
        float2 dxy = i.uv - float2(0.5, 0.5);
        float d = min(1.0, length(dxy) / 0.70710678);
        float cs = cos(d * lutParams.w);
        rgb *= (cs * cs * cs * cs);
    }

    int gType = (int)(liftVec.w + 0.5);
    float gOp = gammaVec.w;
    if (gType > 0 && gOp > 0.005) {
        float3 gc = float3(0, 0, 0);
        float ga = 0.0;
        if (gType == 1) { ga = saturate((i.uv.y - 0.45) / 0.55) * 0.92 * gOp; }
        else if (gType == 2) {
            float t = saturate((i.uv.x + i.uv.y) * 0.5);
            gc = lerp(float3(14, 165, 233) / 255.0, float3(242, 140, 40) / 255.0, t);
            ga = 0.42 * gOp;
        } else if (gType == 3) {
            float t = saturate((i.uv.x + i.uv.y) * 0.5);
            gc = (t < 0.55)
                ? lerp(float3(249, 115, 22) / 255.0, float3(236, 72, 153) / 255.0, t / 0.55)
                : lerp(float3(236, 72, 153) / 255.0, float3(15, 23, 42) / 255.0, (t - 0.55) / 0.45);
            ga = ((t < 0.55) ? lerp(0.5, 0.3, t / 0.55) : lerp(0.3, 0.42, (t - 0.55) / 0.45)) * gOp;
        } else if (gType == 4) {
            float d = saturate(length(i.uv - float2(0.2, 0.15)) / 0.9);
            gc = (d < 0.55) ? lerp(float3(255, 190, 118) / 255.0, float3(242, 140, 40) / 255.0, d / 0.55) : float3(242, 140, 40) / 255.0;
            ga = ((d < 0.55) ? lerp(0.65, 0.24, d / 0.55) : lerp(0.24, 0.0, (d - 0.55) / 0.45)) * gOp;
        }
        rgb = lerp(rgb, gc, saturate(ga));
    }

    if (fxParams.x > 0.01) {
        float g = (hash12(i.uv * float2(1920.0, 1080.0) + frac(gainVec.w * 37.13)) - 0.5) * (fxParams.x * 0.22);
        rgb = saturate(rgb + g);
    }

    if (fxParams3.z > 0.01) {
        float of = fxParams3.z;
        float3 sep = float3(
            dot(rgb, float3(0.393, 0.769, 0.189)),
            dot(rgb, float3(0.349, 0.686, 0.168)),
            dot(rgb, float3(0.272, 0.534, 0.131))
        );
        rgb = lerp(rgb, saturate(sep), of * 0.76);
        float fTick = floor(gainVec.w * 24.0);
        rgb *= (1.0 + 0.045 * of * sin(fTick * 1.9 + cos(fTick * 0.7) * 2.1));
        float s1 = hash12(float2(fTick, 1.37));
        float s2 = hash12(float2(fTick, 7.91));
        float scratch = smoothstep(0.0022, 0.0, abs(i.uv.x - s1)) + smoothstep(0.0018, 0.0, abs(i.uv.x - s2)) * 0.7;
        rgb = saturate(rgb + float3(0.95, 0.90, 0.78) * (scratch * 0.28 * of));
        float d = length((i.uv - 0.5) * float2(1.2, 1.0));
        rgb *= saturate(1.0 - smoothstep(0.35, 0.95, d) * 0.62 * of);
    }

    if (fxParams3.w > 0.01) {
        float ll = fxParams3.w;
        float tS = gainVec.w;
        float2 p1 = float2(0.08 + 0.14 * sin(tS * 1.15), 0.28 + 0.22 * cos(tS * 0.85));
        float2 p2 = float2(0.92 - 0.12 * cos(tS * 0.92), 0.68 + 0.18 * sin(tS * 1.05));
        float pulse = 0.78 + 0.22 * sin(tS * 2.4);
        float d1 = saturate(1.0 - length((i.uv - p1) * float2(1.0, 0.78)) / 0.68);
        float d2 = saturate(1.0 - length((i.uv - p2) * float2(1.0, 0.82)) / 0.54);
        float3 leak1 = lerp(float3(0.86, 0.15, 0.15), float3(1.0, 0.88, 0.58), d1) * (d1 * d1 * 0.74 * ll * pulse);
        float3 leak2 = lerp(float3(0.92, 0.28, 0.60), float3(1.0, 0.78, 0.48), d2) * (d2 * d2 * 0.52 * ll);
        float3 leak = saturate(leak1 + leak2);
        rgb = 1.0 - (1.0 - rgb) * (1.0 - leak);
    }

    if (wbParams.w > 0.01) {
        float barH = 0.125 * wbParams.w;
        if (i.uv.y < barH || i.uv.y > (1.0 - barH)) rgb = float3(0, 0, 0);
    }

    return float4(saturate(rgb), 1.0);
}
)";

struct LayerCB {
    float transform0[4];
    float transform1[4];
    float params0[4];
    float params1[4];
    float params2[4];
    float crop[4];
    float color0[4];
    float color1[4];
    float liftVec[4];
    float gammaVec[4];
    float gainVec[4];
    float gradParams[4];
    float fxParams[4];
    float fxParams2[4];
    float chroma0[4];
    float chroma1[4];
    float mask0[4];
    float mask1[4];
    float mask2[4];
    float fxParams3[4];
    float borderParams[4];
    float slowMoParams[4];
    float fxParams4[4];
};

struct GradeCB {
    float lutParams[4];
    float colorParams[4];
    float wbParams[4];
    float liftVec[4];
    float gammaVec[4];
    float gainVec[4];
    float fxParams[4];
    float texInfo[4];
    float fxParams3[4];
    float fxParams4[4];
};

// ── Hardware Zero-Copy D3D11VA/NVDEC Video + WIC GPU Image Loader ────────────
class ClipDecoder {
public:
    ClipSpec spec;
    ComPtr<IMFSourceReader> reader;
    ComPtr<ID3D11Texture2D> gpuNv12;
    ComPtr<ID3D11ShaderResourceView> srvY;
    ComPtr<ID3D11ShaderResourceView> srvUV;
    ComPtr<ID3D11Texture2D> prevGpuNv12;
    ComPtr<ID3D11ShaderResourceView> prevSrvY;
    ComPtr<ID3D11ShaderResourceView> prevSrvUV;
    ComPtr<ID3D11Texture2D> gpuRgba;
    ComPtr<ID3D11ShaderResourceView> srvRgba;
    UINT srcW = 0, srcH = 0;
    UINT texW = 0, texH = 0;
    LONGLONG lastPts100ns = -1;
    LONGLONG prevPts100ns = -1;
    float smoothPrevWeight = 0.0f;
    bool eof = false;
    bool opened = false;

    // FFmpeg RGBA pipe fallback (for .webm VP8/VP9 alpha stickers, GIF, AV1, ProRes, or any non-MF codec)
    HANDLE hPipeRead = nullptr;
    HANDLE hProc = nullptr;
    std::vector<uint8_t> ffFrameBuf;
    int ffCurrentIdx = -1;
    double ffStreamFps = 30.0;
    bool isRgbaStream = false;

    ~ClipDecoder() { close(); }

    static bool readExactPipe(HANDLE h, uint8_t* dst, size_t n) {
        size_t got = 0;
        while (got < n) {
            DWORD r = 0;
            if (!ReadFile(h, dst + got, (DWORD)std::min<size_t>(n - got, 1 << 20), &r, nullptr) || r == 0) {
                return false;
            }
            got += r;
        }
        return true;
    }

    bool openFfmpegRgba(ID3D11Device* dev, const std::string& ffmpegPath, int jobFps) {
        if (opened) return true;
        if (ffmpegPath.empty() || spec.filePath.empty()) return false;

        UINT w = (spec.srcWHint > 0) ? (UINT)spec.srcWHint : 1920u;
        UINT h = (spec.srcHHint > 0) ? (UINT)spec.srcHHint : 1080u;
        double sFps = (spec.srcFpsHint > 0.5 && spec.srcFpsHint <= 240.0)
            ? spec.srcFpsHint
            : (double)std::max(1, jobFps);

        SECURITY_ATTRIBUTES sa = {};
        sa.nLength = sizeof(sa);
        sa.bInheritHandle = TRUE;
        HANDLE hReadTmp = nullptr, hWrite = nullptr;
        if (!CreatePipe(&hReadTmp, &hWrite, &sa, 4 * 1024 * 1024)) return false;
        SetHandleInformation(hReadTmp, HANDLE_FLAG_INHERIT, 0);
        HANDLE hNul = CreateFileW(L"NUL", GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE, &sa, OPEN_EXISTING, 0, nullptr);

        std::string lowCodec = spec.codecHint;
        std::transform(lowCodec.begin(), lowCodec.end(), lowCodec.begin(), [](unsigned char c) { return (char)std::tolower(c); });
        std::string lowPath = spec.filePath;
        std::transform(lowPath.begin(), lowPath.end(), lowPath.begin(), [](unsigned char c) { return (char)std::tolower(c); });
        bool isWebm = (lowPath.size() >= 5 && lowPath.substr(lowPath.size() - 5) == ".webm");

        std::wstring decArg;
        if (lowCodec == "vp9" || (isWebm && lowCodec.empty())) {
            decArg = L" -c:v libvpx-vp9";
        } else if (lowCodec == "vp8") {
            decArg = L" -c:v libvpx";
        }

        std::wstring seekArg;
        if (!spec.isImage && spec.srcStartMs > 50.0) {
            wchar_t sb[64];
            swprintf_s(sb, L" -ss %.4f", spec.srcStartMs / 1000.0);
            seekArg = sb;
        }

        wchar_t fpsBuf[64];
        swprintf_s(fpsBuf, L"%.4f", sFps);

        std::wstring cmd = L"\"" + utf8ToWide(ffmpegPath) +
            L"\" -hide_banner -loglevel error" + decArg + seekArg +
            L" -i \"" + utf8ToWide(spec.filePath) + L"\"";
        if (spec.isImage) {
            cmd += L" -frames:v 1";
        } else {
            cmd += L" -vsync cfr -r " + std::wstring(fpsBuf);
        }
        cmd += L" -vf scale=" + std::to_wstring(w) + L":" + std::to_wstring(h) +
            L" -f rawvideo -pix_fmt rgba -";

        STARTUPINFOW si = {};
        si.cb = sizeof(si);
        si.dwFlags = STARTF_USESTDHANDLES;
        si.hStdOutput = hWrite;
        si.hStdError = hNul ? hNul : hWrite;
        si.hStdInput = nullptr;
        PROCESS_INFORMATION pi = {};
        std::vector<wchar_t> cmdBuf(cmd.begin(), cmd.end());
        cmdBuf.push_back(L'\0');

        BOOL ok = CreateProcessW(nullptr, cmdBuf.data(), nullptr, nullptr, TRUE, CREATE_NO_WINDOW, nullptr, nullptr, &si, &pi);
        CloseHandle(hWrite);
        if (hNul) CloseHandle(hNul);
        if (!ok) {
            fprintf(stderr, "WARN: CLIP FFmpeg RGBA pipe CreateProcess failed (err=%lu) for %s\n", GetLastError(), spec.filePath.c_str());
            CloseHandle(hReadTmp);
            return false;
        }
        CloseHandle(pi.hThread);
        hProc = pi.hProcess;
        hPipeRead = hReadTmp;

        D3D11_TEXTURE2D_DESC td = {};
        td.Width = w;
        td.Height = h;
        td.MipLevels = 1;
        td.ArraySize = 1;
        td.Format = DXGI_FORMAT_R8G8B8A8_UNORM;
        td.SampleDesc.Count = 1;
        td.Usage = D3D11_USAGE_DEFAULT;
        td.BindFlags = D3D11_BIND_SHADER_RESOURCE;
        if (FAILED(dev->CreateTexture2D(&td, nullptr, &gpuRgba)) ||
            FAILED(dev->CreateShaderResourceView(gpuRgba.Get(), nullptr, &srvRgba))) {
            close();
            return false;
        }

        ffFrameBuf.resize((size_t)w * (size_t)h * 4);
        srcW = texW = w;
        srcH = texH = h;
        ffStreamFps = sFps;
        ffCurrentIdx = -1;
        isRgbaStream = true;
        opened = true;
        eof = false;
        return true;
    }

    bool openImage(ID3D11Device* dev, IWICImagingFactory* wic) {
        if (opened) return srvRgba != nullptr;
        if (!wic) return false;
        std::wstring wpath = utf8ToWide(spec.filePath);
        ComPtr<IWICBitmapDecoder> dec;
        if (FAILED(wic->CreateDecoderFromFilename(wpath.c_str(), nullptr, GENERIC_READ, WICDecodeMetadataCacheOnDemand, &dec))) {
            return false;
        }
        ComPtr<IWICBitmapFrameDecode> frame;
        if (FAILED(dec->GetFrame(0, &frame))) return false;
        ComPtr<IWICFormatConverter> conv;
        if (FAILED(wic->CreateFormatConverter(&conv))) return false;
        if (FAILED(conv->Initialize(frame.Get(), GUID_WICPixelFormat32bppRGBA, WICBitmapDitherTypeNone, nullptr, 0.0, WICBitmapPaletteTypeCustom))) {
            return false;
        }
        UINT w = 0, h = 0;
        conv->GetSize(&w, &h);
        if (w == 0 || h == 0) return false;
        std::vector<uint8_t> pixels((size_t)w * h * 4);
        if (FAILED(conv->CopyPixels(nullptr, w * 4, (UINT)pixels.size(), pixels.data()))) return false;

        D3D11_TEXTURE2D_DESC td = {};
        td.Width = w;
        td.Height = h;
        td.MipLevels = 1;
        td.ArraySize = 1;
        td.Format = DXGI_FORMAT_R8G8B8A8_UNORM;
        td.SampleDesc.Count = 1;
        td.Usage = D3D11_USAGE_IMMUTABLE;
        td.BindFlags = D3D11_BIND_SHADER_RESOURCE;
        D3D11_SUBRESOURCE_DATA init = {};
        init.pSysMem = pixels.data();
        init.SysMemPitch = w * 4;
        if (FAILED(dev->CreateTexture2D(&td, &init, &gpuRgba))) return false;
        if (FAILED(dev->CreateShaderResourceView(gpuRgba.Get(), nullptr, &srvRgba))) return false;

        srcW = texW = w;
        srcH = texH = h;
        opened = true;
        return true;
    }

    void updateVisibleSize(IMFMediaType* mt) {
        if (!mt) return;
        MFVideoArea area = {};
        UINT32 cb = 0;
        if (SUCCEEDED(mt->GetBlob(MF_MT_MINIMUM_DISPLAY_APERTURE, (UINT8*)&area, sizeof(area), &cb)) &&
            cb == sizeof(area) && area.Area.cx > 0 && area.Area.cy > 0) {
            srcW = (UINT)area.Area.cx;
            srcH = (UINT)area.Area.cy;
            return;
        }
        if (SUCCEEDED(mt->GetBlob(MF_MT_GEOMETRIC_APERTURE, (UINT8*)&area, sizeof(area), &cb)) &&
            cb == sizeof(area) && area.Area.cx > 0 && area.Area.cy > 0) {
            srcW = (UINT)area.Area.cx;
            srcH = (UINT)area.Area.cy;
            return;
        }
        UINT nw = 0, nh = 0;
        if (SUCCEEDED(MFGetAttributeSize(mt, MF_MT_FRAME_SIZE, &nw, &nh)) && nw > 0 && nh > 0) {
            srcW = nw;
            srcH = nh;
        }
    }

    bool open(ID3D11Device* dev, IMFDXGIDeviceManager* dxgiMgr, IWICImagingFactory* wic, const std::string& ffmpegPath, int jobFps) {
        if (opened) return true;
        if (spec.isImage) {
            if (openImage(dev, wic)) return true;
            return openFfmpegRgba(dev, ffmpegPath, jobFps);
        }
        if (spec.forceFfmpegPipe) {
            return openFfmpegRgba(dev, ffmpegPath, jobFps);
        }

        ComPtr<IMFAttributes> attrs;
        if (FAILED(MFCreateAttributes(&attrs, 4))) return openFfmpegRgba(dev, ffmpegPath, jobFps);
        attrs->SetUnknown(MF_SOURCE_READER_D3D_MANAGER, dxgiMgr);
        attrs->SetUINT32(MF_READWRITE_ENABLE_HARDWARE_TRANSFORMS, TRUE);
        attrs->SetUINT32(MF_SOURCE_READER_DISABLE_DXVA, FALSE);

        std::wstring wpath = utf8ToWide(spec.filePath);
        if (FAILED(MFCreateSourceReaderFromURL(wpath.c_str(), attrs.Get(), &reader))) {
            return openFfmpegRgba(dev, ffmpegPath, jobFps);
        }
        reader->SetStreamSelection(MF_SOURCE_READER_ALL_STREAMS, FALSE);
        reader->SetStreamSelection(MF_SOURCE_READER_FIRST_VIDEO_STREAM, TRUE);

        ComPtr<IMFMediaType> outType;
        MFCreateMediaType(&outType);
        outType->SetGUID(MF_MT_MAJOR_TYPE, MFMediaType_Video);
        outType->SetGUID(MF_MT_SUBTYPE, MFVideoFormat_NV12);
        if (FAILED(reader->SetCurrentMediaType(MF_SOURCE_READER_FIRST_VIDEO_STREAM, nullptr, outType.Get()))) {
            reader.Reset();
            return openFfmpegRgba(dev, ffmpegPath, jobFps);
        }

        ComPtr<IMFMediaType> curType;
        if (SUCCEEDED(reader->GetCurrentMediaType(MF_SOURCE_READER_FIRST_VIDEO_STREAM, &curType))) {
            updateVisibleSize(curType.Get());
        }
        if (srcW == 0 || srcH == 0) { srcW = 1920; srcH = 1080; }

        if (spec.srcStartMs > 50.0) {
            PROPVARIANT var;
            PropVariantInit(&var);
            var.vt = VT_I8;
            var.hVal.QuadPart = (LONGLONG)(spec.srcStartMs * 10000.0);
            reader->SetCurrentPosition(GUID_NULL, var);
            PropVariantClear(&var);
        }

        opened = true;
        eof = false;
        lastPts100ns = -1;
        return true;
    }

    void close() {
        if (hPipeRead) { CloseHandle(hPipeRead); hPipeRead = nullptr; }
        if (hProc) {
            TerminateProcess(hProc, 0);
            WaitForSingleObject(hProc, 500);
            CloseHandle(hProc);
            hProc = nullptr;
        }
        ffFrameBuf.clear();
        ffCurrentIdx = -1;
        isRgbaStream = false;
        srvY.Reset();
        srvUV.Reset();
        gpuNv12.Reset();
        prevSrvY.Reset();
        prevSrvUV.Reset();
        prevGpuNv12.Reset();
        srvRgba.Reset();
        gpuRgba.Reset();
        reader.Reset();
        opened = false;
        eof = false;
        lastPts100ns = -1;
        prevPts100ns = -1;
        smoothPrevWeight = 0.0f;
    }

    bool ensureNv12CopyTarget(ID3D11Device* dev, UINT w, UINT h) {
        if (gpuNv12 && texW == w && texH == h && (!spec.smoothSlowMo || prevGpuNv12)) return true;
        srvY.Reset();
        srvUV.Reset();
        gpuNv12.Reset();
        prevSrvY.Reset();
        prevSrvUV.Reset();
        prevGpuNv12.Reset();
        prevPts100ns = -1;
        smoothPrevWeight = 0.0f;
        D3D11_TEXTURE2D_DESC td = {};
        td.Width = w;
        td.Height = h;
        td.MipLevels = 1;
        td.ArraySize = 1;
        td.Format = DXGI_FORMAT_NV12;
        td.SampleDesc.Count = 1;
        td.Usage = D3D11_USAGE_DEFAULT;
        td.BindFlags = D3D11_BIND_SHADER_RESOURCE;
        if (FAILED(dev->CreateTexture2D(&td, nullptr, &gpuNv12))) return false;

        D3D11_SHADER_RESOURCE_VIEW_DESC yDesc = {};
        yDesc.Format = DXGI_FORMAT_R8_UNORM;
        yDesc.ViewDimension = D3D11_SRV_DIMENSION_TEXTURE2D;
        yDesc.Texture2D.MipLevels = 1;
        if (FAILED(dev->CreateShaderResourceView(gpuNv12.Get(), &yDesc, &srvY))) return false;

        D3D11_SHADER_RESOURCE_VIEW_DESC uvDesc = {};
        uvDesc.Format = DXGI_FORMAT_R8G8_UNORM;
        uvDesc.ViewDimension = D3D11_SRV_DIMENSION_TEXTURE2D;
        uvDesc.Texture2D.MipLevels = 1;
        if (FAILED(dev->CreateShaderResourceView(gpuNv12.Get(), &uvDesc, &srvUV))) return false;

        if (spec.smoothSlowMo) {
            if (FAILED(dev->CreateTexture2D(&td, nullptr, &prevGpuNv12))) return false;
            if (FAILED(dev->CreateShaderResourceView(prevGpuNv12.Get(), &yDesc, &prevSrvY))) return false;
            if (FAILED(dev->CreateShaderResourceView(prevGpuNv12.Get(), &uvDesc, &prevSrvUV))) return false;
        }

        texW = w;
        texH = h;
        return true;
    }

    bool advanceTo(ID3D11Device* dev, ID3D11DeviceContext* ctx, double targetSrcMs) {
        smoothPrevWeight = 0.0f;
        if (isRgbaStream) {
            if (!opened || !gpuRgba || !srvRgba) return false;
            int targetIdx = spec.isImage
                ? 0
                : std::max(0, (int)std::floor(std::max(0.0, targetSrcMs - spec.srcStartMs) * ffStreamFps / 1000.0 + 1e-4));
            bool uploaded = false;
            while (!eof && hPipeRead && ffCurrentIdx < targetIdx) {
                if (!readExactPipe(hPipeRead, ffFrameBuf.data(), ffFrameBuf.size())) {
                    eof = true;
                    break;
                }
                ffCurrentIdx++;
                uploaded = true;
            }
            if (uploaded && gpuRgba) {
                ctx->UpdateSubresource(gpuRgba.Get(), 0, nullptr, ffFrameBuf.data(), srcW * 4, 0);
            }
            return srvRgba != nullptr && ffCurrentIdx >= 0;
        }
        if (spec.isImage) return srvRgba != nullptr;
        if (!opened || !reader) return false;
        LONGLONG target100ns = (LONGLONG)(targetSrcMs * 10000.0);
        const bool blendSlow = spec.smoothSlowMo && (spec.speed < 0.98 || spec.speedCurve != "none");
        while (!eof && (lastPts100ns < 0 || (blendSlow ? (lastPts100ns < target100ns) : (lastPts100ns + 80000 < target100ns)))) {
            DWORD flags = 0;
            LONGLONG pts = 0;
            ComPtr<IMFSample> sample;
            HRESULT hr = reader->ReadSample(MF_SOURCE_READER_FIRST_VIDEO_STREAM, 0, nullptr, &flags, &pts, &sample);
            if (FAILED(hr) || (flags & MF_SOURCE_READERF_ENDOFSTREAM)) {
                eof = true;
                break;
            }
            if (flags & MF_SOURCE_READERF_CURRENTMEDIATYPECHANGED) {
                ComPtr<IMFMediaType> curType;
                if (SUCCEEDED(reader->GetCurrentMediaType(MF_SOURCE_READER_FIRST_VIDEO_STREAM, &curType))) {
                    updateVisibleSize(curType.Get());
                }
            }
            if (!sample) continue;

            ComPtr<IMFMediaBuffer> buf;
            if (FAILED(sample->GetBufferByIndex(0, &buf)) || !buf) continue;

            ComPtr<IMFDXGIBuffer> dxgiBuf;
            if (SUCCEEDED(buf.As(&dxgiBuf))) {
                ComPtr<ID3D11Texture2D> decTex;
                UINT subIdx = 0;
                if (SUCCEEDED(dxgiBuf->GetResource(IID_PPV_ARGS(&decTex))) &&
                    SUCCEEDED(dxgiBuf->GetSubresourceIndex(&subIdx)) && decTex) {
                    D3D11_TEXTURE2D_DESC d = {};
                    decTex->GetDesc(&d);
                    if (ensureNv12CopyTarget(dev, d.Width, d.Height)) {
                        if (blendSlow && lastPts100ns >= 0 && prevGpuNv12) {
                            ctx->CopyResource(prevGpuNv12.Get(), gpuNv12.Get());
                            prevPts100ns = lastPts100ns;
                        }
                        ctx->CopySubresourceRegion(gpuNv12.Get(), 0, 0, 0, 0, decTex.Get(), subIdx, nullptr);
                        lastPts100ns = pts;
                    }
                }
            } else {
                BYTE* ptr = nullptr;
                DWORD maxLen = 0, curLen = 0;
                if (SUCCEEDED(buf->Lock(&ptr, &maxLen, &curLen)) && ptr) {
                    if (ensureNv12CopyTarget(dev, srcW, srcH)) {
                        if (blendSlow && lastPts100ns >= 0 && prevGpuNv12) {
                            ctx->CopyResource(prevGpuNv12.Get(), gpuNv12.Get());
                            prevPts100ns = lastPts100ns;
                        }
                        ctx->UpdateSubresource(gpuNv12.Get(), 0, nullptr, ptr, srcW, 0);
                        lastPts100ns = pts;
                    }
                    buf->Unlock();
                }
            }
        }
        if (blendSlow && prevGpuNv12 && prevPts100ns >= 0 && lastPts100ns > prevPts100ns && target100ns >= prevPts100ns && target100ns <= lastPts100ns) {
            double span = (double)(lastPts100ns - prevPts100ns);
            if (span > 1000.0 && span < 5000000.0) {
                double fracCurr = std::clamp((double)(target100ns - prevPts100ns) / span, 0.0, 1.0);
                smoothPrevWeight = (float)(1.0 - fracCurr);
            }
        }
        return gpuNv12 != nullptr;
    }
};

// Simple straight-alpha RGBA overlay shader (composites pre-rendered Canvas2D motion title overlays in VRAM)
static const char* HLSL_OVERLAY_PS = R"(
Texture2D<float4> ovTex : register(t0);
SamplerState      linSmp : register(s0);
struct VSOut { float4 pos : SV_POSITION; float2 uv : TEXCOORD0; };
float4 mainPS(VSOut i) : SV_TARGET {
    return ovTex.Sample(linSmp, i.uv);
}
)";

#pragma pack(push, 1)
struct SdctHeader {
    char magic[4];      // "SDCT"
    uint32_t version;   // 1
    uint32_t canvasW;
    uint32_t canvasH;
    uint32_t fps;
    uint32_t totalFrames;
    uint32_t entryCount;
    uint32_t reserved;
    uint64_t indexOffset;
};
struct SdctEntry {
    uint32_t startFrame;
    uint32_t endFrame;
    uint32_t cropX;
    uint32_t cropY;
    uint32_t cropW;
    uint32_t cropH;
    uint32_t compBytes;
    uint32_t reserved;
    uint64_t dataOffset;
};
#pragma pack(pop)

static bool decodeSdctZeroRle(const uint8_t* comp, size_t compBytes, size_t pixelCount, uint8_t* outRgba) {
    size_t inPos = 0;
    size_t pxOut = 0;
    while (pxOut < pixelCount) {
        if (inPos + 2 > compBytes) return false;
        uint16_t hdr = (uint16_t)comp[inPos] | ((uint16_t)comp[inPos + 1] << 8);
        inPos += 2;
        size_t count = (size_t)(hdr & 0x7FFF) + 1;
        if (pxOut + count > pixelCount) return false;
        if ((hdr & 0x8000) == 0) {
            memset(outRgba + pxOut * 4, 0, count * 4);
        } else {
            size_t byteLen = count * 4;
            if (inPos + byteLen > compBytes) return false;
            memcpy(outRgba + pxOut * 4, comp + inPos, byteLen);
            inPos += byteLen;
        }
        pxOut += count;
    }
    return pxOut == pixelCount;
}

class RgbaOverlayPipe {
public:
    RgbaOverlaySpec spec;
    HANDLE hPipeRead = nullptr;
    HANDLE hProc = nullptr;
    ComPtr<ID3D11Texture2D> tex;
    ComPtr<ID3D11ShaderResourceView> srv;
    std::vector<uint8_t> frameBuf;
    std::vector<uint8_t> cropBuf;
    std::vector<uint8_t> sdctData;
    std::vector<SdctEntry> sdctEntries;
    uint32_t sdctCanvasW = 0;
    uint32_t sdctCanvasH = 0;
    uint32_t sdctTotalFrames = 0;
    int currentIdx = -1;
    int currentEntryIdx = -1;
    uint32_t prevX = 0, prevY = 0, prevW = 0, prevH = 0;
    bool hasDirtyPrev = false;
    bool hasNonEmptyCurrent = false;
    bool isSdct = false;
    bool opened = false;
    bool eof = false;

    ~RgbaOverlayPipe() { close(); }

    bool openSdct(ID3D11Device* dev) {
        std::wstring wpath = utf8ToWide(spec.mkvPath);
        HANDLE hFile = CreateFileW(wpath.c_str(), GENERIC_READ, FILE_SHARE_READ, nullptr, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, nullptr);
        if (hFile == INVALID_HANDLE_VALUE) return false;

        LARGE_INTEGER fileSizeLi = {};
        if (!GetFileSizeEx(hFile, &fileSizeLi) || fileSizeLi.QuadPart < (LONGLONG)sizeof(SdctHeader)) {
            CloseHandle(hFile);
            return false;
        }
        char magic[4] = {};
        DWORD nRead = 0;
        if (!ReadFile(hFile, magic, 4, &nRead, nullptr) || nRead != 4 || memcmp(magic, "SDCT", 4) != 0) {
            CloseHandle(hFile);
            return false;
        }

        // Load entire compact .sdctitle pack (typically 5-30 MB) into RAM — ZERO ffmpeg child processes!
        size_t totalBytes = (size_t)fileSizeLi.QuadPart;
        sdctData.resize(totalBytes);
        memcpy(sdctData.data(), magic, 4);
        size_t got = 4;
        while (got < totalBytes) {
            DWORD chunk = (DWORD)std::min<size_t>(totalBytes - got, 8 * 1024 * 1024);
            DWORD n = 0;
            if (!ReadFile(hFile, sdctData.data() + got, chunk, &n, nullptr) || n == 0) break;
            got += n;
        }
        CloseHandle(hFile);
        if (got != totalBytes) {
            sdctData.clear();
            return false;
        }

        SdctHeader hdr = {};
        memcpy(&hdr, sdctData.data(), sizeof(SdctHeader));
        if (hdr.version != 1 || hdr.canvasW == 0 || hdr.canvasH == 0 ||
            hdr.indexOffset + (uint64_t)hdr.entryCount * sizeof(SdctEntry) > totalBytes) {
            sdctData.clear();
            return false;
        }

        sdctEntries.resize(hdr.entryCount);
        if (hdr.entryCount > 0) {
            memcpy(sdctEntries.data(), sdctData.data() + hdr.indexOffset, (size_t)hdr.entryCount * sizeof(SdctEntry));
        }
        sdctCanvasW = hdr.canvasW;
        sdctCanvasH = hdr.canvasH;
        sdctTotalFrames = hdr.totalFrames;

        frameBuf.assign((size_t)sdctCanvasW * (size_t)sdctCanvasH * 4, 0);
        D3D11_TEXTURE2D_DESC td = {};
        td.Width = sdctCanvasW;
        td.Height = sdctCanvasH;
        td.MipLevels = 1;
        td.ArraySize = 1;
        td.Format = DXGI_FORMAT_R8G8B8A8_UNORM;
        td.SampleDesc.Count = 1;
        td.Usage = D3D11_USAGE_DEFAULT;
        td.BindFlags = D3D11_BIND_SHADER_RESOURCE;
        D3D11_SUBRESOURCE_DATA init = {};
        init.pSysMem = frameBuf.data();
        init.SysMemPitch = sdctCanvasW * 4;
        if (FAILED(dev->CreateTexture2D(&td, &init, &tex)) ||
            FAILED(dev->CreateShaderResourceView(tex.Get(), nullptr, &srv))) {
            close();
            return false;
        }

        isSdct = true;
        opened = true;
        eof = false;
        currentIdx = -1;
        currentEntryIdx = -1;
        hasDirtyPrev = false;
        hasNonEmptyCurrent = false;
        prevX = prevY = prevW = prevH = 0;
        return true;
    }

    bool open(ID3D11Device* dev) {
        if (opened) return true;
        if (spec.w <= 0 || spec.h <= 0 || spec.mkvPath.empty()) return false;

        // Fast Path: native zero-FFmpeg .sdctitle binary pack
        if (openSdct(dev)) return true;

        if (spec.ffmpegPath.empty()) return false;

        SECURITY_ATTRIBUTES sa = {};
        sa.nLength = sizeof(sa);
        sa.bInheritHandle = TRUE;
        HANDLE hReadTmp = nullptr, hWrite = nullptr;
        if (!CreatePipe(&hReadTmp, &hWrite, &sa, 4 * 1024 * 1024)) return false;
        SetHandleInformation(hReadTmp, HANDLE_FLAG_INHERIT, 0);

        HANDLE hNul = CreateFileW(L"NUL", GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE, &sa, OPEN_EXISTING, 0, nullptr);

        std::wstring cmd = L"\"" + utf8ToWide(spec.ffmpegPath) +
            L"\" -hide_banner -loglevel error -i \"" + utf8ToWide(spec.mkvPath) +
            L"\" -vf scale=" + std::to_wstring(spec.w) + L":" + std::to_wstring(spec.h) +
            L" -r " + std::to_wstring(std::max(1, spec.fps)) +
            L" -f rawvideo -pix_fmt rgba -";

        STARTUPINFOW si = {};
        si.cb = sizeof(si);
        si.dwFlags = STARTF_USESTDHANDLES;
        si.hStdOutput = hWrite;
        si.hStdError = hNul ? hNul : hWrite;
        si.hStdInput = nullptr;
        PROCESS_INFORMATION pi = {};
        std::vector<wchar_t> cmdBuf(cmd.begin(), cmd.end());
        cmdBuf.push_back(L'\0');

        BOOL ok = CreateProcessW(nullptr, cmdBuf.data(), nullptr, nullptr, TRUE, CREATE_NO_WINDOW, nullptr, nullptr, &si, &pi);
        CloseHandle(hWrite);
        if (hNul) CloseHandle(hNul);
        if (!ok) {
            fprintf(stderr, "WARN: OVERLAY_RGBA CreateProcess failed (err=%lu)\n", GetLastError());
            CloseHandle(hReadTmp);
            return false;
        }
        CloseHandle(pi.hThread);
        hProc = pi.hProcess;
        hPipeRead = hReadTmp;

        D3D11_TEXTURE2D_DESC td = {};
        td.Width = (UINT)spec.w;
        td.Height = (UINT)spec.h;
        td.MipLevels = 1;
        td.ArraySize = 1;
        td.Format = DXGI_FORMAT_R8G8B8A8_UNORM;
        td.SampleDesc.Count = 1;
        td.Usage = D3D11_USAGE_DEFAULT;
        td.BindFlags = D3D11_BIND_SHADER_RESOURCE;
        if (FAILED(dev->CreateTexture2D(&td, nullptr, &tex)) ||
            FAILED(dev->CreateShaderResourceView(tex.Get(), nullptr, &srv))) {
            close();
            return false;
        }
        frameBuf.resize((size_t)spec.w * (size_t)spec.h * 4);
        currentIdx = -1;
        eof = false;
        isSdct = false;
        opened = true;
        return true;
    }

    void close() {
        if (hPipeRead) { CloseHandle(hPipeRead); hPipeRead = nullptr; }
        if (hProc) {
            TerminateProcess(hProc, 0);
            WaitForSingleObject(hProc, 500);
            CloseHandle(hProc);
            hProc = nullptr;
        }
        srv.Reset();
        tex.Reset();
        frameBuf.clear();
        frameBuf.shrink_to_fit();
        cropBuf.clear();
        cropBuf.shrink_to_fit();
        sdctData.clear();
        sdctData.shrink_to_fit();
        sdctEntries.clear();
        sdctEntries.shrink_to_fit();
        opened = false;
        isSdct = false;
        eof = false;
        currentIdx = -1;
        currentEntryIdx = -1;
        hasDirtyPrev = false;
        hasNonEmptyCurrent = false;
    }

    bool advanceTo(ID3D11DeviceContext* ctx, int targetIdx) {
        if (!opened) return false;

        if (isSdct) {
            if (sdctEntries.empty() || sdctTotalFrames == 0 || !tex || !srv) return false;
            uint32_t clamped = (uint32_t)std::clamp(targetIdx, 0, (int)sdctTotalFrames - 1);

            // 1. Static hold O(1) fast path: entry unchanged -> ZERO CPU decode & ZERO PCIe upload!
            if (currentEntryIdx >= 0 && currentEntryIdx < (int)sdctEntries.size()) {
                const auto& cur = sdctEntries[currentEntryIdx];
                if (clamped >= cur.startFrame && clamped < cur.endFrame) {
                    return hasNonEmptyCurrent;
                }
            }

            // 2. Locate target entry (sequential check first, then binary search)
            int ei = -1;
            if (currentEntryIdx + 1 >= 0 && currentEntryIdx + 1 < (int)sdctEntries.size()) {
                const auto& nxt = sdctEntries[currentEntryIdx + 1];
                if (clamped >= nxt.startFrame && clamped < nxt.endFrame) ei = currentEntryIdx + 1;
            }
            if (ei < 0) {
                auto it = std::upper_bound(sdctEntries.begin(), sdctEntries.end(), clamped,
                    [](uint32_t f, const SdctEntry& e) { return f < e.endFrame; });
                if (it != sdctEntries.end() && clamped >= it->startFrame && clamped < it->endFrame) {
                    ei = (int)(it - sdctEntries.begin());
                }
            }
            if (ei < 0) return false;

            const auto& e = sdctEntries[ei];
            currentEntryIdx = ei;
            if (e.cropW == 0 || e.cropH == 0 || e.compBytes == 0) {
                hasNonEmptyCurrent = false;
                return false;
            }
            if (e.cropX + e.cropW > sdctCanvasW || e.cropY + e.cropH > sdctCanvasH ||
                e.dataOffset + e.compBytes > sdctData.size()) {
                hasNonEmptyCurrent = false;
                return false;
            }

            const size_t rowPitch = (size_t)sdctCanvasW * 4;
            if (hasDirtyPrev && prevW > 0 && prevH > 0) {
                for (uint32_t r = 0; r < prevH; ++r) {
                    memset(frameBuf.data() + (size_t)(prevY + r) * rowPitch + (size_t)prevX * 4, 0, (size_t)prevW * 4);
                }
            }

            size_t cropPx = (size_t)e.cropW * (size_t)e.cropH;
            if (cropBuf.size() < cropPx * 4) cropBuf.resize(cropPx * 4);
            if (!decodeSdctZeroRle(sdctData.data() + e.dataOffset, e.compBytes, cropPx, cropBuf.data())) {
                hasNonEmptyCurrent = false;
                return false;
            }

            const size_t cropStride = (size_t)e.cropW * 4;
            for (uint32_t r = 0; r < e.cropH; ++r) {
                memcpy(
                    frameBuf.data() + (size_t)(e.cropY + r) * rowPitch + (size_t)e.cropX * 4,
                    cropBuf.data() + (size_t)r * cropStride,
                    cropStride
                );
            }

            uint32_t uX0 = e.cropX;
            uint32_t uY0 = e.cropY;
            uint32_t uX1 = e.cropX + e.cropW;
            uint32_t uY1 = e.cropY + e.cropH;
            if (hasDirtyPrev && prevW > 0 && prevH > 0) {
                uX0 = std::min(uX0, prevX);
                uY0 = std::min(uY0, prevY);
                uX1 = std::max(uX1, prevX + prevW);
                uY1 = std::max(uY1, prevY + prevH);
            }

            D3D11_BOX box = {};
            box.left = uX0;
            box.top = uY0;
            box.front = 0;
            box.right = uX1;
            box.bottom = uY1;
            box.back = 1;
            ctx->UpdateSubresource(
                tex.Get(),
                0,
                &box,
                frameBuf.data() + (size_t)uY0 * rowPitch + (size_t)uX0 * 4,
                (UINT)rowPitch,
                0
            );

            prevX = e.cropX;
            prevY = e.cropY;
            prevW = e.cropW;
            prevH = e.cropH;
            hasDirtyPrev = true;
            hasNonEmptyCurrent = true;
            return true;
        }

        if (!hPipeRead) return false;
        bool updated = false;
        while (!eof && currentIdx < targetIdx) {
            size_t need = frameBuf.size();
            size_t got = 0;
            while (got < need) {
                DWORD n = 0;
                DWORD chunk = (DWORD)std::min<size_t>(need - got, 1024 * 1024);
                if (!ReadFile(hPipeRead, frameBuf.data() + got, chunk, &n, nullptr) || n == 0) {
                    eof = true;
                    break;
                }
                got += n;
            }
            if (got == need) {
                ++currentIdx;
                updated = true;
            } else {
                eof = true;
                break;
            }
        }
        if (updated && tex) {
            ctx->UpdateSubresource(tex.Get(), 0, nullptr, frameBuf.data(), (UINT)(spec.w * 4), 0);
        }
        return currentIdx >= 0 && srv != nullptr;
    }
};

struct CachedLut {
    ComPtr<ID3D11Texture3D> tex;
    ComPtr<ID3D11ShaderResourceView> srv;
    int size = 0;
};

static bool loadCubeLutTexture3D(
    ID3D11Device* dev,
    const std::string& lutPath,
    CachedLut& out
) {
    out.size = 0;
    if (lutPath.empty()) return false;
    std::ifstream in(lutPath);
    if (!in.is_open()) return false;

    int size = 0;
    std::vector<float> vals;
    std::string line;
    while (std::getline(in, line)) {
        if (!line.empty() && line.back() == '\r') line.pop_back();
        size_t s = line.find_first_not_of(" \t");
        if (s == std::string::npos || line[s] == '#') continue;
        std::string t = line.substr(s);
        if (t.rfind("LUT_3D_SIZE", 0) == 0) {
            size = std::stoi(t.substr(11));
            vals.reserve((size_t)size * size * size * 3);
            continue;
        }
        if (t[0] == '-' || t[0] == '+' || t[0] == '.' || (t[0] >= '0' && t[0] <= '9')) {
            float r = 0, g = 0, b = 0;
            if (sscanf_s(t.c_str(), "%f %f %f", &r, &g, &b) == 3) {
                vals.push_back(r);
                vals.push_back(g);
                vals.push_back(b);
            }
        }
    }
    if (size < 2 || size > 65 || (int)vals.size() != size * size * size * 3) return false;

    std::vector<uint16_t> texData((size_t)size * size * size * 4);
    for (size_t i = 0, j = 0; i < vals.size(); i += 3, j += 4) {
        texData[j + 0] = (uint16_t)std::clamp((int)std::lround(vals[i + 0] * 65535.0f), 0, 65535);
        texData[j + 1] = (uint16_t)std::clamp((int)std::lround(vals[i + 1] * 65535.0f), 0, 65535);
        texData[j + 2] = (uint16_t)std::clamp((int)std::lround(vals[i + 2] * 65535.0f), 0, 65535);
        texData[j + 3] = 65535;
    }

    D3D11_TEXTURE3D_DESC d = {};
    d.Width = size;
    d.Height = size;
    d.Depth = size;
    d.MipLevels = 1;
    d.Format = DXGI_FORMAT_R16G16B16A16_UNORM;
    d.Usage = D3D11_USAGE_IMMUTABLE;
    d.BindFlags = D3D11_BIND_SHADER_RESOURCE;

    D3D11_SUBRESOURCE_DATA init = {};
    init.pSysMem = texData.data();
    init.SysMemPitch = size * 8;
    init.SysMemSlicePitch = size * size * 8;

    if (FAILED(dev->CreateTexture3D(&d, &init, &out.tex))) return false;
    if (FAILED(dev->CreateShaderResourceView(out.tex.Get(), nullptr, &out.srv))) return false;
    out.size = size;
    return true;
}

static bool compileShader(const char* src, const char* entry, const char* target, ComPtr<ID3DBlob>& outBlob) {
    ComPtr<ID3DBlob> err;
    HRESULT hr = D3DCompile(src, strlen(src), nullptr, nullptr, nullptr, entry, target, D3DCOMPILE_OPTIMIZATION_LEVEL3, 0, &outBlob, &err);
    if (FAILED(hr)) {
        if (err) fprintf(stderr, "HLSL ERROR: %s\n", (const char*)err->GetBufferPointer());
        return false;
    }
    return true;
}

static ULONG getRefCount(IUnknown* p) {
    if (!p) return 0;
    p->AddRef();
    return p->Release();
}

static int runRender(const RenderJob& job) {
    // 1. Pick discrete NVIDIA / highest-VRAM hardware GPU adapter
    ComPtr<IDXGIFactory1> factory;
    if (FAILED(CreateDXGIFactory1(IID_PPV_ARGS(&factory)))) {
        fprintf(stderr, "ERROR: CreateDXGIFactory1 failed\n");
        return 3;
    }
    ComPtr<IDXGIAdapter1> bestAdapter;
    SIZE_T bestVram = 0;
    bool foundNvidia = false;
    for (UINT i = 0;; ++i) {
        ComPtr<IDXGIAdapter1> ad;
        if (factory->EnumAdapters1(i, &ad) == DXGI_ERROR_NOT_FOUND) break;
        DXGI_ADAPTER_DESC1 desc = {};
        ad->GetDesc1(&desc);
        if (desc.Flags & DXGI_ADAPTER_FLAG_SOFTWARE) continue;
        bool isNvidia = (desc.VendorId == 0x10DE);
        if ((isNvidia && !foundNvidia) || (isNvidia == foundNvidia && desc.DedicatedVideoMemory > bestVram)) {
            bestAdapter = ad;
            bestVram = desc.DedicatedVideoMemory;
            foundNvidia = isNvidia;
        }
    }
    if (!bestAdapter) {
        fprintf(stderr, "ERROR: No hardware DXGI GPU adapter found\n");
        return 4;
    }
    DXGI_ADAPTER_DESC1 chosenDesc = {};
    bestAdapter->GetDesc1(&chosenDesc);
    fprintf(stderr, "GPU_ENGINE|D3D11+MF Zero-Copy v2|%ls|%lluMB\n",
        chosenDesc.Description, (unsigned long long)(chosenDesc.DedicatedVideoMemory / (1024 * 1024)));
    fflush(stderr);

    // 2. Create D3D11 Device + WIC Factory + DXGI Device Manager
    D3D_FEATURE_LEVEL flOut;
    D3D_FEATURE_LEVEL fls[] = { D3D_FEATURE_LEVEL_11_1, D3D_FEATURE_LEVEL_11_0 };
    ComPtr<ID3D11Device> dev;
    ComPtr<ID3D11DeviceContext> ctx;
    UINT flags = D3D11_CREATE_DEVICE_VIDEO_SUPPORT | D3D11_CREATE_DEVICE_BGRA_SUPPORT;
    if (FAILED(D3D11CreateDevice(bestAdapter.Get(), D3D_DRIVER_TYPE_UNKNOWN, nullptr, flags, fls, 2,
        D3D11_SDK_VERSION, &dev, &flOut, &ctx))) {
        fprintf(stderr, "ERROR: D3D11CreateDevice failed\n");
        return 5;
    }
    ComPtr<ID3D10Multithread> mt;
    if (SUCCEEDED(dev.As(&mt))) mt->SetMultithreadProtected(TRUE);

    UINT resetToken = 0;
    ComPtr<IMFDXGIDeviceManager> dxgiMgr;
    if (FAILED(MFCreateDXGIDeviceManager(&resetToken, &dxgiMgr)) || FAILED(dxgiMgr->ResetDevice(dev.Get(), resetToken))) {
        fprintf(stderr, "ERROR: MFCreateDXGIDeviceManager failed\n");
        return 6;
    }

    ComPtr<IWICImagingFactory> wicFactory;
    CoCreateInstance(CLSID_WICImagingFactory, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&wicFactory));

    // 3. Compile HLSL Shaders & Pipeline States
    ComPtr<ID3DBlob> vsBlob, layerPsBlob, gradePsBlob, ovPsBlob;
    std::string layerPsSrc = std::string(HLSL_LAYER_PS_A) + HLSL_LAYER_PS_A2 + HLSL_LAYER_PS_B;
    if (!compileShader(HLSL_COMMON_VS, "mainVS", "vs_5_0", vsBlob) ||
        !compileShader(layerPsSrc.c_str(), "mainPS", "ps_5_0", layerPsBlob) ||
        !compileShader(HLSL_GRADE_PS, "mainPS", "ps_5_0", gradePsBlob) ||
        !compileShader(HLSL_OVERLAY_PS, "mainPS", "ps_5_0", ovPsBlob)) {
        return 7;
    }
    ComPtr<ID3D11VertexShader> vs;
    ComPtr<ID3D11PixelShader> layerPs, gradePs, ovPs;
    dev->CreateVertexShader(vsBlob->GetBufferPointer(), vsBlob->GetBufferSize(), nullptr, &vs);
    dev->CreatePixelShader(layerPsBlob->GetBufferPointer(), layerPsBlob->GetBufferSize(), nullptr, &layerPs);
    dev->CreatePixelShader(gradePsBlob->GetBufferPointer(), gradePsBlob->GetBufferSize(), nullptr, &gradePs);
    dev->CreatePixelShader(ovPsBlob->GetBufferPointer(), ovPsBlob->GetBufferSize(), nullptr, &ovPs);

    D3D11_SAMPLER_DESC smpDesc = {};
    smpDesc.Filter = D3D11_FILTER_MIN_MAG_MIP_LINEAR;
    smpDesc.AddressU = smpDesc.AddressV = smpDesc.AddressW = D3D11_TEXTURE_ADDRESS_CLAMP;
    ComPtr<ID3D11SamplerState> linSmp;
    dev->CreateSamplerState(&smpDesc, &linSmp);

    D3D11_BLEND_DESC blendDesc = {};
    blendDesc.RenderTarget[0].BlendEnable = TRUE;
    blendDesc.RenderTarget[0].SrcBlend = D3D11_BLEND_SRC_ALPHA;
    blendDesc.RenderTarget[0].DestBlend = D3D11_BLEND_INV_SRC_ALPHA;
    blendDesc.RenderTarget[0].BlendOp = D3D11_BLEND_OP_ADD;
    blendDesc.RenderTarget[0].SrcBlendAlpha = D3D11_BLEND_ONE;
    blendDesc.RenderTarget[0].DestBlendAlpha = D3D11_BLEND_INV_SRC_ALPHA;
    blendDesc.RenderTarget[0].BlendOpAlpha = D3D11_BLEND_OP_ADD;
    blendDesc.RenderTarget[0].RenderTargetWriteMask = D3D11_COLOR_WRITE_ENABLE_ALL;
    ComPtr<ID3D11BlendState> alphaBlend;
    dev->CreateBlendState(&blendDesc, &alphaBlend);

    D3D11_BUFFER_DESC cbDesc = {};
    cbDesc.ByteWidth = sizeof(LayerCB);
    cbDesc.Usage = D3D11_USAGE_DYNAMIC;
    cbDesc.BindFlags = D3D11_BIND_CONSTANT_BUFFER;
    cbDesc.CPUAccessFlags = D3D11_CPU_ACCESS_WRITE;
    ComPtr<ID3D11Buffer> layerCb, gradeCb;
    dev->CreateBuffer(&cbDesc, nullptr, &layerCb);
    cbDesc.ByteWidth = sizeof(GradeCB);
    dev->CreateBuffer(&cbDesc, nullptr, &gradeCb);

    // 4. Create VRAM BGRA Render Targets (Canvas + Graded + Snap for Blend Modes)
    auto makeBgraRt = [&](ComPtr<ID3D11Texture2D>& tex, ComPtr<ID3D11RenderTargetView>& rtv, ComPtr<ID3D11ShaderResourceView>& srv) {
        D3D11_TEXTURE2D_DESC td = {};
        td.Width = job.width;
        td.Height = job.height;
        td.MipLevels = 1;
        td.ArraySize = 1;
        td.Format = DXGI_FORMAT_B8G8R8A8_UNORM;
        td.SampleDesc.Count = 1;
        td.Usage = D3D11_USAGE_DEFAULT;
        td.BindFlags = D3D11_BIND_RENDER_TARGET | D3D11_BIND_SHADER_RESOURCE;
        if (FAILED(dev->CreateTexture2D(&td, nullptr, &tex))) return false;
        if (FAILED(dev->CreateRenderTargetView(tex.Get(), nullptr, &rtv))) return false;
        if (FAILED(dev->CreateShaderResourceView(tex.Get(), nullptr, &srv))) return false;
        return true;
    };
    ComPtr<ID3D11Texture2D> canvasTex, gradedTex, snapTex;
    ComPtr<ID3D11RenderTargetView> canvasRtv, gradedRtv, snapRtv;
    ComPtr<ID3D11ShaderResourceView> canvasSrv, gradedSrv, snapSrv;
    if (!makeBgraRt(canvasTex, canvasRtv, canvasSrv) || !makeBgraRt(gradedTex, gradedRtv, gradedSrv)) {
        fprintf(stderr, "ERROR: Failed to create VRAM render targets\n");
        return 8;
    }
    bool needBlendSnap = false;
    for (const auto& c : job.clips) if (c.blendMode != 0) { needBlendSnap = true; break; }
    if (needBlendSnap) {
        makeBgraRt(snapTex, snapRtv, snapSrv);
    }

    // 5. Load All Unique 3D .cube LUTs (per-clip & adjustment layers) into Hardware 16-bit ID3D11Texture3D Cache
    std::unordered_map<std::string, CachedLut> lutCache;
    auto ensureLutLoaded = [&](const std::string& p) {
        if (p.empty() || lutCache.count(p)) return;
        CachedLut l;
        if (loadCubeLutTexture3D(dev.Get(), p, l)) {
            lutCache[p] = std::move(l);
        } else {
            fprintf(stderr, "WARN: Could not load 3D LUT %s\n", p.c_str());
        }
    };
    for (const auto& c : job.clips) if (!c.lutPath.empty()) ensureLutLoaded(c.lutPath);
    for (const auto& g : job.grades) if (!g.lutPath.empty()) ensureLutLoaded(g.lutPath);

    // 6. Initialize Direct2D 1.1 + DirectWrite 3 (with per-file .ttf/.otf exact font family & weight discovery!)
    ComPtr<ID2D1Factory1> d2dFactory1;
    ComPtr<ID2D1Device> d2dDevice;
    ComPtr<ID2D1DeviceContext> d2dCtx;
    ComPtr<ID2D1Bitmap1> d2dTargetBmp;
    ComPtr<IDWriteFactory> dwriteFactory;
    ComPtr<IDWriteFactory5> dwriteFactory5;
    struct CustomFontEntry {
        ComPtr<IDWriteFontCollection1> collection;
        std::wstring familyName;
        DWRITE_FONT_WEIGHT weight = DWRITE_FONT_WEIGHT_NORMAL;
        DWRITE_FONT_STYLE style = DWRITE_FONT_STYLE_NORMAL;
        DWRITE_FONT_STRETCH stretch = DWRITE_FONT_STRETCH_NORMAL;
    };
    std::unordered_map<std::string, CustomFontEntry> customFonts;
    ComPtr<ID2D1SolidColorBrush> textBrush, accentBrush, shadowBrush, bgBrush;

    if (!job.texts.empty()) {
        D2D1_FACTORY_OPTIONS fOpts = {};
        HRESULT hrF = D2D1CreateFactory(
            D2D1_FACTORY_TYPE_MULTI_THREADED,
            __uuidof(ID2D1Factory1),
            &fOpts,
            reinterpret_cast<void**>(d2dFactory1.GetAddressOf())
        );
        HRESULT hrDW = DWriteCreateFactory(
            DWRITE_FACTORY_TYPE_SHARED,
            __uuidof(IDWriteFactory),
            reinterpret_cast<IUnknown**>(dwriteFactory.GetAddressOf())
        );
        if (SUCCEEDED(hrDW) && dwriteFactory) {
            if (SUCCEEDED(dwriteFactory.As(&dwriteFactory5)) && dwriteFactory5) {
                for (const auto& t : job.texts) {
                    if (t.fontFilePath.empty() || customFonts.count(t.fontFilePath)) continue;
                    ComPtr<IDWriteFontSetBuilder1> fsb;
                    ComPtr<IDWriteFontFile> ff;
                    std::wstring wf = utf8ToWide(t.fontFilePath);
                    if (SUCCEEDED(dwriteFactory5->CreateFontSetBuilder(&fsb)) && fsb &&
                        SUCCEEDED(dwriteFactory5->CreateFontFileReference(wf.c_str(), nullptr, &ff)) && ff &&
                        SUCCEEDED(fsb->AddFontFile(ff.Get()))) {
                        ComPtr<IDWriteFontSet> fset;
                        ComPtr<IDWriteFontCollection1> fcol;
                        if (SUCCEEDED(fsb->CreateFontSet(&fset)) && fset &&
                            SUCCEEDED(dwriteFactory5->CreateFontCollectionFromFontSet(fset.Get(), &fcol)) && fcol &&
                            fcol->GetFontFamilyCount() > 0) {
                            CustomFontEntry entry;
                            entry.collection = fcol;
                            ComPtr<IDWriteFontFamily> fam;
                            if (SUCCEEDED(fcol->GetFontFamily(0, &fam)) && fam) {
                                ComPtr<IDWriteLocalizedStrings> names;
                                if (SUCCEEDED(fam->GetFamilyNames(&names)) && names && names->GetCount() > 0) {
                                    UINT32 len = 0;
                                    if (SUCCEEDED(names->GetStringLength(0, &len)) && len > 0) {
                                        entry.familyName.resize(len + 1);
                                        if (SUCCEEDED(names->GetString(0, entry.familyName.data(), len + 1))) {
                                            entry.familyName.resize(len);
                                        }
                                    }
                                }
                                ComPtr<IDWriteFont> font;
                                if (fam->GetFontCount() > 0 && SUCCEEDED(fam->GetFont(0, &font)) && font) {
                                    entry.weight = font->GetWeight();
                                    entry.style = font->GetStyle();
                                    entry.stretch = font->GetStretch();
                                }
                            }
                            if (!entry.familyName.empty()) {
                                customFonts[t.fontFilePath] = std::move(entry);
                            }
                        }
                    }
                }
            }
        }
        ComPtr<IDXGIDevice> dxgiDev;
        ComPtr<IDXGISurface> dxgiSurf;
        if (SUCCEEDED(hrF) && SUCCEEDED(hrDW) && d2dFactory1 &&
            SUCCEEDED(dev.As(&dxgiDev)) && SUCCEEDED(gradedTex.As(&dxgiSurf))) {
            HRESULT hrDev = d2dFactory1->CreateDevice(dxgiDev.Get(), &d2dDevice);
            HRESULT hrCtx = SUCCEEDED(hrDev)
                ? d2dDevice->CreateDeviceContext(D2D1_DEVICE_CONTEXT_OPTIONS_NONE, &d2dCtx)
                : hrDev;
            if (SUCCEEDED(hrCtx) && d2dCtx) {
                D2D1_BITMAP_PROPERTIES1 bmpProps = D2D1::BitmapProperties1(
                    D2D1_BITMAP_OPTIONS_TARGET | D2D1_BITMAP_OPTIONS_CANNOT_DRAW,
                    D2D1::PixelFormat(DXGI_FORMAT_B8G8R8A8_UNORM, D2D1_ALPHA_MODE_PREMULTIPLIED),
                    96.0f, 96.0f
                );
                HRESULT hrBmp = d2dCtx->CreateBitmapFromDxgiSurface(dxgiSurf.Get(), &bmpProps, &d2dTargetBmp);
                if (FAILED(hrBmp)) {
                    bmpProps.pixelFormat.alphaMode = D2D1_ALPHA_MODE_IGNORE;
                    hrBmp = d2dCtx->CreateBitmapFromDxgiSurface(dxgiSurf.Get(), &bmpProps, &d2dTargetBmp);
                }
                if (SUCCEEDED(hrBmp) && d2dTargetBmp) {
                    d2dCtx->SetTarget(d2dTargetBmp.Get());
                    d2dCtx->SetUnitMode(D2D1_UNIT_MODE_PIXELS);
                    d2dCtx->SetTextAntialiasMode(D2D1_TEXT_ANTIALIAS_MODE_GRAYSCALE);
                    d2dCtx->CreateSolidColorBrush(D2D1::ColorF(1, 1, 1, 1), &textBrush);
                    d2dCtx->CreateSolidColorBrush(D2D1::ColorF(0.95f, 0.55f, 0.16f, 1), &accentBrush);
                    d2dCtx->CreateSolidColorBrush(D2D1::ColorF(0.04f, 0.04f, 0.06f, 0.92f), &shadowBrush);
                    d2dCtx->CreateSolidColorBrush(D2D1::ColorF(0.0f, 0.0f, 0.0f, 0.72f), &bgBrush);
                } else {
                    fprintf(stderr, "WARN: D2D1 CreateBitmapFromDxgiSurface failed hr=0x%08X\n", (unsigned)hrBmp);
                }
            }
        }
    }

    // 7. Create Hardware D3D11 VideoProcessor (GPU BGRA Rec.709 Full -> NV12 Rec.709 Studio)
    ComPtr<ID3D11VideoDevice> vdev;
    ComPtr<ID3D11VideoContext> vctx;
    if (FAILED(dev.As(&vdev)) || FAILED(ctx.As(&vctx))) {
        fprintf(stderr, "ERROR: ID3D11VideoDevice unavailable\n");
        return 9;
    }
    D3D11_VIDEO_PROCESSOR_CONTENT_DESC vpDesc = {};
    vpDesc.InputFrameFormat = D3D11_VIDEO_FRAME_FORMAT_PROGRESSIVE;
    vpDesc.InputWidth = job.width;
    vpDesc.InputHeight = job.height;
    vpDesc.OutputWidth = job.width;
    vpDesc.OutputHeight = job.height;
    vpDesc.Usage = D3D11_VIDEO_USAGE_OPTIMAL_SPEED;
    ComPtr<ID3D11VideoProcessorEnumerator> vpEnum;
    ComPtr<ID3D11VideoProcessor> vp;
    if (FAILED(vdev->CreateVideoProcessorEnumerator(&vpDesc, &vpEnum)) ||
        FAILED(vdev->CreateVideoProcessor(vpEnum.Get(), 0, &vp))) {
        fprintf(stderr, "ERROR: CreateVideoProcessor failed\n");
        return 10;
    }
    ComPtr<ID3D11VideoContext1> vctx1;
    if (SUCCEEDED(vctx.As(&vctx1))) {
        vctx1->VideoProcessorSetStreamColorSpace1(vp.Get(), 0, DXGI_COLOR_SPACE_RGB_FULL_G22_NONE_P709);
        vctx1->VideoProcessorSetOutputColorSpace1(vp.Get(), DXGI_COLOR_SPACE_YCBCR_STUDIO_G22_LEFT_P709);
    }

    D3D11_VIDEO_PROCESSOR_INPUT_VIEW_DESC vpInDesc = {};
    vpInDesc.ViewDimension = D3D11_VPIV_DIMENSION_TEXTURE2D;
    ComPtr<ID3D11VideoProcessorInputView> vpInView, vpCanvasInView;
    if (FAILED(vdev->CreateVideoProcessorInputView(gradedTex.Get(), vpEnum.Get(), &vpInDesc, &vpInView)) ||
        FAILED(vdev->CreateVideoProcessorInputView(canvasTex.Get(), vpEnum.Get(), &vpInDesc, &vpCanvasInView))) {
        fprintf(stderr, "ERROR: CreateVideoProcessorInputView failed\n");
        return 11;
    }

    // The Media Foundation encoder can consume a shared surface on a separate GPU queue.
    // Scale the NV12 VRAM ring buffer & deferred pipeline depth to GPU VRAM so 6 GB+ GPUs
    // keep NVENC fully saturated across rapid cuts, transitions & 4K motion title spikes!
    const bool highVramGpu = (bestVram >= (SIZE_T)5 * 1024 * 1024 * 1024);
    const int ringN = highVramGpu ? 24 : 12;
    const size_t deferEncFrames = highVramGpu ? 8 : 4;
    D3D11_QUERY_DESC readyDesc = { D3D11_QUERY_EVENT, 0 };
    std::vector<ComPtr<ID3D11Query>> frameReady(ringN);
    std::vector<ComPtr<ID3D11Texture2D>> outNv12Ring(ringN);
    std::vector<ComPtr<ID3D11VideoProcessorOutputView>> vpOutViews(ringN);
    std::vector<ULONG> ringBaseRef(ringN, 0);
    for (int i = 0; i < ringN; ++i) {
        if (FAILED(dev->CreateQuery(&readyDesc, &frameReady[i]))) {
            fprintf(stderr, "ERROR: Cannot synchronize hardware encoder surfaces\n");
            return 18;
        }
        D3D11_TEXTURE2D_DESC td = {};
        td.Width = job.width;
        td.Height = job.height;
        td.MipLevels = 1;
        td.ArraySize = 1;
        td.Format = DXGI_FORMAT_NV12;
        td.SampleDesc.Count = 1;
        td.Usage = D3D11_USAGE_DEFAULT;
        td.BindFlags = D3D11_BIND_RENDER_TARGET | D3D11_BIND_SHADER_RESOURCE;
        if (FAILED(dev->CreateTexture2D(&td, nullptr, &outNv12Ring[i]))) {
            fprintf(stderr, "ERROR: Failed to allocate NV12 ring buffer\n");
            return 12;
        }
        D3D11_VIDEO_PROCESSOR_OUTPUT_VIEW_DESC vpOutDesc = {};
        vpOutDesc.ViewDimension = D3D11_VPOV_DIMENSION_TEXTURE2D;
        if (FAILED(vdev->CreateVideoProcessorOutputView(outNv12Ring[i].Get(), vpEnum.Get(), &vpOutDesc, &vpOutViews[i]))) {
            fprintf(stderr, "ERROR: CreateVideoProcessorOutputView failed\n");
            return 13;
        }
        ringBaseRef[i] = getRefCount(outNv12Ring[i].Get());
    }

    // 8. Initialize Zero-Copy Media Foundation SinkWriter (Hardware NVENC H.264 / HEVC MFT)
    ComPtr<IMFAttributes> sinkAttrs;
    MFCreateAttributes(&sinkAttrs, 4);
    sinkAttrs->SetUnknown(MF_SINK_WRITER_D3D_MANAGER, dxgiMgr.Get());
    sinkAttrs->SetUINT32(MF_READWRITE_ENABLE_HARDWARE_TRANSFORMS, TRUE);

    std::wstring wOut = utf8ToWide(job.outputPath);
    ComPtr<IMFSinkWriter> writer;
    if (FAILED(MFCreateSinkWriterFromURL(wOut.c_str(), nullptr, sinkAttrs.Get(), &writer))) {
        fprintf(stderr, "ERROR: MFCreateSinkWriterFromURL failed for %s\n", job.outputPath.c_str());
        return 14;
    }

    ComPtr<IMFMediaType> encOutType;
    MFCreateMediaType(&encOutType);
    encOutType->SetGUID(MF_MT_MAJOR_TYPE, MFMediaType_Video);
    encOutType->SetGUID(MF_MT_SUBTYPE, job.hevc ? MFVideoFormat_HEVC : MFVideoFormat_H264);
    encOutType->SetUINT32(MF_MT_AVG_BITRATE, job.bitrateBps);
    encOutType->SetUINT32(MF_MT_INTERLACE_MODE, MFVideoInterlace_Progressive);
    MFSetAttributeSize(encOutType.Get(), MF_MT_FRAME_SIZE, job.width, job.height);
    MFSetAttributeRatio(encOutType.Get(), MF_MT_FRAME_RATE, job.fps, 1);
    MFSetAttributeRatio(encOutType.Get(), MF_MT_PIXEL_ASPECT_RATIO, 1, 1);
    encOutType->SetUINT32(MF_MT_YUV_MATRIX, MFVideoTransferMatrix_BT709);
    encOutType->SetUINT32(MF_MT_VIDEO_PRIMARIES, MFVideoPrimaries_BT709);
    encOutType->SetUINT32(MF_MT_TRANSFER_FUNCTION, MFVideoTransFunc_709);
    if (!job.hevc) {
        encOutType->SetUINT32(MF_MT_MPEG2_PROFILE, eAVEncH264VProfile_High);
    }

    DWORD streamIdx = 0;
    if (FAILED(writer->AddStream(encOutType.Get(), &streamIdx))) {
        fprintf(stderr, "ERROR: SinkWriter AddStream failed\n");
        return 15;
    }

    ComPtr<IMFMediaType> encInType;
    MFCreateMediaType(&encInType);
    encInType->SetGUID(MF_MT_MAJOR_TYPE, MFMediaType_Video);
    encInType->SetGUID(MF_MT_SUBTYPE, MFVideoFormat_NV12);
    encInType->SetUINT32(MF_MT_INTERLACE_MODE, MFVideoInterlace_Progressive);
    MFSetAttributeSize(encInType.Get(), MF_MT_FRAME_SIZE, job.width, job.height);
    MFSetAttributeRatio(encInType.Get(), MF_MT_FRAME_RATE, job.fps, 1);
    MFSetAttributeRatio(encInType.Get(), MF_MT_PIXEL_ASPECT_RATIO, 1, 1);
    encInType->SetUINT32(MF_MT_YUV_MATRIX, MFVideoTransferMatrix_BT709);
    encInType->SetUINT32(MF_MT_VIDEO_PRIMARIES, MFVideoPrimaries_BT709);
    encInType->SetUINT32(MF_MT_TRANSFER_FUNCTION, MFVideoTransFunc_709);

    if (FAILED(writer->SetInputMediaType(streamIdx, encInType.Get(), nullptr))) {
        fprintf(stderr, "ERROR: SinkWriter SetInputMediaType (NV12) failed\n");
        return 16;
    }

    ComPtr<ICodecAPI> codecApi;
    if (SUCCEEDED(writer->GetServiceForStream(streamIdx, GUID_NULL, IID_PPV_ARGS(&codecApi))) && codecApi) {
        VARIANT v;
        VariantInit(&v);
        v.vt = VT_UI4;
        v.ulVal = (ULONG)std::max(15, job.gopFrames);
        codecApi->SetValue(&CODECAPI_AVEncMPVGOPSize, &v);
        v.ulVal = (ULONG)std::clamp(job.qualityVsSpeed, 10, 100);
        codecApi->SetValue(&CODECAPI_AVEncCommonQualityVsSpeed, &v);
    }

    if (FAILED(writer->BeginWriting())) {
        fprintf(stderr, "ERROR: SinkWriter BeginWriting failed\n");
        return 17;
    }

    // 9. Prepare Lazy Clip Decoders, Track Matte Decoders, RGBA Motion Title Overlay Pipes & DirectWrite Text Formats
    std::vector<ClipDecoder> decoders(job.clips.size());
    std::vector<ClipDecoder> matteDecoders(job.clips.size());
    for (size_t i = 0; i < job.clips.size(); ++i) {
        decoders[i].spec = job.clips[i];
        if (job.clips[i].maskShape == 4 && !job.clips[i].mattePath.empty()) {
            matteDecoders[i].spec.filePath = job.clips[i].mattePath;
            matteDecoders[i].spec.isImage = job.clips[i].matteIsImage;
            matteDecoders[i].spec.tlStartMs = job.clips[i].tlStartMs;
            matteDecoders[i].spec.durMs = job.clips[i].durMs;
            matteDecoders[i].spec.srcStartMs = 0.0;
            matteDecoders[i].spec.speed = 1.0;
            // NV12 has no alpha plane. Preserve real alpha on e.g. ProRes 4444.
            matteDecoders[i].spec.forceFfmpegPipe = job.clips[i].matteMode == 1;
            matteDecoders[i].spec.srcWHint = job.width;
            matteDecoders[i].spec.srcHHint = job.height;
        }
    }
    std::vector<RgbaOverlayPipe> ovPipes(job.overlays.size());
    for (size_t i = 0; i < job.overlays.size(); ++i) ovPipes[i].spec = job.overlays[i];

    std::vector<ComPtr<IDWriteTextFormat>> textFormats(job.texts.size());
    if (dwriteFactory) {
        for (size_t i = 0; i < job.texts.size(); ++i) {
            const auto& t = job.texts[i];
            float scaledPx = std::max(18.0f, (t.fontSize / 1080.0f) * (float)job.width);
            HRESULT hrTf = E_FAIL;
            if (!t.fontFilePath.empty() && customFonts.count(t.fontFilePath)) {
                const auto& cf = customFonts[t.fontFilePath];
                DWRITE_FONT_WEIGHT w = t.bold ? std::max(cf.weight, DWRITE_FONT_WEIGHT_BOLD) : cf.weight;
                hrTf = dwriteFactory->CreateTextFormat(
                    cf.familyName.c_str(), cf.collection.Get(),
                    w, cf.style, cf.stretch,
                    scaledPx, L"en-us", &textFormats[i]
                );
            }
            if (FAILED(hrTf) || !textFormats[i]) {
                std::wstring wFont = utf8ToWide(t.fontFamily);
                hrTf = dwriteFactory->CreateTextFormat(
                    wFont.c_str(), nullptr,
                    t.bold ? DWRITE_FONT_WEIGHT_BOLD : DWRITE_FONT_WEIGHT_NORMAL,
                    DWRITE_FONT_STYLE_NORMAL, DWRITE_FONT_STRETCH_NORMAL,
                    scaledPx, L"en-us", &textFormats[i]
                );
            }
            if (FAILED(hrTf) || !textFormats[i]) {
                dwriteFactory->CreateTextFormat(
                    L"Segoe UI", nullptr,
                    t.bold ? DWRITE_FONT_WEIGHT_BOLD : DWRITE_FONT_WEIGHT_NORMAL,
                    DWRITE_FONT_STYLE_NORMAL, DWRITE_FONT_STRETCH_NORMAL,
                    scaledPx, L"en-us", &textFormats[i]
                );
            }
            if (textFormats[i]) {
                DWRITE_TEXT_ALIGNMENT ta = (t.align < 0) ? DWRITE_TEXT_ALIGNMENT_LEADING
                                         : (t.align > 0) ? DWRITE_TEXT_ALIGNMENT_TRAILING
                                         : DWRITE_TEXT_ALIGNMENT_CENTER;
                textFormats[i]->SetTextAlignment(ta);
                textFormats[i]->SetParagraphAlignment(DWRITE_PARAGRAPH_ALIGNMENT_CENTER);
            }
        }
    }

    // 10. Master Single-Process Zero-Copy GPU Render Loop!
    const double totalDurSec = (job.rangeEndMs - job.rangeStartMs) / 1000.0;
    const int totalFrames = std::max(1, (int)std::llround(totalDurSec * job.fps));
    const LONGLONG frameDur100ns = (LONGLONG)std::llround(10000000.0 / job.fps);
    const float outAspect = (float)job.width / (float)job.height;

    D3D11_VIEWPORT vpRect = { 0, 0, (float)job.width, (float)job.height, 0.0f, 1.0f };
    const float bgClear[4] = { job.bgR, job.bgG, job.bgB, 1.0f };
    const float blendFactor[4] = { 0, 0, 0, 0 };

    auto tStart = std::chrono::steady_clock::now();

    struct PendingEncFrame {
        int frameIdx;
        int ringIdx;
    };
    std::deque<PendingEncFrame> pendingEnc;

    auto submitReadyFrame = [&](const PendingEncFrame& pf) -> int {
        const auto waitStart = std::chrono::steady_clock::now();
        for (;;) {
            const HRESULT ready = ctx->GetData(frameReady[pf.ringIdx].Get(), nullptr, 0, D3D11_ASYNC_GETDATA_DONOTFLUSH);
            if (ready == S_OK) break;
            const auto waited = std::chrono::steady_clock::now() - waitStart;
            if (FAILED(ready) || waited >= std::chrono::seconds(5)) {
                fprintf(stderr, "ERROR: GPU frame %d did not complete (hr=0x%08X)\n", pf.frameIdx, (unsigned)ready);
                return 18;
            }
            if (waited < std::chrono::milliseconds(1)) SwitchToThread();
            else Sleep(1);
        }

        // Pass 5: Zero-Copy WriteSample to Hardware NVENC MFT straight from VRAM!
        ComPtr<IMFMediaBuffer> outBuf;
        if (FAILED(MFCreateDXGISurfaceBuffer(__uuidof(ID3D11Texture2D), outNv12Ring[pf.ringIdx].Get(), 0, FALSE, &outBuf))) {
            fprintf(stderr, "ERROR: MFCreateDXGISurfaceBuffer failed at frame %d\n", pf.frameIdx);
            return 18;
        }
        ComPtr<IMF2DBuffer> buf2d;
        if (SUCCEEDED(outBuf.As(&buf2d))) {
            DWORD len = 0;
            if (SUCCEEDED(buf2d->GetContiguousLength(&len))) outBuf->SetCurrentLength(len);
        }
        ComPtr<IMFSample> outSample;
        MFCreateSample(&outSample);
        outSample->AddBuffer(outBuf.Get());
        outSample->SetSampleTime((LONGLONG)pf.frameIdx * frameDur100ns);
        outSample->SetSampleDuration(frameDur100ns);

        HRESULT whr = writer->WriteSample(streamIdx, outSample.Get());
        if (FAILED(whr)) {
            fprintf(stderr, "ERROR: WriteSample failed at frame %d (hr=0x%08X)\n", pf.frameIdx, (unsigned)whr);
            return 19;
        }
        return 0;
    };

    // Async background clip pre-opener & teardown thread (uses spare VRAM to pre-warm upcoming
    // D3D11VA MFSourceReader decoders 2.5s ahead and release finished readers off the render thread!)
    struct AsyncClipPreloader {
        std::vector<ClipDecoder>& decoders;
        ID3D11Device* dev;
        IMFDXGIDeviceManager* dxgiMgr;
        std::string ffmpegPath;
        int jobFps;
        std::mutex mtx;
        std::condition_variable cvWork;
        std::condition_variable cvDone;
        bool stopping = false;
        std::deque<size_t> openQueue;
        std::vector<ComPtr<IMFSourceReader>> closeReaders;
        // 0 = Closed, 1 = Opening, 2 = Open, 3 = Failed
        std::vector<int> state;
        int openOrOpeningCount = 0;
        std::thread worker;

        AsyncClipPreloader(
            std::vector<ClipDecoder>& decs,
            ID3D11Device* d,
            IMFDXGIDeviceManager* mgr,
            std::string ff,
            int fpsVal
        ) : decoders(decs), dev(d), dxgiMgr(mgr), ffmpegPath(std::move(ff)), jobFps(fpsVal), state(decs.size(), 0) {
            worker = std::thread([this]() { run(); });
        }

        ~AsyncClipPreloader() { stop(); }

        void stop() {
            {
                std::lock_guard<std::mutex> lk(mtx);
                if (stopping) return;
                stopping = true;
                openQueue.clear();
            }
            cvWork.notify_all();
            if (worker.joinable()) worker.join();
        }

        void run() {
            CoInitializeEx(nullptr, COINIT_MULTITHREADED);
            MFStartup(MF_VERSION);
            for (;;) {
                size_t ci = (size_t)-1;
                std::vector<ComPtr<IMFSourceReader>> toRelease;
                {
                    std::unique_lock<std::mutex> lk(mtx);
                    cvWork.wait(lk, [&]() { return stopping || !openQueue.empty() || !closeReaders.empty(); });
                    if (!closeReaders.empty()) {
                        toRelease.swap(closeReaders);
                    }
                    if (!stopping && !openQueue.empty()) {
                        ci = openQueue.front();
                        openQueue.pop_front();
                    } else if (stopping && toRelease.empty()) {
                        break;
                    }
                }
                toRelease.clear();
                if (ci != (size_t)-1) {
                    bool ok = decoders[ci].open(dev, dxgiMgr, nullptr, ffmpegPath, jobFps);
                    {
                        std::lock_guard<std::mutex> lk(mtx);
                        state[ci] = ok ? 2 : 3;
                        if (!ok && openOrOpeningCount > 0) --openOrOpeningCount;
                    }
                    cvDone.notify_all();
                }
            }
            MFShutdown();
            CoUninitialize();
        }

        void enqueueOpen(size_t ci) {
            {
                std::lock_guard<std::mutex> lk(mtx);
                if (state[ci] != 0) return;
                state[ci] = 1;
                ++openOrOpeningCount;
                openQueue.push_back(ci);
            }
            cvWork.notify_one();
        }

        int waitUntilReady(size_t ci) {
            std::unique_lock<std::mutex> lk(mtx);
            cvDone.wait(lk, [&]() { return state[ci] != 1 || stopping; });
            return state[ci];
        }

        void markMainOpen(size_t ci, bool ok) {
            std::lock_guard<std::mutex> lk(mtx);
            if (state[ci] == 0 && ok) ++openOrOpeningCount;
            state[ci] = ok ? 2 : 3;
        }

        void closeClipAsync(size_t ci) {
            ComPtr<IMFSourceReader> r;
            {
                std::unique_lock<std::mutex> lk(mtx);
                // If still queued/opening, wait briefly before tearing down
                if (state[ci] == 1) {
                    cvDone.wait(lk, [&]() { return state[ci] != 1 || stopping; });
                }
                if (state[ci] == 0) return;
                if (state[ci] == 2 && openOrOpeningCount > 0) --openOrOpeningCount;
                state[ci] = 0;
            }
            r = std::move(decoders[ci].reader);
            decoders[ci].close();
            if (r) {
                std::lock_guard<std::mutex> lk(mtx);
                closeReaders.push_back(std::move(r));
                cvWork.notify_one();
            }
        }

        int getState(size_t ci) {
            std::lock_guard<std::mutex> lk(mtx);
            return state[ci];
        }

        int activeCount() {
            std::lock_guard<std::mutex> lk(mtx);
            return openOrOpeningCount;
        }
    };

    const double lookaheadMs = highVramGpu ? 2500.0 : 900.0;
    const int maxPreloadDecoders = (bestVram >= (SIZE_T)9 * 1024 * 1024 * 1024) ? 8 : (highVramGpu ? 5 : 3);
    AsyncClipPreloader preloader(decoders, dev.Get(), dxgiMgr.Get(), job.ffmpegPath, job.fps);

    const bool hasAnyPostComposite = !job.texts.empty() || !job.overlays.empty();

    for (int f = 0; f < totalFrames; ++f) {
        double tMs = job.rangeStartMs + ((double)f * 1000.0) / (double)job.fps;
        float tSec = (float)((double)f / (double)job.fps);

        // Pass 1: Clear VRAM BGRA canvas & composite all active video/image layers
        ctx->OMSetRenderTargets(1, canvasRtv.GetAddressOf(), nullptr);
        ctx->RSSetViewports(1, &vpRect);
        ctx->RSSetState(nullptr);
        ctx->OMSetDepthStencilState(nullptr, 0);
        ctx->ClearRenderTargetView(canvasRtv.Get(), bgClear);
        ctx->IASetInputLayout(nullptr);
        ctx->IASetPrimitiveTopology(D3D11_PRIMITIVE_TOPOLOGY_TRIANGLELIST);
        ctx->VSSetShader(vs.Get(), nullptr, 0);
        ctx->PSSetShader(layerPs.Get(), nullptr, 0);
        ctx->PSSetSamplers(0, 1, linSmp.GetAddressOf());

        auto runGradesList = [&](const std::vector<const GradeSpec*>& list, bool copyBackToCanvas) {
            if (list.empty()) return;
            ID3D11RenderTargetView* nullTmp = nullptr;
            ctx->OMSetRenderTargets(1, &nullTmp, nullptr);
            ctx->OMSetBlendState(nullptr, blendFactor, 0xFFFFFFFF);
            ctx->PSSetShader(gradePs.Get(), nullptr, 0);
            for (size_t gi = 0; gi < list.size(); ++gi) {
                const auto& g = *list[gi];
                bool isLast = (gi + 1 == list.size());
                ID3D11RenderTargetView* dstRtv = gradedRtv.Get();
                ctx->OMSetRenderTargets(1, &dstRtv, nullptr);
                CachedLut* gLut = (!g.lutPath.empty() && lutCache.count(g.lutPath)) ? &lutCache[g.lutPath] : nullptr;

                D3D11_MAPPED_SUBRESOURCE mapped = {};
                if (SUCCEEDED(ctx->Map(gradeCb.Get(), 0, D3D11_MAP_WRITE_DISCARD, 0, &mapped))) {
                    GradeCB* cb = (GradeCB*)mapped.pData;
                    cb->lutParams[0] = (gLut && gLut->size > 0) ? 1.0f : 0.0f;
                    cb->lutParams[1] = gLut ? (float)gLut->size : 0.0f;
                    cb->lutParams[2] = g.lutIntensity;
                    cb->lutParams[3] = std::min(1.56f, 0.3f + g.vignette * 0.9f);
                    cb->colorParams[0] = g.brightness;
                    cb->colorParams[1] = g.contrast;
                    cb->colorParams[2] = g.saturation;
                    cb->colorParams[3] = (g.vignette > 0.02f) ? 1.0f : 0.0f;
                    cb->wbParams[0] = g.temp;
                    cb->wbParams[1] = g.tint;
                    cb->wbParams[2] = g.sharpen;
                    cb->wbParams[3] = g.cinemaBars;
                    cb->liftVec[0] = g.liftR; cb->liftVec[1] = g.liftG; cb->liftVec[2] = g.liftB;
                    cb->liftVec[3] = (float)g.gradientType;
                    cb->gammaVec[0] = g.gammaR; cb->gammaVec[1] = g.gammaG; cb->gammaVec[2] = g.gammaB;
                    cb->gammaVec[3] = g.gradientOpacity;
                    cb->gainVec[0] = g.gainR; cb->gainVec[1] = g.gainG; cb->gainVec[2] = g.gainB;
                    cb->gainVec[3] = tSec;
                    cb->fxParams[0] = g.filmGrain;
                    cb->fxParams[1] = g.dreamGlow;
                    cb->fxParams[2] = g.rgbSplit;
                    cb->fxParams[3] = g.vhsRetro;
                    cb->texInfo[0] = 1.0f / (float)job.width;
                    cb->texInfo[1] = 1.0f / (float)job.height;
                    cb->texInfo[2] = outAspect;
                    cb->texInfo[3] = 0.0f;
                    cb->fxParams3[0] = g.mosaic;
                    cb->fxParams3[1] = g.tiltShift;
                    cb->fxParams3[2] = g.oldFilm;
                    cb->fxParams3[3] = g.lightLeak;
                    cb->fxParams4[0] = g.halation;
                    cb->fxParams4[1] = g.prismEdge;
                    cb->fxParams4[2] = g.anamorphicFlare;
                    cb->fxParams4[3] = g.colorDensity;
                    ctx->Unmap(gradeCb.Get(), 0);
                }
                ID3D11ShaderResourceView* gSrvs[2] = { canvasSrv.Get(), gLut ? gLut->srv.Get() : nullptr };
                ctx->PSSetConstantBuffers(0, 1, gradeCb.GetAddressOf());
                ctx->PSSetShaderResources(0, 2, gSrvs);
                ctx->Draw(3, 0);
                ID3D11ShaderResourceView* nullSrvs[2] = { nullptr, nullptr };
                ctx->PSSetShaderResources(0, 2, nullSrvs);
                if (!isLast || copyBackToCanvas) {
                    ID3D11RenderTargetView* nr = nullptr;
                    ctx->OMSetRenderTargets(1, &nr, nullptr);
                    ctx->CopyResource(canvasTex.Get(), gradedTex.Get());
                }
            }
            if (copyBackToCanvas) {
                ctx->OMSetRenderTargets(1, canvasRtv.GetAddressOf(), nullptr);
                ctx->PSSetShader(layerPs.Get(), nullptr, 0);
            }
        };

        for (size_t ci = 0; ci < decoders.size(); ++ci) {
            // Apply any Adjustment Layers positioned strictly below clip `ci` in Z-order!
            if (!job.grades.empty()) {
                std::vector<const GradeSpec*> midGrades;
                for (const auto& g : job.grades) {
                    if (g.enabled && g.afterClipCount == (int)ci && tMs >= g.tlStartMs && tMs < g.tlEndMs) {
                        midGrades.push_back(&g);
                    }
                }
                if (!midGrades.empty()) runGradesList(midGrades, true);
            }
            auto& dec = decoders[ci];
            const auto& c = dec.spec;
            double cStart = c.tlStartMs;
            double cEnd = c.effectiveEndMs();

            if (tMs > cEnd + 350.0) {
                if (preloader.getState(ci) != 0) preloader.closeClipAsync(ci);
                if (matteDecoders[ci].opened) matteDecoders[ci].close();
                continue;
            }
            if (tMs < cStart - lookaheadMs) continue;

            int st = preloader.getState(ci);
            if (tMs < cStart) {
                // Async background lookahead warm-up (keeps spare VRAM fed with upcoming NVDEC decoders!)
                if (st == 0 && !c.isImage && !c.forceFfmpegPipe && preloader.activeCount() < maxPreloadDecoders) {
                    preloader.enqueueOpen(ci);
                }
                continue;
            }

            if (st == 1) {
                st = preloader.waitUntilReady(ci);
            } else if (st == 0) {
                bool ok = dec.open(dev.Get(), dxgiMgr.Get(), wicFactory.Get(), job.ffmpegPath, job.fps);
                preloader.markMainOpen(ci, ok);
                st = ok ? 2 : 3;
            }
            if (st != 2 || !dec.opened) {
                fprintf(stderr, "ERROR: Failed to open clip %s\n", c.filePath.c_str());
                return 21;
            }
            if (tMs >= cEnd) continue;

            double localMs = tMs - cStart;
            double clampedLocalMs = std::min(localMs, c.durMs);
            double u = std::clamp(clampedLocalMs / std::max(1.0, c.durMs), 0.0, 1.0);
            double srcProg = mapTimelineToSourceProgress(u, c.speedCurve, c.curveWinLo, c.curveWinHi, c.customCurvePts);
            double srcMs = c.srcStartMs + (srcProg * c.durMs) * c.speed;
            if (!dec.advanceTo(dev.Get(), ctx.Get(), srcMs)) continue;

            // Lazy-open & advance synchronized Track Matte decoder when mShape == 4
            bool hasActiveMatte = false;
            ClipDecoder& mdec = matteDecoders[ci];
            if (c.maskShape == 4 && !c.mattePath.empty()) {
                if (!mdec.opened) {
                    mdec.open(dev.Get(), dxgiMgr.Get(), wicFactory.Get(), job.ffmpegPath, job.fps);
                }
                if (mdec.opened) {
                    double matteSrcMs = std::max(0.0, clampedLocalMs + c.matteOffsetMs);
                    if (mdec.advanceTo(dev.Get(), ctx.Get(), matteSrcMs)) {
                        hasActiveMatte = (mdec.srvY != nullptr || mdec.srvRgba != nullptr);
                    }
                }
            }

            if (c.maskShape == 4 && !hasActiveMatte) {
                fprintf(stderr, "ERROR: Failed to decode track matte %s at %.1f ms\n",
                        c.mattePath.c_str(), clampedLocalMs + c.matteOffsetMs);
                return 22;
            }

            float alpha = evalKeyframes(c.opacityKf, localMs, c.opacity);
            float dipBlack = 0.0f;
            float dipWhite = 0.0f;
            float burnAlpha = 0.0f;
            float glitchAmt = 0.0f;
            float wipeMode = 0.0f;
            float wipeProg = 1.0f;
            float slideX = 0.0f;
            float slideY = 0.0f;
            float animScaleMul = 1.0f;
            float animRotAdd = 0.0f;
            float animBlur = 0.0f;

            float fadeAlpha = 1.0f;
            if (c.fadeInMs > 30.0 && localMs < c.fadeInMs) {
                fadeAlpha = std::min(fadeAlpha, (float)(localMs / c.fadeInMs));
            }
            // Do NOT apply fadeOutMs when clip transitions into the next clip via an outgoing tail (prevents 1-frame dark flash!)
            if (c.outTailMs <= 30.0 && c.fadeOutMs > 30.0 && localMs > (c.durMs - c.fadeOutMs) && localMs <= c.durMs) {
                fadeAlpha = std::min(fadeAlpha, (float)std::max(0.0, (c.durMs - localMs) / c.fadeOutMs));
            }
            float trAlpha = 1.0f;
            if (c.trDurMs > 30.0 && localMs < c.trDurMs) {
                float p = (float)(localMs / c.trDurMs);
                float ease = p * p * (3.0f - 2.0f * p);
                if (c.trType == "fade" || c.trType == "dissolve" || c.trType == "film_dissolve" || c.trType == "zoomin" || c.trType == "additive_dissolve") {
                    trAlpha = p;
                    if (c.trType == "zoomin") animScaleMul *= (0.68f + 0.32f * ease);
                } else if (c.trType == "cross_zoom") {
                    trAlpha = std::min(1.0f, ease * 1.25f);
                    animScaleMul *= (0.74f + 0.26f * ease);
                    animBlur = std::max(animBlur, std::sin(p * 3.14159265f) * 1.15f);
                } else if (c.trType == "dip_black") {
                    dipBlack = std::max(0.0f, 1.0f - p * 2.0f);
                } else if (c.trType == "dip_white") {
                    dipWhite = std::max(0.0f, 1.0f - p * 2.0f);
                } else if (c.trType == "light_burn") {
                    if (p < 0.45f) trAlpha = 0.0f;
                    else {
                        float q = (p - 0.45f) / 0.55f;
                        trAlpha = std::min(1.0f, q * 1.6f);
                        burnAlpha = std::cos(std::min(1.0f, q) * 1.5707963f) * 0.92f;
                    }
                } else if (c.trType == "glitch_cut") {
                    if (p < 0.48f) trAlpha = 0.0f;
                    glitchAmt = std::sin(p * 3.14159265f);
                    slideX += std::sin(p * 48.0f) * 0.06f * glitchAmt;
                } else if (c.trType == "wipeleft") {
                    wipeMode = 1.0f; wipeProg = ease;
                } else if (c.trType == "wiperight") {
                    wipeMode = 2.0f; wipeProg = ease;
                } else if (c.trType == "circleopen") {
                    wipeMode = 3.0f; wipeProg = ease;
                } else if (c.trType == "split_open") {
                    wipeMode = 4.0f; wipeProg = ease;
                } else if (c.trType == "slideleft") {
                    slideX += 2.0f * (1.0f - ease);
                } else if (c.trType == "slideright") {
                    slideX -= 2.0f * (1.0f - ease);
                } else if (c.trType == "whip_left") {
                    slideX += 2.0f * (1.0f - ease);
                    animBlur = std::max(animBlur, std::sin(p * 3.14159265f) * 1.25f);
                } else if (c.trType == "whip_right") {
                    slideX -= 2.0f * (1.0f - ease);
                    animBlur = std::max(animBlur, std::sin(p * 3.14159265f) * 1.25f);
                }
            }
            alpha *= std::min(fadeAlpha, trAlpha);
            if (c.outTailMs > 30.0 && localMs > c.durMs) {
                float p = (float)std::clamp((localMs - c.durMs) / c.outTailMs, 0.0, 1.0);
                float ease = p * p * (3.0f - 2.0f * p);
                if (c.outTailType == "dip_black") dipBlack = std::min(1.0f, p * 2.0f);
                else if (c.outTailType == "dip_white") dipWhite = std::min(1.0f, p * 2.0f);
                else if (c.outTailType == "light_burn") {
                    if (p >= 0.55f) alpha = 0.0f;
                    else burnAlpha = std::sin(std::min(1.0f, p / 0.55f) * 1.5707963f) * 0.92f;
                } else if (c.outTailType == "additive_dissolve") alpha *= (1.0f - p);
                else if (c.outTailType == "whip_left") {
                    slideX -= 2.0f * ease;
                    animBlur = std::max(animBlur, std::sin(p * 3.14159265f) * 1.25f);
                } else if (c.outTailType == "whip_right") {
                    slideX += 2.0f * ease;
                    animBlur = std::max(animBlur, std::sin(p * 3.14159265f) * 1.25f);
                } else if (c.outTailType == "cross_zoom") {
                    animScaleMul *= (1.0f + 0.36f * ease);
                    animBlur = std::max(animBlur, std::sin(p * 3.14159265f) * 1.15f);
                    alpha *= std::max(0.0f, 1.0f - ease * 0.95f);
                } else if (c.outTailType == "glitch_cut") {
                    glitchAmt = std::sin(p * 3.14159265f);
                    if (p >= 0.52f) alpha = 0.0f;
                }
            }

            // Native Clip Animations (in / out / combo — including focus_pull & blur_out!)
            if (c.animIn != "none" && c.animInMs > 30.0 && localMs < c.animInMs) {
                float p = (float)(localMs / c.animInMs);
                float ease = 1.0f - (1.0f - p) * (1.0f - p) * (1.0f - p);
                alpha *= std::min(1.0f, p / 0.55f);
                if (c.animIn == "pop_in") animScaleMul *= (0.72f + 0.28f * ease);
                else if (c.animIn == "slide_up") slideY += 0.35f * (1.0f - ease);
                else if (c.animIn == "slide_down") slideY -= 0.35f * (1.0f - ease);
                else if (c.animIn == "spin_in") animRotAdd += -27.5f * (1.0f - ease);
                else if (c.animIn == "focus_pull") animBlur = std::max(animBlur, 1.0f - ease);
            }
            if (c.animOut != "none" && c.animOutMs > 30.0 && localMs > (c.durMs - c.animOutMs) && localMs <= c.durMs) {
                float p = (float)std::clamp((localMs - (c.durMs - c.animOutMs)) / c.animOutMs, 0.0, 1.0);
                alpha *= (1.0f - p);
                if (c.animOut == "zoom_out") animScaleMul *= (1.0f - 0.22f * p);
                else if (c.animOut == "slide_down") slideY += 0.35f * p;
                else if (c.animOut == "blur_out") animBlur = std::max(animBlur, p);
            }
            if (c.animCombo != "none") {
                float k = std::clamp(c.animComboIntensity, 0.15f, 1.0f);
                float locSec = (float)(clampedLocalMs / 1000.0);
                if (c.animCombo == "ken_burns_in") animScaleMul *= (1.0f + 0.20f * k * (float)u);
                else if (c.animCombo == "ken_burns_out") animScaleMul *= (1.0f + 0.20f * k * (1.0f - (float)u));
                else if (c.animCombo == "pendulum") animRotAdd += 5.4f * k * std::sin(locSec * 2.4f);
                else if (c.animCombo == "handheld") {
                    animRotAdd += 1.4f * k * std::sin(locSec * 1.1f);
                    slideX += 0.012f * k * std::sin(locSec * 1.9f);
                    slideY += 0.010f * k * std::cos(locSec * 1.5f);
                } else if (c.animCombo == "beat_pulse") {
                    animScaleMul *= (1.0f + 0.05f * k * std::max(0.0f, std::sin(locSec * 6.283185f * 2.0f)));
                }
            }

            float curScale = evalKeyframes(c.scaleKf, localMs, c.scale) * animScaleMul;
            float curX = evalKeyframes(c.xKf, localMs, c.x) + slideX;
            float curY = evalKeyframes(c.yKf, localMs, c.y) + slideY;
            float curRot = evalKeyframes(c.rotKf, localMs, c.rotDeg) + animRotAdd;
            float rad = curRot * 3.14159265f / 180.0f;
            float curMaskX = evalKeyframes(c.maskXKf, localMs, c.maskX);
            float curMaskY = evalKeyframes(c.maskYKf, localMs, c.maskY);
            float curMaskW = evalKeyframes(c.maskWKf, localMs, c.maskW);
            float curMaskH = evalKeyframes(c.maskHKf, localMs, c.maskH);
            float curMaskRot = evalKeyframes(c.maskRotKf, localMs, c.maskRotDeg);
            float maskRad = curMaskRot * 3.14159265f / 180.0f;

            CachedLut* clipLut = (!c.lutPath.empty() && lutCache.count(c.lutPath)) ? &lutCache[c.lutPath] : nullptr;

            auto drawLayerPass = [&](float blurBgPassStrength, int effectiveBlendMode) {
                if (effectiveBlendMode > 0 && snapTex && snapSrv) {
                    ctx->CopyResource(snapTex.Get(), canvasTex.Get());
                    ctx->OMSetBlendState(nullptr, blendFactor, 0xFFFFFFFF);
                } else {
                    ctx->OMSetBlendState(alphaBlend.Get(), blendFactor, 0xFFFFFFFF);
                }

                D3D11_MAPPED_SUBRESOURCE mapped = {};
                if (SUCCEEDED(ctx->Map(layerCb.Get(), 0, D3D11_MAP_WRITE_DISCARD, 0, &mapped))) {
                    LayerCB* cb = (LayerCB*)mapped.pData;
                    cb->transform0[0] = curScale * c.boxScaleX;
                    cb->transform0[1] = curScale * c.boxScaleY;
                    cb->transform0[2] = curX;
                    cb->transform0[3] = curY;
                    cb->transform1[0] = std::cos(rad);
                    cb->transform1[1] = std::sin(rad);
                    cb->transform1[2] = outAspect;
                    cb->transform1[3] = (float)dec.srcW / (float)std::max(1u, dec.srcH);
                    cb->params0[0] = alpha;
                    cb->params0[1] = dipBlack;
                    cb->params0[2] = dipWhite;
                    cb->params0[3] = c.fitCover ? 1.0f : 0.0f;
                    cb->params1[0] = wipeMode;
                    cb->params1[1] = wipeProg;
                    cb->params1[2] = (float)dec.srcW / (float)std::max(1u, dec.texW);
                    cb->params1[3] = (float)dec.srcH / (float)std::max(1u, dec.texH);
                    cb->params2[0] = (c.isImage || dec.isRgbaStream) ? 1.0f : 0.0f;
                    cb->params2[1] = c.flipH ? 1.0f : 0.0f;
                    cb->params2[2] = c.flipV ? 1.0f : 0.0f;
                    cb->params2[3] = (c.borderRadiusPx > 0.5f) ? (c.borderRadiusPx / 1080.0f) : 0.0f;
                    cb->crop[0] = c.cropLeft;
                    cb->crop[1] = c.cropTop;
                    cb->crop[2] = c.cropRight;
                    cb->crop[3] = c.cropBottom;
                    cb->color0[0] = c.brightness;
                    cb->color0[1] = c.contrast;
                    cb->color0[2] = c.saturation;
                    cb->color0[3] = (c.colorEnabled && c.vignette > 0.02f) ? std::min(1.56f, 0.3f + c.vignette * 0.9f) : 0.0f;
                    cb->color1[0] = c.temp;
                    cb->color1[1] = c.tint;
                    cb->color1[2] = c.colorEnabled ? 1.0f : 0.0f;
                    cb->color1[3] = c.colorEnabled ? c.sharpen : 0.0f;
                    cb->liftVec[0] = c.liftR; cb->liftVec[1] = c.liftG; cb->liftVec[2] = c.liftB;
                    cb->liftVec[3] = (c.colorEnabled && clipLut && clipLut->size > 0) ? 1.0f : 0.0f;
                    cb->gammaVec[0] = c.gammaR; cb->gammaVec[1] = c.gammaG; cb->gammaVec[2] = c.gammaB;
                    cb->gammaVec[3] = clipLut ? (float)clipLut->size : 0.0f;
                    cb->gainVec[0] = c.gainR; cb->gainVec[1] = c.gainG; cb->gainVec[2] = c.gainB;
                    cb->gainVec[3] = c.lutIntensity;
                    cb->gradParams[0] = (float)c.gradientType;
                    cb->gradParams[1] = c.gradientOpacity;
                    cb->gradParams[2] = (float)effectiveBlendMode;
                    cb->gradParams[3] = blurBgPassStrength;
                    cb->fxParams[0] = c.filmGrain;
                    cb->fxParams[1] = c.dreamGlow;
                    cb->fxParams[2] = c.rgbSplit;
                    cb->fxParams[3] = c.vhsRetro;
                    cb->fxParams2[0] = c.cinemaBars;
                    cb->fxParams2[1] = tSec;
                    cb->fxParams2[2] = 1.0f / (float)job.width;
                    cb->fxParams2[3] = 1.0f / (float)job.height;
                    cb->chroma0[0] = (float)c.chromaMode;
                    cb->chroma0[1] = c.chromaSim;
                    cb->chroma0[2] = c.chromaSmooth;
                    cb->chroma0[3] = c.chromaSpill;
                    cb->chroma1[0] = c.chromaR; cb->chroma1[1] = c.chromaG; cb->chroma1[2] = c.chromaB; cb->chroma1[3] = c.faceCropBias;
                    cb->mask0[0] = (float)c.maskShape;
                    cb->mask0[1] = curMaskX;
                    cb->mask0[2] = curMaskY;
                    cb->mask0[3] = c.maskFeather;
                    cb->mask1[0] = curMaskW;
                    cb->mask1[1] = curMaskH;
                    cb->mask1[2] = std::cos(maskRad);
                    cb->mask1[3] = std::sin(maskRad);
                    cb->mask2[0] = c.maskInvert ? 1.0f : 0.0f;
                    cb->mask2[1] = animBlur;
                    cb->mask2[2] = burnAlpha;
                    cb->mask2[3] = glitchAmt;
                    cb->fxParams3[0] = c.mosaic;
                    cb->fxParams3[1] = c.tiltShift;
                    cb->fxParams3[2] = c.oldFilm;
                    cb->fxParams3[3] = c.lightLeak;
                    cb->borderParams[0] = c.borderR;
                    cb->borderParams[1] = c.borderG;
                    cb->borderParams[2] = c.borderB;
                    cb->borderParams[3] = (c.borderWidthPx > 0.3f) ? std::max(1.0f, (c.borderWidthPx / 1080.0f) * (float)job.width) : 0.0f;
                    cb->slowMoParams[0] = (dec.prevSrvY && dec.prevSrvUV) ? dec.smoothPrevWeight : 0.0f;
                    cb->slowMoParams[1] = c.matteChoke;
                    cb->slowMoParams[2] = (hasActiveMatte && mdec.srvRgba != nullptr) ? 1.0f : 0.0f;
                    cb->slowMoParams[3] = (float)c.matteMode;
                    cb->fxParams4[0] = c.halation;
                    cb->fxParams4[1] = c.prismEdge;
                    cb->fxParams4[2] = c.anamorphicFlare;
                    cb->fxParams4[3] = c.colorDensity;
                    ctx->Unmap(layerCb.Get(), 0);
                }

                ID3D11ShaderResourceView* srvs[9] = {
                    dec.srvY.Get(),
                    dec.srvUV.Get(),
                    dec.srvRgba.Get(),
                    clipLut ? clipLut->srv.Get() : nullptr,
                    (effectiveBlendMode > 0 && snapSrv) ? snapSrv.Get() : nullptr,
                    (dec.smoothPrevWeight > 0.005f) ? dec.prevSrvY.Get() : nullptr,
                    (dec.smoothPrevWeight > 0.005f) ? dec.prevSrvUV.Get() : nullptr,
                    hasActiveMatte ? mdec.srvY.Get() : nullptr,
                    hasActiveMatte ? mdec.srvRgba.Get() : nullptr
                };
                ctx->PSSetConstantBuffers(0, 1, layerCb.GetAddressOf());
                ctx->PSSetShaderResources(0, 9, srvs);
                ctx->Draw(3, 0);
                ID3D11ShaderResourceView* nullSrvs[9] = { nullptr, nullptr, nullptr, nullptr, nullptr, nullptr, nullptr, nullptr, nullptr };
                ctx->PSSetShaderResources(0, 9, nullSrvs);
            };

            // Optional GPU Blur-BG fill behind contained/scaled clip (ideal for 16:9 inside 9:16 Reels!)
            if (c.blurBg) {
                drawLayerPass(std::clamp(c.blurBgStrength, 0.2f, 1.0f), 0);
            }
            drawLayerPass(0.0f, c.blendMode);
        }

        // Pass 2: Top-level Adjustment Layers (grades positioned above all video/image clips -> final result in gradedTex!)
        ctx->OMSetBlendState(nullptr, blendFactor, 0xFFFFFFFF);
        std::vector<const GradeSpec*> activeGrades;
        for (const auto& g : job.grades) {
            bool isTopGrade = (g.afterClipCount < 0 || g.afterClipCount >= (int)decoders.size());
            if (g.enabled && isTopGrade && tMs >= g.tlStartMs && tMs < g.tlEndMs) activeGrades.push_back(&g);
        }

        bool usedGradedTex = true;
        if (activeGrades.empty()) {
            if (hasAnyPostComposite) {
                ctx->CopyResource(gradedTex.Get(), canvasTex.Get());
            } else {
                usedGradedTex = false;
            }
        } else {
            runGradesList(activeGrades, false);
        }
        ID3D11RenderTargetView* nullRtv = nullptr;
        ctx->OMSetRenderTargets(1, &nullRtv, nullptr);

        // Pass 3: Direct2D 1.1 + DirectWrite GPU Captions, Titles & Word-Level Hormozi/Karaoke Highlight!
        if (d2dCtx && textBrush && shadowBrush && !job.texts.empty()) {
            bool anyText = false;
            for (const auto& t : job.texts) {
                if (tMs >= t.tlStartMs && tMs < t.tlStartMs + t.durMs) { anyText = true; break; }
            }
            if (anyText) {
                d2dCtx->BeginDraw();
                for (size_t ti = 0; ti < job.texts.size(); ++ti) {
                    const auto& t = job.texts[ti];
                    if (tMs < t.tlStartMs || tMs >= t.tlStartMs + t.durMs || !textFormats[ti]) continue;
                    double loc = tMs - t.tlStartMs;
                    float op = 1.0f;
                    if (t.fadeInMs > 20.0 && loc < t.fadeInMs) op = (float)(loc / t.fadeInMs);
                    if (t.fadeOutMs > 20.0 && loc > t.durMs - t.fadeOutMs) op = std::min(op, (float)std::max(0.0, (t.durMs - loc) / t.fadeOutMs));
                    if (op <= 0.01f) continue;

                    std::wstring wTxt;
                    std::vector<std::pair<UINT32, UINT32>> wordRanges;
                    bool hasKaraokeWords = !t.words.empty() && (t.preset == "hormozi" || t.preset == "karaoke");
                    if (hasKaraokeWords) {
                        for (size_t wi = 0; wi < t.words.size(); ++wi) {
                            UINT32 startPos = (UINT32)wTxt.size();
                            std::wstring ww = utf8ToWide(t.words[wi].word);
                            wTxt += ww;
                            wordRanges.push_back({ startPos, (UINT32)ww.size() });
                            if (wi + 1 < t.words.size()) wTxt += L" ";
                        }
                    } else {
                        wTxt = utf8ToWide(t.text);
                    }
                    if (wTxt.empty()) continue;

                    float cx = t.xPos * (float)job.width;
                    float cy = t.yPos * (float)job.height;
                    float boxW = (float)job.width * 0.86f;
                    float boxH = (float)job.height * 0.28f;
                    float ox = cx - boxW * 0.5f;
                    float oy = cy - boxH * 0.5f;

                    ComPtr<IDWriteTextLayout> layout;
                    if (FAILED(dwriteFactory->CreateTextLayout(wTxt.c_str(), (UINT32)wTxt.size(), textFormats[ti].Get(), boxW, boxH, &layout)) || !layout) {
                        continue;
                    }
                    if (t.letterSpacingEm > 0.01f) {
                        ComPtr<IDWriteTextLayout1> layout1;
                        if (SUCCEEDED(layout.As(&layout1)) && layout1) {
                            float scaledPx = std::max(18.0f, (t.fontSize / 1080.0f) * (float)job.width);
                            DWRITE_TEXT_RANGE fullRange = { 0, (UINT32)wTxt.size() };
                            layout1->SetCharacterSpacing(0.0f, scaledPx * t.letterSpacingEm, 0.0f, fullRange);
                        }
                    }

                    // Determine active word ranges (uniform font weight across line -> ZERO reflow & ZERO outline shift!)
                    std::vector<DWRITE_TEXT_RANGE> activeWordRanges;
                    if (hasKaraokeWords) {
                        for (size_t wi = 0; wi < t.words.size(); ++wi) {
                            bool active = (t.preset == "karaoke")
                                ? (tMs >= t.words[wi].startMs)
                                : (tMs >= t.words[wi].startMs && tMs < t.words[wi].endMs);
                            if (active && wordRanges[wi].second > 0) {
                                activeWordRanges.push_back({ wordRanges[wi].first, wordRanges[wi].second });
                            }
                        }
                    }

                    // Optional pill backdrop (bgColor with true alpha!)
                    if (t.hasBg && t.bgA > 0.02f && bgBrush) {
                        DWRITE_TEXT_METRICS tm = {};
                        if (SUCCEEDED(layout->GetMetrics(&tm))) {
                            float padX = std::max(16.0f, job.width * 0.014f);
                            float padY = std::max(8.0f, job.height * 0.008f);
                            D2D1_ROUNDED_RECT pill = D2D1::RoundedRect(
                                D2D1::RectF(
                                    ox + tm.left - padX,
                                    oy + tm.top - padY,
                                    ox + tm.left + tm.width + padX,
                                    oy + tm.top + tm.height + padY
                                ),
                                padY * 1.4f, padY * 1.4f
                            );
                            bgBrush->SetColor(D2D1::ColorF(t.bgR, t.bgG, t.bgB, t.bgA * op));
                            d2dCtx->FillRoundedRectangle(pill, bgBrush.Get());
                        }
                    }

                    float scaledPx = std::max(18.0f, (t.fontSize / 1080.0f) * (float)job.width);
                    float stroke = std::max(2.0f, scaledPx * (t.preset == "minimal" ? 0.024f : 0.048f));

                    // Match compositor.ts: draw 8-way outline on neon OR transparent-bg captions (clean crisp text on dark pills!)
                    if (t.preset == "neon" || !t.hasBg || t.bgA < 0.45f) {
                        if (t.preset == "neon") {
                            shadowBrush->SetColor(D2D1::ColorF(t.accR, t.accG, t.accB, 0.88f * op));
                        } else {
                            shadowBrush->SetColor(D2D1::ColorF(0.03f, 0.03f, 0.06f, 0.92f * op));
                        }
                        static const float kDirs[8][2] = {
                            {-1, 0}, {1, 0}, {0, -1}, {0, 1},
                            {-0.707f, -0.707f}, {0.707f, -0.707f}, {-0.707f, 0.707f}, {0.707f, 0.707f}
                        };
                        for (int k = 0; k < 8; ++k) {
                            d2dCtx->DrawTextLayout(
                                D2D1::Point2F(ox + kDirs[k][0] * stroke, oy + kDirs[k][1] * stroke),
                                layout.Get(), shadowBrush.Get()
                            );
                        }
                        shadowBrush->SetColor(D2D1::ColorF(0.0f, 0.0f, 0.0f, 0.65f * op));
                        d2dCtx->DrawTextLayout(D2D1::Point2F(ox + stroke * 0.8f, oy + stroke * 1.6f), layout.Get(), shadowBrush.Get());
                    }

                    // Apply word-level active highlight color AFTER outlines
                    textBrush->SetColor(D2D1::ColorF(t.r, t.g, t.b, op));
                    if (!activeWordRanges.empty() && accentBrush) {
                        bool sameBgAndAcc = t.hasBg &&
                            std::fabs(t.bgR - t.accR) < 0.05f &&
                            std::fabs(t.bgG - t.accG) < 0.05f &&
                            std::fabs(t.bgB - t.accB) < 0.05f;
                        if (t.preset == "karaoke" && sameBgAndAcc) {
                            accentBrush->SetColor(D2D1::ColorF(1.0f, 1.0f, 1.0f, op));
                        } else {
                            accentBrush->SetColor(D2D1::ColorF(t.accR, t.accG, t.accB, op));
                        }
                        for (const auto& wr : activeWordRanges) {
                            layout->SetDrawingEffect(accentBrush.Get(), wr);
                        }
                    }
                    d2dCtx->DrawTextLayout(D2D1::Point2F(ox, oy), layout.Get(), textBrush.Get());
                }
                HRESULT ehr = d2dCtx->EndDraw();
                if (FAILED(ehr)) {
                    fprintf(stderr, "WARN: D2D1 EndDraw failed hr=0x%08X\n", (unsigned)ehr);
                }
            }
        }

        // Pass 3B: Pre-rendered Canvas2D Motion Title RGBA Overlays (utvideo .mkv streamed lazily per active window!)
        if (!ovPipes.empty()) {
            bool anyOv = false;
            for (auto& op : ovPipes) {
                double oStart = op.spec.tlStartMs;
                double oEnd = oStart + op.spec.durMs;
                if (tMs > oEnd + 250.0) {
                    if (op.opened) op.close();
                    continue;
                }
                if (tMs >= oStart && tMs < oEnd) {
                    if (!op.opened) op.open(dev.Get());
                    int targetIdx = std::max(0, (int)std::floor(((tMs - oStart) / 1000.0) * op.spec.fps));
                    if (op.advanceTo(ctx.Get(), targetIdx)) {
                        if (!anyOv) {
                            ctx->OMSetRenderTargets(1, gradedRtv.GetAddressOf(), nullptr);
                            ctx->RSSetViewports(1, &vpRect);
                            ctx->RSSetState(nullptr);
                            ctx->OMSetDepthStencilState(nullptr, 0);
                            ctx->IASetInputLayout(nullptr);
                            ctx->IASetPrimitiveTopology(D3D11_PRIMITIVE_TOPOLOGY_TRIANGLELIST);
                            ctx->VSSetShader(vs.Get(), nullptr, 0);
                            ctx->PSSetShader(ovPs.Get(), nullptr, 0);
                            ctx->PSSetSamplers(0, 1, linSmp.GetAddressOf());
                            ctx->OMSetBlendState(alphaBlend.Get(), blendFactor, 0xFFFFFFFF);
                            anyOv = true;
                        }
                        ID3D11ShaderResourceView* s = op.srv.Get();
                        ctx->PSSetShaderResources(0, 1, &s);
                        ctx->Draw(3, 0);
                        ID3D11ShaderResourceView* ns = nullptr;
                        ctx->PSSetShaderResources(0, 1, &ns);
                    }
                }
            }
            if (anyOv) {
                ID3D11RenderTargetView* nr = nullptr;
                ctx->OMSetRenderTargets(1, &nr, nullptr);
            }
        }

        // Pass 4: Hardware VideoProcessor GPU BGRA -> NV12 Rec.709 into Refcount-Safe Ring Buffer
        int ringIdx = f % ringN;
        {
            int waitMs = 0;
            while (getRefCount(outNv12Ring[ringIdx].Get()) > ringBaseRef[ringIdx]) {
                if (waitMs >= 4000) {
                    fprintf(stderr, "ERROR: Encoder surface busy at frame %d\n", f);
                    return 18;
                }
                Sleep(1);
                ++waitMs;
            }
        }
        D3D11_VIDEO_PROCESSOR_STREAM stream = {};
        stream.Enable = TRUE;
        stream.pInputSurface = usedGradedTex ? vpInView.Get() : vpCanvasInView.Get();
        HRESULT blt = vctx->VideoProcessorBlt(vp.Get(), vpOutViews[ringIdx].Get(), (UINT)f, 1, &stream);
        if (FAILED(blt)) {
            fprintf(stderr, "ERROR: Video conversion failed at frame %d (hr=0x%08X)\n", f, (unsigned)blt);
            return 18;
        }
        ctx->End(frameReady[ringIdx].Get());
        ctx->Flush();
        pendingEnc.push_back({ f, ringIdx });

        if (pendingEnc.size() >= deferEncFrames) {
            PendingEncFrame pf = pendingEnc.front();
            pendingEnc.pop_front();
            int subRc = submitReadyFrame(pf);
            if (subRc != 0) return subRc;
        }

        if (f % 30 == 0 || f == totalFrames - 1) {
            double wall = std::chrono::duration<double>(std::chrono::steady_clock::now() - tStart).count();
            double renSec = (double)(f + 1) / (double)job.fps;
            double spd = renSec / std::max(0.05, wall);
            fprintf(stderr, "PROGRESS|%d|%d|%.2f|%.2f|%.1f\n", f + 1, totalFrames, renSec, spd, spd * job.fps);
            fflush(stderr);
        }
    }

    while (!pendingEnc.empty()) {
        PendingEncFrame pf = pendingEnc.front();
        pendingEnc.pop_front();
        int subRc = submitReadyFrame(pf);
        if (subRc != 0) return subRc;
    }

    preloader.stop();
    for (auto& d : decoders) d.close();
    for (auto& md : matteDecoders) md.close();
    for (auto& o : ovPipes) o.close();
    HRESULT fhr = writer->Finalize();
    if (FAILED(fhr)) {
        fprintf(stderr, "ERROR: SinkWriter Finalize failed (hr=0x%08X)\n", (unsigned)fhr);
        return 20;
    }

    double totalWall = std::chrono::duration<double>(std::chrono::steady_clock::now() - tStart).count();
    fprintf(stderr, "DONE|%.2f|%.2fx|%.1ffps\n", totalWall, totalDurSec / std::max(0.05, totalWall), (double)totalFrames / std::max(0.05, totalWall));
    fflush(stderr);
    return 0;
}

int main(int argc, char** argv) {
    if (argc < 2) {
        fprintf(stderr, "Usage: shutdacut-gpu-render.exe <manifest.sdcrender>\n");
        return 1;
    }

    RenderJob job;
    if (!loadRenderManifest(argv[1], job)) {
        fprintf(stderr, "ERROR: Failed to load render manifest: %s\n", argv[1]);
        return 2;
    }

    timeBeginPeriod(1);
    CoInitializeEx(nullptr, COINIT_MULTITHREADED);
    MFStartup(MF_VERSION);
    int rc = runRender(job);
    MFShutdown();
    CoUninitialize();
    timeEndPeriod(1);
    return rc;
}
