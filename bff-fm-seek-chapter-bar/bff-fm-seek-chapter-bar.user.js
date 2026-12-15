// ==UserScript==
// @name        BFF.fm Seek & Chapter Bar
// @namespace   local.bff.fm.player
// @version     1.7.1
// @description Jump to extracted playlist track timestamps via delta skip math on BFF.fm community radio
// @match       *://www.bff.fm/broadcasts/*
// @match       *://bff.fm/broadcasts/*
// @grant       none
// @license     AGPL-3.0-or-later
// @copyright   2026, Drubuntu (https://openuserjs.org/users/Drubuntu)
// ==/UserScript==

(function () {
  'use strict';

  if (window.__bffSeekBarTimer) {
    clearInterval(window.__bffSeekBarTimer);
    window.__bffSeekBarTimer = null;
  }
  if (window.__bffSeekStepTimer) {
    clearInterval(window.__bffSeekStepTimer);
    window.__bffSeekStepTimer = null;
  }
  if (window.__bffSeekObserver) {
    window.__bffSeekObserver.disconnect();
    window.__bffSeekObserver = null;
  }
  if (window.__bffSeekResizeHandler) {
    window.removeEventListener('resize', window.__bffSeekResizeHandler);
    window.__bffSeekResizeHandler = null;
  }
  if (window.__bffSeekVisibilityHandler) {
    document.removeEventListener('visibilitychange', window.__bffSeekVisibilityHandler);
    window.__bffSeekVisibilityHandler = null;
  }

  const domCache = {
    caption: null,
    fwdBtn: null,
    backBtn: null,
    playerBar: null,
    clock: null,
    bar: null,
    toggleBtn: null
  };

  let chapterEntries = [];
  let chapterSignature = '';
  let lastRenderedClock = '';
  let lastPlayerHeight = -1;
  let isBarVisible = true;
  let hasUserStartedOrMoved = false;
  let observerDebounceTimer = null;

  let activeStreamKey = '';
  let lockedChapters = [];
  let lockedBroadcastKey = '';

  function getBroadcastKeyFromHref(href) {
    if (!href) return '';
    try {
      const url = new URL(href, location.origin);
      const match = url.pathname.match(/\/broadcasts\/([^/?#]+)/i);
      return match ? match[1] : '';
    } catch {
      return '';
    }
  }

  function getPageBroadcastKey() {
    return getBroadcastKeyFromHref(location.href);
  }

  function getPlayingArchiveKey() {
    const archiveLink = document.querySelector(
      '.MusicPlayer-archiveMode .SourceInfo-sourceTitle[href], .MusicPlayer-archiveMode a[href*="/broadcasts/"]'
    );
    return getBroadcastKeyFromHref(archiveLink ? archiveLink.getAttribute('href') : '');
  }

  function hasActiveAudioStream() {
    const hasArchiveCaption = Boolean(
      document.querySelector('.MusicPlayer-archiveMode .SourceInfo-caption')?.textContent?.trim()
    );
    const hasArchiveControls = Boolean(
      document.querySelector('.AdvancedPlaybackControls.is-playingArchive')
    );
    const hasPlayingPlayerBar = Boolean(
      document.querySelector('.MusicPlayer-activePlayerBar.is-playing, .MusicPlayer-playButton.is-playing')
    );
    const audio = document.querySelector('audio');
    const hasSrc = Boolean(audio && (audio.currentSrc || audio.src));
    return hasSrc || hasPlayingPlayerBar || hasArchiveControls || (hasArchiveCaption && Boolean(getPlayingArchiveKey()));
  }

  function getPlayBroadcastButton() {
    return (
      document.querySelector('.ProfileHeader-appendedContent button') ||
      document.querySelector('.PageAudioPlayer-playButton')
    );
  }

  function teardownUI() {
    for (const oldBar of document.querySelectorAll('#bff-custom-seek-bar')) {
      oldBar.remove();
    }
    const toggleBtn = getCachedNode('toggleBtn', '#bff-seek-toggle-btn');
    if (toggleBtn) toggleBtn.remove();
    domCache.bar = null;
    domCache.clock = null;
    domCache.toggleBtn = null;
    chapterEntries = [];
    chapterSignature = '';
    lastRenderedClock = '';
    lastPlayerHeight = -1;
  }

  function getCachedNode(key, selector) {
    const cached = domCache[key];
    if (cached && cached.isConnected) {
      return cached;
    }
    const found = document.querySelector(selector);
    domCache[key] = found || null;
    return domCache[key];
  }

  function applyTimestampVisualState(timeEl, isActive, isHovered) {
    if (!timeEl) return;
    if (isActive || isHovered) {
      timeEl.style.color = '#d8dde6';
      timeEl.style.textDecoration = 'underline';
    } else {
      timeEl.style.color = '';
      timeEl.style.textDecoration = '';
    }
  }

  function parseTimestampToSeconds(raw) {
    const cleaned = (raw || '').trim();
    const primeMatch = cleaned.match(/^(\d+)\s*[′']\s*(\d{1,2})\s*[″"]?$/);
    if (primeMatch) {
      return Number(primeMatch[1]) * 60 + Number(primeMatch[2]);
    }
    const parts = cleaned.split(':').map(Number);
    if (parts.length === 3 && parts.every(Number.isFinite)) {
      return parts[0] * 3600 + parts[1] * 60 + parts[2];
    }
    if (parts.length === 2 && parts.every(Number.isFinite)) {
      return parts[0] * 60 + parts[1];
    }
    return null;
  }

  function formatHms(totalSec) {
    if (!Number.isFinite(totalSec) || totalSec < 0) return '00:00:00';
    const s = Math.floor(totalSec);
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const rem = s % 60;
    return [
      String(h).padStart(2, '0'),
      String(m).padStart(2, '0'),
      String(rem).padStart(2, '0')
    ].join(':');
  }

  function getCaptionTimes() {
    const cap = getCachedNode('caption', '.MusicPlayer-archiveMode .SourceInfo-caption');
    const rawText = cap && cap.textContent ? cap.textContent.trim() : '';
    const matches = [...rawText.matchAll(/(\d{1,2}:)?\d{1,2}:\d{2}/g)]
      .map((m) => parseTimestampToSeconds(m[0]))
      .filter((n) => n !== null);
    return {
      hasCaption: Boolean(rawText),
      currentSeconds: matches[0] ?? null,
      totalSeconds: matches[1] ?? null
    };
  }

  function isArchivePlaying() {
    const audio = document.querySelector('audio');
    if (audio && !audio.paused && !audio.ended) {
      return true;
    }
    const playBtn = document.querySelector(
      '.MusicPlayer-activePlayerBar .MusicPlayer-playButton, .MusicPlayer-activePlayerBar button[aria-label*="Pause" i]'
    );
    const label = ((playBtn?.getAttribute('aria-label') || '') + ' ' + (playBtn?.textContent || '')).toLowerCase();
    return label.includes('pause');
  }

  function clickSkipStep(direction) {
    hasUserStartedOrMoved = true;
    if (direction > 0) {
      const fwdBtn = getCachedNode('fwdBtn', '.AdvancedPlaybackControls-skipForwardButton');
      if (fwdBtn) {
        fwdBtn.click();
        return 15;
      }
    } else if (direction < 0) {
      const backBtn = getCachedNode('backBtn', '.AdvancedPlaybackControls-skipBackButton');
      if (backBtn) {
        backBtn.click();
        return -30;
      }
    }
    return 0;
  }

  function seekBy(deltaSeconds) {
    if (!deltaSeconds) return;
    hasUserStartedOrMoved = true;
    const steps = deltaSeconds > 0
      ? Math.max(1, Math.round(deltaSeconds / 15))
      : Math.max(1, Math.round(Math.abs(deltaSeconds) / 30));
    for (let i = 0; i < steps; i++) {
      clickSkipStep(deltaSeconds);
    }
  }

  function seekToViaDelta(targetSeconds) {
    hasUserStartedOrMoved = true;
    if (window.__bffSeekStepTimer) {
      clearInterval(window.__bffSeekStepTimer);
      window.__bffSeekStepTimer = null;
    }
    const { currentSeconds: startNow } = getCaptionTimes();
    if (startNow !== null) {
      const initialDelta = targetSeconds - startNow;
      if (Math.abs(initialDelta) >= 10) {
        seekBy(initialDelta);
      }
    }
    let ticks = 0;
    window.__bffSeekStepTimer = setInterval(() => {
      ticks += 1;
      const { currentSeconds: cur } = getCaptionTimes();
      if (cur === null) {
        if (ticks >= 12) {
          clearInterval(window.__bffSeekStepTimer);
          window.__bffSeekStepTimer = null;
        }
        return;
      }
      const diff = targetSeconds - cur;
      if (Math.abs(diff) <= 15 || ticks >= 25) {
        clearInterval(window.__bffSeekStepTimer);
        window.__bffSeekStepTimer = null;
        return;
      }
      clickSkipStep(diff);
    }, 140);
  }

  function extractPlaylistChapters(allowClickBinding) {
    const pageKey = getPageBroadcastKey();
    const items = [
      ...document.querySelectorAll('li.Tracklisting-listItem, ol li, .Playlist-item, [itemtype*="MusicRecording"]')
    ].filter((el) => !el.closest('#bff-custom-seek-bar'));

    const chapters = [];
    for (const item of items) {
      const timeEl = item.querySelector('time.TracklistItem-timestamp, time');
      if (!timeEl) continue;
      const seconds = parseTimestampToSeconds(timeEl.textContent);
      if (seconds === null) continue;

      if (allowClickBinding) {
        timeEl.style.cursor = 'pointer';
        timeEl.style.textUnderlineOffset = '2px';
        timeEl.title = `Jump to ${formatHms(seconds)}`;
        if (timeEl.dataset.bffSeekBound !== '1') {
          timeEl.dataset.bffSeekBound = '1';
          timeEl.dataset.bffHover = '0';
          timeEl.addEventListener('mouseenter', () => {
            timeEl.dataset.bffHover = '1';
            applyTimestampVisualState(timeEl, timeEl.dataset.bffActive === '1', true);
          });
          timeEl.addEventListener('mouseleave', () => {
            timeEl.dataset.bffHover = '0';
            applyTimestampVisualState(timeEl, timeEl.dataset.bffActive === '1', false);
          });
          timeEl.addEventListener('click', (e) => {
            const currentPlayingKey = getPlayingArchiveKey() || activeStreamKey;
            if (currentPlayingKey && pageKey && currentPlayingKey !== pageKey) {
              return;
            }
            e.preventDefault();
            e.stopPropagation();
            seekToViaDelta(seconds);
          });
        }
      } else {
        timeEl.style.cursor = '';
        timeEl.style.textUnderlineOffset = '';
        timeEl.title = '';
      }

      const titleLink = item.querySelector('.TracklistItem-title a, [itemprop="recordingOf"] a, strong a, strong');
      const artistLink = item.querySelector('.TracklistItem-artist a, [itemprop="byArtist"] a, [itemprop="byArtist"]');
      const title = titleLink ? titleLink.textContent.trim() : '';
      const artist = artistLink ? artistLink.textContent.trim() : '';
      const label = artist && title ? `${title} — ${artist}` : (title || artist || formatHms(seconds));
      chapters.push({
        item,
        timeEl,
        seconds,
        hms: formatHms(seconds),
        label,
        broadcastKey: pageKey
      });
    }
    return chapters;
  }

  function bindPlayBroadcastHook() {
    const playBtn = getPlayBroadcastButton();
    if (!playBtn || playBtn.dataset.bffPlayHooked === '1') return;
    playBtn.dataset.bffPlayHooked = '1';
    playBtn.addEventListener('click', () => {
      const pageKey = getPageBroadcastKey();
      if (!pageKey) return;
      activeStreamKey = pageKey;
      lockedBroadcastKey = pageKey;
      lockedChapters = extractPlaylistChapters(true);
      chapterSignature = '';
      buildBar();
    }, { capture: true });
  }

  function syncLayoutPositions(force = false) {
    const playerBar = getCachedNode('playerBar', '.MusicPlayer-activePlayerBar');
    const bar = getCachedNode('bar', '#bff-custom-seek-bar');
    const toggleBtn = getCachedNode('toggleBtn', '#bff-seek-toggle-btn');
    const playerRect = playerBar ? playerBar.getBoundingClientRect() : null;
    const playerHeight = playerRect && playerRect.height > 0 ? Math.round(playerRect.height) : 0;
    const heightChanged = force || playerHeight !== lastPlayerHeight;
    lastPlayerHeight = playerHeight;
    if (bar && heightChanged) {
      bar.style.bottom = `${playerHeight > 0 ? playerHeight + 16 : 84}px`;
    }
    if (!toggleBtn) return;
    if (!heightChanged && toggleBtn.style.left && toggleBtn.style.top) return;
    const btnSize = 28;
    const playTarget =
      document.querySelector('.MusicPlayer-activePlayerBar .ProgressPlayButton-progressRing') ||
      document.querySelector('.MusicPlayer-activePlayerBar .MusicPlayer-playButton.ProgressPlayButton') ||
      document.querySelector('.MusicPlayer-activePlayerBar .MusicPlayer-playButton') ||
      playerBar;
    if (playTarget) {
      const playRect = playTarget.getBoundingClientRect();
      if (playRect.width > 0 && playRect.height > 0) {
        const leftPos = Math.max(8, Math.round(playRect.left - btnSize / 2));
        const topPos = Math.max(8, Math.round(playRect.top - btnSize - 2));
        toggleBtn.style.left = `${leftPos}px`;
        toggleBtn.style.top = `${topPos}px`;
        toggleBtn.style.bottom = 'auto';
        return;
      }
    }
    toggleBtn.style.left = '12px';
    toggleBtn.style.bottom = '84px';
    toggleBtn.style.top = 'auto';
  }

  function setBarVisibility(visible) {
    isBarVisible = Boolean(visible);
    const bar = getCachedNode('bar', '#bff-custom-seek-bar');
    if (bar) {
      bar.style.display = isBarVisible ? 'flex' : 'none';
    }
    const toggleBtn = getCachedNode('toggleBtn', '#bff-seek-toggle-btn');
    if (toggleBtn) {
      toggleBtn.title = isBarVisible ? 'Hide Seek & Chapter Bar' : 'Show Seek & Chapter Bar';
      toggleBtn.style.borderColor = isBarVisible ? '#818cf8' : '#4b5563';
      toggleBtn.style.background = isBarVisible ? '#1e1b4b' : '#23242a';
    }
    if (isBarVisible) {
      syncLayoutPositions(true);
    }
  }

  function ensureToggleButton() {
    let btn = getCachedNode('toggleBtn', '#bff-seek-toggle-btn');
    if (!btn) {
      btn = document.createElement('button');
      btn.id = 'bff-seek-toggle-btn';
      btn.type = 'button';
      btn.innerHTML = '&#9206;';
      btn.setAttribute('aria-label', 'Toggle Seek & Chapter Bar');
      btn.style.cssText = [
        'position:fixed',
        'z-index:100000',
        'width:28px',
        'height:28px',
        'display:inline-flex',
        'align-items:center',
        'justify-content:center',
        'border-radius:999px',
        'border:1px solid #818cf8',
        'background:#1e1b4b',
        'color:#ffffff',
        'font-size:13px',
        'line-height:1',
        'cursor:pointer',
        'box-shadow:0 4px 12px rgba(0,0,0,0.45)'
      ].join(';');
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        setBarVisibility(!isBarVisible);
      });
      document.body.appendChild(btn);
      domCache.toggleBtn = btn;
    }
    syncLayoutPositions(true);
    setBarVisibility(isBarVisible);
  }

  function updateTrackProgress() {
    if (document.hidden) return;
    const { hasCaption, currentSeconds, totalSeconds } = getCaptionTimes();
    const playingOrMoved = isArchivePlaying() || hasUserStartedOrMoved || (currentSeconds !== null && currentSeconds > 0);
    const formattedCurrent = currentSeconds !== null ? formatHms(currentSeconds) : '00:00:00';
    const formattedTotal = totalSeconds !== null ? formatHms(totalSeconds) : null;
    const nextClockText = (currentSeconds !== null || hasCaption)
      ? (formattedTotal ? `${formattedCurrent} / ${formattedTotal}` : formattedCurrent)
      : 'Ready';
    const clock = getCachedNode('clock', '#bff-seek-clock');
    if (clock && nextClockText !== lastRenderedClock) {
      lastRenderedClock = nextClockText;
      clock.textContent = nextClockText;
    }
    if (!chapterEntries.length) return;
    let activeIndex = -1;
    if (playingOrMoved && currentSeconds !== null) {
      for (let i = 0; i < chapterEntries.length; i++) {
        if (currentSeconds >= chapterEntries[i].seconds) {
          activeIndex = i;
        } else {
          break;
        }
      }
    }
    for (let i = 0; i < chapterEntries.length; i++) {
      const entry = chapterEntries[i];
      const nextStart = i + 1 < chapterEntries.length
        ? chapterEntries[i + 1].seconds
        : (totalSeconds && totalSeconds > entry.seconds ? totalSeconds : entry.seconds + 600);
      const span = Math.max(1, nextStart - entry.seconds);
      let pct = 0;
      if (playingOrMoved && currentSeconds !== null) {
        if (currentSeconds >= nextStart && i < chapterEntries.length - 1) {
          pct = 100;
        } else if (currentSeconds > entry.seconds) {
          pct = Math.max(0, Math.min(100, ((currentSeconds - entry.seconds) / span) * 100));
        }
      }
      const roundedPct = Math.round(pct);
      const isActive = i === activeIndex;
      const stateKey = `${isActive ? 1 : 0}:${roundedPct}`;
      if (entry.btn.dataset.bffState !== stateKey) {
        entry.btn.dataset.bffState = stateKey;
        const fillColor = isActive ? 'rgba(99, 102, 241, 0.45)' : 'rgba(75, 85, 99, 0.35)';
        const baseBg = isActive ? '#1e1b4b' : '#23242a';
        entry.btn.style.background = `linear-gradient(90deg, ${fillColor} ${pct.toFixed(1)}%, ${baseBg} ${pct.toFixed(1)}%)`;
        entry.btn.style.borderColor = isActive ? '#818cf8' : '#454a56';
        entry.btn.style.color = isActive ? '#ffffff' : '#f3f4f6';
        entry.btn.style.fontWeight = isActive ? '600' : '400';
      }
      if (entry.timeEl) {
        entry.timeEl.dataset.bffActive = isActive ? '1' : '0';
        applyTimestampVisualState(entry.timeEl, isActive, entry.timeEl.dataset.bffHover === '1');
      }
    }
  }

  function makeBtn(text, title, handler) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = text;
    if (title) btn.title = title;
    btn.style.cssText = [
      'background:#23242a',
      'color:#f3f4f6',
      'border:1px solid #454a56',
      'border-radius:6px',
      'padding:4px 8px',
      'font-size:12px',
      'line-height:1.2',
      'cursor:pointer',
      'white-space:nowrap'
    ].join(';');
    btn.addEventListener('click', handler);
    return btn;
  }

  function buildBar() {
    bindPlayBroadcastHook();

    if (!hasActiveAudioStream()) {
      teardownUI();
      return;
    }

    const pageKey = getPageBroadcastKey();
    const playingKey = getPlayingArchiveKey();
    const streamMatchesPage = Boolean(pageKey && (playingKey === pageKey || (!playingKey && activeStreamKey === pageKey)));

    if (playingKey && playingKey !== activeStreamKey) {
      activeStreamKey = playingKey;
    }

    if (streamMatchesPage && lockedBroadcastKey !== pageKey) {
      const freshChapters = extractPlaylistChapters(true);
      if (freshChapters.length > 0) {
        lockedChapters = freshChapters;
        lockedBroadcastKey = pageKey;
        chapterSignature = '';
      }
    } else if (!streamMatchesPage) {
      extractPlaylistChapters(false);
    }

    const chapters = lockedChapters;
    ensureToggleButton();

    const nextSignature = `${lockedBroadcastKey}::` + chapters.map((c) => `${c.seconds}|${c.label}`).join('||');
    if (getCachedNode('bar', '#bff-custom-seek-bar') && nextSignature === chapterSignature) {
      syncLayoutPositions(true);
      updateTrackProgress();
      return;
    }
    chapterSignature = nextSignature;

    for (const oldBar of document.querySelectorAll('#bff-custom-seek-bar')) {
      oldBar.remove();
    }
    domCache.bar = null;
    domCache.clock = null;
    chapterEntries = [];
    lastRenderedClock = '';
    lastPlayerHeight = -1;

    const bar = document.createElement('div');
    bar.id = 'bff-custom-seek-bar';
    bar.style.cssText = [
      'position:fixed',
      'left:44px',
      'right:12px',
      'bottom:84px',
      'z-index:99999',
      'display:' + (isBarVisible ? 'flex' : 'none'),
      'flex-wrap:wrap',
      'align-items:center',
      'gap:6px',
      'padding:8px 10px',
      'background:rgba(16,17,21,0.96)',
      'border:1px solid #383e4b',
      'border-radius:8px',
      'box-shadow:0 8px 24px rgba(0,0,0,0.5)',
      'font-family:system-ui,-apple-system,sans-serif',
      'color:#e5e7eb'
    ].join(';');

    const closeBtn = makeBtn('×', 'Hide Seek & Chapter Bar', () => setBarVisibility(false));
    closeBtn.style.marginLeft = 'auto';
    closeBtn.style.order = '999';
    closeBtn.style.padding = '4px 8px';
    closeBtn.style.fontWeight = '600';
    bar.appendChild(closeBtn);

    const clock = document.createElement('span');
    clock.id = 'bff-seek-clock';
    clock.textContent = '00:00:00';
    clock.style.cssText = 'min-width:132px;font-size:12px;font-variant-numeric:tabular-nums;padding:0 6px;color:#9ca3af;';
    bar.appendChild(clock);
    domCache.clock = clock;

    for (const [label, delta] of [
      ['-30s', -30],
      ['-10s', -10],
      ['+15s', 15],
      ['+30s', 30],
      ['+60s', 60]
    ]) {
      bar.appendChild(makeBtn(label, `Jump ${delta > 0 ? '+' : ''}${delta}s`, () => seekBy(delta)));
    }

    for (const ch of chapters) {
      const btn = makeBtn(
        `${ch.hms} ${ch.label}`,
        `Jump to ${ch.label} (${ch.hms})`,
        () => seekToViaDelta(ch.seconds)
      );
      bar.appendChild(btn);
      chapterEntries.push({ ...ch, btn });
    }

    document.body.appendChild(bar);
    domCache.bar = bar;
    syncLayoutPositions(true);
    updateTrackProgress();
  }

  function setupObserver() {
    if (!document.body) return;
    const observer = new MutationObserver((mutations) => {
      for (const m of mutations) {
        const target = m.target && m.target.nodeType === 1 ? m.target : m.target?.parentElement;
        if (target && (target.closest('#bff-custom-seek-bar') || target.closest('#bff-seek-toggle-btn'))) {
          continue;
        }
        clearTimeout(observerDebounceTimer);
        observerDebounceTimer = setTimeout(() => {
          buildBar();
        }, 260);
        break;
      }
    });
    observer.observe(document.body, { childList: true, subtree: true });
    window.__bffSeekObserver = observer;
  }

  window.__bffSeekResizeHandler = () => syncLayoutPositions(true);
  window.__bffSeekVisibilityHandler = () => {
    if (!document.hidden) {
      syncLayoutPositions(true);
      updateTrackProgress();
    }
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => {
      buildBar();
      setupObserver();
    });
  } else {
    buildBar();
    setupObserver();
  }

  window.addEventListener('resize', window.__bffSeekResizeHandler);
  document.addEventListener('visibilitychange', window.__bffSeekVisibilityHandler);
  window.__bffSeekBarTimer = setInterval(updateTrackProgress, 500);
})();
