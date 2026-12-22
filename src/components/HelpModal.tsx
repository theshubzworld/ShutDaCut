import React, { useState } from 'react';
import {
  AudioWaveform,
  BookOpen,
  CheckCircle2,
  Coffee,
  Cpu,
  Film,
  FolderOpen,
  HelpCircle,
  Keyboard,
  Layers,
  Palette,
  Play,
  Scissors,
  Sliders,
  Smartphone,
  Sparkles,
  Type,
  Wand2,
  X,
  Zap,
} from 'lucide-react';
import { useEditorStore } from '../store/editorStore';
import { DuotoneCoffee, DuotoneGuide } from './StudioIcons';

type GuideTabId = 'quickstart' | 'workflows' | 'shortcuts' | 'engine';

interface WorkflowRecipe {
  id: string;
  title: string;
  subtitle: string;
  badge: string;
  icon: React.FC<{ className?: string }>;
  steps: Array<{ heading: string; detail: string }>;
  shortcuts: string[];
  proTip: string;
}

const WORKFLOW_RECIPES: WorkflowRecipe[] = [
  {
    id: 'youtube-cinema',
    title: 'Cinematic YouTube Story & Documentary (16:9)',
    subtitle: 'Full narrative edit with film color grading, live scopes, motion titles & fast NVENC master export.',
    badge: '16:9 Cinema',
    icon: Film,
    steps: [
      {
        heading: '1. Import & Rough Cut',
        detail:
          'Drop raw footage into the Media Pool and drag clips onto V1. Use Space to play, C to split at the playhead, and Q / W to ripple-trim clip starts or ends without leaving gaps.',
      },
      {
        heading: '2. Grade Everything at Once with an Adjustment Layer',
        detail:
          'Click + Adjustment (or Ctrl+K → Add Adjustment Layer) above V1 and stretch it across your scene. In Inspector → Color, load a .CUBE 3D LUT or tune the 3-Way Color Wheels (Shadows / Midtones / Highlights) while watching the live RGB Parade / Waveform scopes.',
      },
      {
        heading: '3. Add Native Animated Motion Titles',
        detail:
          'Switch the left dock to Titles (100 built-in motion templates). Hover any card for a live preview on the monitor — click to drop Cinema Openers, Breaking Press Strips, Lower Thirds, or Cast Credits onto T1. Double-click the title right on the preview canvas to edit text.',
      },
      {
        heading: '4. Smooth Cuts & Fast GPU Export',
        detail:
          'Select clips and press Shift+D for Cross Dissolves (or pick Film Dissolve / Dip to Black in Inspector). Press Ctrl+E, choose Match Source + Master quality, and export via Chunked NVENC GPU ×2.',
      },
    ],
    shortcuts: ['C Split', 'Q / W Ripple Trim', 'Shift+D Dissolve', 'Ctrl+E Export'],
    proTip:
      'Once you dial in a signature film grade, click ★ Save as My Look in Inspector → Color so you can apply the exact same LUT + wheels to future projects in 1 click.',
  },
  {
    id: 'viral-reels',
    title: 'Viral 9:16 Reels, Shorts & TikTok (from 16:9 Video)',
    subtitle: 'Convert widescreen footage to vertical, add word-synced captions, hook titles & beat-matched cuts.',
    badge: '9:16 Vertical',
    icon: Smartphone,
    steps: [
      {
        heading: '1. 1-Click Smart Reframe to 9:16',
        detail:
          'In the Monitor toolbar (or Ctrl+K), choose Smart Reframe → 9:16 Blur BG (keeps full widescreen frame over a cinematic blurred background) or 9:16 Crop (edge-to-edge punch-in). Title safe margins adjust automatically.',
      },
      {
        heading: '2. Generate Word-Synced Karaoke Captions (Groq Whisper)',
        detail:
          'Ctrl+Click the clips you want, then open Script and check the selection count. For songs, choose Song Lyrics and the sung language. Generate sends the selected audio ranges to Groq using your key. Choose Local only to use an installed Whisper model offline.',
      },
      {
        heading: '3. Open with a Scroll-Stopping Hook Title',
        detail:
          'Open Left Dock → Titles → Hooks. Drop Marker Highlighter, Staggered Word Stack, or Kinetic Slam onto T1 for the first 3 seconds. Customize colors and accent bars in Inspector → Text.',
      },
      {
        heading: '4. Cut on the Music Beat',
        detail:
          'Select your background track on A2, run Ctrl+K → Detect Beats (Auto Markers), and enable Snap (N). Your cuts and B-roll will magnet-snap directly onto beat markers.',
      },
    ],
    shortcuts: ['N Snap', 'M Marker', 'Ctrl+K Detect Beats', 'Shift+Z Fit View'],
    proTip:
      'Enable Safe Zones (grid icon under the monitor) to verify your captions and hooks stay clear of Instagram Reels / YouTube Shorts UI buttons on the right and bottom edges.',
  },
  {
    id: 'greenscreen-masks',
    title: 'Green Screen, Stock VFX Overlays & Feathered Masks',
    subtitle: 'Key out studio backdrops, remove black backgrounds from stock fire/smoke, and create selective spotlights.',
    badge: 'VFX & Masking',
    icon: Wand2,
    steps: [
      {
        heading: '1. Green / Blue Screen Removal (WebGL2 GPU)',
        detail:
          'Place your background on V1 and green-screen clip on V2. Open Inspector → Clip → Chroma / Luma Key, turn it On, pick Chroma mode, click the Eyedropper color, and dial Similarity, Smoothness, and Spill Suppress to clean green edge halos.',
      },
      {
        heading: '2. Stock VFX Overlays Without Transparency',
        detail:
          'For fire, smoke, film burns, or light leaks on a black background, either switch Blend Mode to Screen / Add OR enable Chroma / Luma Key → Luma (No Black) for crisp alpha cutout.',
      },
      {
        heading: '3. Feathered Shape Masks (Picture-in-Picture & Split)',
        detail:
          'Open Inspector → Clip → Feathered Mask and pick Circle, Rectangle, or Linear. Adjust Center X/Y, Width, Height, Rotation, Feather, and Invert. Masked clips display a purple MSK badge on the timeline.',
      },
      {
        heading: '4. Selective Color Vignette / Spotlight via Masked Adjustment Layer',
        detail:
          'Add an Adjustment Layer above your footage, brighten Highlights or warm the look, then add a Feathered Circle Mask (or Invert it to darken only the outer edges). Both preview and FFmpeg export match 1:1.',
      },
    ],
    shortcuts: ['E Toggle Clip On/Off', 'Ctrl+Shift+C Copy FX', 'Ctrl+Shift+V Paste FX'],
    proTip:
      'You can combine a Feathered Mask with a Blend Mode (like Screen) on the same clip — ShutDaCut composites the soft mask cleanly before blending in both preview and FFmpeg export.',
  },
  {
    id: 'long-timeline-batch',
    title: 'Batch Speed Editing on Long Timelines (5–30 min)',
    subtitle: 'Stay fast on heavy multi-track edits using wide zoom, clip grouping, selective paste & reusable presets.',
    badge: 'Pro Speed',
    icon: Layers,
    steps: [
      {
        heading: '1. Navigate Long Timelines Effortlessly',
        detail:
          'Press Shift+Z to fit the entire timeline into view (scales all the way down to 0.5 px/sec for 30-minute edits). Press = / - or Ctrl+Scroll to zoom smoothly back into single frames anchored right on your cursor.',
      },
      {
        heading: '2. Lock Multi-Track Beats Together with Clip Groups',
        detail:
          'Drag a marquee box (or Ctrl+Click) around a video clip, its title, and a sound effect, then press Ctrl+G. Grouped clips get a blue LINK badge and select/move together. Press Ctrl+Shift+G to ungroup anytime.',
      },
      {
        heading: '3. Selective Copy / Paste Attributes Across Clips',
        detail:
          'Grade or transform one hero clip, press Ctrl+Shift+C, select 10 other clips, and press Ctrl+Shift+V. In the checklist modal, tick ONLY what you want to apply (e.g., Color & LUT + Mask, without overwriting Audio or Transform).',
      },
      {
        heading: '4. Save Your Brand Presets (My Titles & My Looks)',
        detail:
          'Click ★ Save as My Title in the Text Inspector or ★ Save as My Look in the Color Inspector. Your saved templates persist locally across all projects in the Titles Library and Color tab.',
      },
    ],
    shortcuts: ['Shift+Z Fit', 'Ctrl+G Group', 'Ctrl+Shift+G Ungroup', 'Ctrl+Shift+C / V'],
    proTip:
      'Duplicating (Ctrl+D) or copying/pasting (Ctrl+C → Ctrl+V) a grouped set automatically creates a brand-new independent group so editing the copy never moves your originals.',
  },
  {
    id: 'audio-mastering',
    title: 'Studio Audio Mastering, Silence Cut & Waveform Sync',
    subtitle: 'Clean up dialogue, remove dead air in 1 click, align external mic recordings & fit background music.',
    badge: 'Audio Polish',
    icon: AudioWaveform,
    steps: [
      {
        heading: '1. Cut Dead Air Automatically (Cut Da Silence)',
        detail:
          'Select your talking-head clip and open Inspector → Audio → Cut Da Silence (or Ctrl+K → Remove Silence). FFmpeg scans the real waveform, removes pauses cleanly, and ripples the remaining takes together.',
      },
      {
        heading: '2. Sync Camera Audio with External Mic / Song Track',
        detail:
          'Place both clips on separate tracks, Ctrl+Click to select both, right-click → Sync Clips by Audio Waveform. ShutDaCut cross-correlates the audio peaks and snaps them into exact alignment.',
      },
      {
        heading: '3. Broadcast Vocal Chain (EQ + Compressor + De-Noise)',
        detail:
          'Open Inspector → Audio to enable Voice Polish, De-Noise, Vocal Compressor, and 3-Band EQ (Bass / Mid / Treble). Need separate audio edits? Press Ctrl+Shift+A to detach audio onto Track A1.',
      },
      {
        heading: '4. Fit Music to Timeline & Auto-Duck Under Speech',
        detail:
          'Select your music clip on A2 and click Fit to Timeline (Trim/Loop or Stretch) in Inspector → Audio. Enable Auto-Duck Music so background volume dips smoothly whenever dialogue speaks, and drag the white corner dots on clips for instant fades.',
      },
    ],
    shortcuts: ['Ctrl+Shift+A Extract Audio', 'Ctrl+K Remove Silence', 'R Ripple Mode'],
    proTip:
      'Keep an eye on the live Stereo VU Meter on the right edge of the timeline — aim for dialogue peaks around -6 dB to -3 dB and music beds around -18 dB to -14 dB.',
  },
  {
    id: 'motion-keyframes',
    title: 'Smooth Camera Motion & Draggable Keyframes',
    subtitle: 'Animate zoom-ins, pans, rotations, opacity fades & volume swells with 5 easing curves.',
    badge: 'Motion Curves',
    icon: Sliders,
    steps: [
      {
        heading: '1. Set Your Starting Keyframe',
        detail:
          'Move the playhead to where the motion begins. In Inspector → Clip (Transform) or Audio (Volume), click the ◆ diamond next to Scale, Position X/Y, Rotation, Opacity, or Volume.',
      },
      {
        heading: '2. Move Playhead & Adjust Value',
        detail:
          'Scrub forward 1–2 seconds and change the slider (or drag/scale the clip right on the Monitor). ShutDaCut automatically records the second keyframe.',
      },
      {
        heading: '3. Choose a Motion Curve (Easing)',
        detail:
          'In the Keyframe Curve row, pick Linear, Smooth (Ease In/Out), Ease In, Ease Out, or Bounce (spring overshoot). The exact same curve math is compiled into your FFmpeg export.',
      },
      {
        heading: '4. Re-Time Directly on the Timeline',
        detail:
          'Amber ◆ diamonds appear right on the clip bar in the timeline. Drag any diamond left or right to speed up or slow down the motion without opening the Inspector.',
      },
    ],
    shortcuts: ['← / → 1-Frame Step', 'Shift+← / → 5-Frame Step', 'Space Preview'],
    proTip:
      'For quick subtle motion without manual keyframes, open Inspector → Clip → Motion and pick Ken Burns In, Handheld Drift, or Focus Pull In.',
  },
];

const SHORTCUT_GROUPS: Array<{
  title: string;
  items: Array<[string, string]>;
}> = [
  {
    title: 'Playback & Timeline Navigation',
    items: [
      ['Space', 'Play / Pause'],
      ['J / K / L', 'Reverse / Stop / Fast Forward'],
      ['← / →', 'Step 1 Frame Back / Forward'],
      ['Shift + ← / →', 'Step 5 Frames Back / Forward'],
      ['Home / End', 'Jump to Start / End of Timeline'],
      ['Shift + Z', 'Fit Entire Timeline to Screen'],
      ['= / -', 'Zoom In / Out (Cursor-Anchored)'],
      ['Ctrl + Scroll', 'Smooth Mouse-Wheel Zoom'],
    ],
  },
  {
    title: 'Cutting, Trimming & Organization',
    items: [
      ['V / B / Y', 'Select / Blade / Slip Tool'],
      ['C', 'Split Clip(s) at Playhead'],
      ['Q / W', 'Ripple Trim Start / End to Playhead'],
      ['E', 'Enable / Disable Selected Clip(s)'],
      ['Shift + D', 'Toggle Cross Dissolve Transition'],
      ['Ctrl + G', 'Group Selected Clips (LINK)'],
      ['Ctrl + Shift + G', 'Ungroup Selected Clips'],
      ['N / R', 'Toggle Magnetic Snap / Ripple Mode'],
      ['I / O / M', 'Set In Point / Out Point / Marker'],
    ],
  },
  {
    title: 'Attributes, Clipboard & Project',
    items: [
      ['Ctrl + Shift + C', 'Copy Clip Attributes'],
      ['Ctrl + Shift + V', 'Selective Paste Attributes Modal'],
      ['Ctrl + Shift + A', 'Extract Audio to Audio Track'],
      ['Ctrl + C / X / V', 'Copy / Cut / Paste Clips'],
      ['Ctrl + D', 'Duplicate Selected Clip(s)'],
      ['Ctrl + A / Esc', 'Select All / Clear Selection'],
      ['Del / Backspace', 'Delete Selected Clip(s)'],
      ['Ctrl + Z / Ctrl + Y', 'Undo / Redo (Ctrl+Shift+Z)'],
      ['Ctrl + S / Shift + S', 'Save Project / Save As (.sdc)'],
      ['Ctrl + O', 'Open Project (.sdc)'],
      ['Ctrl + K', 'Open Quick Command Palette'],
      ['Ctrl + E', 'Open Export MP4 Studio'],
      ['[ / ] / ?', 'Toggle Media / Inspector / Guide'],
    ],
  },
];

export const HelpModal: React.FC = () => {
  const { helpModalOpen, setHelpModalOpen, setCommandPaletteOpen, setExportModalOpen } = useEditorStore();
  const [activeTab, setActiveTab] = useState<GuideTabId>('quickstart');
  const [activeRecipeId, setActiveRecipeId] = useState<string>(WORKFLOW_RECIPES[0].id);

  if (!helpModalOpen) return null;

  const activeRecipe = WORKFLOW_RECIPES.find((r) => r.id === activeRecipeId) || WORKFLOW_RECIPES[0];

  const tabs: Array<{ id: GuideTabId; label: string; icon: React.FC<{ className?: string }> }> = [
    { id: 'quickstart', label: 'Quick Start', icon: Play },
    { id: 'workflows', label: 'Use Cases (6)', icon: BookOpen },
    { id: 'shortcuts', label: 'Shortcuts', icon: Keyboard },
    { id: 'engine', label: 'GPU & Pro Tips', icon: Cpu },
  ];

  return (
    <div
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-[2px] flex items-center justify-center p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) setHelpModalOpen(false);
      }}
    >
      <div className="w-full max-w-4xl h-[86vh] max-h-[760px] rounded-lg bg-carbon-850 border border-[var(--hairline-strong)] shadow-2xl flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-4 py-3 border-b border-[var(--hairline)] bg-carbon-900 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-7 h-7 rounded bg-signal-500/15 border border-signal-500/35 grid place-items-center shrink-0">
              <DuotoneGuide className="w-4 h-4 text-signal-500" />
            </div>
            <div className="min-w-0">
              <h2 className="font-display text-xs font-bold uppercase tracking-wider text-ink truncate">
                ShutDaCut — How to Use &amp; Studio Workflows
              </h2>
              <p className="text-[10px] text-ink-muted truncate">
                Step-by-step editing recipes, real-world use cases, keyboard shortcuts &amp; GPU export guide
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {tabs.map((tab) => {
              const Icon = tab.icon;
              const isActive = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  onClick={() => setActiveTab(tab.id)}
                  className={`h-7 px-2.5 rounded text-[11px] font-display font-semibold flex items-center gap-1.5 transition-colors border ${
                    isActive
                      ? 'bg-signal-500 text-signal-fg border-signal-600'
                      : 'bg-carbon-850 text-ink-2 border-[var(--hairline)] hover:text-ink hover:bg-carbon-800'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  <span>{tab.label}</span>
                </button>
              );
            })}
            <button
              onClick={() => setHelpModalOpen(false)}
              className="ml-1 p-1.5 rounded hover:bg-carbon-750 text-[#9AA0AC] hover:text-[#F1F3F5]"
              title="Close Guide (Esc)"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 min-h-0 overflow-y-auto sidebar-scroll p-4">
          {activeTab === 'quickstart' && (
            <div className="space-y-5 text-xs">
              {/* 5-Step Pipeline */}
              <div className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-[10px] font-bold uppercase tracking-wider text-signal-500">
                    The 5-Step ShutDaCut Flow
                  </span>
                  <span className="text-[10px] text-[#7D8594]">100% local · Zero watermarks · Frame-accurate FFmpeg</span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-5 gap-2">
                  {[
                    {
                      step: '01',
                      title: 'Import Media',
                      desc: 'Drag videos, photos, audio or .CUBE LUTs into Media Pool, or load the built-in Sample Kit.',
                      icon: FolderOpen,
                    },
                    {
                      step: '02',
                      title: 'Cut & Pace',
                      desc: 'Drop clips on V1–V3 / A1–A2. Slice with C or Blade (B), Ripple Trim with Q / W, Group with Ctrl+G.',
                      icon: Scissors,
                    },
                    {
                      step: '03',
                      title: 'Titles & VFX',
                      desc: 'Pick from 100 Motion Titles, add Chroma/Luma Key, Feathered Masks, or draggable ◆ Keyframes.',
                      icon: Type,
                    },
                    {
                      step: '04',
                      title: 'Color & Audio',
                      desc: 'Grade with .CUBE LUTs, 3-Way Wheels & Live Scopes. Clean voice with EQ, Compressor & Cut Da Silence.',
                      icon: Palette,
                    },
                    {
                      step: '05',
                      title: 'NVENC Export',
                      desc: 'Hit Ctrl+E for Chunked NVENC GPU ×2 rendering with 1:1 RGBA titles, masks, LUTs & seamless audio.',
                      icon: Zap,
                    },
                  ].map((item) => {
                    const Icon = item.icon;
                    return (
                      <div
                        key={item.step}
                        className="p-3 rounded-md bg-carbon-900 border border-[var(--hairline)] flex flex-col gap-1.5"
                      >
                        <div className="flex items-center justify-between">
                          <span className="text-[10px] font-mono font-bold text-signal-500">{item.step}</span>
                          <Icon className="w-3.5 h-3.5 text-[#9AA0AC]" />
                        </div>
                        <div className="font-semibold text-[#F1F3F5] text-[11.5px]">{item.title}</div>
                        <p className="text-[10.5px] text-[#8E96A5] leading-relaxed">{item.desc}</p>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Studio Layout Map */}
              <div className="space-y-2.5">
                <div className="text-[10px] font-bold uppercase tracking-wider text-signal-500">
                  Where Everything Lives in the Studio
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                  <div className="p-3 rounded-md bg-carbon-900 border border-[var(--hairline)] space-y-1.5">
                    <div className="font-semibold text-[#F1F3F5] flex items-center gap-1.5">
                      <Sparkles className="w-3.5 h-3.5 text-signal-500" /> Left Dock: Media · Titles (100) · Effects
                    </div>
                    <p className="text-[11px] text-[#9AA0AC] leading-relaxed">
                      Switch tabs at the top of the left panel. <strong>Media</strong> holds your imported clips,{' '}
                      <strong>Titles</strong> gives you 100 native animated templates + your <em>My Saved Titles</em>{' '}
                      (hover any card for live preview on the monitor!), and <strong>Effects</strong> loads your local
                      LUTs, overlays, stickers, audio &amp; fonts folder.
                    </p>
                  </div>

                  <div className="p-3 rounded-md bg-carbon-900 border border-[var(--hairline)] space-y-1.5">
                    <div className="font-semibold text-[#F1F3F5] flex items-center gap-1.5">
                      <Film className="w-3.5 h-3.5 text-signal-500" /> Center Monitor: Direct Canvas Control
                    </div>
                    <p className="text-[11px] text-[#9AA0AC] leading-relaxed">
                      Drag clips directly on screen to move, grab corner handles to scale/rotate, and{' '}
                      <strong>double-click any Title</strong> to edit headline &amp; subtitle inline. Use the toolbar
                      for <strong>Smart Reframe (9:16 / 16:9)</strong>, Safe Zones, Grid, and{' '}
                      <strong>Before/After Wipe</strong>.
                    </p>
                  </div>

                  <div className="p-3 rounded-md bg-carbon-900 border border-[var(--hairline)] space-y-1.5">
                    <div className="font-semibold text-[#F1F3F5] flex items-center gap-1.5">
                      <Sliders className="w-3.5 h-3.5 text-signal-500" /> Right Inspector: Clip · Color · Audio · Text
                    </div>
                    <p className="text-[11px] text-[#9AA0AC] leading-relaxed">
                      Context-aware controls for whatever is selected: Transform, Motion &amp; Transitions,{' '}
                      <strong>Chroma/Luma Key</strong>, <strong>Feathered Masks</strong>,{' '}
                      <strong>Live Video Scopes &amp; 3-Way Color Wheels</strong>, 3-Band EQ/Compressor, and full
                      Title styling. Works on multi-selected clips simultaneously!
                    </p>
                  </div>

                  <div className="p-3 rounded-md bg-carbon-900 border border-[var(--hairline)] space-y-1.5">
                    <div className="font-semibold text-[#F1F3F5] flex items-center gap-1.5">
                      <Layers className="w-3.5 h-3.5 text-signal-500" /> Bottom Timeline: Multi-Track Precision
                    </div>
                    <p className="text-[11px] text-[#9AA0AC] leading-relaxed">
                      Drag marquee boxes to select multiple clips, right-click any clip for quick actions, drag white
                      corner dots for smooth fade-ins/outs, and drag amber <code>◆</code> diamonds to re-time keyframes.
                      Badges show active states at a glance: <code>LINK</code>, <code>MSK</code>, <code>KEY</code>,{' '}
                      <code>AI</code>, <code>✦</code>.
                    </p>
                  </div>
                </div>
              </div>

              {/* Jump to Use Cases CTA */}
              <div className="p-3 rounded-md bg-signal-500/10 border border-signal-500/30 flex flex-wrap items-center justify-between gap-3">
                <div className="space-y-0.5">
                  <div className="text-xs font-semibold text-[#F1F3F5]">
                    Want step-by-step instructions for a real project?
                  </div>
                  <div className="text-[11px] text-[#9AA0AC]">
                    Open the <strong>Use Cases (6)</strong> tab for YouTube Cinema, 9:16 Reels, Green Screen &amp;
                    Masks, Long Timelines, Audio Mastering, and Keyframes.
                  </div>
                </div>
                <button
                  onClick={() => setActiveTab('workflows')}
                  className="h-7 px-3 rounded bg-signal-500 hover:bg-signal-400 text-[#0C0D0F] text-[11px] font-bold flex items-center gap-1.5 shrink-0"
                >
                  <BookOpen className="w-3.5 h-3.5" />
                  Explore 6 Use Cases
                </button>
              </div>
            </div>
          )}

          {activeTab === 'workflows' && (
            <div className="grid grid-cols-1 md:grid-cols-12 gap-3 h-full">
              {/* Left Recipe Picker */}
              <div className="md:col-span-4 space-y-1.5">
                <div className="px-1 text-[10px] font-bold uppercase tracking-wider text-[#7D8594]">
                  Choose a Workflow
                </div>
                {WORKFLOW_RECIPES.map((recipe) => {
                  const Icon = recipe.icon;
                  const active = recipe.id === activeRecipe.id;
                  return (
                    <button
                      key={recipe.id}
                      onClick={() => setActiveRecipeId(recipe.id)}
                      className={`w-full p-2.5 rounded-md border text-left transition-colors flex items-start gap-2.5 ${
                        active
                          ? 'bg-signal-500/12 border-signal-500/60 text-[#F1F3F5]'
                          : 'bg-carbon-900 border-[var(--hairline)] text-[#9AA0AC] hover:bg-carbon-800 hover:text-[#F1F3F5]'
                      }`}
                    >
                      <div
                        className={`w-7 h-7 rounded grid place-items-center shrink-0 mt-0.5 ${
                          active ? 'bg-signal-500 text-[#0C0D0F]' : 'bg-carbon-850 text-signal-500'
                        }`}
                      >
                        <Icon className="w-3.5 h-3.5" />
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="text-[11px] font-semibold leading-snug">{recipe.title}</div>
                        <span className="inline-block mt-1 px-1.5 py-0.5 rounded bg-carbon-850 border border-[var(--hairline)] text-[9px] font-mono text-signal-400">
                          {recipe.badge}
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>

              {/* Right Active Recipe Details */}
              <div className="md:col-span-8 p-4 rounded-md bg-carbon-900 border border-[var(--hairline)] space-y-4">
                <div className="border-b border-[var(--hairline)] pb-3 space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-sm font-bold text-[#F1F3F5]">{activeRecipe.title}</h3>
                    <span className="px-2 py-0.5 rounded bg-signal-500/15 border border-signal-500/35 text-[10px] font-mono text-signal-400 shrink-0">
                      {activeRecipe.badge}
                    </span>
                  </div>
                  <p className="text-[11px] text-[#9AA0AC]">{activeRecipe.subtitle}</p>
                </div>

                <div className="space-y-2.5">
                  {activeRecipe.steps.map((st, idx) => (
                    <div
                      key={idx}
                      className="p-2.5 rounded bg-carbon-850/90 border border-[var(--hairline)] flex items-start gap-2.5"
                    >
                      <CheckCircle2 className="w-4 h-4 text-signal-500 shrink-0 mt-0.5" />
                      <div className="space-y-0.5">
                        <div className="text-[11.5px] font-semibold text-[#F1F3F5]">{st.heading}</div>
                        <p className="text-[11px] text-[#9AA0AC] leading-relaxed">{st.detail}</p>
                      </div>
                    </div>
                  ))}
                </div>

                {/* Key Shortcuts for this Recipe */}
                <div className="flex flex-wrap items-center gap-1.5 pt-1">
                  <span className="text-[10px] font-mono uppercase tracking-wider text-[#7D8594] mr-1">
                    Key Shortcuts:
                  </span>
                  {activeRecipe.shortcuts.map((sc) => (
                    <kbd
                      key={sc}
                      className="px-2 py-0.5 rounded bg-carbon-850 border border-[var(--hairline-strong)] text-[10px] font-mono text-signal-400"
                    >
                      {sc}
                    </kbd>
                  ))}
                </div>

                {/* Pro Tip */}
                <div className="p-3 rounded bg-emerald-500/10 border border-emerald-500/30 space-y-1">
                  <div className="text-[10px] font-bold uppercase tracking-wider text-emerald-400 flex items-center gap-1.5">
                    <Sparkles className="w-3 h-3" /> Studio Pro Tip
                  </div>
                  <p className="text-[11px] text-[#C8D0DC] leading-relaxed">{activeRecipe.proTip}</p>
                </div>
              </div>
            </div>
          )}

          {activeTab === 'shortcuts' && (
            <div className="space-y-4 text-xs">
              <div className="p-2.5 rounded bg-carbon-900 border border-[var(--hairline)] flex items-center justify-between gap-2 text-[11px] text-[#9AA0AC]">
                <span>
                  Tip: Press <kbd className="px-1.5 py-0.5 rounded bg-carbon-800 text-signal-400 font-mono">Ctrl+K</kbd>{' '}
                  anytime to search and run any tool, grade, smart reframe, or audio action without memorizing shortcuts.
                </span>
                <button
                  onClick={() => {
                    setHelpModalOpen(false);
                    setCommandPaletteOpen(true);
                  }}
                  className="h-6 px-2.5 rounded bg-carbon-800 hover:bg-carbon-750 border border-[var(--hairline-strong)] text-[10px] font-semibold text-[#F1F3F5] shrink-0"
                >
                  Open Ctrl+K
                </button>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                {SHORTCUT_GROUPS.map((group) => (
                  <div
                    key={group.title}
                    className="p-3 rounded-md bg-carbon-900 border border-[var(--hairline)] space-y-2"
                  >
                    <div className="text-[10px] font-bold uppercase tracking-wider text-signal-500 border-b border-[var(--hairline)] pb-1.5">
                      {group.title}
                    </div>
                    <div className="space-y-1.5">
                      {group.items.map(([keys, desc]) => (
                        <div key={keys} className="flex items-center justify-between gap-2 text-[11px]">
                          <span className="text-[#9AA0AC] truncate">{desc}</span>
                          <kbd className="px-1.5 py-0.5 rounded bg-carbon-850 border border-[var(--hairline-strong)] text-[9.5px] font-mono text-signal-400 shrink-0">
                            {keys}
                          </kbd>
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {activeTab === 'engine' && (
            <div className="space-y-3 text-xs">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div className="p-3.5 rounded-md bg-carbon-900 border border-[var(--hairline)] space-y-1.5">
                  <div className="font-semibold text-[#F1F3F5] flex items-center gap-1.5">
                    <Zap className="w-3.5 h-3.5 text-signal-500" /> Chunked NVENC GPU ×2 Export Engine
                  </div>
                  <p className="text-[11px] text-[#9AA0AC] leading-relaxed">
                    Long timelines are automatically sliced into transition-safe ~16-second segments rendered across 2
                    parallel NVIDIA NVENC GPU workers, then seamlessly joined with a single-pass stereo audio master.
                    This prevents memory crashes on 5–30 minute 60fps edits while sustaining realtime+ export speeds.
                  </p>
                </div>

                <div className="p-3.5 rounded-md bg-carbon-900 border border-[var(--hairline)] space-y-1.5">
                  <div className="font-semibold text-[#F1F3F5] flex items-center gap-1.5">
                    <Cpu className="w-3.5 h-3.5 text-signal-500" /> Why CPU Runs Busy During GPU Export
                  </div>
                  <p className="text-[11px] text-[#9AA0AC] leading-relaxed">
                    Just like Adobe Premiere Pro, modern RTX NVENC encoders finish frames much faster than a laptop CPU
                    can decode H.264/HEVC streams and apply 3D LUTs, scaling, or masks. Seeing high CPU usage alongside
                    20–40% GPU Video Encode is completely normal and actually faster than forcing GPU decode over PCIe.
                  </p>
                </div>

                <div className="p-3.5 rounded-md bg-carbon-900 border border-[var(--hairline)] space-y-1.5">
                  <div className="font-semibold text-[#F1F3F5] flex items-center gap-1.5">
                    <FolderOpen className="w-3.5 h-3.5 text-signal-500" /> Workspace &amp; Effects Pack Folders
                  </div>
                  <p className="text-[11px] text-[#9AA0AC] leading-relaxed">
                    Click the <strong>ShutDaCut</strong> logo menu (top-left) to set your Studio Workspace or click{' '}
                    <strong>Link Asset Pack…</strong> (or open the top-level <strong>Assets</strong> sidebar tab).
                    Organize custom assets under <code>LUTs</code> (<code>.cube</code>),{' '}
                    <code>Overlays</code>, <code>Stickers</code>, <code>Audio</code>, and{' '}
                    <code>Fonts</code> (<code>.ttf/.otf</code>) — they appear instantly in the Assets tab.
                  </p>
                </div>

                <div className="p-3.5 rounded-md bg-carbon-900 border border-[var(--hairline)] space-y-1.5">
                  <div className="font-semibold text-[#F1F3F5] flex items-center gap-1.5">
                    <Sparkles className="w-3.5 h-3.5 text-signal-500" /> Optional RTX AI Upscaler &amp; Groq Subtitles
                  </div>
                  <p className="text-[11px] text-[#9AA0AC] leading-relaxed">
                    <strong>RTX AI Upscaling (2× / 4× VSR)</strong> runs 100% locally on NVIDIA RTX GPUs via the
                    optional NGX pack in Export or Inspector. <strong>Groq Whisper</strong> powers ultra-fast captions
                    and Hinglish song lyrics — paste your own free key in the Script panel (stored locally on your PC).
                  </p>
                </div>
              </div>

              <div className="p-3 rounded-md bg-carbon-900 border border-[var(--hairline)] flex flex-wrap items-center justify-between gap-3">
                <div className="space-y-0.5">
                  <div className="font-semibold text-[#F1F3F5]">Ready to render your cut?</div>
                  <div className="text-[11px] text-[#9AA0AC]">
                    ShutDaCut automatically autosaves your project every few seconds — recover anytime from the top-left
                    menu.
                  </div>
                </div>
                <button
                  onClick={() => {
                    setHelpModalOpen(false);
                    setExportModalOpen(true);
                  }}
                  className="h-7 px-3 rounded bg-signal-500 hover:bg-signal-400 text-[#0C0D0F] text-[11px] font-bold flex items-center gap-1.5 shrink-0"
                >
                  <Zap className="w-3.5 h-3.5" />
                  Open Export Studio
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-4 py-2.5 border-t border-[var(--hairline)] bg-carbon-900 flex items-center justify-between gap-2 shrink-0">
          <a
            href="https://buymeacoffee.com/shubzworld"
            target="_blank"
            rel="noopener noreferrer"
            className="h-7 px-3 rounded bg-[#FFDD00] hover:bg-[#FFD000] text-[#181920] text-[11px] font-bold inline-flex items-center gap-1.5 transition-colors"
            title="Support ShutDaCut development on Buy Me a Coffee"
          >
            <DuotoneCoffee className="w-3.5 h-3.5" />
            Buy Me a Coffee
          </a>
          <div className="flex items-center gap-2">
            <span className="text-[10px] text-ink-muted hidden sm:inline">
              Press <kbd className="px-1 py-0.5 rounded bg-carbon-800 font-mono text-ink-2">?</kbd> anytime to open
              this guide
            </span>
            <button
              onClick={() => setHelpModalOpen(false)}
              className="h-7 px-4 rounded bg-signal-500 hover:bg-signal-400 text-signal-fg font-display text-xs font-bold"
            >
              Got It
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
