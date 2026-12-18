(function initCoratCoretApp(global) {
  const STORAGE_KEYS = {
    USER_ID: 'coratcoret_userId',
    USERNAME: 'coratcoret_username',
    ROOM_CODE: 'coratcoret_roomCode',
    CAM_LAYOUT: 'coratcoret_camLayout'
  };

  const config = global.CORATCORET_CONFIG || {
    BACKEND_URL: 'http://localhost:3001',
    RTC_ICE_SERVERS: [
      { urls: 'stun:stun.l.google.com:19302' },
      { urls: 'stun:stun1.l.google.com:19302' }
    ]
  };

  const state = {
    userId: localStorage.getItem(STORAGE_KEYS.USER_ID) || '',
    username: localStorage.getItem(STORAGE_KEYS.USERNAME) || '',
    roomCode: localStorage.getItem(STORAGE_KEYS.ROOM_CODE) || '',
    camLayout: localStorage.getItem(STORAGE_KEYS.CAM_LAYOUT) || 'side',
    room: null,
    round: null,
    players: [],
    strokes: [],
    messages: [],
    activeMobileTab: 'guess',
    brushColor: '#2c2825',
    brushSize: 6,
    brushTool: 'brush',
    isDrawingPointer: false,
    currentStrokeGroupId: null,
    lastNormPoint: null,
    hasAttemptedAutoSync: false
  };

  // DOM References
  const el = {
    coldStartBanner: document.getElementById('cold-start-banner'),
    coldStartText: document.getElementById('cold-start-text'),
    lobbyConnBadge: document.getElementById('lobby-conn-badge'),
    toastContainer: document.getElementById('toast-container'),

    lobbyView: document.getElementById('lobby-view'),
    gameView: document.getElementById('game-view'),
    inputUsername: document.getElementById('input-username'),
    selectDuration: document.getElementById('select-duration'),
    btnCreateRoom: document.getElementById('btn-create-room'),
    formJoinRoom: document.getElementById('form-join-room'),
    inputRoomCode: document.getElementById('input-room-code'),

    headerRoomCode: document.getElementById('header-room-code'),
    btnCopyRoom: document.getElementById('btn-copy-room'),
    headerRoundNum: document.getElementById('header-round-num'),
    audioStatusBanner: document.getElementById('audio-status-banner'),
    audioStatusIcon: document.getElementById('audio-status-icon'),
    audioStatusText: document.getElementById('audio-status-text'),

    btnToggleMic: document.getElementById('btn-toggle-mic'),
    iconMic: document.getElementById('icon-mic'),
    labelMic: document.getElementById('label-mic'),
    btnToggleCam: document.getElementById('btn-toggle-cam'),
    iconCam: document.getElementById('icon-cam'),
    labelCam: document.getElementById('label-cam'),
    btnToggleLayout: document.getElementById('btn-toggle-layout'),
    labelLayout: document.getElementById('label-layout'),
    btnLeaveRoom: document.getElementById('btn-leave-room'),

    gameLayoutGrid: document.getElementById('game-layout-grid'),
    playersPanel: document.getElementById('players-panel'),
    playersList: document.getElementById('players-list'),
    playerCount: document.getElementById('player-count'),

    turnStatusBadge: document.getElementById('turn-status-badge'),
    turnInfoText: document.getElementById('turn-info-text'),
    wordCategoryPill: document.getElementById('word-category-pill'),
    wordDisplay: document.getElementById('word-display'),
    btnStartGame: document.getElementById('btn-start-game'),
    timerBadge: document.getElementById('timer-badge'),
    timerNumber: document.getElementById('timer-number'),
    timerBarFill: document.getElementById('timer-bar-fill'),

    canvasStage: document.getElementById('canvas-stage'),
    drawCanvas: document.getElementById('draw-canvas'),
    canvasLobbyOverlay: document.getElementById('canvas-lobby-overlay'),
    lobbyOverlayHint: document.getElementById('lobby-overlay-hint'),
    chatSessionOverlay: document.getElementById('chat-session-overlay'),
    overlayCamGrid: document.getElementById('overlay-cam-grid'),
    btnNextGame: document.getElementById('btn-next-game'),
    guestWaitingLabel: document.getElementById('guest-waiting-label'),

    drawToolbar: document.getElementById('draw-toolbar'),
    colorPalette: document.getElementById('color-palette'),
    brushSizeSlider: document.getElementById('brush-size-slider'),
    brushSizeValue: document.getElementById('brush-size-value'),
    toolBrush: document.getElementById('tool-brush'),
    toolEraser: document.getElementById('tool-eraser'),
    toolUndo: document.getElementById('tool-undo'),
    toolClear: document.getElementById('tool-clear'),

    tabBtnGuess: document.getElementById('tab-btn-guess'),
    tabBtnChat: document.getElementById('tab-btn-chat'),
    guessPanel: document.getElementById('guess-panel'),
    chatPanel: document.getElementById('chat-panel'),
    guessMessages: document.getElementById('guess-messages'),
    chatMessages: document.getElementById('chat-messages'),
    formGuess: document.getElementById('form-guess'),
    inputGuess: document.getElementById('input-guess'),
    btnSendGuess: document.getElementById('btn-send-guess'),
    formChat: document.getElementById('form-chat'),
    inputChat: document.getElementById('input-chat')
  };

  const ctx = el.drawCanvas.getContext('2d');

  const socket = global.io(config.BACKEND_URL, {
    transports: ['websocket', 'polling'],
    reconnection: true,
    reconnectionAttempts: Infinity,
    reconnectionDelay: 1200,
    reconnectionDelayMax: 5000,
    timeout: 60000
  });

  const webrtc = new global.CoratCoretWebRTC({
    socket,
    iceServers: config.RTC_ICE_SERVERS,
    onLocalMediaChange: ({ camOn, micOn }) => {
      updateMediaButtons(camOn, micOn);
      updateLocalAvatarVisibility();
    },
    onRemoteStreamChange: (peerUserId, remoteStream) => {
      refreshRemoteVideoFallback(peerUserId, remoteStream);
    },
    onError: (msg) => {
      showToast(msg, 'error');
    }
  });

  // =========================================================
  // Utilitas Umum & Notifikasi
  // =========================================================
  function showToast(message, type = 'info') {
    const colors = {
      info: 'bg-white text-ink',
      success: 'bg-sketchGreen text-white',
      warning: 'bg-sketchYellow text-ink',
      error: 'bg-sketchRed text-white'
    };
    const toast = document.createElement('div');
    toast.className = `pointer-events-auto sketch-card-sm px-3.5 py-2.5 text-xs sm:text-sm font-extrabold ${colors[type] || colors.info}`;
    toast.textContent = message;
    el.toastContainer.appendChild(toast);
    setTimeout(() => {
      toast.remove();
    }, 3600);
  }

  function escapeHtml(text) {
    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
  }

  function persistIdentity({ userId, username, roomCode }) {
    if (userId) {
      state.userId = userId;
      localStorage.setItem(STORAGE_KEYS.USER_ID, userId);
    }
    if (username !== undefined) {
      state.username = username;
      localStorage.setItem(STORAGE_KEYS.USERNAME, username);
    }
    if (roomCode !== undefined) {
      state.roomCode = roomCode;
      if (roomCode) {
        localStorage.setItem(STORAGE_KEYS.ROOM_CODE, roomCode);
      } else {
        localStorage.removeItem(STORAGE_KEYS.ROOM_CODE);
      }
    }
  }

  function isSelfHost() {
    if (!state.room || !state.userId) return false;
    return state.room.hostUserId === state.userId;
  }

  function isSelfDrawer() {
    if (!state.room || state.room.status !== 'DRAWING') return false;
    return state.round?.activeDrawerId === state.userId;
  }

  function showLobbyView() {
    el.lobbyView.classList.remove('hidden');
    el.gameView.classList.add('hidden');
  }

  function showGameView() {
    el.lobbyView.classList.add('hidden');
    el.gameView.classList.remove('hidden');
    requestAnimationFrame(() => {
      resizeCanvasAndRedraw();
    });
  }

  // =========================================================
  // Kanvas Gambar & Normalisasi Koordinat [0..1]
  // =========================================================
  function resizeCanvasAndRedraw() {
    const rect = el.canvasStage.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const targetW = Math.round(rect.width * dpr);
    const targetH = Math.round(rect.height * dpr);

    if (el.drawCanvas.width !== targetW || el.drawCanvas.height !== targetH) {
      el.drawCanvas.width = targetW;
      el.drawCanvas.height = targetH;
    }
    redrawAllStrokes();
  }

  function drawStrokeSegment(stroke) {
    const w = el.drawCanvas.width;
    const h = el.drawCanvas.height;
    if (!w || !h) return;

    ctx.save();
    ctx.beginPath();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = stroke.tool === 'eraser' ? '#ffffff' : stroke.color;
    ctx.lineWidth = Math.max(1.5, (stroke.size / 900) * w);
    ctx.moveTo(stroke.x0 * w, stroke.y0 * h);
    ctx.lineTo(stroke.x1 * w, stroke.y1 * h);
    ctx.stroke();
    ctx.restore();
  }

  function clearCanvasSurface() {
    ctx.save();
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, el.drawCanvas.width, el.drawCanvas.height);
    ctx.restore();
  }

  function redrawAllStrokes() {
    clearCanvasSurface();
    for (const stroke of state.strokes) {
      drawStrokeSegment(stroke);
    }
  }

  function getNormalizedPointerCoords(event) {
    const rect = el.drawCanvas.getBoundingClientRect();
    const x = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
    const y = Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height));
    return { x, y };
  }

  function handlePointerDown(event) {
    if (!isSelfDrawer()) return;
    if (event.button !== undefined && event.button !== 0 && event.pointerType === 'mouse') return;

    event.preventDefault();
    el.drawCanvas.setPointerCapture(event.pointerId);
    state.isDrawingPointer = true;
    state.currentStrokeGroupId =
      typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `${Date.now()}-${Math.random()}`;
    const pt = getNormalizedPointerCoords(event);
    state.lastNormPoint = pt;

    // Titik awal agar tap/klik tunggal tetap terlihat
    const dotStroke = {
      groupId: state.currentStrokeGroupId,
      x0: pt.x,
      y0: pt.y,
      x1: Math.min(1, pt.x + 0.0005),
      y1: Math.min(1, pt.y + 0.0005),
      color: state.brushColor,
      size: state.brushSize,
      tool: state.brushTool
    };
    state.strokes.push(dotStroke);
    drawStrokeSegment(dotStroke);
    socket.emit('draw:stroke', {
      roomCode: state.roomCode,
      userId: state.userId,
      stroke: dotStroke
    });
  }

  function handlePointerMove(event) {
    if (!state.isDrawingPointer || !isSelfDrawer() || !state.lastNormPoint) return;
    event.preventDefault();

    const pt = getNormalizedPointerCoords(event);
    const dx = pt.x - state.lastNormPoint.x;
    const dy = pt.y - state.lastNormPoint.y;
    if (Math.hypot(dx, dy) < 0.002) return;

    const stroke = {
      groupId: state.currentStrokeGroupId,
      x0: state.lastNormPoint.x,
      y0: state.lastNormPoint.y,
      x1: pt.x,
      y1: pt.y,
      color: state.brushColor,
      size: state.brushSize,
      tool: state.brushTool
    };

    state.lastNormPoint = pt;
    state.strokes.push(stroke);
    drawStrokeSegment(stroke);

    socket.emit('draw:stroke', {
      roomCode: state.roomCode,
      userId: state.userId,
      stroke
    });
  }

  function handlePointerUp(event) {
    if (!state.isDrawingPointer) return;
    state.isDrawingPointer = false;
    state.lastNormPoint = null;
    state.currentStrokeGroupId = null;
    try {
      if (el.drawCanvas.hasPointerCapture(event.pointerId)) {
        el.drawCanvas.releasePointerCapture(event.pointerId);
      }
    } catch (_) {}
  }

  el.drawCanvas.addEventListener('pointerdown', handlePointerDown);
  el.drawCanvas.addEventListener('pointermove', handlePointerMove);
  el.drawCanvas.addEventListener('pointerup', handlePointerUp);
  el.drawCanvas.addEventListener('pointercancel', handlePointerUp);

  if (typeof ResizeObserver !== 'undefined') {
    const stageObserver = new ResizeObserver(() => {
      if (!el.gameView.classList.contains('hidden')) {
        resizeCanvasAndRedraw();
      }
    });
    stageObserver.observe(el.canvasStage);
  }
  window.addEventListener('resize', () => {
    if (!el.gameView.classList.contains('hidden')) {
      resizeCanvasAndRedraw();
    }
  });

  // =========================================================
  // Render Kartu Pemain & Frame WebRTC (Tanpa Flicker Video)
  // =========================================================
  function createPlayerCardElement(player, { isOverlay = false } = {}) {
    const card = document.createElement('div');
    card.dataset.userId = player.userId;
    card.className = isOverlay
      ? 'sketch-card-sm bg-white p-2 flex flex-col gap-1.5'
      : 'player-card sketch-card-sm bg-white p-2 flex flex-col gap-1.5 transition-colors';

    card.innerHTML = `
      <div class="relative w-full aspect-video rounded-lg border-2 border-ink overflow-hidden bg-ink/90">
        <video class="w-full h-full object-cover" autoplay playsinline></video>
        <div class="avatar-fallback absolute inset-0 flex flex-col items-center justify-center gap-1" style="background:${player.avatarBg}; color:${player.avatarFg}">
          <span class="font-display font-black text-xl sm:text-2xl tracking-wider">${escapeHtml(player.initials)}</span>
        </div>
        <div class="turn-pill hidden absolute top-1.5 left-1.5 px-1.5 py-0.5 rounded-md border border-ink bg-sketchYellow text-ink text-[10px] font-black"></div>
        <div class="host-pill hidden absolute top-1.5 right-1.5 px-1.5 py-0.5 rounded-md border border-ink bg-sketchBlue text-white text-[10px] font-black">HOST</div>
        <div class="drawing-pill hidden absolute bottom-1.5 left-1.5 px-2 py-0.5 rounded-md border border-ink bg-sketchGreen text-white text-[10px] font-black flex items-center gap-1">
          <i class="fa-solid fa-pen"></i><span>Gambar</span>
        </div>
        <div class="mic-pill absolute bottom-1.5 right-1.5 w-6 h-6 rounded-full border border-ink flex items-center justify-center text-[11px]"></div>
      </div>
      <div class="flex items-center justify-between gap-1.5 px-0.5">
        <div class="min-w-0 flex items-center gap-1">
          <span class="conn-dot w-2 h-2 rounded-full shrink-0"></span>
          <span class="player-name text-xs font-extrabold truncate"></span>
        </div>
        <span class="player-score text-xs font-black px-2 py-0.5 rounded-md bg-paper border border-ink/30 shrink-0">0</span>
      </div>
    `;

    const videoEl = card.querySelector('video');
    if (player.userId === state.userId) {
      webrtc.bindLocalVideo(videoEl);
    } else {
      webrtc.bindRemoteVideo(player.userId, videoEl, { primary: !isOverlay });
    }

    return card;
  }

  function updatePlayerCardElement(card, player) {
    const isMe = player.userId === state.userId;
    const audioLocked = Boolean(state.room?.audioLocked);

    card.classList.toggle('ring-2', player.isDrawing);
    card.classList.toggle('ring-sketchYellow', player.isDrawing);
    card.classList.toggle('opacity-60', !player.isConnected);

    const fallback = card.querySelector('.avatar-fallback');
    const videoEl = card.querySelector('video');
    const hasLiveRemoteVideo =
      !isMe &&
      videoEl.srcObject &&
      videoEl.srcObject.getVideoTracks().some((t) => t.readyState === 'live');
    const showVideo = isMe ? webrtc.camOn : player.camOn || hasLiveRemoteVideo;
    fallback.classList.toggle('hidden', Boolean(showVideo));

    const turnPill = card.querySelector('.turn-pill');
    if (player.turnOrderNumber) {
      turnPill.textContent = `#${player.turnOrderNumber}`;
      turnPill.classList.remove('hidden');
    } else {
      turnPill.classList.add('hidden');
    }

    const hostPill = card.querySelector('.host-pill');
    hostPill.classList.toggle('hidden', !player.isHost);

    const drawingPill = card.querySelector('.drawing-pill');
    drawingPill.classList.toggle('hidden', !player.isDrawing);

    const micPill = card.querySelector('.mic-pill');
    if (audioLocked) {
      micPill.className =
        'mic-pill absolute bottom-1.5 right-1.5 w-6 h-6 rounded-full border border-ink flex items-center justify-center text-[11px] bg-sketchRed text-white';
      micPill.innerHTML = '<i class="fa-solid fa-lock"></i>';
      micPill.title = 'Audio Terkunci';
    } else if (player.micOn || (isMe && webrtc.micOn)) {
      micPill.className =
        'mic-pill absolute bottom-1.5 right-1.5 w-6 h-6 rounded-full border border-ink flex items-center justify-center text-[11px] bg-sketchGreen text-white';
      micPill.innerHTML = '<i class="fa-solid fa-microphone"></i>';
      micPill.title = 'Mikrofon Aktif';
    } else {
      micPill.className =
        'mic-pill absolute bottom-1.5 right-1.5 w-6 h-6 rounded-full border border-ink flex items-center justify-center text-[11px] bg-white text-ink';
      micPill.innerHTML = '<i class="fa-solid fa-microphone-slash"></i>';
      micPill.title = 'Mikrofon Mati';
    }

    const connDot = card.querySelector('.conn-dot');
    connDot.className = `conn-dot w-2 h-2 rounded-full shrink-0 ${
      player.isConnected ? 'bg-sketchGreen' : 'bg-sketchRed'
    }`;

    const nameEl = card.querySelector('.player-name');
    nameEl.textContent = isMe ? `${player.username} (Kamu)` : player.username;

    const scoreEl = card.querySelector('.player-score');
    scoreEl.textContent = `${player.score} pts`;
  }

  function reconcilePlayersContainer(container, players, { isOverlay = false } = {}) {
    const existingById = new Map();
    for (const child of [...container.children]) {
      existingById.set(child.dataset.userId, child);
    }

    const activeIds = new Set(players.map((p) => p.userId));
    for (const [uid, node] of existingById.entries()) {
      if (!activeIds.has(uid)) {
        node.remove();
      }
    }

    players.forEach((player, idx) => {
      let card = existingById.get(player.userId);
      if (!card) {
        card = createPlayerCardElement(player, { isOverlay });
      }
      updatePlayerCardElement(card, player);

      const currentAtIdx = container.children[idx];
      if (currentAtIdx !== card) {
        container.insertBefore(card, currentAtIdx || null);
      }
    });
  }

  function updateLocalAvatarVisibility() {
    const cards = document.querySelectorAll(`[data-user-id="${state.userId}"] .avatar-fallback`);
    cards.forEach((elFallback) => {
      elFallback.classList.toggle('hidden', webrtc.camOn);
    });
  }

  function refreshRemoteVideoFallback(peerUserId, remoteStream) {
    const hasVideo = remoteStream.getVideoTracks().some((t) => t.readyState === 'live');
    const player = state.players.find((p) => p.userId === peerUserId);
    const shouldShow = Boolean(player?.camOn || hasVideo);
    const cards = document.querySelectorAll(`[data-user-id="${peerUserId}"] .avatar-fallback`);
    cards.forEach((elFallback) => {
      elFallback.classList.toggle('hidden', shouldShow);
    });
  }

  // =========================================================
  // Render State Game, Audio Lock, Overlay & Kontrol
  // =========================================================
  function updateMediaButtons(camOn, micOn) {
    const audioLocked = Boolean(state.room?.audioLocked);

    el.btnToggleMic.disabled = audioLocked;
    if (audioLocked) {
      el.iconMic.className = 'fa-solid fa-lock';
      el.labelMic.textContent = 'Mic Terkunci';
      el.btnToggleMic.className =
        'sketch-btn bg-sketchRed/15 text-sketchRed px-3 py-1.5 rounded-xl text-xs sm:text-sm font-extrabold flex items-center gap-1.5';
    } else if (micOn) {
      el.iconMic.className = 'fa-solid fa-microphone';
      el.labelMic.textContent = 'Mic Hidup';
      el.btnToggleMic.className =
        'sketch-btn bg-sketchGreen text-white px-3 py-1.5 rounded-xl text-xs sm:text-sm font-extrabold flex items-center gap-1.5';
    } else {
      el.iconMic.className = 'fa-solid fa-microphone-slash';
      el.labelMic.textContent = 'Mic Mati';
      el.btnToggleMic.className =
        'sketch-btn bg-white text-ink px-3 py-1.5 rounded-xl text-xs sm:text-sm font-extrabold flex items-center gap-1.5';
    }

    if (camOn) {
      el.iconCam.className = 'fa-solid fa-video';
      el.labelCam.textContent = 'Kamera Hidup';
      el.btnToggleCam.className =
        'sketch-btn bg-sketchBlue text-white px-3 py-1.5 rounded-xl text-xs sm:text-sm font-extrabold flex items-center gap-1.5';
    } else {
      el.iconCam.className = 'fa-solid fa-video-slash';
      el.labelCam.textContent = 'Kamera Mati';
      el.btnToggleCam.className =
        'sketch-btn bg-white text-ink px-3 py-1.5 rounded-xl text-xs sm:text-sm font-extrabold flex items-center gap-1.5';
    }
  }

  function applyAudioStatusBanner(audioLocked) {
    if (audioLocked) {
      el.audioStatusBanner.className =
        'px-3 py-1.5 rounded-xl border-2 border-ink text-xs sm:text-sm font-extrabold flex items-center gap-2 bg-sketchRed text-white';
      el.audioStatusIcon.className = 'fa-solid fa-volume-xmark';
      el.audioStatusText.textContent = 'Audio Terkunci - Fase Menggambar';
    } else {
      el.audioStatusBanner.className =
        'px-3 py-1.5 rounded-xl border-2 border-ink text-xs sm:text-sm font-extrabold flex items-center gap-2 bg-sketchGreen text-white';
      el.audioStatusIcon.className = 'fa-solid fa-microphone';
      el.audioStatusText.textContent = 'Audio Terbuka - Sesi Obrolan';
    }
  }

  function applyCamLayout(layoutMode) {
    state.camLayout = layoutMode === 'top' ? 'top' : 'side';
    localStorage.setItem(STORAGE_KEYS.CAM_LAYOUT, state.camLayout);

    if (state.camLayout === 'top') {
      el.gameLayoutGrid.classList.remove('lg:flex-row');
      el.gameLayoutGrid.classList.add('lg:flex-col', 'desktop-cam-top');
      el.playersPanel.classList.remove('lg:w-72', 'xl:w-80');
      el.playersPanel.classList.add('w-full');
      el.playersList.classList.remove('lg:flex-col', 'lg:max-h-[calc(100vh-180px)]');
      el.labelLayout.textContent = 'Cam: Atas';
    } else {
      el.gameLayoutGrid.classList.remove('lg:flex-col', 'desktop-cam-top');
      el.gameLayoutGrid.classList.add('lg:flex-row');
      el.playersPanel.classList.add('lg:w-72', 'xl:w-80');
      el.playersPanel.classList.remove('w-full');
      el.playersList.classList.add('lg:flex-col', 'lg:max-h-[calc(100vh-180px)]');
      el.labelLayout.textContent = 'Cam: Samping';
    }

    requestAnimationFrame(() => resizeCanvasAndRedraw());
  }

  function updateTimerDisplay(remainingSec, totalSec) {
    if (!state.room || state.room.status !== 'DRAWING') {
      el.timerNumber.textContent = '--';
      el.timerBarFill.style.width = '100%';
      el.timerBarFill.className = 'h-full bg-sketchGreen transition-all duration-300';
      return;
    }

    const safeTotal = Math.max(1, totalSec || state.room.turnDurationSec || 75);
    const safeRemaining = Math.max(0, remainingSec ?? 0);
    const pct = Math.max(0, Math.min(100, (safeRemaining / safeTotal) * 100));

    el.timerNumber.textContent = `${safeRemaining}`;
    el.timerBarFill.style.width = `${pct}%`;

    if (pct <= 25) {
      el.timerBarFill.className = 'h-full bg-sketchRed transition-all duration-300';
    } else if (pct <= 55) {
      el.timerBarFill.className = 'h-full bg-sketchYellow transition-all duration-300';
    } else {
      el.timerBarFill.className = 'h-full bg-sketchGreen transition-all duration-300';
    }
  }

  function renderGameState(payload) {
    if (!payload || !payload.room) return;
    state.room = payload.room;
    state.round = payload.round;
    state.players = payload.players || [];

    webrtc.setContext({ roomCode: state.room.roomCode, userId: state.userId });

    // Sinkronkan audio lock segera ke WebRTC
    webrtc.setAudioLocked(Boolean(state.room.audioLocked));
    applyAudioStatusBanner(Boolean(state.room.audioLocked));
    updateMediaButtons(webrtc.camOn, webrtc.micOn);

    // Header info
    el.headerRoomCode.textContent = state.room.roomCode;
    el.headerRoundNum.textContent = String(state.room.currentRound || 0);
    el.playerCount.textContent = String(state.players.length);

    // Sinkronkan koneksi WebRTC mesh untuk semua pemain terhubung
    const connectedIds = state.players
      .filter((p) => p.isConnected)
      .map((p) => p.userId);
    webrtc.syncPeers(connectedIds);

    reconcilePlayersContainer(el.playersList, state.players, { isOverlay: false });

    const host = isSelfHost();
    const drawer = isSelfDrawer();
    const status = state.room.status;

    // Status fase, petunjuk kata, dan overlay
    if (status === 'LOBBY') {
      el.turnStatusBadge.textContent = 'Lobby';
      el.turnStatusBadge.className =
        'px-2.5 py-1 rounded-lg border-2 border-ink bg-sketchYellow text-xs font-extrabold uppercase';
      el.turnInfoText.textContent = host
        ? 'Kamu Host! Tekan Mulai Main jika pemain sudah siap.'
        : 'Menunggu Host memulai permainan...';
      el.wordCategoryPill.classList.add('hidden');
      el.wordDisplay.textContent = 'MENUNGGU';
      el.btnStartGame.classList.toggle('hidden', !host);
      el.canvasLobbyOverlay.classList.remove('hidden');
      el.chatSessionOverlay.classList.add('hidden');
      el.drawToolbar.classList.add('hidden');
      el.drawCanvas.style.cursor = 'default';
      updateTimerDisplay(0, state.room.turnDurationSec);
    } else if (status === 'DRAWING') {
      const activeDrawer = state.players.find(
        (p) => p.userId === state.round?.activeDrawerId
      );
      el.btnStartGame.classList.add('hidden');
      el.canvasLobbyOverlay.classList.add('hidden');
      el.chatSessionOverlay.classList.add('hidden');

      if (state.round?.category) {
        el.wordCategoryPill.textContent = state.round.category;
        el.wordCategoryPill.classList.remove('hidden');
      } else {
        el.wordCategoryPill.classList.add('hidden');
      }

      if (drawer) {
        el.turnStatusBadge.textContent = 'Giliranmu';
        el.turnStatusBadge.className =
          'px-2.5 py-1 rounded-lg border-2 border-ink bg-sketchGreen text-white text-xs font-extrabold uppercase';
        el.turnInfoText.textContent = 'Gambar kata ini agar pemain lain bisa menebak!';
        el.wordDisplay.textContent = (state.round?.secretWord || '').toUpperCase();
        el.drawToolbar.classList.remove('hidden');
        el.drawToolbar.classList.add('flex');
        el.drawCanvas.style.cursor = 'crosshair';
      } else {
        el.turnStatusBadge.textContent = 'Menggambar';
        el.turnStatusBadge.className =
          'px-2.5 py-1 rounded-lg border-2 border-ink bg-sketchBlue text-white text-xs font-extrabold uppercase';
        el.turnInfoText.textContent = `${activeDrawer?.username || 'Pemain'} sedang menggambar...`;
        el.wordDisplay.textContent = state.round?.wordHint || '_ _ _ _';
        el.drawToolbar.classList.add('hidden');
        el.drawCanvas.style.cursor = 'default';
      }

      updateTimerDisplay(state.round?.remainingSec, state.room.turnDurationSec);
    } else if (status === 'CHAT_SESSION') {
      el.btnStartGame.classList.add('hidden');
      el.canvasLobbyOverlay.classList.add('hidden');
      el.chatSessionOverlay.classList.remove('hidden');
      el.drawToolbar.classList.add('hidden');
      el.drawCanvas.style.cursor = 'default';

      el.turnStatusBadge.textContent = 'Obrolan';
      el.turnStatusBadge.className =
        'px-2.5 py-1 rounded-lg border-2 border-ink bg-sketchGreen text-white text-xs font-extrabold uppercase';
      el.turnInfoText.textContent =
        'Ronde selesai! Audio terbuka — ngobrol bareng sebelum ronde berikutnya.';
      el.wordCategoryPill.classList.add('hidden');
      el.wordDisplay.textContent = 'SESI OBROLAN';

      // Tombol manual KHUSUS Host
      el.btnNextGame.classList.toggle('hidden', !host);
      el.guestWaitingLabel.classList.toggle('hidden', host);

      reconcilePlayersContainer(el.overlayCamGrid, state.players, { isOverlay: true });
      updateTimerDisplay(0, state.room.turnDurationSec);
    }

    // Input tebakan dinonaktifkan bagi penggambar aktif atau di luar fase DRAWING
    const canGuess = status === 'DRAWING' && !drawer;
    el.inputGuess.disabled = !canGuess;
    el.btnSendGuess.disabled = !canGuess;
    el.inputGuess.placeholder = drawer
      ? 'Kamu sedang menggambar...'
      : status === 'DRAWING'
        ? 'Ketik tebakanmu di sini...'
        : 'Tebakan aktif saat menggambar...';
  }

  // =========================================================
  // Pesan Tebakan & Obrolan
  // =========================================================
  function appendMessageToContainer(container, msg) {
    const row = document.createElement('div');
    if (msg.channel === 'SYSTEM') {
      row.className =
        'px-2.5 py-1.5 rounded-lg bg-sketchYellow/30 border border-ink/30 text-ink font-bold text-xs';
      row.textContent = msg.content;
    } else if (msg.isCorrectGuess) {
      row.className =
        'px-2.5 py-1.5 rounded-lg bg-sketchGreen/20 border border-sketchGreen text-sketchGreen font-extrabold text-xs';
      row.innerHTML = `<i class="fa-solid fa-check-circle mr-1"></i>${escapeHtml(msg.content)}`;
    } else {
      row.className = 'px-2 py-1 rounded-lg bg-white border border-ink/15 text-xs';
      row.innerHTML = `<span class="font-extrabold text-sketchBlue">${escapeHtml(msg.username || 'Pemain')}:</span> <span>${escapeHtml(msg.content)}</span>`;
    }

    container.appendChild(row);
    container.scrollTop = container.scrollHeight;
  }

  function renderAllMessages(messages) {
    el.guessMessages.innerHTML = '';
    el.chatMessages.innerHTML = '';
    for (const msg of messages) {
      if (msg.channel === 'GUESS' || msg.channel === 'SYSTEM') {
        appendMessageToContainer(el.guessMessages, msg);
      }
      if (msg.channel === 'CHAT' || msg.channel === 'SYSTEM') {
        appendMessageToContainer(el.chatMessages, msg);
      }
    }
  }

  function switchMobileTab(tab) {
    state.activeMobileTab = tab;
    if (tab === 'guess') {
      el.guessPanel.classList.remove('hidden');
      el.guessPanel.classList.add('flex');
      el.chatPanel.classList.add('hidden');
      el.chatPanel.classList.remove('flex');
      el.tabBtnGuess.className =
        'sketch-btn bg-sketchYellow py-2 rounded-xl text-xs font-extrabold flex items-center justify-center gap-1.5';
      el.tabBtnChat.className =
        'sketch-btn bg-white py-2 rounded-xl text-xs font-extrabold flex items-center justify-center gap-1.5';
    } else {
      el.chatPanel.classList.remove('hidden');
      el.chatPanel.classList.add('flex');
      el.guessPanel.classList.add('hidden');
      el.guessPanel.classList.remove('flex');
      el.tabBtnChat.className =
        'sketch-btn bg-sketchYellow py-2 rounded-xl text-xs font-extrabold flex items-center justify-center gap-1.5';
      el.tabBtnGuess.className =
        'sketch-btn bg-white py-2 rounded-xl text-xs font-extrabold flex items-center justify-center gap-1.5';
    }
  }

  // =========================================================
  // Socket.IO Listeners & Reconnect Sync
  // =========================================================
  socket.on('connect', () => {
    el.coldStartBanner.classList.add('hidden');
    el.lobbyConnBadge.textContent = 'Server Siap';
    el.lobbyConnBadge.className =
      'text-xs font-extrabold px-2.5 py-1 rounded-full border-2 border-ink bg-sketchGreen text-white';

    // Reconnect / Refresh anti-reset: otomatis kirim room:sync jika sesi aktif tersimpan
    if (state.roomCode && state.userId) {
      socket.emit('room:sync', {
        roomCode: state.roomCode,
        userId: state.userId
      });
    }
  });

  socket.on('disconnect', () => {
    el.coldStartText.textContent =
      'Koneksi terputus. Menghubungkan kembali ke server game...';
    el.coldStartBanner.classList.remove('hidden');
    el.lobbyConnBadge.textContent = 'Menyambung ulang...';
    el.lobbyConnBadge.className =
      'text-xs font-extrabold px-2.5 py-1 rounded-full border-2 border-ink bg-sketchYellow text-ink';
  });

  socket.on('connect_error', () => {
    el.coldStartText.textContent =
      'Menghubungkan ke server game... tunggu 30–60 detik jika server baru bangun.';
    el.coldStartBanner.classList.remove('hidden');
  });

  socket.on('room:joined', (payload) => {
    if (!payload?.ok) return;
    persistIdentity({
      userId: payload.user.userId,
      username: payload.user.username,
      roomCode: payload.state.room.roomCode
    });
    state.strokes = payload.strokes || [];
    state.messages = payload.messages || [];
    showGameView();
    renderGameState(payload.state);
    renderAllMessages(state.messages);
    redrawAllStrokes();
  });

  socket.on('room:synced', (payload) => {
    if (!payload?.ok) return;
    state.strokes = payload.strokes || [];
    state.messages = payload.messages || [];
    showGameView();
    renderGameState(payload.state);
    renderAllMessages(state.messages);
    redrawAllStrokes();
  });

  socket.on('room:state', (statePayload) => {
    renderGameState(statePayload);
  });

  socket.on('audio:state', ({ audioLocked }) => {
    if (state.room) {
      state.room.audioLocked = Boolean(audioLocked);
    }
    webrtc.setAudioLocked(Boolean(audioLocked));
    applyAudioStatusBanner(Boolean(audioLocked));
    updateMediaButtons(webrtc.camOn, webrtc.micOn);
  });

  socket.on('timer:tick', ({ remainingSec, totalSec }) => {
    updateTimerDisplay(remainingSec, totalSec);
  });

  socket.on('draw:stroke', ({ stroke }) => {
    if (!stroke) return;
    state.strokes.push(stroke);
    drawStrokeSegment(stroke);
  });

  socket.on('draw:undo', ({ strokes }) => {
    if (Array.isArray(strokes)) {
      state.strokes = strokes;
      redrawAllStrokes();
    }
  });

  socket.on('draw:clear', () => {
    state.strokes = [];
    clearCanvasSurface();
  });

  socket.on('message:new', (msg) => {
    if (!msg) return;
    state.messages.push(msg);
    if (msg.channel === 'GUESS' || msg.channel === 'SYSTEM') {
      appendMessageToContainer(el.guessMessages, msg);
    }
    if (msg.channel === 'CHAT' || msg.channel === 'SYSTEM') {
      appendMessageToContainer(el.chatMessages, msg);
    }
  });

  socket.on('guess:correct', ({ username, pointsAwarded }) => {
    showToast(`${username} menebak benar! (+${pointsAwarded} pts)`, 'success');
  });

  socket.on('turn:ended', ({ word, reason }) => {
    if (word) {
      showToast(`Jawabannya: ${word.toUpperCase()}`, reason === 'all_guessed' ? 'success' : 'info');
    }
  });

  socket.on('room:error', ({ message, code }) => {
    if (code === 'SYNC_FAILED') {
      persistIdentity({ roomCode: '' });
      webrtc.closeAllPeers();
      showLobbyView();
    }
    if (message) {
      showToast(message, 'error');
    }
  });

  // =========================================================
  // Event Listeners UI
  // =========================================================
  el.btnCreateRoom.addEventListener('click', () => {
    const username = el.inputUsername.value.trim();
    if (username.length < 2) {
      showToast('Masukkan nama pemain minimal 2 karakter.', 'warning');
      el.inputUsername.focus();
      return;
    }
    persistIdentity({ username });
    socket.emit('room:create', {
      userId: state.userId || undefined,
      username,
      turnDurationSec: Number.parseInt(el.selectDuration.value, 10) || 75
    });
  });

  el.formJoinRoom.addEventListener('submit', (e) => {
    e.preventDefault();
    const username = el.inputUsername.value.trim();
    const roomCode = el.inputRoomCode.value.trim().toUpperCase();
    if (username.length < 2) {
      showToast('Masukkan nama pemain minimal 2 karakter.', 'warning');
      el.inputUsername.focus();
      return;
    }
    if (roomCode.length < 4) {
      showToast('Masukkan kode room yang valid.', 'warning');
      el.inputRoomCode.focus();
      return;
    }
    persistIdentity({ username });
    socket.emit('room:join', {
      userId: state.userId || undefined,
      username,
      roomCode
    });
  });

  el.btnCopyRoom.addEventListener('click', async () => {
    if (!state.roomCode) return;
    const shareUrl = `${global.location.origin}${global.location.pathname}?room=${state.roomCode}`;
    try {
      await navigator.clipboard.writeText(shareUrl);
      showToast(`Link room ${state.roomCode} disalin!`, 'success');
    } catch (_) {
      showToast(`Kode room: ${state.roomCode}`, 'info');
    }
  });

  el.btnStartGame.addEventListener('click', () => {
    socket.emit('game:start', {
      roomCode: state.roomCode,
      userId: state.userId
    });
  });

  el.btnNextGame.addEventListener('click', () => {
    socket.emit('host:next_game', {
      roomCode: state.roomCode,
      userId: state.userId
    });
  });

  el.btnLeaveRoom.addEventListener('click', () => {
    socket.emit('room:leave');
    persistIdentity({ roomCode: '' });
    webrtc.stopAllLocalMedia();
    webrtc.closeAllPeers();
    state.room = null;
    state.round = null;
    state.players = [];
    state.strokes = [];
    showLobbyView();
  });

  el.btnToggleMic.addEventListener('click', async () => {
    if (state.room?.audioLocked) {
      showToast('Audio terkunci selama fase menggambar.', 'warning');
      return;
    }
    const target = !webrtc.micOn;
    const actual = await webrtc.setMicEnabled(target);
    socket.emit('media:toggle', {
      roomCode: state.roomCode,
      userId: state.userId,
      type: 'mic',
      enabled: actual
    });
  });

  el.btnToggleCam.addEventListener('click', async () => {
    const target = !webrtc.camOn;
    const actual = await webrtc.setCameraEnabled(target);
    socket.emit('media:toggle', {
      roomCode: state.roomCode,
      userId: state.userId,
      type: 'cam',
      enabled: actual
    });
  });

  el.btnToggleLayout.addEventListener('click', () => {
    applyCamLayout(state.camLayout === 'side' ? 'top' : 'side');
  });

  // Toolbar Gambar
  el.colorPalette.addEventListener('click', (e) => {
    const btn = e.target.closest('.color-swatch');
    if (!btn) return;
    state.brushColor = btn.dataset.color;
    state.brushTool = 'brush';
    updateBrushToolButtons();
    for (const sw of el.colorPalette.querySelectorAll('.color-swatch')) {
      sw.classList.toggle('active', sw === btn);
    }
  });

  el.brushSizeSlider.addEventListener('input', (e) => {
    state.brushSize = Number.parseInt(e.target.value, 10) || 6;
    el.brushSizeValue.textContent = String(state.brushSize);
  });

  function updateBrushToolButtons() {
    const isBrush = state.brushTool === 'brush';
    el.toolBrush.className = `sketch-btn ${isBrush ? 'bg-sketchYellow' : 'bg-white'} px-3 py-1.5 rounded-xl text-xs font-extrabold flex items-center gap-1.5`;
    el.toolEraser.className = `sketch-btn ${!isBrush ? 'bg-sketchYellow' : 'bg-white'} px-3 py-1.5 rounded-xl text-xs font-extrabold flex items-center gap-1.5`;
  }

  el.toolBrush.addEventListener('click', () => {
    state.brushTool = 'brush';
    updateBrushToolButtons();
  });

  el.toolEraser.addEventListener('click', () => {
    state.brushTool = 'eraser';
    updateBrushToolButtons();
  });

  el.toolUndo.addEventListener('click', () => {
    if (!isSelfDrawer()) return;
    socket.emit('draw:undo', {
      roomCode: state.roomCode,
      userId: state.userId
    });
  });

  el.toolClear.addEventListener('click', () => {
    if (!isSelfDrawer()) return;
    socket.emit('draw:clear', {
      roomCode: state.roomCode,
      userId: state.userId
    });
  });

  // Tab Switcher Mobile & Form Kirim Tebakan/Obrolan
  el.tabBtnGuess.addEventListener('click', () => switchMobileTab('guess'));
  el.tabBtnChat.addEventListener('click', () => switchMobileTab('chat'));

  el.formGuess.addEventListener('submit', (e) => {
    e.preventDefault();
    const content = el.inputGuess.value.trim();
    if (!content) return;
    socket.emit('message:send', {
      roomCode: state.roomCode,
      userId: state.userId,
      channel: 'GUESS',
      content
    });
    el.inputGuess.value = '';
  });

  el.formChat.addEventListener('submit', (e) => {
    e.preventDefault();
    const content = el.inputChat.value.trim();
    if (!content) return;
    socket.emit('message:send', {
      roomCode: state.roomCode,
      userId: state.userId,
      channel: 'CHAT',
      content
    });
    el.inputChat.value = '';
  });

  // =========================================================
  // Inisialisasi Awal
  // =========================================================
  if (state.username) {
    el.inputUsername.value = state.username;
  }
  const params = new URLSearchParams(global.location.search);
  const urlRoom = params.get('room');
  if (urlRoom) {
    el.inputRoomCode.value = urlRoom.toUpperCase();
  }
  applyCamLayout(state.camLayout);
  updateMediaButtons(false, false);
})(window);
