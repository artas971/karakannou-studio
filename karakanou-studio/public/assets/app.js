/* KarakAnnou — local-first studio interactions, zero external trackers, zero mic upload. */
(() => {
  'use strict';

  const $ = (selector, scope = document) => scope.querySelector(selector);
  const $$ = (selector, scope = document) => [...scope.querySelectorAll(selector)];
  const root = document.documentElement;

  const normalizeText = (value) =>
    String(value || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase();

  // 1. Theme persistence (cookie + localStorage for zero-FOUC under strict CSP)
  const themeButton = $('[data-theme-toggle]');
  const persistThemeCookie = (theme) => {
    try {
      document.cookie = `karakanou_theme=${theme}; path=/; max-age=31536000; SameSite=Lax`;
    } catch { /* Ignore cookie restrictions */ }
  };
  const setTheme = (theme) => {
    const resolved = theme === 'light' ? 'light' : 'dark';
    root.dataset.theme = resolved;
    const label = `Passer au thème ${resolved === 'dark' ? 'clair' : 'sombre'}`;
    themeButton?.setAttribute('aria-label', label);
    themeButton?.setAttribute('title', label);
  };
  try {
    const stored = localStorage.getItem('karakanou.theme');
    if (stored === 'light' || stored === 'dark') {
      setTheme(stored);
      persistThemeCookie(stored);
    } else {
      setTheme(root.dataset.theme || 'dark');
    }
  } catch {
    setTheme(root.dataset.theme || 'dark');
  }
  themeButton?.addEventListener('click', () => {
    const nextTheme = root.dataset.theme === 'dark' ? 'light' : 'dark';
    setTheme(nextTheme);
    persistThemeCookie(nextTheme);
    try { localStorage.setItem('karakanou.theme', nextTheme); } catch { /* Private mode */ }
  });

  // 2. Toast notifications
  let toastTimer;
  const toast = (text) => {
    const element = $('[data-toast]');
    if (!element) return;
    element.textContent = text;
    element.classList.add('is-visible');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => element.classList.remove('is-visible'), 3800);
  };

  // 3. Mobile navigation drawer + focus trap
  const sidebar = $('#sidebar');
  const navToggle = $('[data-nav-toggle]');
  const mobileNav = matchMedia('(max-width: 760px)');
  const setNav = (open) => {
    const visible = Boolean(open && mobileNav.matches);
    document.body.classList.toggle('nav-is-open', visible);
    navToggle?.setAttribute('aria-expanded', String(visible));
    navToggle?.setAttribute('aria-label', visible ? 'Fermer le menu' : 'Ouvrir le menu');
    if (sidebar) sidebar.inert = mobileNav.matches && !visible;
    if (visible) $('a', sidebar)?.focus();
  };
  setNav(false);
  navToggle?.addEventListener('click', () => setNav(!document.body.classList.contains('nav-is-open')));
  $('[data-nav-close]')?.addEventListener('click', () => { setNav(false); navToggle?.focus(); });
  mobileNav.addEventListener('change', () => setNav(false));
  document.addEventListener('keydown', (event) => {
    if (!document.body.classList.contains('nav-is-open')) return;
    if (event.key === 'Escape') { setNav(false); navToggle?.focus(); return; }
    if (event.key === 'Tab' && sidebar) {
      const items = $$('a,button:not([disabled])', sidebar);
      const first = items[0];
      const last = items[items.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
    }
  });

  // 4. Flash dismissal & accessible confirmation dialog
  $$('[data-dismiss]').forEach((button) =>
    button.addEventListener('click', () => button.closest('.flash')?.remove())
  );

  const confirmDialog = $('[data-confirm-dialog]');
  const confirmMessage = $('[data-confirm-message]', confirmDialog || document);
  let pendingConfirmForm = null;

  const bindConfirmForms = (scope = document) => {
    $$('[data-confirm]', scope).forEach((form) => {
      if (form.dataset.confirmBound === '1') return;
      form.dataset.confirmBound = '1';
      form.addEventListener('submit', (event) => {
        if (form.dataset.confirmed === '1') {
          delete form.dataset.confirmed;
          return;
        }
        const message = form.dataset.confirm || 'Confirmer cette action ?';
        if (confirmDialog && typeof confirmDialog.showModal === 'function' && confirmMessage) {
          event.preventDefault();
          pendingConfirmForm = form;
          confirmMessage.textContent = message;
          confirmDialog.showModal();
        } else if (!window.confirm(message)) {
          event.preventDefault();
        }
      });
    });
  };
  bindConfirmForms();

  if (confirmDialog) {
    $('[data-confirm-cancel]', confirmDialog)?.addEventListener('click', () => {
      pendingConfirmForm = null;
      confirmDialog.close();
    });
    $('[data-confirm-accept]', confirmDialog)?.addEventListener('click', () => {
      const target = pendingConfirmForm;
      pendingConfirmForm = null;
      confirmDialog.close();
      if (target) {
        target.dataset.confirmed = '1';
        if (typeof target.requestSubmit === 'function') target.requestSubmit();
        else target.submit();
      }
    });
    confirmDialog.addEventListener('click', (event) => {
      if (event.target === confirmDialog) {
        pendingConfirmForm = null;
        confirmDialog.close();
      }
    });
  }

  // 5. Password visibility toggles
  $$('[data-password-toggle]').forEach((button) =>
    button.addEventListener('click', () => {
      const input = document.getElementById(button.dataset.passwordToggle);
      if (!input) return;
      const visible = input.type === 'password';
      input.type = visible ? 'text' : 'password';
      button.setAttribute('aria-label', visible ? 'Masquer le mot de passe' : 'Afficher le mot de passe');
      button.setAttribute('aria-pressed', String(visible));
    })
  );

  // 6. Clipboard & native share helpers
  $$('[data-copy]').forEach((button) =>
    button.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(button.dataset.copy);
        toast('Code copié. La soirée peut commencer !');
      } catch {
        toast(`Le code de la salle : ${button.dataset.copy}`);
      }
    })
  );

  $$('[data-share-url]').forEach((button) =>
    button.addEventListener('click', async () => {
      const url = button.dataset.shareUrl;
      const title = button.dataset.shareTitle || 'KarakAnnou';
      if (navigator.share) {
        try {
          await navigator.share({ title, url });
          return;
        } catch (err) {
          if (err && err.name === 'AbortError') return;
        }
      }
      try {
        await navigator.clipboard.writeText(url);
        toast('Lien d’invitation copié dans le presse-papiers !');
      } catch {
        toast(`Lien d’invitation : ${url}`);
      }
    })
  );

  // 7. Progressive AJAX favorites & quick playlist add (never interrupts audio!)
  document.addEventListener('submit', async (event) => {
    const form = event.target;
    if (!(form instanceof HTMLFormElement)) return;

    if (form.hasAttribute('data-favorite-form')) {
      event.preventDefault();
      try {
        const response = await fetch(form.action, {
          method: 'POST',
          credentials: 'same-origin',
          headers: { Accept: 'application/json' },
          body: new FormData(form),
        });
        if (!response.ok) throw new Error('Request failed');
        const payload = await response.json();
        const isFav = Boolean(payload.favorite);
        const songId = String(payload.song_id);
        $$(`[data-favorite-btn="${songId}"]`).forEach((btn) => {
          const songTitle = btn.dataset.songTitle || '';
          btn.classList.toggle('is-favorite', isFav);
          btn.setAttribute('aria-pressed', String(isFav));
          const label = isFav
            ? (songTitle ? `Retirer ${songTitle} des favoris` : 'Retirer des favoris')
            : (songTitle ? `Ajouter ${songTitle} aux favoris` : 'Ajouter aux favoris');
          btn.setAttribute('aria-label', label);
          btn.setAttribute('title', isFav ? 'Retirer des favoris' : 'Ajouter aux favoris');
        });
        toast(payload.message || (isFav ? 'Ajouté aux favoris.' : 'Retiré des favoris.'));
      } catch {
        form.removeAttribute('data-favorite-form');
        form.submit();
      }
      return;
    }

    if (form.hasAttribute('data-playlist-quick-form')) {
      event.preventDefault();
      try {
        const response = await fetch(form.action, {
          method: 'POST',
          credentials: 'same-origin',
          headers: { Accept: 'application/json' },
          body: new FormData(form),
        });
        if (!response.ok) throw new Error('Request failed');
        const payload = await response.json();
        const btn = $('button', form);
        btn?.classList.add('is-added');
        form.closest('details')?.removeAttribute('open');
        toast(payload.message || 'Titre ajouté à la playlist.');
      } catch {
        form.removeAttribute('data-playlist-quick-form');
        form.submit();
      }
    }
  });

  // 8. Instant client-side select filters & catalogue auto-submit
  $$('[data-select-filter]').forEach((input) => {
    const select = document.getElementById(input.dataset.selectFilter);
    if (!select) return;
    const allOptions = [...select.options].map((opt) => ({
      value: opt.value,
      text: opt.textContent,
      norm: normalizeText(opt.textContent),
      placeholder: opt.value === '',
    }));
    input.addEventListener('input', () => {
      const needle = normalizeText(input.value.trim());
      const currentVal = select.value;
      select.innerHTML = '';
      let firstMatchValue = '';
      for (const item of allOptions) {
        if (item.placeholder || needle === '' || item.norm.includes(needle)) {
          const opt = document.createElement('option');
          opt.value = item.value;
          opt.textContent = item.text;
          select.appendChild(opt);
          if (!item.placeholder && firstMatchValue === '') {
            firstMatchValue = item.value;
          }
        }
      }
      if ([...select.options].some((o) => o.value === currentVal && currentVal !== '')) {
        select.value = currentVal;
      } else if (needle !== '' && firstMatchValue !== '') {
        select.value = firstMatchValue;
      }
    });
  });

  const autoFilterForm = $('[data-auto-submit-filters]');
  if (autoFilterForm) {
    $$('select', autoFilterForm).forEach((select) =>
      select.addEventListener('change', () => autoFilterForm.requestSubmit())
    );
  }

  // 9. Admin upload: auto-detect media duration in browser as instant preview
  $$('[data-media-file]').forEach((fileInput) => {
    const form = fileInput.closest('form');
    const durationField = form ? $('[data-media-duration]', form) : null;
    const hint = form ? $('[data-media-hint]', form) : null;
    fileInput.addEventListener('change', () => {
      const file = fileInput.files?.[0];
      if (!file) return;
      const probe = document.createElement(file.type.startsWith('video/') ? 'video' : 'audio');
      probe.preload = 'metadata';
      const objectUrl = URL.createObjectURL(file);
      probe.onloadedmetadata = () => {
        URL.revokeObjectURL(objectUrl);
        if (Number.isFinite(probe.duration) && probe.duration > 0) {
          const secs = Math.round(probe.duration);
          if (durationField) durationField.value = String(secs);
          if (hint) {
            const mins = Math.floor(secs / 60);
            const rem = String(secs % 60).padStart(2, '0');
            hint.textContent = `Durée détectée : ${mins}:${rem} (${(file.size / (1024 * 1024)).toFixed(1)} Mo).`;
          }
        }
      };
      probe.onerror = () => URL.revokeObjectURL(objectUrl);
      probe.src = objectUrl;
    });
  });

  // 10. Live Room Queue Synchronization
  const roomLive = $('[data-room-live]');
  if (roomLive) {
    const stateUrl = roomLive.dataset.roomLive;
    const roomCode = roomLive.dataset.roomCode;
    let signature = roomLive.dataset.roomSignature || '';
    const container = $('[data-queue-container]', roomLive);
    const countNode = $('[data-queue-count]', roomLive);
    const participantCountNode = $('[data-participant-count]', roomLive);

    const forceRefreshRoom = async () => {
      try {
        const res = await fetch(stateUrl, {
          headers: { Accept: 'application/json', 'X-Requested-With': 'fetch' },
          cache: 'no-store',
        });
        if (!res.ok) return;
        const data = await res.json();
        if (data && data.signature) {
          signature = data.signature;
          roomLive.dataset.roomSignature = signature;
        }
        renderQueue(data);
      } catch {
        // Ignore transient network errors during live polling refresh
      }
    };

    window.addEventListener('karakanou:room-refresh', forceRefreshRoom);
    $('[data-room-refresh]', roomLive)?.addEventListener('click', (event) => {
      event.preventDefault();
      forceRefreshRoom();
    });

    const makeIcon = (name) => {
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('class', 'icon');
      svg.setAttribute('aria-hidden', 'true');
      const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
      use.setAttribute('href', `/assets/icons.svg#${name}`);
      svg.appendChild(use);
      return svg;
    };

    const makeActionForm = (actionUrl, token, actionValue, label, iconName) => {
      const f = document.createElement('form');
      f.method = 'post';
      f.action = actionUrl;
      const tInput = document.createElement('input');
      tInput.type = 'hidden';
      tInput.name = '_token';
      tInput.value = token;
      f.appendChild(tInput);
      if (actionValue) {
        const aInput = document.createElement('input');
        aInput.type = 'hidden';
        aInput.name = 'action';
        aInput.value = actionValue;
        f.appendChild(aInput);
      }
      const btn = document.createElement('button');
      btn.className = 'icon-button';
      btn.setAttribute('aria-label', label);
      btn.setAttribute('title', label);
      btn.appendChild(makeIcon(iconName));
      f.appendChild(btn);
      return f;
    };

    const renderQueue = (data) => {
      if (countNode) countNode.textContent = String(data.active_count ?? 0);
      if (participantCountNode && typeof data.participant_count === 'number') {
        participantCountNode.textContent = String(data.participant_count);
      }
      if (!container) return;
      container.innerHTML = '';
      if (!Array.isArray(data.entries) || data.entries.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'queue-empty';
        empty.appendChild(makeIcon('mic'));
        const h3 = document.createElement('h3');
        h3.textContent = 'Qui ouvre le bal ?';
        const p = document.createElement('p');
        p.textContent = 'Ajoute le premier morceau à la file.';
        empty.append(h3, p);
        container.appendChild(empty);
        return;
      }

      const ol = document.createElement('ol');
      ol.className = 'queue-list';
      data.entries.forEach((entry, index) => {
        const li = document.createElement('li');
        li.className = `queue-item ${entry.status === 'playing' ? 'is-playing' : ''} ${entry.status === 'done' ? 'is-done' : ''}`.trim();

        const num = document.createElement('span');
        num.className = 'queue-number';
        if (entry.status === 'playing') num.appendChild(makeIcon('sound'));
        else if (entry.status === 'done') num.appendChild(makeIcon('check'));
        else num.textContent = String(index + 1).padStart(2, '0');

        const info = document.createElement('div');
        info.className = 'queue-info';
        const h3 = document.createElement('h3');
        h3.textContent = entry.title;
        if (entry.is_mine && !data.is_owner) {
          h3.append(' ');
          const badge = document.createElement('span');
          badge.className = 'pill mine-pill';
          badge.textContent = 'C’EST TOI';
          h3.appendChild(badge);
        }
        const meta = document.createElement('p');
        const albumPart = entry.album ? ` · ${entry.album}` : '';
        const sep = document.createElement('span');
        sep.textContent = '·';
        const singer = document.createElement('strong');
        singer.textContent = entry.requester_name;
        meta.append(`${entry.artist}${albumPart} `, sep, ' ', singer);
        if (entry.table_label) {
          meta.append(` (${entry.table_label})`);
        }
        info.append(h3, meta);

        if (entry.note) {
          const ded = document.createElement('p');
          ded.className = 'queue-dedication';
          ded.textContent = `« ${entry.note} »`;
          info.appendChild(ded);
        }
        if (entry.status === 'playing' || entry.status === 'done') {
          const st = document.createElement('span');
          st.className = 'queue-status';
          st.textContent = entry.status === 'playing' ? 'AU MICRO' : 'C’ÉTAIT BEAU !';
          info.appendChild(st);
        }

        li.append(num, info);

        if (data.is_owner && entry.owner_token) {
          const actions = document.createElement('div');
          actions.className = 'queue-actions';
          if (entry.status === 'playing') {
            const singLink = document.createElement('a');
            singLink.href = `/chanter/${encodeURIComponent(entry.slug)}?soiree=${encodeURIComponent(roomCode)}`;
            singLink.className = 'button button-primary button-small';
            singLink.append(makeIcon('mic'), document.createTextNode('Chanter'));
            actions.appendChild(singLink);
          }
          const baseAction = `/soirees/${encodeURIComponent(roomCode)}/file/${entry.id}`;
          if (entry.status === 'waiting') {
            actions.appendChild(makeActionForm(baseAction, entry.owner_token, 'up', `Monter ${entry.title}`, 'arrow-up'));
            actions.appendChild(makeActionForm(baseAction, entry.owner_token, 'down', `Descendre ${entry.title}`, 'arrow-down'));
          }
          actions.appendChild(
            makeActionForm(
              baseAction,
              entry.owner_token,
              'next',
              entry.status === 'playing' ? 'Marquer comme terminé' : `Faire passer ${entry.requester_name}`,
              entry.status === 'playing' ? 'check' : 'play'
            )
          );
          actions.appendChild(makeActionForm(baseAction, entry.owner_token, 'remove', `Retirer ${entry.title}`, 'x'));
          li.appendChild(actions);
        } else if (entry.cancel_token) {
          const actions = document.createElement('div');
          actions.className = 'queue-actions';
          actions.appendChild(
            makeActionForm(
              entry.cancel_url || `/soirees/${encodeURIComponent(roomCode)}/file/${entry.id}/annuler`,
              entry.cancel_token,
              '',
              `Annuler ma demande ${entry.title}`,
              'x'
            )
          );
          li.appendChild(actions);
        }

        ol.appendChild(li);
      });
      container.appendChild(ol);
    };

    const pollRoom = async (force = false) => {
      if (!force && document.visibilityState !== 'visible') return;
      try {
        const headers = { Accept: 'application/json' };
        if (!force && signature) headers['If-None-Match'] = `"${signature}"`;
        const response = await fetch(stateUrl, { credentials: 'same-origin', headers });
        if (response.status === 304 || !response.ok) return;
        const data = await response.json();
        if (data.signature && data.signature !== signature) {
          signature = data.signature;
          renderQueue(data);
        }
      } catch { /* Silent network retry on next tick */ }
    };

    const refreshBtn = $('[data-room-refresh]', roomLive);
    refreshBtn?.addEventListener('click', (event) => {
      event.preventDefault();
      pollRoom(true).then(() => toast('File actualisée.'));
    });

    const intervalId = setInterval(() => pollRoom(false), 4000);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') pollRoom(false);
    });
    window.addEventListener('pagehide', () => clearInterval(intervalId));
  }

  // 11. Super Karaoke Player (60fps sync, countdown, pitch worklet, keyboard, continuous queue, mic reverb)
  const stage = $('[data-player]');
  if (!stage) return;
  const audio = $('[data-audio]', stage);
  if (!audio) return;

  const play = $('[data-play]', stage);
  const seek = $('[data-seek]', stage);
  const volume = $('[data-volume]', stage);
  const muteBtn = $('[data-mute]', stage);
  const previous = $('[data-lyric-previous]', stage);
  const current = $('[data-lyric-current]', stage);
  const next = $('[data-lyric-next]', stage);
  const progressSpan = $('[data-lyric-progress]', stage);
  const vocalCountdown = $('[data-vocal-countdown]', stage);
  const vocalCountdownNum = $('[data-vocal-countdown-num]', stage);
  const nextBanner = $('[data-next-banner]', stage);
  const lyricJumpButtons = $$('[data-lyric-item]');

  let lyrics = [];
  try {
    const parsed = JSON.parse(stage.dataset.lyrics || '[]');
    if (Array.isArray(parsed)) {
      lyrics = parsed
        .filter((line) => Number.isFinite(Number(line.time)) && typeof line.text === 'string')
        .map((line) => ({ time: Number(line.time), text: line.text }))
        .sort((a, b) => a.time - b.time);
    }
  } catch { /* Malformed lyrics must never block audio */ }

  let lyricIndex = -2;
  let recordedPlay = false;
  let rafId = null;
  let nextTrackTimer = null;

  const formatTime = (seconds) => {
    if (!Number.isFinite(seconds)) return '0:00';
    const value = Math.max(0, Math.floor(seconds));
    return `${Math.floor(value / 60)}:${String(value % 60).padStart(2, '0')}`;
  };

  const showPlayerError = (text) => {
    const error = $('[data-player-error]', stage);
    if (!error) return;
    error.textContent = text;
    error.hidden = false;
  };

  const updateMuteUI = () => {
    const isMuted = audio.muted || audio.volume === 0;
    muteBtn?.setAttribute('aria-label', isMuted ? 'Rétablir le son' : 'Couper le son');
    muteBtn?.classList.toggle('is-active', isMuted);
    const onIcon = $('[data-vol-on]', muteBtn || stage);
    const offIcon = $('[data-vol-off]', muteBtn || stage);
    if (onIcon && offIcon) {
      onIcon.hidden = isMuted;
      offIcon.hidden = !isMuted;
    }
  };

  const updatePlayState = () => {
    const isPlaying = !audio.paused && !audio.ended;
    stage.classList.toggle('is-playing', isPlaying);
    $('[data-play-icon]', play).hidden = isPlaying;
    $('[data-pause-icon]', play).hidden = !isPlaying;
    play.setAttribute('aria-label', isPlaying ? 'Mettre en pause' : 'Lancer le morceau');
  };

  const syncLyrics = () => {
    const now = audio.currentTime;
    let index = -1;
    for (let i = 0; i < lyrics.length; i++) {
      if (lyrics[i].time <= now + 0.1) index = i;
      else break;
    }

    // Vocal entry 3-2-1 countdown before first line or after long instrumental gap (>= 4s)
    if (vocalCountdown && vocalCountdownNum && !audio.paused) {
      const upcoming = lyrics[index + 1];
      const prevEnd = index >= 0 ? lyrics[index].time + 3.5 : 0;
      if (upcoming && (index < 0 || upcoming.time - lyrics[index].time >= 7) && now >= prevEnd) {
        const remaining = upcoming.time - now;
        if (remaining > 0.15 && remaining <= 3.4) {
          vocalCountdown.hidden = false;
          vocalCountdownNum.textContent = String(Math.ceil(remaining));
        } else {
          vocalCountdown.hidden = true;
        }
      } else {
        vocalCountdown.hidden = true;
      }
    } else if (vocalCountdown) {
      vocalCountdown.hidden = true;
    }

    // Smooth current-line progress bar
    if (progressSpan) {
      if (index >= 0 && lyrics.length > 0) {
        const start = lyrics[index].time;
        const end = lyrics[index + 1] ? lyrics[index + 1].time : Math.max(start + 4, audio.duration || start + 4);
        const ratio = Math.max(0, Math.min(1, (now - start) / Math.max(0.5, end - start)));
        progressSpan.style.transform = `scaleX(${ratio})`;
      } else {
        progressSpan.style.transform = 'scaleX(0)';
      }
    }

    if (index === lyricIndex) return;
    lyricIndex = index;

    lyricJumpButtons.forEach((btn, idx) => btn.classList.toggle('is-active', idx === index));

    if (!lyrics.length) {
      previous.textContent = 'Écoute la musique.';
      current.textContent = 'À toi d’improviser.';
      next.textContent = 'Ce morceau est instrumental.';
      return;
    }
    previous.textContent = index > 0 ? lyrics[index - 1].text : 'Prends ta place.';
    current.textContent = index >= 0 ? lyrics[index].text : 'Ça commence…';
    next.textContent = lyrics[index + 1]?.text || 'La dernière note est pour toi.';
  };

  const renderFrame = () => {
    if (audio.paused || audio.ended) {
      rafId = null;
      return;
    }
    seek.value = String(audio.currentTime);
    $('[data-current-time]', stage).textContent = formatTime(audio.currentTime);
    syncLyrics();
    rafId = requestAnimationFrame(renderFrame);
  };

  const startLoop = () => {
    if (!rafId) rafId = requestAnimationFrame(renderFrame);
  };
  const stopLoop = () => {
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
  };

  const recordPlay = () => {
    if (recordedPlay || !stage.dataset.trackUrl || !stage.dataset.trackToken) return;
    let played = 0;
    for (let i = 0; i < audio.played.length; i++) {
      played += audio.played.end(i) - audio.played.start(i);
    }
    if (played < 10) return;
    recordedPlay = true;
    fetch(stage.dataset.trackUrl, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: new URLSearchParams({ _token: stage.dataset.trackToken }),
    }).catch(() => {});
  };

  // Optional Pitch-Shifting AudioWorklet pipeline (lazy-initialized)
  let stageAudioCtx = null;
  let pitchNode = null;
  let desiredSemitones = 0;

  const ensurePitchGraph = async () => {
    if (pitchNode) {
      if (stageAudioCtx?.state === 'suspended') await stageAudioCtx.resume();
      return true;
    }
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return false;
    try {
      stageAudioCtx = stageAudioCtx || new AudioCtx();
      if (!stageAudioCtx.audioWorklet) return false;
      await stageAudioCtx.audioWorklet.addModule('/assets/pitch-worklet.js');
      const source = stageAudioCtx.createMediaElementSource(audio);
      pitchNode = new AudioWorkletNode(stageAudioCtx, 'karakanou-pitch');
      pitchNode.parameters.get('semitones')?.setValueAtTime(desiredSemitones, stageAudioCtx.currentTime);
      source.connect(pitchNode).connect(stageAudioCtx.destination);
      if (stageAudioCtx.state === 'suspended') await stageAudioCtx.resume();
      return true;
    } catch {
      return false;
    }
  };

  $('[data-pitch]')?.addEventListener('change', async (event) => {
    desiredSemitones = Number(event.target.value) || 0;
    if (desiredSemitones === 0 && !pitchNode) {
      toast('Tonalité originale rétablie.');
      return;
    }
    const ok = await ensurePitchGraph();
    if (ok && pitchNode && stageAudioCtx) {
      pitchNode.parameters.get('semitones')?.setValueAtTime(desiredSemitones, stageAudioCtx.currentTime);
      const label = desiredSemitones === 0
        ? 'Tonalité originale.'
        : `Tonalité : ${desiredSemitones > 0 ? '+' : ''}${desiredSemitones} demi-ton${Math.abs(desiredSemitones) > 1 ? 's' : ''}.`;
      toast(label);
    } else {
      event.target.value = '0';
      desiredSemitones = 0;
      toast('La transposition n’est pas prise en charge par ce navigateur.');
    }
  });

  play.addEventListener('click', async () => {
    clearTimeout(nextTrackTimer);
    if (nextBanner) nextBanner.hidden = true;
    if (audio.paused) {
      try {
        if (stageAudioCtx?.state === 'suspended') await stageAudioCtx.resume();
        await audio.play();
        $('[data-player-error]', stage).hidden = true;
      } catch {
        showPlayerError('La lecture n’a pas pu démarrer. Vérifie le fichier puis réessaie.');
      }
    } else {
      audio.pause();
    }
  });

  audio.volume = 0.8;
  audio.addEventListener('play', () => { updatePlayState(); syncLyrics(); startLoop(); });
  audio.addEventListener('pause', () => { updatePlayState(); stopLoop(); if (vocalCountdown) vocalCountdown.hidden = true; });
  audio.addEventListener('loadedmetadata', () => {
    if (Number.isFinite(audio.duration) && audio.duration > 0) {
      seek.max = String(audio.duration);
      $('[data-duration]', stage).textContent = formatTime(audio.duration);
    }
  });
  audio.addEventListener('durationchange', () => {
    if (Number.isFinite(audio.duration) && audio.duration > 0) {
      seek.max = String(audio.duration);
      $('[data-duration]', stage).textContent = formatTime(audio.duration);
    }
  });
  audio.addEventListener('timeupdate', () => {
    seek.value = String(audio.currentTime);
    $('[data-current-time]', stage).textContent = formatTime(audio.currentTime);
    seek.setAttribute('aria-valuetext', `${formatTime(audio.currentTime)} sur ${formatTime(audio.duration)}`);
    syncLyrics();
    recordPlay();
  });

  const queueBar = $('[data-queue-bar]');
  const autoplayToggle = $('[data-autoplay-next]');

  audio.addEventListener('ended', () => {
    stopLoop();
    updatePlayState();
    previous.textContent = 'Et voilà, c’était ta scène.';
    current.textContent = 'Encore un refrain ?';
    next.textContent = 'Relance le morceau ou trouve ton prochain coup de cœur.';
    if (progressSpan) progressSpan.style.transform = 'scaleX(0)';
    lyricIndex = -2;

    const nextUrl = queueBar?.dataset.nextUrl;
    const nextTitle = queueBar?.dataset.nextTitle;
    if (nextUrl && (!autoplayToggle || autoplayToggle.checked) && !audio.loop) {
      if (nextBanner) {
        nextBanner.textContent = `À suivre dans 3 secondes : ${nextTitle || 'prochain morceau'}…`;
        nextBanner.hidden = false;
      }
      nextTrackTimer = setTimeout(() => {
        window.location.href = nextUrl;
      }, 3000);
    }
  });

  audio.addEventListener('error', () => showPlayerError('Le fichier audio est indisponible ou non pris en charge par ce navigateur.'));

  seek.addEventListener('input', () => {
    if (Number.isFinite(audio.duration)) audio.currentTime = Number(seek.value);
    syncLyrics();
  });

  volume.addEventListener('input', () => {
    audio.volume = Number(volume.value);
    audio.muted = false;
    updateMuteUI();
  });

  $('[data-restart]', stage).addEventListener('click', () => {
    audio.currentTime = 0;
    lyricIndex = -2;
    syncLyrics();
  });

  $('[data-loop]', stage).addEventListener('click', (event) => {
    audio.loop = !audio.loop;
    event.currentTarget.classList.toggle('is-active', audio.loop);
    event.currentTarget.setAttribute('aria-pressed', String(audio.loop));
    event.currentTarget.setAttribute('aria-label', audio.loop ? 'Désactiver la répétition' : 'Activer la répétition');
    toast(audio.loop ? 'Le morceau jouera en boucle.' : 'Répétition désactivée.');
  });

  muteBtn?.addEventListener('click', () => {
    audio.muted = !audio.muted;
    updateMuteUI();
    toast(audio.muted ? 'Son coupé.' : 'Son rétabli.');
  });

  $('[data-speed]')?.addEventListener('change', (event) => {
    audio.playbackRate = Number(event.target.value);
    audio.preservesPitch = true;
  });

  $('[data-lyrics-size]', stage).addEventListener('click', (event) => {
    const large = stage.classList.toggle('large-lyrics');
    event.currentTarget.setAttribute('aria-pressed', String(large));
    event.currentTarget.setAttribute('aria-label', large ? 'Rétablir la taille des paroles' : 'Agrandir les paroles');
  });

  const fullscreenBtn = $('[data-fullscreen]', stage);
  const toggleFullscreen = async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else if (stage.requestFullscreen) await stage.requestFullscreen();
      else toast('Le plein écran n’est pas disponible dans ce navigateur.');
    } catch {
      toast('Le plein écran n’est pas disponible ici.');
    }
  };
  fullscreenBtn?.addEventListener('click', toggleFullscreen);
  document.addEventListener('fullscreenchange', () =>
    fullscreenBtn?.setAttribute('aria-label', document.fullscreenElement ? 'Quitter le plein écran' : 'Passer en plein écran')
  );

  // Clickable full-lyrics sheet lines
  lyricJumpButtons.forEach((btn) =>
    btn.addEventListener('click', async () => {
      const targetTime = Number(btn.dataset.seekTo);
      if (Number.isFinite(targetTime)) {
        audio.currentTime = targetTime;
        lyricIndex = -2;
        syncLyrics();
        if (audio.paused) {
          try { await audio.play(); } catch { /* Ignore */ }
        }
      }
    })
  );

  // Global keyboard shortcuts when on player page
  document.addEventListener('keydown', (event) => {
    if (document.body.classList.contains('nav-is-open') || confirmDialog?.open) return;
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const tag = event.target?.tagName || '';
    if (['INPUT', 'SELECT', 'TEXTAREA'].includes(tag) || event.target?.isContentEditable) return;

    if ((event.code === 'Space' || event.code === 'KeyK') && !['BUTTON', 'A', 'SUMMARY'].includes(tag)) {
      event.preventDefault();
      play.click();
    } else if (event.code === 'ArrowLeft') {
      event.preventDefault();
      audio.currentTime = Math.max(0, audio.currentTime - 5);
      syncLyrics();
    } else if (event.code === 'ArrowRight') {
      event.preventDefault();
      if (Number.isFinite(audio.duration)) audio.currentTime = Math.min(audio.duration, audio.currentTime + 5);
      syncLyrics();
    } else if (event.code === 'ArrowUp') {
      event.preventDefault();
      audio.muted = false;
      audio.volume = Math.min(1, Math.round((audio.volume + 0.1) * 100) / 100);
      volume.value = String(audio.volume);
      updateMuteUI();
    } else if (event.code === 'ArrowDown') {
      event.preventDefault();
      audio.volume = Math.max(0, Math.round((audio.volume - 0.1) * 100) / 100);
      volume.value = String(audio.volume);
      updateMuteUI();
    } else if (event.code === 'KeyM') {
      event.preventDefault();
      muteBtn?.click();
    } else if (event.code === 'KeyF') {
      event.preventDefault();
      toggleFullscreen();
    } else if (event.code === 'KeyL') {
      event.preventDefault();
      $('[data-loop]', stage)?.click();
    } else if (event.code === 'KeyR') {
      event.preventDefault();
      $('[data-restart]', stage)?.click();
    }
  });

  // 12. Microphone meter + optional local headphone monitor with synthetic stage reverb
  const micButton = $('[data-mic]');
  const micMonitorToggle = $('[data-mic-monitor]');
  const micStatus = $('[data-mic-status]');
  const micLevel = $('[data-mic-level]');
  let micStream = null;
  let micContext = null;
  let micFrame = null;
  let monitorGain = null;
  const originalMicContent = micButton?.innerHTML;

  const createStageImpulse = (ctx, durationSec = 1.35, decay = 2.6) => {
    const length = Math.floor(ctx.sampleRate * durationSec);
    const impulse = ctx.createBuffer(2, length, ctx.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const data = impulse.getChannelData(ch);
      for (let i = 0; i < length; i++) {
        data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / length, decay);
      }
    }
    return impulse;
  };

  const updateMonitorState = () => {
    if (!monitorGain || !micContext) return;
    const enabled = Boolean(micMonitorToggle?.checked);
    monitorGain.gain.setValueAtTime(enabled ? 0.75 : 0, micContext.currentTime);
    if (micStatus && micStream) {
      micStatus.textContent = enabled
        ? 'Micro + retour casque actif (réverb studio locale).'
        : 'Micro actif, uniquement sur cet appareil.';
    }
  };

  micMonitorToggle?.addEventListener('change', () => {
    if (micMonitorToggle.checked && micStream) {
      toast('Retour casque activé : porte des écouteurs pour éviter l’écho.');
    }
    updateMonitorState();
  });

  const stopMic = () => {
    if (micFrame) cancelAnimationFrame(micFrame);
    micFrame = null;
    micStream?.getTracks().forEach((track) => track.stop());
    micStream = null;
    monitorGain = null;
    micContext?.close().catch(() => {});
    micContext = null;
    document.body.classList.remove('mic-active');
    if (micButton) {
      micButton.innerHTML = originalMicContent;
      micButton.setAttribute('aria-pressed', 'false');
    }
    if (micStatus) micStatus.textContent = 'Micro arrêté. Aucun son enregistré.';
    if (micLevel) micLevel.style.transform = 'scaleX(0)';
  };

  micButton?.addEventListener('click', async () => {
    if (micStream) {
      stopMic();
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      if (micStatus) micStatus.textContent = 'Le micro nécessite localhost ou une connexion HTTPS.';
      return;
    }
    micButton.disabled = true;
    try {
      micStream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: !micMonitorToggle?.checked, noiseSuppression: true },
        video: false,
      });
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      micContext = new AudioCtx();
      await micContext.resume();

      const source = micContext.createMediaStreamSource(micStream);
      const analyser = micContext.createAnalyser();
      analyser.fftSize = 256;
      source.connect(analyser);

      // Optional dry + studio reverb monitor chain (muted unless headphone monitor is checked)
      monitorGain = micContext.createGain();
      monitorGain.gain.value = micMonitorToggle?.checked ? 0.75 : 0;
      const dryGain = micContext.createGain();
      dryGain.gain.value = 0.85;
      const wetGain = micContext.createGain();
      wetGain.gain.value = 0.25;
      const convolver = micContext.createConvolver();
      convolver.buffer = createStageImpulse(micContext);

      source.connect(dryGain).connect(monitorGain);
      source.connect(convolver).connect(wetGain).connect(monitorGain);
      monitorGain.connect(micContext.destination);

      const data = new Uint8Array(analyser.fftSize);
      const tick = () => {
        analyser.getByteTimeDomainData(data);
        let sum = 0;
        for (const item of data) {
          const value = (item - 128) / 128;
          sum += value * value;
        }
        const level = Math.min(1, Math.sqrt(sum / data.length) * 5);
        if (micLevel) micLevel.style.transform = `scaleX(${level})`;
        micFrame = requestAnimationFrame(tick);
      };
      tick();
      document.body.classList.add('mic-active');
      micButton.textContent = 'Arrêter le micro';
      micButton.setAttribute('aria-pressed', 'true');
      updateMonitorState();
    } catch {
      stopMic();
      if (micStatus) micStatus.textContent = 'Micro non disponible ou autorisation refusée.';
    } finally {
      micButton.disabled = false;
    }
  });

  window.addEventListener('pagehide', () => {
    clearTimeout(nextTrackTimer);
    stopLoop();
    audio.pause();
    stopMic();
  });

  // 11. Local Event Song Browser (Multi-criteria Search, Filters, Sort & AJAX Request)
  const songBrowser = $('[data-song-browser]');
  if (songBrowser) {
    const searchInput = $('[data-browser-search]', songBrowser);
    const genreSelect = $('[data-browser-genre]', songBrowser);
    const languageSelect = $('[data-browser-language]', songBrowser);
    const sortSelect = $('[data-browser-sort]', songBrowser);
    const resetBtn = $('[data-browser-reset]', songBrowser);
    const countBadge = $('[data-browser-count]', songBrowser);
    const list = $('[data-browser-list]', songBrowser);
    const emptyState = $('[data-browser-empty]', songBrowser);
    const items = $$('.song-browser-item', songBrowser);

    items.forEach((item) => {
      item.dataset.normSearch = normalizeText(item.dataset.search || '');
      item.dataset.normTitle = normalizeText(item.dataset.title || '');
      item.dataset.normArtist = normalizeText(item.dataset.artist || '');
      item.dataset.normAlbum = normalizeText(item.dataset.album || 'zzz');
    });

    const sortItems = (mode) => {
      if (!list) return;
      const ordered = [...items].sort((a, b) => {
        if (mode === 'artist') {
          return (
            a.dataset.normArtist.localeCompare(b.dataset.normArtist, 'fr') ||
            a.dataset.normTitle.localeCompare(b.dataset.normTitle, 'fr')
          );
        }
        if (mode === 'album') {
          return (
            a.dataset.normAlbum.localeCompare(b.dataset.normAlbum, 'fr') ||
            a.dataset.normTitle.localeCompare(b.dataset.normTitle, 'fr')
          );
        }
        if (mode === 'plays') {
          return (
            Number(b.dataset.plays || '0') - Number(a.dataset.plays || '0') ||
            a.dataset.normTitle.localeCompare(b.dataset.normTitle, 'fr')
          );
        }
        return a.dataset.normTitle.localeCompare(b.dataset.normTitle, 'fr');
      });
      const frag = document.createDocumentFragment();
      ordered.forEach((node) => frag.appendChild(node));
      list.appendChild(frag);
    };

    const applyBrowserFilters = (shouldSort = false) => {
      const tokens = normalizeText(searchInput?.value || '')
        .split(/\s+/)
        .filter(Boolean);
      const genre = genreSelect?.value || '';
      const language = languageSelect?.value || '';
      const sortMode = sortSelect?.value || 'title';

      if (shouldSort) {
        sortItems(sortMode);
      }

      let visibleCount = 0;
      items.forEach((item) => {
        const hay = item.dataset.normSearch || '';
        const matchesTokens = tokens.every((token) => hay.includes(token));
        const matchesGenre = !genre || item.dataset.genre === genre;
        const matchesLanguage = !language || item.dataset.language === language;
        const visible = matchesTokens && matchesGenre && matchesLanguage;
        item.hidden = !visible;
        if (visible) visibleCount += 1;
      });

      if (countBadge) {
        countBadge.textContent = `${visibleCount} titre${visibleCount > 1 ? 's' : ''}`;
      }
      if (list) list.hidden = visibleCount === 0;
      if (emptyState) emptyState.hidden = visibleCount > 0;
      if (resetBtn) {
        resetBtn.hidden = !(tokens.length > 0 || genre !== '' || language !== '' || sortMode !== 'title');
      }
    };

    searchInput?.addEventListener('input', () => applyBrowserFilters(false));
    genreSelect?.addEventListener('change', () => applyBrowserFilters(false));
    languageSelect?.addEventListener('change', () => applyBrowserFilters(false));
    sortSelect?.addEventListener('change', () => applyBrowserFilters(true));
    resetBtn?.addEventListener('click', () => {
      if (searchInput) searchInput.value = '';
      if (genreSelect) genreSelect.value = '';
      if (languageSelect) languageSelect.value = '';
      if (sortSelect) sortSelect.value = 'title';
      applyBrowserFilters(true);
      searchInput?.focus();
    });

    songBrowser.addEventListener('submit', async (event) => {
      const form = event.target.closest('form[data-event-request-form]');
      if (!form) return;
      event.preventDefault();
      const submitBtn = $('button[type="submit"], button:not([type])', form);
      if (submitBtn) submitBtn.disabled = true;
      try {
        const res = await fetch(form.getAttribute('action') || form.action, {
          method: 'POST',
          body: new FormData(form),
          headers: { Accept: 'application/json', 'X-Requested-With': 'fetch' },
        });
        const data = await res.json().catch(() => null);
        if (res.ok && data?.added) {
          const noteInput = $('input[name="note"]', form);
          if (noteInput) noteInput.value = '';
          toast(data.message || 'Titre ajouté à la file !');
          window.dispatchEvent(new CustomEvent('karakanou:room-refresh'));
        } else {
          toast(data?.error || 'Impossible d’ajouter ce titre à la file.');
        }
      } catch {
        form.submit();
      } finally {
        if (submitBtn) submitBtn.disabled = false;
      }
    });
  }

  // 12. Fullscreen TV Mode Toggle (/soirees/{code}/ecran)
  $$('[data-fullscreen-target]').forEach((button) => {
    const target = $(button.dataset.fullscreenTarget);
    if (!target) return;
    button.addEventListener('click', () => {
      if (document.fullscreenElement) {
        document.exitFullscreen?.().catch(() => {});
      } else {
        target.requestFullscreen?.().catch(() => {});
      }
    });
  });
})();
