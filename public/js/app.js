/**
 * SyncCine — Main Application Entry Point
 * Wires room lifecycle, Socket.io state, SyncEngine, WebRTCManager, ChatManager,
 * custom overlay controls, draggable PiP webcam strip, and keyboard shortcuts.
 */

import { SyncEngine, formatTime } from './sync.js';
import { WebRTCManager } from './webrtc.js';
import { ChatManager } from './chat.js';

// ---------------------------------------------------------------------------
// DOM References
// ---------------------------------------------------------------------------

const $ = (id) => document.getElementById(id);

const els = {
  // Landing
  landingScreen: $('landing-screen'),
  landingFormArea: $('landing-form-area'),
  inviteBanner: $('invite-banner'),
  inviteRoomCode: $('invite-room-code'),
  displayNameInput: $('display-name-input'),
  createRoomBtn: $('create-room-btn'),
  joinRoomForm: $('join-room-form'),
  roomCodeInput: $('room-code-input'),
  joinRoomBtn: $('join-room-btn'),
  landingError: $('landing-error'),
  waitingRoomCard: $('waiting-room-card'),
  waitingRoomCode: $('waiting-room-code'),
  waitingSubtitle: $('waiting-subtitle'),
  cancelJoinBtn: $('cancel-join-btn'),

  // Room Shell & Header
  roomShell: $('room-shell'),
  headerRoomId: $('header-room-id'),
  copyLinkBtn: $('copy-link-btn'),
  headerFilePill: $('header-file-pill'),
  headerFileName: $('header-file-name'),
  syncHealthPill: $('sync-health-pill'),
  connectionPill: $('connection-pill'),
  connectionText: $('connection-text'),
  leaveRoomBtn: $('leave-room-btn'),
  sidebarToggleBtn: $('sidebar-toggle-btn'),
  sidebarUnreadDot: $('sidebar-unread-dot'),

  // Video Stage
  videoStage: $('video-stage'),
  movieVideo: $('movie-video'),
  playerEmptyState: $('player-empty-state'),
  dropZone: $('drop-zone'),
  pickFileEmptyBtn: $('pick-file-empty-btn'),
  pickSubEmptyBtn: $('pick-sub-empty-btn'),
  videoFileInput: $('video-file-input'),
  subtitleFileInput: $('subtitle-file-input'),
  stageFlash: $('stage-flash'),

  // Codec Banner
  codecBanner: $('codec-banner'),
  codecBannerTitle: $('codec-banner-title'),
  ffmpegCmd: $('ffmpeg-cmd'),
  copyFfmpegBtn: $('copy-ffmpeg-btn'),
  dismissCodecBtn: $('dismiss-codec-btn'),

  // Controls
  playerControls: $('player-controls'),
  progressContainer: $('progress-container'),
  progressBuffered: $('progress-buffered'),
  progressPlayed: $('progress-played'),
  progressThumb: $('progress-thumb'),
  progressTooltip: $('progress-tooltip'),
  ctrlPlayBtn: $('ctrl-play-btn'),
  iconPlay: $('icon-play'),
  iconPause: $('icon-pause'),
  ctrlBack10Btn: $('ctrl-back10-btn'),
  ctrlFwd10Btn: $('ctrl-fwd10-btn'),
  ctrlMuteBtn: $('ctrl-mute-btn'),
  iconVolOn: $('icon-vol-on'),
  iconVolOff: $('icon-vol-off'),
  movieVolumeSlider: $('movie-volume-slider'),
  timeCurrent: $('time-current'),
  timeDuration: $('time-duration'),
  ctrlReadyBtn: $('ctrl-ready-btn'),
  ctrlSpeedSelect: $('ctrl-speed-select'),
  ctrlSubBtn: $('ctrl-sub-btn'),
  ctrlFileBtn: $('ctrl-file-btn'),
  ctrlFullscreenBtn: $('ctrl-fullscreen-btn'),
  iconFsEnter: $('icon-fs-enter'),
  iconFsExit: $('icon-fs-exit'),

  // PiP Strip
  pipStrip: $('pip-strip'),
  pipDragHandle: $('pip-drag-handle'),
  pipMicBtn: $('pip-mic-btn'),
  pipCamBtn: $('pip-cam-btn'),
  pipExpandBtn: $('pip-expand-btn'),
  pipTiles: $('pip-tiles'),

  // Sidebar & Tabs
  sidebar: $('sidebar'),
  sidebarTabs: Array.from(document.querySelectorAll('.sidebar-tab')),
  panelChat: $('panel-chat'),
  panelCall: $('panel-call'),
  panelPeople: $('panel-people'),
  chatUnreadBadge: $('chat-unread-badge'),
  callCountBadge: $('call-count-badge'),
  peopleCountBadge: $('people-count-badge'),
  peoplePendingBadge: $('people-pending-badge'),

  // Chat
  chatMessages: $('chat-messages'),
  chatForm: $('chat-form'),
  chatInput: $('chat-input'),
  chatCharHint: $('chat-char-hint'),

  // Call
  headphoneTip: $('headphone-tip'),
  dismissTipBtn: $('dismiss-tip-btn'),
  callNotice: $('call-notice'),
  joinCallBtn: $('join-call-btn'),
  activeCallControls: $('active-call-controls'),
  toggleMicBtn: $('toggle-mic-btn'),
  toggleCamBtn: $('toggle-cam-btn'),
  leaveCallBtn: $('leave-call-btn'),
  callGrid: $('call-grid'),

  // People & Settings
  pendingRequestsSection: $('pending-requests-section'),
  pendingCountLabel: $('pending-count-label'),
  pendingRequestsList: $('pending-requests-list'),
  roomCapacityLabel: $('room-capacity-label'),
  participantsList: $('participants-list'),
  sidebarReadyBtn: $('sidebar-ready-btn'),
  manualOffsetSlider: $('manual-offset-slider'),
  manualOffsetValue: $('manual-offset-value'),
  resetOffsetBtn: $('reset-offset-btn'),
  subtitleStatusLabel: $('subtitle-status-label'),
  sidebarSubBtn: $('sidebar-sub-btn'),
  clearSubBtn: $('clear-sub-btn'),

  // Join requests dock & Toast
  joinRequestsDock: $('join-requests-dock'),
  toastContainer: $('toast-container'),
};

// ---------------------------------------------------------------------------
// App State
// ---------------------------------------------------------------------------

const state = {
  socket: null,
  roomId: null,
  isHost: false,
  sessionToken: null,
  hostToken: null,
  pendingRoomId: null,
  pendingRequests: [],
  publicUrl: null,
  displayName: localStorage.getItem('synccine_name') || '',
  maxRoomSize: 4,
  participants: [],
  localFileMeta: null,
  isReady: false,
  activeTab: 'chat',
  sidebarCollapsed: false,
  isScrubbing: false,
  controlsHideTimer: null,
  flashTimer: null,
  lastCallState: null,
};

// Persistent DOM maps for WebRTC video elements so streams aren't re-mounted unnecessarily
const callTileEls = new Map();
const pipTileEls = new Map();

// ---------------------------------------------------------------------------
// Utilities
// ---------------------------------------------------------------------------

function showToast(message, kind = 'info') {
  const toast = document.createElement('div');
  toast.className = `toast toast-${kind}`;
  toast.textContent = message;
  els.toastContainer.appendChild(toast);
  window.setTimeout(() => {
    toast.style.opacity = '0';
    toast.style.transition = 'opacity 0.2s ease';
    window.setTimeout(() => toast.remove(), 220);
  }, 2800);
}

function showLandingError(msg) {
  if (!msg) {
    els.landingError.classList.add('hidden');
    els.landingError.textContent = '';
    return;
  }
  els.landingError.textContent = msg;
  els.landingError.classList.remove('hidden');
}

function showStageFlash(text) {
  if (!text) return;
  if (state.flashTimer) clearTimeout(state.flashTimer);
  els.stageFlash.textContent = text;
  els.stageFlash.classList.remove('hidden');
  // Restart animation cleanly
  void els.stageFlash.offsetWidth;
  state.flashTimer = window.setTimeout(() => {
    els.stageFlash.classList.add('hidden');
  }, 560);
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '';
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(2)} GB`;
  if (bytes >= 1e6) return `${(bytes / 1e6).toFixed(1)} MB`;
  return `${Math.round(bytes / 1024)} KB`;
}

function getInitials(name) {
  const trimmed = (name || '?').trim();
  if (!trimmed) return '?';
  const parts = trimmed.split(/\s+/);
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
  return trimmed.slice(0, 2).toUpperCase();
}

async function copyText(text, successMsg) {
  try {
    await navigator.clipboard.writeText(text);
    showToast(successMsg, 'success');
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
    showToast(successMsg, 'success');
  }
}

// ---------------------------------------------------------------------------
// Core Module Instances
// ---------------------------------------------------------------------------

const chat = new ChatManager({
  containerEl: els.chatMessages,
  formEl: els.chatForm,
  inputEl: els.chatInput,
  charHintEl: els.chatCharHint,
  onSend: (text) => {
    if (!state.socket || !state.socket.connected) {
      showToast('Reconnecting — message not sent.', 'warning');
      return;
    }
    state.socket.emit('chat-message', { text }, (ack) => {
      if (ack && !ack.ok && ack.error) {
        showToast(ack.error, 'warning');
      }
    });
  },
  onUnreadChange: (count) => {
    if (count > 0) {
      const label = count > 99 ? '99+' : String(count);
      els.chatUnreadBadge.textContent = label;
      els.chatUnreadBadge.classList.remove('hidden');
      if (state.sidebarCollapsed) {
        els.sidebarUnreadDot.textContent = label;
        els.sidebarUnreadDot.classList.remove('hidden');
      }
    } else {
      els.chatUnreadBadge.classList.add('hidden');
      els.sidebarUnreadDot.classList.add('hidden');
    }
  },
  isVisible: () => !state.sidebarCollapsed && state.activeTab === 'chat',
});

const sync = new SyncEngine({
  videoEl: els.movieVideo,
  getSocket: () => state.socket,
  getRoomId: () => state.roomId,
  onFileLoaded: (meta) => {
    state.localFileMeta = meta;
    els.playerEmptyState.classList.add('hidden');
    els.headerFileName.textContent = meta.name;
    els.headerFilePill.classList.remove('hidden');
    els.ffmpegCmd.textContent = `ffmpeg -i "${meta.name}" -c:v copy -c:a aac output.mp4`;

    if (meta.duration === null) {
      els.codecBanner.classList.add('hidden');
    }
    if (state.socket && state.socket.connected) {
      state.socket.emit('file-meta', meta);
    }
    renderParticipants();
  },
  onCodecWarning: ({ title }) => {
    els.codecBannerTitle.textContent = title;
    els.codecBanner.classList.remove('hidden');
  },
  onTelemetry: ({ rttMs, driftSec, nudging }) => {
    const parts = [];
    if (rttMs !== null) parts.push(`RTT ${Math.round(rttMs)}ms`);
    if (nudging && driftSec !== null) {
      parts.push(`Syncing`);
    } else if (driftSec !== null && Math.abs(driftSec) >= 0.05) {
      const sign = driftSec > 0 ? '+' : '';
      parts.push(`${sign}${(driftSec * 1000).toFixed(0)}ms`);
    }
    const textSpan = els.syncHealthPill.querySelector('.status-text');
    if (textSpan) {
      textSpan.textContent = parts.length > 0 ? parts.join(' · ') : 'Sync —';
    }
    els.syncHealthPill.className = nudging
      ? 'status-pill status-reconnecting'
      : 'status-pill status-neutral';
  },
  onNotice: (msg, kind = 'info') => showToast(msg, kind),
  onActionFlash: (label) => showStageFlash(label),
});

const webrtc = new WebRTCManager({
  getSocket: () => state.socket,
  getSelfId: () => state.socket?.id || null,
  getSelfName: () => state.displayName || 'You',
  onStateChange: (snapshot) => {
    state.lastCallState = snapshot;
    renderCallUI(snapshot);
  },
  onNotice: (msg) => {
    if (!msg) {
      els.callNotice.classList.add('hidden');
      els.callNotice.textContent = '';
    } else {
      els.callNotice.textContent = msg;
      els.callNotice.classList.remove('hidden');
    }
  },
});

// ---------------------------------------------------------------------------
// Socket.io Initialization
// ---------------------------------------------------------------------------

function connectSocket() {
  if (state.socket) return state.socket;

  const socket = io({
    reconnection: true,
    reconnectionAttempts: Infinity,
    reconnectionDelay: 600,
    reconnectionDelayMax: 4000,
  });

  state.socket = socket;

  socket.on('connect', () => {
    chat.setSelfSocketId(socket.id);
    setConnectionStatus('connected', 'Connected');

    // If we reconnected while inside a room, transparently re-join using stored sessionToken
    if (state.roomId) {
      socket.emit(
        'join-room',
        {
          roomId: state.roomId,
          displayName: state.displayName,
          sessionToken: state.sessionToken,
          hostToken: state.hostToken,
        },
        (res) => {
          if (!res?.ok) {
            exitRoomToLanding();
            showLandingError(res?.error || 'Disconnected from room.');
            return;
          }
          if (res.pending) {
            exitRoomToLanding();
            showWaitingState(res.roomId, res.hostName);
            return;
          }
          storeRoomTokens(res.roomId, res.sessionToken, res.hostToken, res.isHost);
          state.pendingRequests = Array.isArray(res.pendingRequests) ? res.pendingRequests : [];
          applyRoomSnapshot(res.snapshot);
          renderPendingRequests();
          if (state.localFileMeta) {
            socket.emit('file-meta', state.localFileMeta);
          }
          if (state.isReady) {
            socket.emit('ready-toggle', { isReady: true });
          }
          sync.runClockSyncBurst();
        },
      );
    }
  });

  socket.on('disconnect', () => {
    setConnectionStatus('disconnected', 'Disconnected');
  });

  socket.io.on('reconnect_attempt', () => {
    setConnectionStatus('reconnecting', 'Reconnecting...');
  });

  socket.io.on('reconnect', () => {
    setConnectionStatus('connected', 'Connected');
    showToast('Reconnected to room', 'success');
  });

  socket.on('participants-update', ({ participants }) => {
    state.participants = Array.isArray(participants) ? participants : [];
    const selfRecord = state.participants.find((p) => p.socketId === socket.id);
    if (selfRecord) {
      state.isHost = Boolean(selfRecord.isHost);
    }
    webrtc.syncPeerNames(state.participants);
    renderParticipants();
    renderPendingRequests();
  });

  // Waiting-room approval events (guest side)
  socket.on('join-approved', (res) => {
    if (!res?.ok) return;
    hideWaitingState();
    storeRoomTokens(res.roomId, res.sessionToken, res.hostToken, res.isHost);
    state.pendingRequests = Array.isArray(res.pendingRequests) ? res.pendingRequests : [];
    applyRoomSnapshot(res.snapshot);
    renderPendingRequests();
    enterRoomUI();
    showToast(`Approved! Welcome to ${res.roomId}`, 'success');
  });

  socket.on('join-declined', (payload) => {
    hideWaitingState();
    showLandingError(payload?.reason || 'Your request to join was declined by the host.');
  });

  // Waiting-room approval queue updates (host side only)
  socket.on('pending-requests-update', ({ requests }) => {
    const prevIds = new Set(state.pendingRequests.map((r) => r.socketId));
    const next = Array.isArray(requests) ? requests : [];
    for (const r of next) {
      if (!prevIds.has(r.socketId)) {
        showToast(`${r.displayName} wants to join`, 'info');
      }
    }
    state.pendingRequests = next;
    renderPendingRequests();
  });

  socket.on('playback-update', (payload) => {
    sync.applyRoomState(payload, payload.action || 'update');
    updatePlayPauseIcons();
    els.ctrlSpeedSelect.value = String(sync.roomState.playbackRate || 1);
  });

  socket.on('chat-message', (msg) => {
    chat.addChatMessage(msg);
  });

  socket.on('system-message', (msg) => {
    chat.addSystemMessage(msg);
  });

  socket.on('call-peer-joined', (data) => webrtc.handlePeerJoined(data));
  socket.on('call-peer-left', (data) => webrtc.handlePeerLeft(data));
  socket.on('call-media-state', (data) => webrtc.handlePeerMediaState(data));
  socket.on('webrtc-signal', (data) => webrtc.handleSignal(data));

  return socket;
}

function setConnectionStatus(status, label) {
  els.connectionPill.className = `status-pill status-${status}`;
  els.connectionText.textContent = label;
}

// ---------------------------------------------------------------------------
// Room Lifecycle
// ---------------------------------------------------------------------------

function applyRoomSnapshot(snapshot) {
  state.roomId = snapshot.roomId;
  state.maxRoomSize = snapshot.maxRoomSize || 4;
  state.participants = snapshot.participants || [];
  els.headerRoomId.textContent = snapshot.roomId;
  els.roomCapacityLabel.textContent = `${state.participants.length} / ${state.maxRoomSize}`;

  // Sync URL query param without reloading
  const url = new URL(window.location.href);
  url.searchParams.set('room', snapshot.roomId);
  window.history.replaceState({}, '', url.toString());

  renderParticipants();
  sync.applyRoomState(snapshot.playback, 'snapshot', true);
  els.ctrlSpeedSelect.value = String(sync.roomState.playbackRate || 1);
}

async function fetchAppConfig() {
  try {
    const res = await fetch('/api/config', { cache: 'no-store' });
    if (!res.ok) return;
    const data = await res.json();
    if (typeof data.publicUrl === 'string' && data.publicUrl) {
      state.publicUrl = data.publicUrl.replace(/\/+$/, '');
    }
  } catch {
    // Non-fatal: fall back to window.location.origin
  }
}

function getShareOrigin() {
  const isLocal = ['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname);
  if (isLocal && state.publicUrl) {
    return state.publicUrl;
  }
  return window.location.origin;
}

function enterRoomUI() {
  els.landingScreen.classList.add('hidden');
  els.roomShell.classList.remove('hidden');
  sync.startTimers();
  scheduleControlsHide();
  // Refresh config in case the automatic tunnel finished starting after page load
  fetchAppConfig();
}

function storeRoomTokens(roomId, sessionToken, hostToken, isHost) {
  state.isHost = Boolean(isHost);
  if (sessionToken) {
    state.sessionToken = sessionToken;
    sessionStorage.setItem(`synccine_session_${roomId}`, sessionToken);
  }
  if (hostToken) {
    state.hostToken = hostToken;
    sessionStorage.setItem(`synccine_host_${roomId}`, hostToken);
  }
}

function clearRoomTokens(roomId) {
  if (roomId) {
    sessionStorage.removeItem(`synccine_session_${roomId}`);
    sessionStorage.removeItem(`synccine_host_${roomId}`);
  }
  state.sessionToken = null;
  state.hostToken = null;
  state.isHost = false;
}

function showWaitingState(roomId, hostName) {
  state.pendingRoomId = roomId;
  els.landingFormArea.classList.add('hidden');
  els.inviteBanner.classList.add('hidden');
  els.waitingRoomCode.textContent = roomId;
  els.waitingSubtitle.textContent = '';
  els.waitingSubtitle.append(
    document.createTextNode(`Asked ${hostName || 'the host'} to let you into `),
  );
  const code = document.createElement('code');
  code.textContent = roomId;
  els.waitingSubtitle.append(
    code,
    document.createTextNode(". You'll enter automatically once approved."),
  );
  els.waitingRoomCard.classList.remove('hidden');
}

function hideWaitingState() {
  state.pendingRoomId = null;
  els.waitingRoomCard.classList.add('hidden');
  els.landingFormArea.classList.remove('hidden');
  els.joinRoomBtn.disabled = false;
  els.createRoomBtn.disabled = false;
}

function exitRoomToLanding() {
  const prevRoomId = state.roomId;
  webrtc.leaveCall(true);
  sync.cleanupAll();

  if (state.socket && state.socket.connected) {
    state.socket.emit('leave-room');
  }

  clearRoomTokens(prevRoomId);
  state.roomId = null;
  state.participants = [];
  state.pendingRequests = [];
  state.localFileMeta = null;
  state.isReady = false;
  updateReadyButtons();
  renderPendingRequests();

  els.playerEmptyState.classList.remove('hidden');
  els.headerFilePill.classList.add('hidden');
  els.codecBanner.classList.add('hidden');
  els.subtitleStatusLabel.textContent = 'None';
  els.clearSubBtn.classList.add('hidden');
  els.ctrlSubBtn.classList.remove('active');
  els.manualOffsetSlider.value = '0';
  els.manualOffsetValue.textContent = '0.00s';
  sync.setManualOffset(0);

  chat.clear();
  clearCallTileDOM();

  const url = new URL(window.location.href);
  url.searchParams.delete('room');
  window.history.replaceState({}, '', url.toString());

  hideWaitingState();
  els.roomShell.classList.add('hidden');
  els.landingScreen.classList.remove('hidden');
  showLandingError('');
}

function getValidatedDisplayName() {
  const name = els.displayNameInput.value.trim();
  if (!name) {
    showLandingError('Please enter a display name first.');
    els.displayNameInput.focus();
    return null;
  }
  state.displayName = name.slice(0, 32);
  localStorage.setItem('synccine_name', state.displayName);
  return state.displayName;
}

function handleCreateRoom() {
  const displayName = getValidatedDisplayName();
  if (!displayName) return;
  showLandingError('');
  els.createRoomBtn.disabled = true;

  const socket = connectSocket();
  const sendCreate = () => {
    socket.emit('create-room', { displayName }, (res) => {
      els.createRoomBtn.disabled = false;
      if (!res?.ok) {
        showLandingError(res?.error || 'Could not create room.');
        return;
      }
      storeRoomTokens(res.roomId, res.sessionToken, res.hostToken, res.isHost);
      state.pendingRequests = [];
      applyRoomSnapshot(res.snapshot);
      renderPendingRequests();
      enterRoomUI();
      showToast(`Room ${res.roomId} created — you are the host`, 'success');
    });
  };

  if (socket.connected) sendCreate();
  else socket.once('connect', sendCreate);
}

function handleJoinRoom(rawCode) {
  const displayName = getValidatedDisplayName();
  if (!displayName) return;
  const code = String(rawCode || '').trim().toLowerCase();
  if (!code) {
    showLandingError('Please enter a room code to join.');
    els.roomCodeInput.focus();
    return;
  }
  showLandingError('');
  els.joinRoomBtn.disabled = true;

  const savedSession = sessionStorage.getItem(`synccine_session_${code}`) || '';
  const savedHost = sessionStorage.getItem(`synccine_host_${code}`) || '';

  const socket = connectSocket();
  const sendJoin = () => {
    socket.emit(
      'join-room',
      {
        roomId: code,
        displayName,
        sessionToken: savedSession,
        hostToken: savedHost,
      },
      (res) => {
        els.joinRoomBtn.disabled = false;
        if (!res?.ok) {
          showLandingError(res?.error || 'Could not join room.');
          return;
        }
        if (res.pending) {
          showWaitingState(res.roomId, res.hostName);
          return;
        }
        storeRoomTokens(res.roomId, res.sessionToken, res.hostToken, res.isHost);
        state.pendingRequests = Array.isArray(res.pendingRequests) ? res.pendingRequests : [];
        applyRoomSnapshot(res.snapshot);
        renderPendingRequests();
        enterRoomUI();
        showToast(`Joined room ${res.roomId}`, 'success');
      },
    );
  };

  if (socket.connected) sendJoin();
  else socket.once('connect', sendJoin);
}

function handleCancelJoinRequest() {
  if (state.socket && state.socket.connected) {
    state.socket.emit('cancel-join-request');
  }
  hideWaitingState();
}

function respondToJoinRequest(targetSocketId, approve) {
  if (!state.socket || !state.socket.connected) return;
  const eventName = approve ? 'approve-join-request' : 'decline-join-request';
  state.socket.emit(eventName, { targetSocketId }, (res) => {
    if (res && !res.ok && res.error) {
      showToast(res.error, 'warning');
    }
  });
}

function buildRequestButtons(socketId) {
  const actions = document.createElement('div');
  actions.className = 'join-request-actions';

  const approveBtn = document.createElement('button');
  approveBtn.type = 'button';
  approveBtn.className = 'btn btn-toggled-on btn-sm';
  approveBtn.textContent = 'Approve';
  approveBtn.addEventListener('click', () => respondToJoinRequest(socketId, true));

  const declineBtn = document.createElement('button');
  declineBtn.type = 'button';
  declineBtn.className = 'btn btn-leave btn-sm';
  declineBtn.textContent = 'Decline';
  declineBtn.addEventListener('click', () => respondToJoinRequest(socketId, false));

  actions.append(approveBtn, declineBtn);
  return actions;
}

function renderPendingRequests() {
  const list = state.isHost ? state.pendingRequests : [];
  const count = list.length;

  // Badge on People tab
  if (count > 0) {
    els.peoplePendingBadge.textContent = String(count);
    els.peoplePendingBadge.classList.remove('hidden');
  } else {
    els.peoplePendingBadge.classList.add('hidden');
  }

  // People panel section
  els.pendingRequestsSection.classList.toggle('hidden', count === 0);
  els.pendingCountLabel.textContent = String(count);
  while (els.pendingRequestsList.firstChild) {
    els.pendingRequestsList.removeChild(els.pendingRequestsList.firstChild);
  }

  // Floating dock over the room so host sees requests even when on Chat/Call/collapsed
  els.joinRequestsDock.classList.toggle('hidden', count === 0);
  while (els.joinRequestsDock.firstChild) {
    els.joinRequestsDock.removeChild(els.joinRequestsDock.firstChild);
  }

  for (const req of list) {
    // Sidebar row
    const row = document.createElement('div');
    row.className = 'pending-request-row';
    const rowText = document.createElement('div');
    rowText.className = 'join-request-text';
    const strongRow = document.createElement('strong');
    strongRow.textContent = req.displayName;
    rowText.append(strongRow, document.createTextNode(' wants to join'));
    row.append(rowText, buildRequestButtons(req.socketId));
    els.pendingRequestsList.appendChild(row);

    // Floating dock card
    const card = document.createElement('div');
    card.className = 'join-request-card';
    const cardText = document.createElement('div');
    cardText.className = 'join-request-text';
    const strongCard = document.createElement('strong');
    strongCard.textContent = req.displayName;
    cardText.append(strongCard, document.createTextNode(' wants to join the room'));
    card.append(cardText, buildRequestButtons(req.socketId));
    els.joinRequestsDock.appendChild(card);
  }
}

// ---------------------------------------------------------------------------
// Rendering: Participants & File Matching Badges
// ---------------------------------------------------------------------------

function computeFileMatchBadge(participant) {
  const meta = participant.fileMeta;
  if (!meta) return { label: 'No file', cls: 'badge-muted' };

  const selfMeta = state.localFileMeta;
  if (!selfMeta || participant.socketId === state.socket?.id) {
    return { label: 'File loaded', cls: 'badge-accent' };
  }

  if (meta.duration !== null && selfMeta.duration !== null) {
    const diff = Math.abs(meta.duration - selfMeta.duration);
    if (diff > 1.0) {
      return {
        label: `Duration Mismatch (${diff.toFixed(1)}s)`,
        cls: 'badge-amber',
      };
    }
    if (meta.size === selfMeta.size && meta.name === selfMeta.name) {
      return { label: 'File Matched', cls: 'badge-green' };
    }
    return { label: 'Duration Matched', cls: 'badge-green' };
  }

  if (meta.name === selfMeta.name && meta.size === selfMeta.size) {
    return { label: 'File Matched', cls: 'badge-green' };
  }
  return { label: 'Loaded', cls: 'badge-muted' };
}

function renderParticipants() {
  const count = state.participants.length;
  els.peopleCountBadge.textContent = String(count);
  els.roomCapacityLabel.textContent = `${count} / ${state.maxRoomSize}`;

  while (els.participantsList.firstChild) {
    els.participantsList.removeChild(els.participantsList.firstChild);
  }

  const selfId = state.socket?.id;

  for (const p of state.participants) {
    const isSelf = p.socketId === selfId;
    const card = document.createElement('div');
    card.className = 'participant-card';

    const top = document.createElement('div');
    top.className = 'participant-top';

    const nameWrap = document.createElement('div');
    nameWrap.className = 'participant-name-wrap';

    const avatar = document.createElement('div');
    avatar.className = 'participant-avatar';
    avatar.textContent = getInitials(p.displayName);

    const nameEl = document.createElement('span');
    nameEl.className = 'participant-name';
    nameEl.textContent = isSelf ? `${p.displayName} (You)` : p.displayName;

    nameWrap.append(avatar, nameEl);
    top.appendChild(nameWrap);

    const topBadges = document.createElement('div');
    topBadges.className = 'participant-badges';
    if (p.isHost) {
      const hostBadge = document.createElement('span');
      hostBadge.className = 'badge badge-accent';
      hostBadge.textContent = 'Host';
      topBadges.appendChild(hostBadge);
    }
    if (p.inCall) {
      const callDot = document.createElement('span');
      callDot.className = 'badge badge-green';
      callDot.textContent = 'In Call';
      topBadges.appendChild(callDot);
    }
    if (topBadges.childNodes.length > 0) {
      top.appendChild(topBadges);
    }

    card.appendChild(top);

    const fileEl = document.createElement('div');
    fileEl.className = 'participant-file';
    if (p.fileMeta) {
      const details = [];
      if (p.fileMeta.duration !== null) details.push(formatTime(p.fileMeta.duration));
      if (p.fileMeta.size) details.push(formatBytes(p.fileMeta.size));
      fileEl.textContent = details.length
        ? `${p.fileMeta.name} (${details.join(' · ')})`
        : p.fileMeta.name;
      fileEl.title = fileEl.textContent;
    } else {
      fileEl.textContent = 'No video selected yet';
    }
    card.appendChild(fileEl);

    const badges = document.createElement('div');
    badges.className = 'participant-badges';

    if (p.isReady) {
      const readyBadge = document.createElement('span');
      readyBadge.className = 'badge badge-green';
      readyBadge.textContent = 'Ready';
      badges.appendChild(readyBadge);
    }

    const match = computeFileMatchBadge(p);
    const matchBadge = document.createElement('span');
    matchBadge.className = `badge ${match.cls}`;
    matchBadge.textContent = match.label;
    badges.appendChild(matchBadge);

    card.appendChild(badges);
    els.participantsList.appendChild(card);
  }
}

function updateReadyButtons() {
  els.ctrlReadyBtn.classList.toggle('is-ready', state.isReady);
  els.ctrlReadyBtn.setAttribute('aria-pressed', String(state.isReady));

  els.sidebarReadyBtn.textContent = state.isReady ? 'Ready' : 'Not Ready';
  els.sidebarReadyBtn.className = state.isReady
    ? 'btn btn-toggled-on btn-sm'
    : 'btn btn-secondary btn-sm';
  els.sidebarReadyBtn.setAttribute('aria-pressed', String(state.isReady));
}

function toggleReady() {
  state.isReady = !state.isReady;
  updateReadyButtons();
  if (state.socket && state.socket.connected) {
    state.socket.emit('ready-toggle', { isReady: state.isReady });
  }
}

// ---------------------------------------------------------------------------
// Rendering: WebRTC Call Grid & Draggable PiP Strip
// ---------------------------------------------------------------------------

function clearCallTileDOM() {
  callTileEls.clear();
  pipTileEls.clear();
  while (els.callGrid.firstChild) els.callGrid.removeChild(els.callGrid.firstChild);
  while (els.pipTiles.firstChild) els.pipTiles.removeChild(els.pipTiles.firstChild);

  const empty = document.createElement('div');
  empty.className = 'call-empty-state';
  const p = document.createElement('p');
  p.textContent = 'Voice & video call runs peer-to-peer with separate volume controls from the movie.';
  empty.appendChild(p);
  els.callGrid.appendChild(empty);
  els.pipStrip.classList.add('hidden');
  els.callCountBadge.classList.add('hidden');
}

function upsertCallTile(entry) {
  let rec = callTileEls.get(entry.id);
  if (!rec) {
    const tile = document.createElement('div');
    tile.className = entry.isLocal ? 'video-tile is-local' : 'video-tile';

    const media = document.createElement('div');
    media.className = 'video-tile-media';

    const video = document.createElement('video');
    video.autoplay = true;
    video.playsInline = true;
    video.muted = entry.isLocal;

    const avatar = document.createElement('div');
    avatar.className = 'tile-avatar';
    const circle = document.createElement('div');
    circle.className = 'tile-avatar-circle';
    circle.textContent = getInitials(entry.name);
    avatar.appendChild(circle);

    const overlay = document.createElement('div');
    overlay.className = 'tile-overlay';
    const nameEl = document.createElement('span');
    nameEl.className = 'tile-name';
    const badges = document.createElement('div');
    badges.className = 'tile-badges';
    const micBadge = document.createElement('span');
    micBadge.className = 'tile-state-badge';
    const stateBadge = document.createElement('span');
    stateBadge.className = 'tile-state-badge';
    badges.append(micBadge, stateBadge);
    overlay.append(nameEl, badges);

    media.append(video, avatar, overlay);
    tile.appendChild(media);

    let volumeSlider = null;
    let volumePct = null;
    if (!entry.isLocal) {
      const volRow = document.createElement('div');
      volRow.className = 'tile-volume-row';
      const label = document.createElement('span');
      label.className = 'tile-volume-label';
      label.textContent = 'Voice';

      volumeSlider = document.createElement('input');
      volumeSlider.type = 'range';
      volumeSlider.className = 'range-slider';
      volumeSlider.min = '0';
      volumeSlider.max = '1';
      volumeSlider.step = '0.02';
      volumeSlider.value = String(entry.volume ?? 1);
      volumeSlider.setAttribute('aria-label', `${entry.name} voice volume`);

      volumePct = document.createElement('span');
      volumePct.className = 'tile-volume-pct';
      volumePct.textContent = `${Math.round((entry.volume ?? 1) * 100)}%`;

      volumeSlider.addEventListener('input', () => {
        const vol = Number(volumeSlider.value);
        video.volume = vol;
        webrtc.setPeerVolume(entry.id, vol);
        volumePct.textContent = `${Math.round(vol * 100)}%`;
        // Also mirror volume on PiP tile if present
        const pipRec = pipTileEls.get(entry.id);
        if (pipRec) pipRec.video.volume = vol;
      });

      volRow.append(label, volumeSlider, volumePct);
      tile.appendChild(volRow);
    }

    rec = { tile, video, avatar, circle, nameEl, micBadge, stateBadge, volumeSlider, volumePct };
    callTileEls.set(entry.id, rec);
    els.callGrid.appendChild(tile);
  }

  rec.circle.textContent = getInitials(entry.name);
  rec.nameEl.textContent = entry.isLocal ? `${entry.name} (You)` : entry.name;

  if (entry.stream && rec.video.srcObject !== entry.stream) {
    rec.video.srcObject = entry.stream;
  }

  const hasLiveVideo =
    entry.camOn &&
    entry.stream &&
    entry.stream.getVideoTracks().some((t) => t.readyState === 'live');
  rec.avatar.classList.toggle('hidden', Boolean(hasLiveVideo));
  rec.video.classList.toggle('hidden', !hasLiveVideo);

  rec.micBadge.textContent = entry.micOn ? 'Mic' : 'Muted';
  rec.micBadge.className = entry.micOn ? 'tile-state-badge' : 'tile-state-badge is-muted';

  if (!entry.isLocal) {
    const conn = entry.connectionState || 'connecting';
    if (conn === 'connected') {
      rec.stateBadge.textContent = 'P2P';
      rec.stateBadge.className = 'tile-state-badge is-connected';
    } else if (conn === 'failed' || conn === 'disconnected') {
      rec.stateBadge.textContent = 'Retry';
      rec.stateBadge.className = 'tile-state-badge is-muted';
    } else {
      rec.stateBadge.textContent = 'Linking…';
      rec.stateBadge.className = 'tile-state-badge is-connecting';
    }
    rec.video.volume = entry.volume ?? 1;
    // Mute the sidebar copy when PiP is visible so audio never doubles!
    rec.video.muted = shouldShowPipStrip();
    if (rec.volumeSlider) rec.volumeSlider.value = String(entry.volume ?? 1);
    if (rec.volumePct) rec.volumePct.textContent = `${Math.round((entry.volume ?? 1) * 100)}%`;
  } else {
    rec.stateBadge.classList.add('hidden');
  }
}

function upsertPipTile(entry, showPip) {
  let rec = pipTileEls.get(entry.id);
  if (!rec) {
    const tile = document.createElement('div');
    tile.className = entry.isLocal ? 'pip-tile is-local' : 'pip-tile';

    const video = document.createElement('video');
    video.autoplay = true;
    video.playsInline = true;
    video.muted = entry.isLocal;

    const fallback = document.createElement('div');
    fallback.className = 'pip-avatar-fallback';
    fallback.textContent = getInitials(entry.name);

    const label = document.createElement('span');
    label.className = 'pip-tile-label';

    tile.append(video, fallback, label);
    rec = { tile, video, fallback, label };
    pipTileEls.set(entry.id, rec);
    els.pipTiles.appendChild(tile);
  }

  rec.fallback.textContent = getInitials(entry.name);
  rec.label.textContent = entry.isLocal ? 'You' : entry.name;

  if (entry.stream && rec.video.srcObject !== entry.stream) {
    rec.video.srcObject = entry.stream;
  }

  const hasLiveVideo =
    entry.camOn &&
    entry.stream &&
    entry.stream.getVideoTracks().some((t) => t.readyState === 'live');
  rec.fallback.classList.toggle('hidden', Boolean(hasLiveVideo));
  rec.video.classList.toggle('hidden', !hasLiveVideo);

  if (!entry.isLocal) {
    rec.video.volume = entry.volume ?? 1;
    // Play audio ONLY from whichever view is currently visible (never double-audio)
    rec.video.muted = !showPip;
  }
}

function shouldShowPipStrip() {
  if (!state.lastCallState?.inCall) return false;
  return state.sidebarCollapsed || state.activeTab !== 'call';
}

function syncAudioRoutingBetweenCallAndPip() {
  const showPip = shouldShowPipStrip();
  els.pipStrip.classList.toggle('hidden', !showPip);

  for (const [id, rec] of callTileEls.entries()) {
    if (id !== '__local__') {
      rec.video.muted = showPip;
    }
  }
  for (const [id, rec] of pipTileEls.entries()) {
    if (id !== '__local__') {
      rec.video.muted = !showPip;
    }
  }
}

function renderCallUI(snapshot) {
  els.joinCallBtn.classList.toggle('hidden', snapshot.inCall);
  els.activeCallControls.classList.toggle('hidden', !snapshot.inCall);

  const micLabel = els.toggleMicBtn.querySelector('span');
  if (micLabel) micLabel.textContent = snapshot.micOn ? 'Mic On' : 'Muted';
  els.toggleMicBtn.className = snapshot.micOn
    ? 'btn btn-toggled-on btn-sm'
    : 'btn btn-toggled-off btn-sm';
  els.toggleMicBtn.setAttribute('aria-pressed', String(snapshot.micOn));

  const camLabel = els.toggleCamBtn.querySelector('span');
  if (camLabel) camLabel.textContent = snapshot.camOn ? 'Cam On' : 'Cam Off';
  els.toggleCamBtn.className = snapshot.camOn
    ? 'btn btn-toggled-on btn-sm'
    : 'btn btn-toggled-off btn-sm';
  els.toggleCamBtn.setAttribute('aria-pressed', String(snapshot.camOn));

  els.pipMicBtn.classList.toggle('is-off', !snapshot.micOn);
  els.pipCamBtn.classList.toggle('is-off', !snapshot.camOn);

  const totalInCall = (snapshot.inCall ? 1 : 0) + snapshot.peers.length;
  if (totalInCall > 0) {
    els.callCountBadge.textContent = String(totalInCall);
    els.callCountBadge.classList.remove('hidden');
  } else {
    els.callCountBadge.classList.add('hidden');
  }

  if (!snapshot.inCall) {
    clearCallTileDOM();
    return;
  }

  // Remove placeholder empty state
  const empty = els.callGrid.querySelector('.call-empty-state');
  if (empty) empty.remove();

  const entries = [
    {
      id: '__local__',
      name: snapshot.selfName,
      isLocal: true,
      camOn: snapshot.camOn,
      micOn: snapshot.micOn,
      stream: snapshot.localStream,
    },
    ...snapshot.peers.map((p) => ({
      id: p.socketId,
      name: p.displayName,
      isLocal: false,
      camOn: p.camOn,
      micOn: p.micOn,
      stream: p.stream,
      connectionState: p.connectionState,
      volume: p.volume,
    })),
  ];

  const validIds = new Set(entries.map((e) => e.id));
  for (const [id, rec] of Array.from(callTileEls.entries())) {
    if (!validIds.has(id)) {
      rec.video.srcObject = null;
      rec.tile.remove();
      callTileEls.delete(id);
    }
  }
  for (const [id, rec] of Array.from(pipTileEls.entries())) {
    if (!validIds.has(id)) {
      rec.video.srcObject = null;
      rec.tile.remove();
      pipTileEls.delete(id);
    }
  }

  const showPip = shouldShowPipStrip();
  for (const entry of entries) {
    upsertCallTile(entry);
    upsertPipTile(entry, showPip);
  }
  els.pipStrip.classList.toggle('hidden', !showPip);
}

// ---------------------------------------------------------------------------
// Draggable PiP Strip
// ---------------------------------------------------------------------------

function initDraggablePip() {
  let dragging = false;
  let offsetX = 0;
  let offsetY = 0;

  els.pipDragHandle.addEventListener('pointerdown', (e) => {
    if (e.target.closest('button')) return;
    dragging = true;
    const rect = els.pipStrip.getBoundingClientRect();
    offsetX = e.clientX - rect.left;
    offsetY = e.clientY - rect.top;
    els.pipDragHandle.setPointerCapture(e.pointerId);
  });

  els.pipDragHandle.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    const stageRect = els.videoStage.getBoundingClientRect();
    const stripRect = els.pipStrip.getBoundingClientRect();
    const maxX = Math.max(0, stageRect.width - stripRect.width - 8);
    const maxY = Math.max(0, stageRect.height - stripRect.height - 64);
    const nextX = Math.max(8, Math.min(maxX, e.clientX - stageRect.left - offsetX));
    const nextY = Math.max(8, Math.min(maxY, e.clientY - stageRect.top - offsetY));

    els.pipStrip.style.right = 'auto';
    els.pipStrip.style.left = `${nextX}px`;
    els.pipStrip.style.top = `${nextY}px`;
  });

  const endDrag = () => {
    dragging = false;
  };
  els.pipDragHandle.addEventListener('pointerup', endDrag);
  els.pipDragHandle.addEventListener('pointercancel', endDrag);
}

// ---------------------------------------------------------------------------
// Sidebar Tabs & Collapse
// ---------------------------------------------------------------------------

function switchTab(tabName) {
  state.activeTab = tabName;
  for (const btn of els.sidebarTabs) {
    const active = btn.dataset.tab === tabName;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
  }
  els.panelChat.classList.toggle('active', tabName === 'chat');
  els.panelCall.classList.toggle('active', tabName === 'call');
  els.panelPeople.classList.toggle('active', tabName === 'people');

  if (tabName === 'chat' && !state.sidebarCollapsed) {
    chat.markRead();
  }
  syncAudioRoutingBetweenCallAndPip();
}

function toggleSidebar(forceState) {
  state.sidebarCollapsed = typeof forceState === 'boolean'
    ? forceState
    : !state.sidebarCollapsed;
  els.roomShell.classList.toggle('sidebar-collapsed', state.sidebarCollapsed);
  els.sidebarToggleBtn.setAttribute('aria-expanded', String(!state.sidebarCollapsed));

  if (!state.sidebarCollapsed && state.activeTab === 'chat') {
    chat.markRead();
  }
  syncAudioRoutingBetweenCallAndPip();
}

// ---------------------------------------------------------------------------
// Video Controls, Scrubber & Auto-Hide
// ---------------------------------------------------------------------------

function updatePlayPauseIcons() {
  const paused = els.movieVideo.paused;
  els.iconPlay.classList.toggle('hidden', !paused);
  els.iconPause.classList.toggle('hidden', paused);
}

function updateVolumeUI() {
  const muted = els.movieVideo.muted || els.movieVideo.volume === 0;
  els.iconVolOn.classList.toggle('hidden', muted);
  els.iconVolOff.classList.toggle('hidden', !muted);
  els.movieVolumeSlider.value = els.movieVideo.muted ? '0' : String(els.movieVideo.volume);
}

function updateProgressUI() {
  const duration = els.movieVideo.duration;
  const current = els.movieVideo.currentTime || 0;
  els.timeCurrent.textContent = formatTime(current);
  els.timeDuration.textContent = formatTime(duration);

  if (Number.isFinite(duration) && duration > 0 && !state.isScrubbing) {
    const pct = Math.max(0, Math.min(100, (current / duration) * 100));
    els.progressPlayed.style.width = `${pct}%`;
    els.progressThumb.style.left = `${pct}%`;
    els.progressContainer.setAttribute('aria-valuenow', String(Math.round(pct)));
  }

  if (els.movieVideo.buffered.length > 0 && Number.isFinite(duration) && duration > 0) {
    const bufEnd = els.movieVideo.buffered.end(els.movieVideo.buffered.length - 1);
    const bufPct = Math.max(0, Math.min(100, (bufEnd / duration) * 100));
    els.progressBuffered.style.width = `${bufPct}%`;
  }
}

function getRatioFromPointer(e) {
  const rect = els.progressContainer.getBoundingClientRect();
  if (rect.width <= 0) return 0;
  return Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
}

function scheduleControlsHide() {
  els.videoStage.classList.remove('controls-hidden');
  if (state.controlsHideTimer) clearTimeout(state.controlsHideTimer);
  if (!els.movieVideo.paused && sync.hasFile) {
    state.controlsHideTimer = window.setTimeout(() => {
      if (!els.movieVideo.paused && !state.isScrubbing) {
        els.videoStage.classList.add('controls-hidden');
      }
    }, 2600);
  }
}

function toggleFullscreen() {
  const target = els.roomShell;
  if (!document.fullscreenElement) {
    target.requestFullscreen?.().catch(() => {
      showToast('Fullscreen was blocked by the browser.', 'warning');
    });
  } else {
    document.exitFullscreen?.().catch(() => {});
  }
}

function isTypingTarget(el) {
  if (!el) return false;
  const tag = el.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
}

// ---------------------------------------------------------------------------
// Wire Up UI Events
// ---------------------------------------------------------------------------

function bindUI() {
  // Prefill saved display name and ?room= invite code
  if (state.displayName) {
    els.displayNameInput.value = state.displayName;
  }

  const params = new URLSearchParams(window.location.search);
  const invitedRoom = (params.get('room') || '').trim().toLowerCase();
  if (invitedRoom) {
    els.roomCodeInput.value = invitedRoom;
    els.inviteRoomCode.textContent = invitedRoom;
    els.inviteBanner.classList.remove('hidden');
    if (state.displayName) {
      els.joinRoomBtn.focus();
    } else {
      els.displayNameInput.focus();
    }
  } else if (!state.displayName) {
    els.displayNameInput.focus();
  }

  // Landing actions
  els.createRoomBtn.addEventListener('click', handleCreateRoom);
  els.joinRoomForm.addEventListener('submit', (e) => {
    e.preventDefault();
    handleJoinRoom(els.roomCodeInput.value);
  });
  els.cancelJoinBtn.addEventListener('click', handleCancelJoinRequest);

  // Header actions
  els.copyLinkBtn.addEventListener('click', async () => {
    if (!state.roomId) return;
    if (!state.publicUrl) {
      await fetchAppConfig();
    }
    const shareOrigin = getShareOrigin();
    const shareUrl = `${shareOrigin}/?room=${encodeURIComponent(state.roomId)}`;
    const isPublic = shareOrigin !== window.location.origin;
    copyText(shareUrl, isPublic ? 'Public invite link copied!' : 'Invite link copied!');
  });
  els.leaveRoomBtn.addEventListener('click', exitRoomToLanding);
  els.sidebarToggleBtn.addEventListener('click', () => toggleSidebar());

  // File pickers & drag-and-drop
  const openVideoPicker = () => els.videoFileInput.click();
  const openSubPicker = () => els.subtitleFileInput.click();

  els.pickFileEmptyBtn.addEventListener('click', openVideoPicker);
  els.ctrlFileBtn.addEventListener('click', openVideoPicker);
  els.pickSubEmptyBtn.addEventListener('click', openSubPicker);
  els.ctrlSubBtn.addEventListener('click', openSubPicker);
  els.sidebarSubBtn.addEventListener('click', openSubPicker);

  els.videoFileInput.addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    if (file) sync.loadVideoFile(file);
    e.target.value = '';
  });

  els.subtitleFileInput.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (file) {
      const name = await sync.loadSubtitleFile(file);
      if (name) {
        els.subtitleStatusLabel.textContent = name.length > 18 ? `${name.slice(0, 16)}…` : name;
        els.clearSubBtn.classList.remove('hidden');
        els.ctrlSubBtn.classList.add('active');
        showToast(`Loaded subtitles: ${name}`, 'success');
      }
    }
    e.target.value = '';
  });

  els.clearSubBtn.addEventListener('click', () => {
    sync.clearSubtitle();
    els.subtitleStatusLabel.textContent = 'None';
    els.clearSubBtn.classList.add('hidden');
    els.ctrlSubBtn.classList.remove('active');
    showToast('Subtitles cleared');
  });

  // Drag & drop movie onto video stage
  els.videoStage.addEventListener('dragover', (e) => {
    e.preventDefault();
    els.videoStage.classList.add('drag-over');
  });
  els.videoStage.addEventListener('dragleave', (e) => {
    if (!els.videoStage.contains(e.relatedTarget)) {
      els.videoStage.classList.remove('drag-over');
    }
  });
  els.videoStage.addEventListener('drop', (e) => {
    e.preventDefault();
    els.videoStage.classList.remove('drag-over');
    const file = e.dataTransfer?.files?.[0];
    if (!file) return;
    const lower = file.name.toLowerCase();
    if (lower.endsWith('.srt') || lower.endsWith('.vtt')) {
      sync.loadSubtitleFile(file).then((name) => {
        if (name) {
          els.subtitleStatusLabel.textContent = name.length > 18 ? `${name.slice(0, 16)}…` : name;
          els.clearSubBtn.classList.remove('hidden');
          els.ctrlSubBtn.classList.add('active');
          showToast(`Loaded subtitles: ${name}`, 'success');
        }
      });
    } else {
      sync.loadVideoFile(file);
    }
  });

  // Codec banner
  els.copyFfmpegBtn.addEventListener('click', () => {
    copyText(els.ffmpegCmd.textContent, 'FFmpeg command copied!');
  });
  els.dismissCodecBtn.addEventListener('click', () => {
    els.codecBanner.classList.add('hidden');
  });

  // Video click to toggle play/pause & auto-hide controls
  els.movieVideo.addEventListener('click', () => {
    if (!sync.hasFile) return;
    sync.togglePlayPause();
    scheduleControlsHide();
  });
  els.movieVideo.addEventListener('dblclick', () => {
    if (sync.hasFile) toggleFullscreen();
  });
  els.movieVideo.addEventListener('play', () => {
    updatePlayPauseIcons();
    scheduleControlsHide();
  });
  els.movieVideo.addEventListener('pause', () => {
    updatePlayPauseIcons();
    els.videoStage.classList.remove('controls-hidden');
  });
  els.movieVideo.addEventListener('timeupdate', updateProgressUI);
  els.movieVideo.addEventListener('durationchange', updateProgressUI);
  els.movieVideo.addEventListener('progress', updateProgressUI);
  els.movieVideo.addEventListener('volumechange', updateVolumeUI);

  els.videoStage.addEventListener('pointermove', scheduleControlsHide);
  els.playerControls.addEventListener('pointerenter', () => {
    if (state.controlsHideTimer) clearTimeout(state.controlsHideTimer);
    els.videoStage.classList.remove('controls-hidden');
  });

  // Control buttons
  els.ctrlPlayBtn.addEventListener('click', () => sync.togglePlayPause());
  els.ctrlBack10Btn.addEventListener('click', () => sync.seekBy(-10));
  els.ctrlFwd10Btn.addEventListener('click', () => sync.seekBy(10));

  els.ctrlMuteBtn.addEventListener('click', () => {
    els.movieVideo.muted = !els.movieVideo.muted;
    updateVolumeUI();
  });
  els.movieVolumeSlider.addEventListener('input', () => {
    const val = Number(els.movieVolumeSlider.value);
    els.movieVideo.volume = val;
    els.movieVideo.muted = val === 0;
    updateVolumeUI();
  });

  els.ctrlSpeedSelect.addEventListener('change', () => {
    sync.setPlaybackRateLocal(Number(els.ctrlSpeedSelect.value));
  });

  els.ctrlReadyBtn.addEventListener('click', toggleReady);
  els.sidebarReadyBtn.addEventListener('click', toggleReady);
  els.ctrlFullscreenBtn.addEventListener('click', toggleFullscreen);

  document.addEventListener('fullscreenchange', () => {
    const isFs = Boolean(document.fullscreenElement);
    els.iconFsEnter.classList.toggle('hidden', isFs);
    els.iconFsExit.classList.toggle('hidden', !isFs);
  });

  // Scrubber seeking
  els.progressContainer.addEventListener('pointerdown', (e) => {
    if (!sync.hasFile || !Number.isFinite(els.movieVideo.duration)) return;
    state.isScrubbing = true;
    els.progressContainer.classList.add('dragging');
    els.progressContainer.setPointerCapture(e.pointerId);
    const ratio = getRatioFromPointer(e);
    els.progressPlayed.style.width = `${ratio * 100}%`;
    els.progressThumb.style.left = `${ratio * 100}%`;
  });

  els.progressContainer.addEventListener('pointermove', (e) => {
    if (!Number.isFinite(els.movieVideo.duration) || els.movieVideo.duration <= 0) return;
    const ratio = getRatioFromPointer(e);
    const previewTime = ratio * els.movieVideo.duration;
    els.progressTooltip.textContent = formatTime(previewTime);
    els.progressTooltip.style.left = `${ratio * 100}%`;
    els.progressTooltip.classList.remove('hidden');

    if (state.isScrubbing) {
      els.progressPlayed.style.width = `${ratio * 100}%`;
      els.progressThumb.style.left = `${ratio * 100}%`;
    }
  });

  els.progressContainer.addEventListener('pointerleave', () => {
    if (!state.isScrubbing) {
      els.progressTooltip.classList.add('hidden');
    }
  });

  const finishScrub = (e) => {
    if (!state.isScrubbing) return;
    state.isScrubbing = false;
    els.progressContainer.classList.remove('dragging');
    els.progressTooltip.classList.add('hidden');
    if (Number.isFinite(els.movieVideo.duration)) {
      const target = getRatioFromPointer(e) * els.movieVideo.duration;
      sync.seekToLocal(target, false);
    }
  };
  els.progressContainer.addEventListener('pointerup', finishScrub);
  els.progressContainer.addEventListener('pointercancel', finishScrub);

  // Manual A/V offset slider (-5s to +5s)
  const updateOffsetDisplay = (val) => {
    const sign = val > 0 ? '+' : '';
    els.manualOffsetValue.textContent = `${sign}${val.toFixed(2)}s`;
  };
  els.manualOffsetSlider.addEventListener('input', () => {
    const val = Number(els.manualOffsetSlider.value);
    updateOffsetDisplay(val);
    sync.setManualOffset(val);
  });
  els.resetOffsetBtn.addEventListener('click', () => {
    els.manualOffsetSlider.value = '0';
    updateOffsetDisplay(0);
    sync.setManualOffset(0);
  });

  // Sidebar tabs
  for (const btn of els.sidebarTabs) {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  }

  // Call controls
  if (localStorage.getItem('synccine_tip_dismissed') === '1') {
    els.headphoneTip.classList.add('hidden');
  }
  els.dismissTipBtn.addEventListener('click', () => {
    els.headphoneTip.classList.add('hidden');
    localStorage.setItem('synccine_tip_dismissed', '1');
  });

  els.joinCallBtn.addEventListener('click', () => webrtc.joinCall());
  els.leaveCallBtn.addEventListener('click', () => webrtc.leaveCall(true));
  els.toggleMicBtn.addEventListener('click', () => webrtc.toggleMic());
  els.toggleCamBtn.addEventListener('click', () => webrtc.toggleCam());
  els.pipMicBtn.addEventListener('click', () => webrtc.toggleMic());
  els.pipCamBtn.addEventListener('click', () => webrtc.toggleCam());
  els.pipExpandBtn.addEventListener('click', () => {
    toggleSidebar(false);
    switchTab('call');
  });

  initDraggablePip();

  // Keyboard shortcuts (disabled while typing)
  document.addEventListener('keydown', (e) => {
    if (!state.roomId) return;
    if (isTypingTarget(e.target)) return;

    if (e.code === 'Space') {
      e.preventDefault();
      sync.togglePlayPause();
    } else if (e.code === 'ArrowLeft') {
      e.preventDefault();
      sync.seekBy(-10);
    } else if (e.code === 'ArrowRight') {
      e.preventDefault();
      sync.seekBy(10);
    } else if (e.key === 'f' || e.key === 'F') {
      e.preventDefault();
      toggleFullscreen();
    } else if (e.key === 'm' || e.key === 'M') {
      e.preventDefault();
      els.movieVideo.muted = !els.movieVideo.muted;
      updateVolumeUI();
      showStageFlash(els.movieVideo.muted ? 'Movie Muted' : 'Movie Unmuted');
    }
  });
}

bindUI();
fetchAppConfig();
