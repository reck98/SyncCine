/**
 * SyncCine — Precision Local Playback Sync Engine
 * Handles local ObjectURL lifecycle, SRT->VTT conversion, codec checks,
 * NTP-style RTT clock offset estimation, anti-loop guards, and soft drift correction.
 */

const SOFT_DRIFT_MIN_SEC = 0.15;
const SOFT_DRIFT_RELEASE_SEC = 0.08;
const HARD_SEEK_THRESHOLD_SEC = 1.5;
const NUDGE_FACTOR_FAST = 1.04;
const NUDGE_FACTOR_SLOW = 0.96;
const HEARTBEAT_INTERVAL_MS = 3000;
const NUDGE_CHECK_INTERVAL_MS = 500;
const CLOCK_PING_INTERVAL_MS = 15000;
const REMOTE_SUPPRESS_MS = 350;

export function formatTime(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '00:00';
  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function srtToVtt(srtText) {
  const normalized = String(srtText || '')
    .replace(/^\uFEFF/, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n');

  // Convert SRT timestamp commas (00:01:02,345) to WebVTT dots (00:01:02.345)
  const converted = normalized.replace(
    /(\d{2}:\d{2}:\d{2}),(\d{3})(\s*-->\s*\d{2}:\d{2}:\d{2}),(\d{3})/g,
    '$1.$2$3.$4',
  );

  return converted.trimStart().startsWith('WEBVTT')
    ? converted
    : `WEBVTT\n\n${converted}\n`;
}

export class SyncEngine {
  /**
   * @param {object} options
   * @param {HTMLVideoElement} options.videoEl
   * @param {() => any} options.getSocket
   * @param {() => string | null} options.getRoomId
   * @param {(meta: object) => void} options.onFileLoaded
   * @param {(warning: { title: string }) => void} options.onCodecWarning
   * @param {(info: { rttMs: number | null, driftSec: number | null, nudging: boolean }) => void} options.onTelemetry
   * @param {(message: string, kind?: string) => void} options.onNotice
   * @param {(label: string) => void} options.onActionFlash
   */
  constructor({
    videoEl,
    getSocket,
    getRoomId,
    onFileLoaded,
    onCodecWarning,
    onTelemetry,
    onNotice,
    onActionFlash,
  }) {
    this.videoEl = videoEl;
    this.getSocket = getSocket;
    this.getRoomId = getRoomId;
    this.onFileLoaded = onFileLoaded;
    this.onCodecWarning = onCodecWarning;
    this.onTelemetry = onTelemetry;
    this.onNotice = onNotice;
    this.onActionFlash = onActionFlash;

    this.videoObjectUrl = null;
    this.subtitleObjectUrl = null;
    this.subtitleTrackEl = null;
    this.currentFile = null;
    this.hasFile = false;
    this.isMkvOrMov = false;
    this.codecCheckTimer = null;

    // Clock offset: serverNow ≈ Date.now() + serverOffset
    this.serverOffset = 0;
    this.bestRtt = null;
    this.lastRtt = null;
    this.lastDrift = null;

    // Anti-loop guards
    this.isRemoteUpdate = false;
    this.remoteSuppressUntil = 0;
    this.isNudgingRate = false;
    this.isLoadingNewFile = false;

    // Authoritative room playback state
    this.roomState = {
      isPlaying: false,
      anchorTime: 0,
      anchorServerTimestamp: Date.now(),
      playbackRate: 1,
      version: 0,
    };

    // Per-user manual A/V offset (-5s to +5s)
    this.manualOffset = 0;

    // Timers
    this.pingTimer = null;
    this.heartbeatTimer = null;
    this.nudgeTimer = null;

    this.#bindVideoEvents();
    this.#bindUnloadCleanup();
  }

  serverNow() {
    return Date.now() + this.serverOffset;
  }

  #suppressLocalEcho(durationMs = REMOTE_SUPPRESS_MS) {
    this.isRemoteUpdate = true;
    this.remoteSuppressUntil = Math.max(this.remoteSuppressUntil, performance.now() + durationMs);
    window.setTimeout(() => {
      if (performance.now() >= this.remoteSuppressUntil - 5) {
        this.isRemoteUpdate = false;
      }
    }, durationMs + 10);
  }

  #isSuppressed() {
    return this.isRemoteUpdate || this.isLoadingNewFile || performance.now() < this.remoteSuppressUntil;
  }

  #clampLocalTime(timeSec) {
    const safe = Math.max(0, Number.isFinite(timeSec) ? timeSec : 0);
    if (Number.isFinite(this.videoEl.duration) && this.videoEl.duration > 0) {
      return Math.min(this.videoEl.duration, safe);
    }
    return safe;
  }

  #toRoomTime(localTimeSec) {
    return Math.max(0, (Number.isFinite(localTimeSec) ? localTimeSec : 0) - this.manualOffset);
  }

  #toLocalTime(roomTimeSec) {
    return this.#clampLocalTime((Number.isFinite(roomTimeSec) ? roomTimeSec : 0) + this.manualOffset);
  }

  computeExpectedRoomTime() {
    const st = this.roomState;
    if (!st.isPlaying) return Math.max(0, st.anchorTime);
    const elapsedSec = Math.max(0, (this.serverNow() - st.anchorServerTimestamp) / 1000);
    return Math.max(0, st.anchorTime + elapsedSec * (st.playbackRate || 1));
  }

  // -------------------------------------------------------------------------
  // Lifecycle Timers & Clock Sync
  // -------------------------------------------------------------------------

  startTimers() {
    this.stopTimers();
    this.runClockSyncBurst();
    this.pingTimer = window.setInterval(() => this.pingClock(), CLOCK_PING_INTERVAL_MS);
    this.heartbeatTimer = window.setInterval(() => this.runDriftCheck(), HEARTBEAT_INTERVAL_MS);
  }

  stopTimers() {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    this.#stopNudgeMonitor();
  }

  async runClockSyncBurst() {
    this.bestRtt = null;
    for (let i = 0; i < 3; i++) {
      await this.pingClock(true);
      await new Promise((resolve) => setTimeout(resolve, 140));
    }
  }

  pingClock(preferBest = false) {
    const socket = this.getSocket();
    if (!socket || !socket.connected) return Promise.resolve();

    const clientSendTime = Date.now();
    return new Promise((resolve) => {
      socket.timeout(4000).emit('sync-ping', { clientSendTime }, (err, res) => {
        if (err || !res || !Number.isFinite(res.serverTime)) {
          resolve();
          return;
        }
        const clientRecvTime = Date.now();
        const rtt = Math.max(0, clientRecvTime - clientSendTime);
        const estimatedServerAtRecv = res.serverTime + rtt / 2;
        const measuredOffset = estimatedServerAtRecv - clientRecvTime;

        if (preferBest) {
          if (this.bestRtt === null || rtt < this.bestRtt) {
            this.bestRtt = rtt;
            this.serverOffset = measuredOffset;
          }
        } else if (this.lastRtt === null || rtt <= Math.max(120, this.lastRtt * 1.5)) {
          // Gentle NTP-style smoothing to avoid outlier spikes
          this.serverOffset = this.serverOffset * 0.7 + measuredOffset * 0.3;
        }

        this.lastRtt = rtt;
        this.#emitTelemetry();
        resolve();
      });
    });
  }

  #emitTelemetry() {
    this.onTelemetry({
      rttMs: this.lastRtt,
      driftSec: this.lastDrift,
      nudging: this.isNudgingRate,
    });
  }

  // -------------------------------------------------------------------------
  // Local File & Subtitle Management
  // -------------------------------------------------------------------------

  loadVideoFile(file) {
    if (!file) return;

    this.revokeVideoUrl();
    if (this.codecCheckTimer) {
      clearTimeout(this.codecCheckTimer);
      this.codecCheckTimer = null;
    }

    const lowerName = file.name.toLowerCase();
    this.isMkvOrMov = lowerName.endsWith('.mkv') || lowerName.endsWith('.mov');
    this.currentFile = file;
    this.hasFile = true;
    this.isLoadingNewFile = true;

    this.videoObjectUrl = URL.createObjectURL(file);
    this.videoEl.src = this.videoObjectUrl;
    this.videoEl.load();

    // Immediately report basic file metadata; duration will follow on loadedmetadata
    this.onFileLoaded({
      name: file.name,
      size: file.size,
      duration: null,
    });

    // Clear suppression safely after load event starts
    window.setTimeout(() => {
      this.isLoadingNewFile = false;
    }, 300);

    // Watch for silent decode failures on MKV/MOV files
    if (this.isMkvOrMov) {
      this.codecCheckTimer = window.setTimeout(() => {
        if (!this.hasFile) return;
        if (this.videoEl.error || (this.videoEl.readyState === 0) || (this.videoEl.readyState >= 1 && this.videoEl.videoWidth === 0)) {
          this.onCodecWarning({
            title: `${file.name} uses a codec or container your browser may not decode cleanly.`,
          });
        }
      }, 2800);
    }
  }

  async loadSubtitleFile(file) {
    if (!file) return null;
    const lowerName = file.name.toLowerCase();
    const rawText = await file.text();
    const vttText = lowerName.endsWith('.srt') ? srtToVtt(rawText) : rawText;

    this.clearSubtitle();
    const blob = new Blob([vttText], { type: 'text/vtt' });
    this.subtitleObjectUrl = URL.createObjectURL(blob);

    const track = document.createElement('track');
    track.kind = 'subtitles';
    track.label = file.name.replace(/\.(srt|vtt)$/i, '');
    track.srclang = 'en';
    track.src = this.subtitleObjectUrl;
    track.default = true;

    this.videoEl.appendChild(track);
    this.subtitleTrackEl = track;

    // Ensure subtitles activate immediately
    window.setTimeout(() => {
      if (track.track) {
        track.track.mode = 'showing';
      }
    }, 50);

    return file.name;
  }

  clearSubtitle() {
    if (this.subtitleTrackEl) {
      this.subtitleTrackEl.remove();
      this.subtitleTrackEl = null;
    }
    if (this.subtitleObjectUrl) {
      URL.revokeObjectURL(this.subtitleObjectUrl);
      this.subtitleObjectUrl = null;
    }
  }

  revokeVideoUrl() {
    if (this.videoObjectUrl) {
      URL.revokeObjectURL(this.videoObjectUrl);
      this.videoObjectUrl = null;
    }
  }

  cleanupAll() {
    this.stopTimers();
    if (this.codecCheckTimer) {
      clearTimeout(this.codecCheckTimer);
      this.codecCheckTimer = null;
    }
    this.clearSubtitle();
    this.revokeVideoUrl();
    this.hasFile = false;
    this.currentFile = null;
    this.videoEl.removeAttribute('src');
    this.videoEl.load();
  }

  #bindUnloadCleanup() {
    window.addEventListener('beforeunload', () => {
      this.revokeVideoUrl();
      if (this.subtitleObjectUrl) {
        URL.revokeObjectURL(this.subtitleObjectUrl);
      }
    });
  }

  // -------------------------------------------------------------------------
  // Video Element Event Listeners (Anti-Loop Guarded)
  // -------------------------------------------------------------------------

  #bindVideoEvents() {
    this.videoEl.addEventListener('loadedmetadata', () => {
      this.isLoadingNewFile = false;
      if (this.codecCheckTimer) {
        clearTimeout(this.codecCheckTimer);
        this.codecCheckTimer = null;
      }

      if (this.currentFile) {
        const duration = Number.isFinite(this.videoEl.duration) ? this.videoEl.duration : null;
        this.onFileLoaded({
          name: this.currentFile.name,
          size: this.currentFile.size,
          duration,
        });
      }

      if (this.videoEl.videoWidth === 0) {
        this.onCodecWarning({
          title: 'Video track could not be decoded (audio-only or unsupported codec).',
        });
      }

      // Immediately align with the room's current playback state
      this.applyRoomState(this.roomState, 'snapshot', true);
    });

    this.videoEl.addEventListener('error', () => {
      if (!this.hasFile) return;
      this.onCodecWarning({
        title: 'This browser could not play the selected video file format.',
      });
    });

    // If user clicks directly on native controls (or programmatic fallback)
    this.videoEl.addEventListener('play', () => {
      if (this.#isSuppressed() || !this.hasFile) return;
      this.#emitLocalControl('play');
    });

    this.videoEl.addEventListener('pause', () => {
      if (this.#isSuppressed() || !this.hasFile || this.videoEl.ended) return;
      this.#emitLocalControl('pause');
    });

    this.videoEl.addEventListener('ratechange', () => {
      if (this.#isSuppressed() || this.isNudgingRate || !this.hasFile) return;
      const newRate = this.videoEl.playbackRate;
      if (Math.abs(newRate - this.roomState.playbackRate) < 0.01) return;
      this.#emitLocalControl('ratechange', { playbackRate: newRate });
    });
  }

  // -------------------------------------------------------------------------
  // Explicit Local Controls (called by UI buttons, scrubber, shortcuts)
  // -------------------------------------------------------------------------

  togglePlayPause() {
    if (!this.hasFile) {
      this.onNotice('Load a local video file first.', 'warning');
      return;
    }
    if (this.videoEl.paused) {
      this.playLocal();
    } else {
      this.pauseLocal();
    }
  }

  playLocal() {
    if (!this.hasFile) {
      this.onNotice('Load a local video file first.', 'warning');
      return;
    }
    this.#restoreBaseRate();
    this.#suppressLocalEcho(300);
    const playPromise = this.videoEl.play();
    if (playPromise && typeof playPromise.catch === 'function') {
      playPromise.catch(() => {
        this.onNotice('Click play again to allow browser playback.', 'warning');
      });
    }
    this.#emitLocalControl('play');
    this.onActionFlash('Play');
  }

  pauseLocal() {
    if (!this.hasFile) return;
    this.#restoreBaseRate();
    this.#suppressLocalEcho(300);
    this.videoEl.pause();
    this.#emitLocalControl('pause');
    this.onActionFlash('Pause');
  }

  seekToLocal(targetLocalSec, showFlash = false) {
    if (!this.hasFile) {
      this.onNotice('Load a local video file first.', 'warning');
      return;
    }
    const clamped = this.#clampLocalTime(targetLocalSec);
    this.#restoreBaseRate();
    this.#suppressLocalEcho(450);
    this.videoEl.currentTime = clamped;
    this.#emitLocalControl('seek', { mediaTime: this.#toRoomTime(clamped) });
    if (showFlash) {
      this.onActionFlash(formatTime(clamped));
    }
  }

  seekBy(deltaSec) {
    if (!this.hasFile) return;
    const target = this.#clampLocalTime(this.videoEl.currentTime + deltaSec);
    this.seekToLocal(target, true);
  }

  setPlaybackRateLocal(rate) {
    const safeRate = Math.max(0.25, Math.min(4, Number(rate) || 1));
    this.#restoreBaseRate();
    this.#suppressLocalEcho(300);
    this.videoEl.playbackRate = safeRate;
    this.roomState.playbackRate = safeRate;
    this.#emitLocalControl('ratechange', { playbackRate: safeRate });
    this.onActionFlash(`${safeRate}×`);
  }

  setManualOffset(offsetSec) {
    const clamped = Math.max(-5, Math.min(5, Number(offsetSec) || 0));
    const delta = clamped - this.manualOffset;
    this.manualOffset = clamped;

    if (this.hasFile && this.videoEl.readyState >= 1 && Math.abs(delta) > 0.01) {
      this.#restoreBaseRate();
      this.#suppressLocalEcho(350);
      this.videoEl.currentTime = this.#clampLocalTime(this.videoEl.currentTime + delta);
    }
  }

  #emitLocalControl(action, overrides = {}) {
    const socket = this.getSocket();
    const roomId = this.getRoomId();
    const nowServer = this.serverNow();
    const mediaTime = overrides.mediaTime !== undefined
      ? overrides.mediaTime
      : this.#toRoomTime(this.videoEl.currentTime);
    const playbackRate = overrides.playbackRate !== undefined
      ? overrides.playbackRate
      : (this.isNudgingRate ? this.roomState.playbackRate : this.videoEl.playbackRate);
    const isPlaying = action === 'play'
      ? true
      : action === 'pause'
        ? false
        : !this.videoEl.paused;

    // Optimistically update local room state immediately
    this.roomState = {
      ...this.roomState,
      isPlaying,
      anchorTime: mediaTime,
      anchorServerTimestamp: nowServer,
      playbackRate,
      version: this.roomState.version + 1,
    };

    if (!socket || !socket.connected || !roomId) return;

    socket.emit(
      'playback-event',
      {
        roomId,
        action,
        mediaTime,
        playbackRate,
        isPlaying,
        clientTimestamp: Date.now(),
        version: this.roomState.version,
      },
      (ack) => {
        if (ack?.ok && ack.playback && ack.playback.version >= this.roomState.version) {
          this.roomState = {
            isPlaying: ack.playback.isPlaying,
            anchorTime: ack.playback.anchorTime,
            anchorServerTimestamp: ack.playback.anchorServerTimestamp,
            playbackRate: ack.playback.playbackRate,
            version: ack.playback.version,
          };
        }
      },
    );
  }

  // -------------------------------------------------------------------------
  // Applying Remote State & Soft Drift Correction
  // -------------------------------------------------------------------------

  applyRoomState(playback, action = 'update', forceSeek = false) {
    if (!playback) return;

    // Ignore stale updates with lower version unless it's a snapshot/reconnect
    if (
      action !== 'snapshot' &&
      Number.isFinite(playback.version) &&
      playback.version < this.roomState.version
    ) {
      return;
    }

    this.roomState = {
      isPlaying: Boolean(playback.isPlaying),
      anchorTime: Number.isFinite(playback.anchorTime) ? playback.anchorTime : 0,
      anchorServerTimestamp: Number.isFinite(playback.anchorServerTimestamp)
        ? playback.anchorServerTimestamp
        : this.serverNow(),
      playbackRate: Number.isFinite(playback.playbackRate) ? playback.playbackRate : 1,
      version: Number.isFinite(playback.version) ? playback.version : this.roomState.version,
    };

    if (!this.hasFile || this.videoEl.readyState < 1) return;

    const expectedRoom = this.computeExpectedRoomTime();
    const expectedLocal = this.#toLocalTime(expectedRoom);
    const drift = this.videoEl.currentTime - expectedLocal;

    this.#stopNudgeMonitor();
    this.#suppressLocalEcho(450);

    // Ensure base playback rate matches room
    if (Math.abs(this.videoEl.playbackRate - this.roomState.playbackRate) > 0.005) {
      this.videoEl.playbackRate = this.roomState.playbackRate;
    }

    if (forceSeek || action === 'seek' || action === 'snapshot' || Math.abs(drift) > 0.35) {
      this.videoEl.currentTime = expectedLocal;
      this.lastDrift = 0;
    }

    if (this.roomState.isPlaying) {
      if (this.videoEl.paused) {
        const p = this.videoEl.play();
        if (p && typeof p.catch === 'function') {
          p.catch(() => {
            this.onNotice('Browser blocked autoplay — press Play to join sync.', 'warning');
          });
        }
      }
      if (action === 'play') this.onActionFlash(`${playback.sourceName || 'Room'} played`);
    } else {
      if (!this.videoEl.paused) {
        this.videoEl.pause();
      }
      if (action === 'pause') this.onActionFlash(`${playback.sourceName || 'Room'} paused`);
    }

    this.#emitTelemetry();
  }

  runDriftCheck() {
    if (!this.hasFile || !this.roomState.isPlaying) {
      if (this.isNudgingRate) this.#restoreBaseRate();
      return;
    }
    if (this.videoEl.paused || this.videoEl.seeking || this.videoEl.readyState < 2 || this.#isSuppressed()) {
      return;
    }

    const expectedLocal = this.#toLocalTime(this.computeExpectedRoomTime());
    const drift = this.videoEl.currentTime - expectedLocal; // >0 means local is ahead
    const absDrift = Math.abs(drift);
    this.lastDrift = drift;

    if (absDrift > HARD_SEEK_THRESHOLD_SEC) {
      this.#restoreBaseRate();
      this.#suppressLocalEcho(400);
      this.videoEl.currentTime = expectedLocal;
      this.lastDrift = 0;
      this.#emitTelemetry();
      return;
    }

    if (absDrift >= SOFT_DRIFT_MIN_SEC) {
      const base = this.roomState.playbackRate || 1;
      const targetRate = drift > 0 ? base * NUDGE_FACTOR_SLOW : base * NUDGE_FACTOR_FAST;
      this.isNudgingRate = true;
      this.videoEl.playbackRate = targetRate;
      this.#startNudgeMonitor();
    } else if (this.isNudgingRate && absDrift <= SOFT_DRIFT_RELEASE_SEC) {
      this.#restoreBaseRate();
    }

    this.#emitTelemetry();
  }

  #startNudgeMonitor() {
    if (this.nudgeTimer) return;
    this.nudgeTimer = window.setInterval(() => {
      if (!this.hasFile || !this.roomState.isPlaying || this.videoEl.paused) {
        this.#restoreBaseRate();
        return;
      }
      const expectedLocal = this.#toLocalTime(this.computeExpectedRoomTime());
      const drift = this.videoEl.currentTime - expectedLocal;
      this.lastDrift = drift;
      if (Math.abs(drift) <= SOFT_DRIFT_RELEASE_SEC) {
        this.#restoreBaseRate();
      }
      this.#emitTelemetry();
    }, NUDGE_CHECK_INTERVAL_MS);
  }

  #stopNudgeMonitor() {
    if (this.nudgeTimer) {
      clearInterval(this.nudgeTimer);
      this.nudgeTimer = null;
    }
  }

  #restoreBaseRate() {
    this.#stopNudgeMonitor();
    if (this.isNudgingRate) {
      const base = this.roomState.playbackRate || 1;
      this.isNudgingRate = false;
      this.#suppressLocalEcho(150);
      this.videoEl.playbackRate = base;
    }
  }
}
