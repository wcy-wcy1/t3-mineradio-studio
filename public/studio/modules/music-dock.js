import { button, clamp, icon, setIcon } from './icons.js';

const idleHint = '搜索点歌 · 按 M 进音乐舞台';

export const musicMarkup = `
            <div class="mr-music" data-ui="music">
              <span class="mr-cover">${icon('music')}<img data-ui="cover" alt="" hidden></span>
              <span class="mr-song-copy">
                <span class="mr-song-title"><strong data-ui="song">MineRadio</strong><span class="mr-eq" aria-hidden="true"><i></i><i></i><i></i></span></span>
                <small data-ui="artist">${idleHint}</small>
              </span>
              <label class="mr-seek" data-ui="seekControl" title="播放进度，使用方向键调整" hidden>
                <span data-ui="seekTime" aria-hidden="true"></span>
                <input type="range" min="0" max="0" step="any" data-ui="seek" aria-label="播放进度">
              </label>
              <div class="mr-transport" role="group" aria-label="播放控制">
                <button class="mr-icon-button" type="button" data-ui="previous" title="上一首" aria-label="上一首">${icon('skipBack')}</button>
                <button class="mr-icon-button" type="button" data-ui="play" title="播放" aria-label="播放">${icon('play')}</button>
                <button class="mr-icon-button" type="button" data-ui="next" title="下一首" aria-label="下一首">${icon('skipForward')}</button>
              </div>
              <div class="mr-music-tools">
                <button class="mr-icon-button" type="button" data-ui="queue" title="播放队列" aria-label="播放队列">${icon('listMusic')}</button>
                <button class="mr-icon-button" type="button" data-ui="fx" title="音乐视觉设置" aria-label="音乐视觉设置">${icon('sliders')}</button>
                <button class="mr-icon-button" type="button" data-ui="search" title="搜歌" aria-label="搜歌">${icon('search')}</button>
                <button class="mr-icon-button" type="button" data-ui="fold" title="折叠音乐控制" aria-label="折叠音乐控制">${icon('chevronDown')}</button>
              </div>
            </div>`;

export const beamMarkup = `
            <svg class="mr-beam" data-ui="beam" data-inactive aria-hidden="true">
              <defs>
                <linearGradient id="mr-beam-gradient" gradientUnits="userSpaceOnUse">
                  <stop class="mr-stop-bloom" offset="0" stop-opacity="0"></stop>
                  <stop class="mr-stop-bloom" offset="0.35" stop-opacity="0.55"></stop>
                  <stop class="mr-stop-bloom" offset="0.76" stop-opacity="0.95"></stop>
                  <stop class="mr-stop-core" offset="1" stop-opacity="1"></stop>
                </linearGradient>
                <radialGradient id="mr-photon-glow">
                  <stop class="mr-stop-white" offset="0%" stop-opacity="1"></stop>
                  <stop class="mr-stop-core" offset="26%" stop-opacity="0.92"></stop>
                  <stop class="mr-stop-bloom" offset="58%" stop-opacity="0.48"></stop>
                  <stop class="mr-stop-bloom" offset="100%" stop-opacity="0"></stop>
                </radialGradient>
              </defs>
              <path class="mr-groove"></path>
              <path class="mr-core" pathLength="1"></path>
              <path class="mr-tail-glow" pathLength="1"></path>
              <path class="mr-highlight" pathLength="1"></path>
              <circle class="mr-photon-halo" r="16" fill="url(#mr-photon-glow)"></circle>
              <circle class="mr-photon" r="2.8"></circle>
              <path class="mr-hit" data-ui="beamHit"></path>
            </svg>
            <span class="mr-time" data-ui="time" aria-hidden="true" hidden></span>`;

export function mountMusic({ root, ui, state, on }) {
  let musicGeometry;
  let pointer;
  let previewProgress;
  let musicFrame;
  const paths = [...ui.beam.querySelectorAll('path')];
  const core = ui.beam.querySelector('.mr-core');
  const tailGlow = ui.beam.querySelector('.mr-tail-glow');
  const highlight = ui.beam.querySelector('.mr-highlight');
  const photonHalo = ui.beam.querySelector('.mr-photon-halo');
  const photon = ui.beam.querySelector('.mr-photon');
  const gradient = ui.beam.querySelector('#mr-beam-gradient');
  const media = () => window.audio;
  const duration = () => Number.isFinite(media()?.duration) && media().duration > 0 ? media().duration : 0;
  function formatTime(value) {
    const seconds = Math.max(0, Math.floor(value || 0));
    return Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
  }
  function measureBeam() {
    const beamStyle = getComputedStyle(ui.beam);
    const width = parseFloat(beamStyle.width);
    const height = parseFloat(beamStyle.height);
    const inset = 0.5;
    if (Math.min(width, height) <= 2 * inset || (musicGeometry?.width === width && musicGeometry.height === height)) return;
    const radius = Math.min(parseFloat(getComputedStyle(ui.dock).borderTopLeftRadius), width / 2, height / 2);
    const arc = radius - inset;
    const right = width - inset;
    const bottom = height - inset;
    const horizontal = width - 2 * radius;
    const vertical = height - 2 * radius;
    const segment = (x, y) => ' A ' + arc + ' ' + arc + ' 0 0 1 ' + x + ' ' + y;
    const outline = 'M ' + radius + ' ' + inset + ' H ' + (width - radius) + segment(right, radius) +
      ' V ' + (height - radius) + segment(width - radius, bottom) + ' H ' + radius + segment(inset, height - radius) +
      ' V ' + radius + segment(radius, inset) + ' Z';
    for (const path of paths) path.setAttribute('d', outline);
    musicGeometry = {
      width, height, arc, length: core.getTotalLength(),
      sides: [
        [radius, inset, 1, 0, horizontal], [right, radius, 0, 1, vertical],
        [width - radius, bottom, -1, 0, horizontal], [inset, height - radius, 0, -1, vertical],
      ],
    };
  }
  function progressFromPointer(event) {
    const matrix = ui.beam.getScreenCTM();
    if (!musicGeometry || !matrix) return;
    const { sides, arc } = musicGeometry;
    const { x, y } = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
    const quarterTurn = Math.PI / 2;
    let nearest = Infinity;
    let cumulative = 0;
    let position = 0;
    function consider(px, py, distance) {
      const difference = (x - px) ** 2 + (y - py) ** 2;
      if (difference < nearest) {
        nearest = difference;
        position = distance;
      }
    }
    for (const [index, [sx, sy, dx, dy, length]] of sides.entries()) {
      const along = clamp((x - sx) * dx + (y - sy) * dy, 0, length);
      consider(sx + along * dx, sy + along * dy, cumulative + along);
      cumulative += length;
      const cx = sx + length * dx - arc * dy;
      const cy = sy + length * dy + arc * dx;
      const middle = (index - .5) * quarterTurn;
      const raw = Math.atan2(y - cy, x - cx) - middle;
      const offset = clamp(Math.atan2(Math.sin(raw), Math.cos(raw)), -quarterTurn / 2, quarterTurn / 2);
      const angle = middle + offset;
      consider(cx + arc * Math.cos(angle), cy + arc * Math.sin(angle), cumulative + (offset + quarterTurn / 2) * arc);
      cumulative += quarterTurn * arc;
    }
    return clamp(position / cumulative, 0, 1);
  }
  function previewSeek(event) {
    const maximum = duration();
    if (!maximum) return;
    const progress = progressFromPointer(event);
    if (progress === undefined) return;
    previewProgress = progress;
    if (pointer === event.pointerId) media().currentTime = previewProgress * maximum;
  }
  ui.beamHit.addEventListener('pointerenter', previewSeek);
  ui.beamHit.addEventListener('pointerleave', () => { if (pointer === undefined) previewProgress = undefined; });
  ui.beamHit.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || pointer !== undefined || !duration()) return;
    event.preventDefault();
    pointer = event.pointerId;
    ui.beamHit.setPointerCapture(pointer);
    previewSeek(event);
  });
  ui.beamHit.addEventListener('pointermove', (event) => {
    if (pointer === undefined || pointer === event.pointerId) previewSeek(event);
  });
  ui.beamHit.addEventListener('pointercancel', (event) => {
    if (pointer === event.pointerId) previewProgress = undefined;
  });
  ui.beamHit.addEventListener('lostpointercapture', (event) => {
    if (pointer !== event.pointerId) return;
    pointer = undefined;
    if (event.pointerType !== 'mouse' || !ui.beamHit.matches(':hover')) previewProgress = undefined;
  });
  ui.seek.addEventListener('input', () => {
    const maximum = duration();
    if (maximum) media().currentTime = clamp(ui.seek.valueAsNumber, 0, maximum);
  });

  let lastMetadata = -Infinity;
  let cover = '';
  function showLoadedCover() {
    ui.cover.hidden = !(ui.cover.complete && ui.cover.naturalWidth > 0);
  }
  on(ui.cover, 'load', showLoadedCover);
  on(ui.cover, 'error', () => { ui.cover.hidden = true; });
  let lastTint = '';
  const tintProperties = ['--mr-light', '--mr-beam-core', '--mr-beam-bloom'];
  function syncAccent(playing) {
    const followsCover = ui.settings.open ? ui.accentFollowCover.checked : state.settings.accentFollowCover !== false;
    const tint = followsCover && (playing || cover)
      ? getComputedStyle(document.documentElement).getPropertyValue('--visual-tint').trim() : '';
    if (tint === lastTint) return;
    lastTint = tint;
    // MineRadio publishes a normalized hex color; fall back to vivid ice-cyan for the default placeholder tint.
    if (!/^#[0-9a-f]{6}$/i.test(tint) || (!cover && tint.toLowerCase() === '#9db8cf')) {
      for (const property of tintProperties) root.style.removeProperty(property);
      return;
    }
    const rgb = [1, 3, 5].map((start) => Number.parseInt(tint.slice(start, start + 2), 16));
    const avg = (rgb[0] + rgb[1] + rgb[2]) / 3;
    const saturated = rgb.map((ch) => Math.max(0, avg + (ch - avg) * 1.65));
    const satPeak = Math.max(...saturated, 1);
    const vibrant = saturated.map((ch) => clamp(Math.round(ch * (248 / satPeak)), 40, 255));
    const blend = (weight) => [246, 250, 255].map((white, index) =>
      Math.round(white * (1 - weight) + vibrant[index] * weight)).join(' ');
    root.style.setProperty('--mr-light', 'rgb(' + blend(.52) + ')');
    root.style.setProperty('--mr-beam-core', 'rgb(' + blend(.32) + ')');
    root.style.setProperty('--mr-beam-bloom', 'rgb(' + vibrant.join(' ') + ')');
  }
  let lastBeamDistance;
  let lastPreviewProgress;
  let lastSeek = '';
  let lastMedia;
  function syncMusic(now) {
    musicFrame = requestAnimationFrame(syncMusic);
    if (root.inert || document.hidden) return;
    const songMedia = media();
    const maximum = duration();
    const position = songMedia?.currentTime || 0;
    if (songMedia !== lastMedia || !maximum) previewProgress = undefined;
    lastMedia = songMedia;
    const playing = Boolean(songMedia && !songMedia.paused && !songMedia.ended);
    const progress = maximum ? clamp(position / maximum, 0, 1) : 0;
    const beamProgress = previewProgress ?? progress;
    const totalTime = formatTime(maximum);
    if (musicGeometry) {
      const { width, height, length } = musicGeometry;
      const distance = Math.round(beamProgress * length * 2);
      if (distance !== lastBeamDistance) {
        lastBeamDistance = distance;
        const point = core.getPointAtLength(beamProgress * length);
        const tailLength = Math.min(beamProgress, .24, 260 / length);
        const tailStart = beamProgress - tailLength;
        const start = core.getPointAtLength(tailStart * length);
        core.setAttribute('stroke-dasharray', beamProgress + ' 1');
        for (const tail of [tailGlow, highlight]) {
          tail.setAttribute('stroke-dasharray', tailLength + ' 1');
          tail.setAttribute('stroke-dashoffset', -tailStart);
        }
        gradient.setAttribute('x1', start.x);
        gradient.setAttribute('y1', start.y);
        gradient.setAttribute('x2', point.x);
        gradient.setAttribute('y2', point.y);
        for (const head of [photonHalo, photon]) {
          head.setAttribute('cx', point.x);
          head.setAttribute('cy', point.y);
        }
      }
      const previewing = previewProgress !== undefined;
      ui.beam.toggleAttribute('data-scrub', previewing);
      ui.beam.toggleAttribute('data-inactive', !maximum);
      ui.beam.toggleAttribute('data-progress', distance > 0);
      if (ui.time.hidden === previewing) ui.time.hidden = !previewing;
      if (previewing) {
        const time = formatTime(previewProgress * maximum) + ' / ' + totalTime;
        if (ui.time.textContent !== time) ui.time.textContent = time;
        if (previewProgress !== lastPreviewProgress) {
          const point = core.getPointAtLength(previewProgress * length);
          const margin = Math.min(47, width / 2);
          ui.time.style.left = clamp(point.x, margin, width - margin) + 'px';
          ui.time.style.top = clamp(point.y + (point.y < height / 2 ? 15 : -15), 11, height - 11) + 'px';
        }
      }
      lastPreviewProgress = previewProgress;
    }
    const seekTime = formatTime(position) + ' / ' + totalTime;
    const seekKey = maximum + ':' + seekTime;
    if (lastSeek !== seekKey) {
      lastSeek = seekKey;
      ui.seekControl.hidden = !maximum;
      ui.seek.max = maximum;
      ui.seek.value = position;
      ui.seek.setAttribute('aria-valuetext', seekTime);
      ui.seekTime.textContent = seekTime;
    }
    if (now - lastMetadata < 240) return;
    lastMetadata = now;
    const song = window.currentDesktopSongMeta?.() || {};
    const songTitle = String(song.title || '').trim();
    const idle = !playing && (!songTitle || songTitle.toLowerCase() === 'mineradio');
    const title = idle ? 'MineRadio' : songTitle || 'MineRadio';
    if (ui.song.textContent !== title) ui.song.textContent = ui.song.title = title;
    const artistName = String(song.artist || '').trim();
    const artist = artistName.toLowerCase() === 'mineradio' ? '' : artistName;
    const line = playing ? String(window.currentDesktopLyricSnapshot?.()?.text || '').trim() : '';
    const lyric = ['mineradio', title.toLowerCase()].includes(line.toLowerCase()) ? '' : line;
    const byline = lyric || artist.toLowerCase() !== title.toLowerCase() ? artist : '';
    const subtitle = idle ? idleHint : [...new Set([byline, lyric].filter(Boolean))].join(' · ') || (playing ? '正在播放' : '');
    if (ui.artist.textContent !== subtitle) ui.artist.textContent = ui.artist.title = subtitle;
    const safeCover = typeof song.cover === 'string' && /^(?:https?:\/\/|data:image\/|blob:|mineradio-local-music:|\/(?!\/))/i.test(song.cover.trim())
      ? song.cover.trim() : '';
    if (cover !== safeCover) {
      cover = safeCover;
      ui.cover.hidden = true;
      if (cover) {
        ui.cover.src = cover;
        showLoadedCover();
      } else {
        ui.cover.removeAttribute('src');
      }
    }
    syncAccent(playing);
    ui.music.toggleAttribute('data-playing', playing);
    setIcon(ui.play, playing ? 'pause' : 'play', playing ? '暂停' : '播放');
  }
  const beamObserver = new ResizeObserver(() => {
    root.style.setProperty('--mr-dock-height', ui.dock.offsetHeight + 'px');
    measureBeam();
    lastBeamDistance = undefined;
    lastPreviewProgress = undefined;
  });
  beamObserver.observe(ui.dock, { box: 'border-box' });
  musicFrame = requestAnimationFrame(syncMusic);
  function foldMusic(folded) {
    ui.music.hidden = folded;
    ui.unfold.hidden = !folded;
    (folded ? ui.unfold : ui.fold).focus();
  }
  on(ui.fold, 'click', () => foldMusic(true));
  on(ui.unfold, 'click', () => foldMusic(false));
  on(ui.previous, 'click', () => window.prevTrack?.(true));
  on(ui.play, 'click', () => window.togglePlay?.());
  on(ui.next, 'click', () => window.nextTrack?.(true));
  on(ui.queue, 'click', () => window.togglePlaylistPanel?.());
  on(ui.fx, 'click', () => {
    if (!window.diyPlayerMode) window.toggleDiyMode?.();
    window.toggleFxPanel?.(true);
  });
  on(ui.search, 'click', () => {
    if (window.immersiveMode) window.setImmersiveMode?.(false);
    window.setPeek?.(document.getElementById('search-area'), true, 'search');
    document.getElementById('search-input')?.focus({ preventScroll: true });
  });

  function dispose() {
    beamObserver.disconnect();
    cancelAnimationFrame(musicFrame);
  }

  return { dispose };
}

export function mountStage({ root, ui, shell, settings, composer, preview, on, run }) {
  const returnButton = button('返回 Studio', () => setStage(false));
  setIcon(returnButton, 'disc', '返回 Studio (M)');
  returnButton.id = 'mr-stage-return';
  returnButton.hidden = true;
  returnButton.setAttribute('aria-keyshortcuts', 'M');
  shell.append(returnButton);
  document.body.classList.add('mr-studio-fused');

  window.dismissSplash?.({ instant: true });
  requestAnimationFrame(hideFusedHome);

  let restoreHome;
  function hideFusedHome() {
    if (root.inert) return;
    if (window.emptyHomeActive) {
      const wasForced = window.homeForcedOpen;
      const wasSuppressed = window.homeSuppressed;
      restoreHome = () => {
        window.homeForcedOpen = wasForced;
        window.homeSuppressed = wasSuppressed;
        window.updateEmptyHomeVisibility?.({ forceLoad: false });
      };
      window.dismissHomePage?.();
    }
    const clearSearchPeek = () => {
      if (root.inert) return;
      const searchArea = document.getElementById('search-area');
      const searchInput = document.getElementById('search-input');
      if (searchArea && document.activeElement !== searchInput) {
        window.setPeek?.(searchArea, false, 'search');
        searchArea.classList.remove('peek');
      }
    };
    clearSearchPeek();
    requestAnimationFrame(clearSearchPeek);
  }
  function setStage(stage) {
    document.body.classList.toggle('mr-studio-fused', !stage);
    document.body.classList.toggle('mr-studio-stage', stage);
    root.inert = stage;
    returnButton.hidden = !stage;
    if (stage) {
      restoreHome?.();
      restoreHome = undefined;
      settings.close();
      composer.closeMenus();
      if (preview.open) void run(preview.close)();
      returnButton.focus();
    } else {
      hideFusedHome();
      (root.hasAttribute('data-sidebar') ? ui.modeSidebar : ui.mode).focus();
    }
  }
  on(ui.mode, 'click', () => setStage(true));
  on(ui.modeSidebar, 'click', () => setStage(true));
  return setStage;
}
