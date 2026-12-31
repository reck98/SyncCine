/**
 * SyncCine — WebRTC Mesh Call Manager (Perfect Negotiation Pattern)
 * Supports 1:1 and small-group mesh (up to 4 peers) with trickle ICE queuing,
 * independent per-peer voice volume, and graceful permission fallbacks.
 */

const DEFAULT_ICE_SERVERS = [
  { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] },
];

export class WebRTCManager {
  /**
   * @param {object} options
   * @param {() => any} options.getSocket
   * @param {() => string | null} options.getSelfId
   * @param {() => string} options.getSelfName
   * @param {(state: object) => void} options.onStateChange
   * @param {(msg: string | null) => void} options.onNotice
   */
  constructor({ getSocket, getSelfId, getSelfName, onStateChange, onNotice }) {
    this.getSocket = getSocket;
    this.getSelfId = getSelfId;
    this.getSelfName = getSelfName;
    this.onStateChange = onStateChange;
    this.onNotice = onNotice;

    this.iceServers = DEFAULT_ICE_SERVERS;
    this.inCall = false;
    this.localStream = null;
    this.camOn = false;
    this.micOn = false;
    this.hasVideoTrack = false;
    this.hasAudioTrack = false;

    /** @type {Map<string, object>} */
    this.peers = new Map();
    /** @type {Map<string, number>} */
    this.peerVolumes = new Map();
  }

  async fetchIceConfig() {
    try {
      const res = await fetch('/api/ice-config', { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (Array.isArray(data.iceServers) && data.iceServers.length > 0) {
        this.iceServers = data.iceServers;
      }
    } catch (err) {
      console.warn('[webrtc] Falling back to default STUN server:', err.message);
      this.iceServers = DEFAULT_ICE_SERVERS;
    }
  }

  async joinCall() {
    if (this.inCall) return;
    await this.fetchIceConfig();

    const baseAudioConstraints = {
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
    };

    let notice = null;
    try {
      this.localStream = await navigator.mediaDevices.getUserMedia({
        audio: baseAudioConstraints,
        video: {
          width: { ideal: 640 },
          height: { ideal: 360 },
          frameRate: { ideal: 24, max: 30 },
        },
      });
    } catch (videoErr) {
      console.warn('[webrtc] Video+audio unavailable, trying audio-only:', videoErr.name);
      try {
        this.localStream = await navigator.mediaDevices.getUserMedia({
          audio: baseAudioConstraints,
          video: false,
        });
        notice = 'Camera unavailable or denied — joined with microphone only.';
      } catch (audioErr) {
        console.warn('[webrtc] Audio unavailable, joining listen-only:', audioErr.name);
        this.localStream = new MediaStream();
        notice = 'Camera & mic unavailable — joined as listen-only. You can still see and hear peers.';
      }
    }

    this.hasAudioTrack = this.localStream.getAudioTracks().length > 0;
    this.hasVideoTrack = this.localStream.getVideoTracks().length > 0;
    this.micOn = this.hasAudioTrack;
    this.camOn = this.hasVideoTrack;
    this.inCall = true;

    this.onNotice(notice);

    const socket = this.getSocket();
    if (!socket || !socket.connected) {
      this.#notify();
      return;
    }

    socket.emit('call-join', { camOn: this.camOn, micOn: this.micOn }, (ack) => {
      if (!ack?.ok) {
        this.onNotice(ack?.error || 'Could not join call.');
        return;
      }
      if (Array.isArray(ack.peers)) {
        for (const p of ack.peers) {
          this.#ensurePeer(p.socketId, p.displayName, p.camOn, p.micOn, true);
        }
      }
      this.#notify();
    });

    this.#notify();
  }

  leaveCall(notifyServer = true) {
    if (!this.inCall && this.peers.size === 0 && !this.localStream) return;

    this.inCall = false;
    this.camOn = false;
    this.micOn = false;
    this.hasVideoTrack = false;
    this.hasAudioTrack = false;

    for (const [peerId] of Array.from(this.peers.entries())) {
      this.#destroyPeer(peerId);
    }

    if (this.localStream) {
      for (const track of this.localStream.getTracks()) {
        track.stop();
      }
      this.localStream = null;
    }

    if (notifyServer) {
      const socket = this.getSocket();
      if (socket && socket.connected) {
        socket.emit('call-leave');
      }
    }

    this.onNotice(null);
    this.#notify();
  }

  toggleMic() {
    if (!this.inCall) return;
    if (!this.hasAudioTrack || !this.localStream) {
      this.onNotice('No microphone track available.');
      return;
    }
    this.micOn = !this.micOn;
    for (const track of this.localStream.getAudioTracks()) {
      track.enabled = this.micOn;
    }
    this.#emitMediaState();
    this.#notify();
  }

  toggleCam() {
    if (!this.inCall) return;
    if (!this.hasVideoTrack || !this.localStream) {
      this.onNotice('No camera track available.');
      return;
    }
    this.camOn = !this.camOn;
    for (const track of this.localStream.getVideoTracks()) {
      track.enabled = this.camOn;
    }
    this.#emitMediaState();
    this.#notify();
  }

  setPeerVolume(peerId, volume) {
    const clamped = Math.max(0, Math.min(1, Number(volume)));
    this.peerVolumes.set(peerId, clamped);
    const peer = this.peers.get(peerId);
    if (peer) {
      peer.volume = clamped;
    }
  }

  #emitMediaState() {
    const socket = this.getSocket();
    if (socket && socket.connected) {
      socket.emit('call-media-state', { camOn: this.camOn, micOn: this.micOn });
    }
  }

  // -------------------------------------------------------------------------
  // Socket Signaling Handlers
  // -------------------------------------------------------------------------

  handlePeerJoined({ socketId, displayName, camOn, micOn }) {
    if (!this.inCall || !socketId || socketId === this.getSelfId()) return;
    this.#ensurePeer(socketId, displayName, camOn, micOn, true);
    this.#notify();
  }

  handlePeerLeft({ socketId }) {
    if (!socketId) return;
    this.#destroyPeer(socketId);
    this.#notify();
  }

  handlePeerMediaState({ socketId, camOn, micOn }) {
    const peer = this.peers.get(socketId);
    if (!peer) return;
    peer.camOn = Boolean(camOn);
    peer.micOn = Boolean(micOn);
    this.#notify();
  }

  async handleSignal({ fromId, description, candidate }) {
    if (!this.inCall || !fromId || fromId === this.getSelfId()) return;

    const peer = this.#ensurePeer(fromId, 'Guest', false, false, false);
    const pc = peer.pc;

    try {
      if (description) {
        const readyForOffer =
          !peer.makingOffer &&
          (pc.signalingState === 'stable' || peer.isSettingRemoteAnswerPending);
        const offerCollision = description.type === 'offer' && !readyForOffer;

        peer.ignoreOffer = !peer.polite && offerCollision;
        if (peer.ignoreOffer) return;

        peer.isSettingRemoteAnswerPending = description.type === 'answer';
        await pc.setRemoteDescription(description);
        peer.isSettingRemoteAnswerPending = false;

        await this.#flushIceQueue(peer);

        if (description.type === 'offer') {
          await pc.setLocalDescription();
          this.#emitSignal(fromId, { description: pc.localDescription });
        }
      } else if (candidate) {
        if (!pc.remoteDescription) {
          peer.iceQueue.push(candidate);
          return;
        }
        try {
          await pc.addIceCandidate(candidate);
        } catch (err) {
          if (!peer.ignoreOffer) {
            console.warn('[webrtc] addIceCandidate error:', err.message);
          }
        }
      }
    } catch (err) {
      console.error('[webrtc] Signaling error with peer', fromId, err);
    }
  }

  syncPeerNames(participants) {
    let changed = false;
    for (const p of participants) {
      const peer = this.peers.get(p.socketId);
      if (peer && peer.displayName !== p.displayName) {
        peer.displayName = p.displayName;
        changed = true;
      }
    }
    if (changed) this.#notify();
  }

  // -------------------------------------------------------------------------
  // RTCPeerConnection Lifecycle
  // -------------------------------------------------------------------------

  #isPolite(remoteId) {
    const selfId = this.getSelfId() || '';
    return selfId.localeCompare(remoteId) < 0;
  }

  #ensurePeer(remoteId, displayName, camOn, micOn, addLocalTracks = true) {
    const existing = this.peers.get(remoteId);
    if (existing) {
      if (displayName && displayName !== 'Guest') existing.displayName = displayName;
      if (typeof camOn === 'boolean') existing.camOn = camOn;
      if (typeof micOn === 'boolean') existing.micOn = micOn;
      return existing;
    }

    const pc = new RTCPeerConnection({ iceServers: this.iceServers });
    const peer = {
      socketId: remoteId,
      displayName: displayName || 'Peer',
      camOn: Boolean(camOn),
      micOn: Boolean(micOn),
      pc,
      polite: this.#isPolite(remoteId),
      makingOffer: false,
      ignoreOffer: false,
      isSettingRemoteAnswerPending: false,
      iceQueue: [],
      remoteStream: new MediaStream(),
      connectionState: 'connecting',
      volume: this.peerVolumes.has(remoteId) ? this.peerVolumes.get(remoteId) : 1,
    };

    this.peers.set(remoteId, peer);

    // Attach local tracks (if any) so negotiation starts automatically
    if (addLocalTracks && this.localStream) {
      for (const track of this.localStream.getTracks()) {
        pc.addTrack(track, this.localStream);
      }
      // If listen-only (no local tracks), explicitly add recvonly transceivers
      if (this.localStream.getTracks().length === 0) {
        pc.addTransceiver('audio', { direction: 'recvonly' });
        pc.addTransceiver('video', { direction: 'recvonly' });
      }
    }

    pc.onnegotiationneeded = async () => {
      try {
        peer.makingOffer = true;
        await pc.setLocalDescription();
        this.#emitSignal(remoteId, { description: pc.localDescription });
      } catch (err) {
        console.error('[webrtc] negotiationneeded error:', err);
      } finally {
        peer.makingOffer = false;
      }
    };

    pc.onicecandidate = ({ candidate }) => {
      if (candidate) {
        this.#emitSignal(remoteId, { candidate });
      }
    };

    pc.ontrack = ({ track, streams }) => {
      if (streams && streams[0]) {
        peer.remoteStream = streams[0];
      } else {
        const alreadyHas = peer.remoteStream.getTracks().some((t) => t.id === track.id);
        if (!alreadyHas) {
          peer.remoteStream.addTrack(track);
        }
      }
      track.onunmute = () => this.#notify();
      this.#notify();
    };

    pc.onconnectionstatechange = () => {
      peer.connectionState = pc.connectionState || 'connecting';
      if (pc.connectionState === 'failed') {
        try {
          pc.restartIce();
        } catch {
          // ignore
        }
      }
      this.#notify();
    };

    pc.oniceconnectionstatechange = () => {
      if (pc.iceConnectionState === 'failed') {
        try {
          pc.restartIce();
        } catch {
          // ignore
        }
      }
    };

    return peer;
  }

  async #flushIceQueue(peer) {
    while (peer.iceQueue.length > 0) {
      const candidate = peer.iceQueue.shift();
      try {
        await peer.pc.addIceCandidate(candidate);
      } catch (err) {
        console.warn('[webrtc] Failed to flush queued ICE candidate:', err.message);
      }
    }
  }

  #emitSignal(targetId, payload) {
    const socket = this.getSocket();
    if (!socket || !socket.connected) return;
    socket.emit('webrtc-signal', { targetId, ...payload });
  }

  #destroyPeer(peerId) {
    const peer = this.peers.get(peerId);
    if (!peer) return;
    try {
      peer.pc.onnegotiationneeded = null;
      peer.pc.onicecandidate = null;
      peer.pc.ontrack = null;
      peer.pc.onconnectionstatechange = null;
      peer.pc.oniceconnectionstatechange = null;
      peer.pc.close();
    } catch {
      // ignore close errors
    }
    this.peers.delete(peerId);
  }

  getSnapshot() {
    return {
      inCall: this.inCall,
      camOn: this.camOn,
      micOn: this.micOn,
      hasVideoTrack: this.hasVideoTrack,
      hasAudioTrack: this.hasAudioTrack,
      localStream: this.localStream,
      selfName: this.getSelfName(),
      peers: Array.from(this.peers.values()).map((p) => ({
        socketId: p.socketId,
        displayName: p.displayName,
        camOn: p.camOn,
        micOn: p.micOn,
        stream: p.remoteStream,
        connectionState: p.connectionState,
        volume: p.volume,
      })),
    };
  }

  #notify() {
    this.onStateChange(this.getSnapshot());
  }
}
