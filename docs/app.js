(() => {
  const REPO = 'theshubzworld/ShutDaCut';
  const FALLBACK_VERSION = 'v0.8.38';

  // 1. 8 Full-Transformation Design Systems with Instant Hover-to-Preview
  const THEMES = [
    { id: 'nixtio', name: 'Nixtio Bento', sub: 'Floating · Duotone', defaultLayout: 'Floating', defaultIcons: 'Duotone', swatch: 'linear-gradient(135deg, #171920 50%, #ffffff 50%)' },
    { id: 'liquid', name: 'Liquid Glass', sub: 'iOS Glass · Soft Fill', defaultLayout: 'Floating', defaultIcons: 'Soft Fill', swatch: 'linear-gradient(135deg, #122646 50%, #38bdf8 50%)' },
    { id: 'alabaster', name: 'Alabaster Ink', sub: 'Daylight · Black CTA', defaultLayout: 'Floating', defaultIcons: 'Soft Fill', swatch: 'linear-gradient(135deg, #ffffff 50%, #0f172a 50%)' },
    { id: 'obsidian', name: 'Obsidian Dot', sub: 'Dot-Matrix · Hairline', defaultLayout: 'Floating', defaultIcons: 'Hairline', swatch: 'linear-gradient(135deg, #0a0b0f 50%, #f28c28 50%)' },
    { id: 'dark', name: 'Carbon Pro', sub: 'Docked NLE · Amber', defaultLayout: 'Docked', defaultIcons: 'Duotone', swatch: 'linear-gradient(135deg, #0c0d12 50%, #f97316 50%)' },
    { id: 'espresso', name: 'Tactile Espresso', sub: 'Warm Deck · Bold', defaultLayout: 'Floating', defaultIcons: 'Bold', swatch: 'linear-gradient(135deg, #1c1612 50%, #fb923c 50%)' },
    { id: 'paper', name: 'Warm Paper', sub: 'Editorial · Ivory', defaultLayout: 'Floating', defaultIcons: 'Duotone', swatch: 'linear-gradient(135deg, #fbf8f3 50%, #c85a17 50%)' },
    { id: 'matcha', name: 'Matcha Zen', sub: 'Botanical · Soft Fill', defaultLayout: 'Floating', defaultIcons: 'Soft Fill', swatch: 'linear-gradient(135deg, #f5f9f3 50%, #2e7d4f 50%)' },
  ];

  const LAYOUTS = [
    { id: 'auto', name: 'Auto' },
    { id: 'floating', name: 'Floating Bento' },
    { id: 'docked', name: 'Docked NLE' },
  ];

  const ICON_PACKS = [
    { id: 'auto', name: 'Auto' },
    { id: 'Soft Fill', name: 'Soft Fill' },
    { id: 'Duotone', name: 'Duotone' },
    { id: 'Hairline', name: 'Hairline' },
    { id: 'Bold', name: 'Bold' },
  ];

  const root = document.documentElement;
  const themeBadge = document.getElementById('grade-theme-badge');
  const livePill = document.getElementById('grade-live-pill');
  const dsShell = document.getElementById('ds-live-shell');
  const dsMetaBadge = document.getElementById('ds-meta-badge');

  const menu = document.querySelector('.menu-toggle');
  const nav = document.getElementById('site-nav');
  const switcher = document.querySelector('.theme-switcher');
  const actions = document.querySelector('.nav-actions');
  const phone = matchMedia('(max-width: 640px)');
  const compact = matchMedia('(max-width: 1220px)');

  function toggleMenu(open) {
    menu.setAttribute('aria-expanded', String(open));
    nav.classList.toggle('open', open);
  }

  function fitHeader() {
    toggleMenu(false);
    if (phone.matches) nav.append(switcher);
    else actions.prepend(switcher);
  }

  fitHeader();
  phone.addEventListener('change', fitHeader);
  compact.addEventListener('change', fitHeader);
  menu.addEventListener('click', () => toggleMenu(!nav.classList.contains('open')));
  document.addEventListener('click', (event) => {
    if (!menu.contains(event.target) && (!nav.contains(event.target) || event.target.closest('a'))) toggleMenu(false);
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && nav.classList.contains('open')) {
      toggleMenu(false);
      menu.focus();
    }
  });
  document.addEventListener('focusin', (event) => {
    if (!menu.contains(event.target) && !nav.contains(event.target)) toggleMenu(false);
  });

  function selectButton(button, selected) {
    button.classList.toggle('active', selected);
    button.setAttribute('aria-pressed', String(selected));
  }

  let savedTheme = root.dataset.theme || 'paper';
  let savedLayout = 'auto';
  let savedIcons = 'auto';
  let hoverTheme = null;
  let hoverLayout = null;
  let hoverIcons = null;

  function renderDesignState() {
    const effThemeId = hoverTheme || savedTheme;
    const effLayout = hoverLayout || savedLayout;
    const effIcons = hoverIcons || savedIcons;
    const skin = THEMES.find((t) => t.id === effThemeId) || THEMES[0];
    const isPreview = Boolean(
      (hoverTheme && hoverTheme !== savedTheme) ||
        (hoverLayout && hoverLayout !== savedLayout) ||
        (hoverIcons && hoverIcons !== savedIcons)
    );

    root.dataset.theme = skin.id;
    if (dsShell) {
      dsShell.dataset.ds = skin.id;
      dsShell.dataset.dsLayout = effLayout;
      dsShell.dataset.dsIcons = effIcons;
    }

    document.querySelectorAll('.theme-dot').forEach((dot) => {
      selectButton(dot, dot.dataset.setTheme === savedTheme);
    });
    document.querySelectorAll('#theme-grid .swatch-btn').forEach((btn) => {
      selectButton(btn, btn.dataset.setTheme === savedTheme);
      btn.classList.toggle('previewing', Boolean(hoverTheme && btn.dataset.setTheme === hoverTheme));
    });
    document.querySelectorAll('#layout-pills .cap-pill-btn').forEach((btn) => {
      selectButton(btn, btn.dataset.layout === effLayout);
    });
    document.querySelectorAll('#icon-pills .cap-pill-btn').forEach((btn) => {
      selectButton(btn, btn.dataset.icons === effIcons);
    });

    if (themeBadge) themeBadge.textContent = skin.name;
    if (livePill) livePill.textContent = isPreview ? `Hover Preview · ${skin.name}` : `Active · ${skin.name}`;
    if (dsMetaBadge) {
      const lText = effLayout === 'auto' ? skin.defaultLayout : effLayout === 'floating' ? 'Floating' : 'Docked';
      const iText = effIcons === 'auto' ? skin.defaultIcons : effIcons;
      dsMetaBadge.textContent = `${lText} · ${iText}`;
    }
  }

  function applyTheme(id) {
    const valid = THEMES.find((t) => t.id === id) || THEMES[0];
    savedTheme = valid.id;
    hoverTheme = null;
    try {
      localStorage.setItem('shutdacut-site-theme', valid.id);
    } catch { /* Keep the selection for this page when storage is disabled. */ }
    renderDesignState();
  }

  document.querySelectorAll('.theme-dot').forEach((dot) => {
    dot.addEventListener('mouseenter', () => {
      hoverTheme = dot.dataset.setTheme;
      renderDesignState();
    });
    dot.addEventListener('mouseleave', () => {
      hoverTheme = null;
      renderDesignState();
    });
    dot.addEventListener('click', () => applyTheme(dot.dataset.setTheme));
  });

  // Build 8 Design System Cards with Live Hover-to-Preview
  const themeGrid = document.getElementById('theme-grid');
  if (themeGrid) {
    THEMES.forEach((t) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'swatch-btn';
      btn.dataset.setTheme = t.id;
      btn.innerHTML = `<span class="swatch-dot" style="background:${t.swatch}"></span><span><span>${t.name}</span><span class="swatch-sub">${t.sub}</span></span>`;
      btn.addEventListener('mouseenter', () => {
        hoverTheme = t.id;
        renderDesignState();
      });
      btn.addEventListener('mouseleave', () => {
        hoverTheme = null;
        renderDesignState();
      });
      btn.addEventListener('click', () => applyTheme(t.id));
      themeGrid.appendChild(btn);
    });
  }

  // Build Layout & Icon Pack Mix-and-Match Pills (also hover-previewable!)
  const layoutPills = document.getElementById('layout-pills');
  if (layoutPills) {
    LAYOUTS.forEach((l) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'cap-pill-btn';
      btn.dataset.layout = l.id;
      btn.textContent = l.name;
      btn.addEventListener('mouseenter', () => {
        hoverLayout = l.id;
        renderDesignState();
      });
      btn.addEventListener('mouseleave', () => {
        hoverLayout = null;
        renderDesignState();
      });
      btn.addEventListener('click', () => {
        savedLayout = l.id;
        hoverLayout = null;
        renderDesignState();
      });
      layoutPills.appendChild(btn);
    });
  }

  const iconPills = document.getElementById('icon-pills');
  if (iconPills) {
    ICON_PACKS.forEach((ic) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'cap-pill-btn';
      btn.dataset.icons = ic.id;
      btn.textContent = ic.name;
      btn.addEventListener('mouseenter', () => {
        hoverIcons = ic.id;
        renderDesignState();
      });
      btn.addEventListener('mouseleave', () => {
        hoverIcons = null;
        renderDesignState();
      });
      btn.addEventListener('click', () => {
        savedIcons = ic.id;
        hoverIcons = null;
        renderDesignState();
      });
      iconPills.appendChild(btn);
    });
  }

  renderDesignState();

  // 2. Populate Mini Waveform Bars inside Hero Monitor
  const waveformEl = document.getElementById('mini-waveform');
  if (waveformEl) {
    const heights = [
      6, 12, 9, 15, 11, 7, 14, 16, 10, 6, 13, 15, 11, 8, 14, 16, 9, 7, 13, 15, 12, 8, 14, 11, 6, 10, 14, 8, 5, 9, 12, 7,
      11, 15, 13, 7, 10, 16, 12, 8, 14, 11, 6, 13, 15, 9, 7, 14, 12, 8, 15, 10, 6, 11, 13, 9, 7, 12, 8, 5, 10, 7,
    ];
    waveformEl.innerHTML = heights.map((h) => `<i style="height:${h}px"></i>`).join('');
  }

  // 3. Draggable Before / After Split-Wipe in Hero Cinema Monitor
  const viewport = document.getElementById('cinema-viewport');
  const miniTimeline = document.getElementById('mini-timeline');
  function setWipe(value) {
    const percent = Math.max(12, Math.min(88, Math.round(value)));
    viewport.style.setProperty('--wipe', percent + '%');
    miniTimeline?.style.setProperty('--wipe', percent + '%');
    viewport.setAttribute('aria-valuenow', String(percent));
    viewport.setAttribute('aria-valuetext', percent + '% before');
  }

  if (viewport) {
    const move = (event) => {
      const rect = viewport.getBoundingClientRect();
      setWipe((event.clientX - rect.left) / rect.width * 100);
    };
    viewport.addEventListener('pointerdown', (event) => {
      if (!event.isPrimary || event.button !== 0) return;
      viewport.setPointerCapture(event.pointerId);
      move(event);
    });
    viewport.addEventListener('pointermove', (event) => {
      if (event.isPrimary && viewport.hasPointerCapture(event.pointerId)) move(event);
    });
    viewport.addEventListener('keydown', (event) => {
      const value = Number(viewport.getAttribute('aria-valuenow'));
      const step = event.shiftKey ? 10 : 1;
      const keys = {
        ArrowLeft: value - step, ArrowDown: value - step, ArrowRight: value + step,
        ArrowUp: value + step, Home: 12, End: 88
      };
      if (!Object.hasOwn(keys, event.key)) return;
      event.preventDefault();
      setWipe(keys[event.key]);
    });
    setWipe(52);
  }

  // 4. Interactive Hero Studio Modes (exact aligned text on Before/After so dragging wipe sharpens & grades in place!)
  const HERO_MODES = {
    ngx: {
      title: 'ShutDaCut · 4K60 · Hardware GPU + NGX',
      afterBg:
        'radial-gradient(circle at 70% 42%, rgba(249, 115, 22, 0.56), transparent 52%), radial-gradient(circle at 26% 74%, rgba(56, 189, 248, 0.25), transparent 50%), linear-gradient(135deg, #0d1626 0%, #1d2b44 45%, #4a2312 100%)',
      leftBadge: 'Before · Original 720p',
      rightBadge: 'After · VSR 2× + Cinema',
      headline: 'RTX VSR 2× + Cinema Grade',
      sub: 'Drag the divider or use the arrow keys to explore this simulated preview.',
      karaoke: 'Every frame feels <span class="kw-hi">sharper.</span>',
      tlBadge: 'AI 2×',
      status: 'RTX VSR · Compare Live',
    },
    timeline: {
      title: 'ShutDaCut · 60 FPS Multi-Track Timeline',
      afterBg:
        'radial-gradient(circle at 66% 42%, rgba(56, 189, 248, 0.45), transparent 54%), linear-gradient(135deg, #0b1627 0%, #172554 52%, #1e1b4b 100%)',
      leftBadge: 'Raw Uncut · 02:14',
      rightBadge: 'Tight Edit · 00:42',
      headline: '60fps Multi-Track & Ripple Cut',
      sub: 'Blade split (B), Q/W ripple trim, marquee group drag & 1-click Cut Da Silence.',
      karaoke: 'Cut dead air in <span class="kw-hi">one click.</span>',
      tlBadge: 'RIPPLE',
      status: 'B / Q / W · 60 FPS Lock',
    },
    lyrics: {
      title: 'ShutDaCut · Groq Whisper Word Karaoke',
      afterBg:
        'radial-gradient(circle at 68% 40%, rgba(236, 72, 153, 0.48), transparent 52%), linear-gradient(135deg, #1e1033 0%, #3b1754 52%, #1b1733 100%)',
      leftBadge: 'No Subtitles',
      rightBadge: 'Word sync',
      headline: 'Word-Synced Hinglish & EN Lyrics',
      sub: 'Sub-second Whisper v3 Turbo timestamps, 5 viral styles, .SRT & GPU karaoke burn-in.',
      karaoke: 'Follow <span class="kw-hi">every word.</span>',
      tlBadge: 'GPU KARAOKE',
      status: 'Whisper v3 Turbo · Ready',
    },
    color: {
      title: 'ShutDaCut · Premiere Color & WebAudio EQ',
      afterBg:
        'radial-gradient(circle at 68% 44%, rgba(16, 185, 129, 0.46), transparent 52%), radial-gradient(circle at 30% 70%, rgba(245, 158, 11, 0.3), transparent 52%), linear-gradient(135deg, #0c1f1c 0%, #14332d 50%, #2c1e12 100%)',
      leftBadge: 'Ungraded + Raw Mic',
      rightBadge: 'Graded + 3-Band EQ',
      headline: 'Premiere Grade + Live 3-Band EQ',
      sub: 'Real-time WebAudio EQ, Pan, Compressor & cinema color washes with 1:1 Hardware GPU export.',
      karaoke: 'Studio sound & <span class="kw-hi">cinema grade.</span>',
      tlBadge: 'EQ + FX',
      status: 'WebAudio DSP · 1:1 Parity',
    },
  };

  function setHeroMode(key) {
    const m = HERO_MODES[key];
    if (!m) return;
    document.querySelectorAll('.dock-tab').forEach((b) => {
      selectButton(b, b.dataset.mode === key);
    });
    const el = (id) => document.getElementById(id);
    if (el('monitor-title')) el('monitor-title').textContent = m.title;
    if (el('cinema-after')) el('cinema-after').style.background = m.afterBg;
    if (el('wipe-badge-left')) el('wipe-badge-left').textContent = m.leftBadge;
    if (el('wipe-badge-right')) el('wipe-badge-right').textContent = m.rightBadge;
    if (el('before-headline')) el('before-headline').textContent = m.headline;
    if (el('before-sub')) el('before-sub').textContent = m.sub;
    if (el('after-headline')) el('after-headline').textContent = m.headline;
    if (el('after-sub')) el('after-sub').textContent = m.sub;
    if (el('karaoke-pill')) el('karaoke-pill').innerHTML = m.karaoke;
    if (el('tl-badge')) el('tl-badge').textContent = m.tlBadge;
    if (el('dock-status')) el('dock-status').textContent = m.status;
  }

  document.querySelectorAll('.dock-tab').forEach((btn) => {
    btn.addEventListener('click', () => setHeroMode(btn.dataset.mode));
  });
  setHeroMode('ngx');

  // 5. Interactive Color Washes & Caption Presets Showcase
  const WASHES = [
    { name: 'Cinema', bg: 'radial-gradient(circle at 72% 35%, rgba(249,115,22,0.58), transparent 55%), linear-gradient(135deg, #0d1b2a 0%, #1b263b 52%, #4a2410 100%)' },
    { name: 'Sunset', bg: 'radial-gradient(circle at 28% 30%, rgba(251,191,36,0.52), transparent 55%), linear-gradient(135deg, #431407 0%, #9a3412 48%, #701a75 100%)' },
    { name: 'Neon', bg: 'radial-gradient(circle at 74% 32%, rgba(236,72,153,0.55), transparent 52%), linear-gradient(135deg, #0f172a 0%, #312e81 52%, #0e7490 100%)' },
    { name: 'Emerald', bg: 'radial-gradient(circle at 68% 36%, rgba(16,185,129,0.52), transparent 55%), linear-gradient(135deg, #052e16 0%, #064e3b 52%, #0f172a 100%)' },
    { name: 'Midnight', bg: 'radial-gradient(circle at 30% 35%, rgba(99,102,241,0.48), transparent 55%), linear-gradient(135deg, #020617 0%, #1e1b4b 55%, #0f172a 100%)' },
  ];

  const CAPTIONS = [
    { id: 'karaoke', name: 'Karaoke', html: 'Cut faster. <span>Keep every frame.</span>' },
    { id: 'hormozi', name: 'Hormozi', html: 'ZERO WATERMARKS. <span>100% LOCAL.</span>' },
    { id: 'minimal', name: 'Minimal', html: 'Clean captions with <span>exact timing.</span>' },
    { id: 'neon', name: 'Neon', html: 'Glow lyrics on <span>4K60 GPU.</span>' },
    { id: 'cinema', name: 'Cinema', html: 'Every frame feels <span>sharper.</span>' },
  ];

  const washPills = document.getElementById('wash-pills');
  const washOverlay = document.getElementById('grade-wash-overlay');
  const washBadge = document.getElementById('grade-wash-badge');

  if (washPills && washOverlay) {
    WASHES.forEach((w, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `cap-pill-btn${idx === 0 ? ' active' : ''}`;
      btn.setAttribute('aria-pressed', String(idx === 0));
      btn.textContent = w.name;
      btn.addEventListener('click', () => {
        washPills.querySelectorAll('.cap-pill-btn').forEach((b) => selectButton(b, b === btn));
        washOverlay.style.background = w.bg;
        if (washBadge) washBadge.textContent = `Wash · ${w.name}`;
      });
      washPills.appendChild(btn);
    });
    washOverlay.style.background = WASHES[0].bg;
  }

  const capPills = document.getElementById('caption-pills');
  const capPreview = document.getElementById('grade-caption-preview');

  if (capPills && capPreview) {
    CAPTIONS.forEach((c, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `cap-pill-btn${idx === 0 ? ' active' : ''}`;
      btn.setAttribute('aria-pressed', String(idx === 0));
      btn.textContent = c.name;
      btn.addEventListener('click', () => {
        capPills.querySelectorAll('.cap-pill-btn').forEach((b) => selectButton(b, b === btn));
        capPreview.className = `grade-caption-preview style-${c.id}`;
        capPreview.innerHTML = c.html;
      });
      capPills.appendChild(btn);
    });
  }

  // 6. Tabbed Keyboard Shortcuts
  const SHORTCUTS = {
    edit: [
      { action: 'Play / Pause · 1-Frame Step', sub: 'Space to play. Step one frame with ← / → or five with Shift.', keys: ['Space', '← / →'] },
      { action: 'Select · Blade · Slip/Slide Tool', sub: 'Zero-glitch blade cuts, pointer & Slip/Slide (Shift+Y / Alt+Drag)', keys: ['V', 'B', 'Y'] },
      { action: 'Toggle Dissolve', sub: 'Toggle a dissolve on the selected video or image clip', keys: ['Shift', 'D'] },
      { action: 'Ripple Trim Clip Start / End', sub: 'Instant Premiere-style Q/W trim straight to playhead', keys: ['Q', 'W'] },
      { action: 'Zoom Timeline In / Out', sub: 'Smooth zoom up to 1400 px/sec SMPTE frame ruler with edge auto-scroll', keys: ['=', '-'] },
      { action: 'Undo / Redo Timeline History', sub: 'Full multi-step undo stack for every edit', keys: ['Ctrl', 'Z / Y'] },
    ],
    select: [
      { action: 'Multi-Select Toggle / Range Select', sub: 'Select multiple clips across any track for group drag', keys: ['Ctrl', 'Click'] },
      { action: 'Marquee Rubber-Band Selection', sub: 'Drag empty timeline space to lasso clips together', keys: ['Drag'] },
      { action: 'Select All / Clear Selection', sub: 'Batch style captions or shift entire timeline', keys: ['Ctrl', 'A / Esc'] },
      { action: 'Fit Timeline', sub: 'Fit the full edit in the timeline window', keys: ['Shift', 'Z'] },
      { action: 'Copy / Paste Clip Attributes', sub: 'Copy color, EQ and style. Paste with Ctrl+Alt+V.', keys: ['Ctrl', 'Shift', 'C'] },
      { action: 'Delete Selected Clip(s)', sub: 'Remove selected video, caption, or audio blocks', keys: ['Del'] },
    ],
    mix: [
      { action: 'Extract / Detach Audio to A1', sub: 'Separate clip audio onto A1 for independent mixing', keys: ['Ctrl', 'Shift', 'A'] },
      { action: 'Before / After Split-Wipe Compare', sub: 'Drag live divider for Ungraded vs Graded or Raw vs AI 4K', keys: ['Compare'] },
      { action: 'FFmpeg Freeze Frame (2s)', sub: 'Right-click any video clip to insert a crisp hold frame', keys: ['Right-Click'] },
      { action: 'Monitor Snapshot PNG', sub: 'Save full-resolution graded frame directly from preview', keys: ['Snapshot'] },
      { action: 'Groq Whisper Word-Synced Lyrics', sub: 'Transcribe EN / HI / Hinglish with 5 karaoke presets', keys: ['Script'] },
      { action: 'Hardware GPU / NGX Export', sub: 'Export a 4K60 MP4 in 9:16, 16:9, 1:1 or 4:5 with optional NGX pass', keys: ['Export'] },
    ],
  };

  const shortcutList = document.getElementById('shortcut-list');
  function renderShortcuts(tabKey) {
    if (!shortcutList) return;
    document.querySelectorAll('.shortcut-tab').forEach((t) => {
      selectButton(t, t.dataset.tab === tabKey);
    });
    const rows = SHORTCUTS[tabKey] || [];
    shortcutList.innerHTML = rows
      .map(
        (r) => `
      <div class="shortcut-row">
        <div>
          <div class="shortcut-action">${r.action}</div>
          <div class="shortcut-sub">${r.sub}</div>
        </div>
        <div class="kbd-group">${r.keys.map((k) => `<kbd class="key">${k}</kbd>`).join('')}</div>
      </div>`
      )
      .join('');
  }

  document.querySelectorAll('.shortcut-tab').forEach((btn) => {
    btn.addEventListener('click', () => renderShortcuts(btn.dataset.tab));
  });
  renderShortcuts('edit');

  // 7. Live GitHub Repo & Latest Release Hydration
  async function loadGitHubMeta() {
    try {
      const [repoRes, relRes] = await Promise.allSettled([
        fetch(`https://api.github.com/repos/${REPO}`, { headers: { Accept: 'application/vnd.github+json' } }),
        fetch(`https://api.github.com/repos/${REPO}/releases/latest`, { headers: { Accept: 'application/vnd.github+json' } }),
      ]);

      if (repoRes.status === 'fulfilled' && repoRes.value.ok) {
        const repo = await repoRes.value.json();
        const starsEl = document.getElementById('repo-stars');
        if (starsEl && typeof repo.stargazers_count === 'number') {
          starsEl.textContent = repo.stargazers_count.toLocaleString();
        }
      }

      if (relRes.status === 'fulfilled' && relRes.value.ok) {
        const latest = await relRes.value.json();
        const tag = latest.tag_name || FALLBACK_VERSION;
        const exe = (latest.assets || []).find((a) => /\.exe$/i.test(a.name || ''));
        const url = exe?.browser_download_url;
        if (!url?.startsWith(`https://github.com/${REPO}/releases/download/${tag}/`)) return;

        document.querySelectorAll('[data-latest-version]').forEach((el) => {
          el.textContent = tag;
        });
        if (url) {
          document.querySelectorAll('[data-download-exe]').forEach((a) => a.setAttribute('href', url));
        }
        if (exe) {
          document.querySelectorAll('[data-download-label]').forEach((el) => {
            el.textContent = 'Download for Windows';
          });
        }
        const dateEl = document.getElementById('latest-date');
        if (dateEl && latest.published_at) {
          dateEl.textContent = new Date(latest.published_at).toLocaleDateString(undefined, {
            year: 'numeric',
            month: 'short',
            day: 'numeric',
          });
        }
      }
    } catch {
      // Keep graceful static fallbacks
    }
  }

  loadGitHubMeta();
})();
