// WebRTC Mesh Manager (Kamera & Mikrofon Terpisah) untuk CoratCoret
(function initWebRTCModule(global) {
  class WebRTCManager {
    constructor({ socket, iceServers, onLocalMediaChange, onRemoteStreamChange, onError }) {
      this.socket = socket;
      this.iceServers = iceServers || [
        { urls: 'stun:stun.l.google.com:19302' },
        { urls: 'stun:stun1.l.google.com:19302' }
      ];
      this.onLocalMediaChange = onLocalMediaChange || (() => {});
      this.onRemoteStreamChange = onRemoteStreamChange || (() => {});
      this.onError = onError || (() => {});

      this.roomCode = null;
      this.selfUserId = null;
      this.audioLocked = false;
      this.camOn = false;
      this.micOn = false;

      this.localStream = new MediaStream();
      this.localVideoTrack = null;
      this.localAudioTrack = null;

      // Map<userId, { pc, remoteStream, pendingCandidates, audioTransceiver, videoTransceiver }>
      this.peers = new Map();
      // Map<userId, HTMLVideoElement> elemen media utama untuk output suara lawan bicara
      this.remoteMediaElements = new Map();
      // Map<userId, Set<HTMLVideoElement>> elemen video tambahan (mis. overlay sesi obrolan)
      this.extraVideoElements = new Map();
      this.localVideoElements = new Set();

      this._bindSocketSignaling();
    }

    setContext({ roomCode, userId }) {
      this.roomCode = roomCode;
      this.selfUserId = userId;
    }

    _bindSocketSignaling() {
      this.socket.on('webrtc:peer-ready', ({ userId }) => {
        if (!userId || userId === this.selfUserId) return;
        this._connectToPeer(userId, true);
      });

      this.socket.on('webrtc:peer-left', ({ userId }) => {
        if (!userId) return;
        this.closePeer(userId);
      });

      this.socket.on('webrtc:offer', async ({ fromUserId, sdp }) => {
        if (!fromUserId || !sdp) return;
        try {
          const entry = this._ensurePeer(fromUserId);
          await entry.pc.setRemoteDescription(new RTCSessionDescription(sdp));
          await this._flushIceCandidates(entry);

          const answer = await entry.pc.createAnswer();
          await entry.pc.setLocalDescription(answer);
          this.socket.emit('webrtc:answer', {
            roomCode: this.roomCode,
            fromUserId: this.selfUserId,
            toUserId: fromUserId,
            sdp: entry.pc.localDescription
          });
        } catch (err) {
          console.error('[WebRTC] Gagal memproses offer:', err);
        }
      });

      this.socket.on('webrtc:answer', async ({ fromUserId, sdp }) => {
        if (!fromUserId || !sdp) return;
        const entry = this.peers.get(fromUserId);
        if (!entry) return;
        try {
          if (entry.pc.signalingState !== 'stable') {
            await entry.pc.setRemoteDescription(new RTCSessionDescription(sdp));
            await this._flushIceCandidates(entry);
          }
        } catch (err) {
          console.error('[WebRTC] Gagal memproses answer:', err);
        }
      });

      this.socket.on('webrtc:ice-candidate', async ({ fromUserId, candidate }) => {
        if (!fromUserId || !candidate) return;
        const entry = this._ensurePeer(fromUserId);
        try {
          if (entry.pc.remoteDescription && entry.pc.remoteDescription.type) {
            await entry.pc.addIceCandidate(new RTCIceCandidate(candidate));
          } else {
            entry.pendingCandidates.push(candidate);
          }
        } catch (err) {
          console.error('[WebRTC] Gagal menambah ICE candidate:', err);
        }
      });
    }

    async _flushIceCandidates(entry) {
      while (entry.pendingCandidates.length > 0) {
        const candidate = entry.pendingCandidates.shift();
        try {
          await entry.pc.addIceCandidate(new RTCIceCandidate(candidate));
        } catch (err) {
          console.warn('[WebRTC] ICE candidate flush warning:', err);
        }
      }
    }

    _ensurePeer(peerUserId) {
      if (this.peers.has(peerUserId)) {
        return this.peers.get(peerUserId);
      }

      const pc = new RTCPeerConnection({ iceServers: this.iceServers });
      const remoteStream = new MediaStream();

      let audioTransceiver;
      let videoTransceiver;

      if (this.localAudioTrack) {
        audioTransceiver = pc.addTransceiver(this.localAudioTrack, {
          direction: 'sendrecv',
          streams: [this.localStream]
        });
      } else {
        audioTransceiver = pc.addTransceiver('audio', { direction: 'sendrecv' });
      }

      if (this.localVideoTrack) {
        videoTransceiver = pc.addTransceiver(this.localVideoTrack, {
          direction: 'sendrecv',
          streams: [this.localStream]
        });
      } else {
        videoTransceiver = pc.addTransceiver('video', { direction: 'sendrecv' });
      }

      const entry = {
        pc,
        remoteStream,
        pendingCandidates: [],
        audioTransceiver,
        videoTransceiver
      };

      pc.ontrack = (event) => {
        const track = event.track;
        const existing = remoteStream.getTracks().find((t) => t.id === track.id);
        if (!existing) {
          remoteStream.addTrack(track);
        }
        this._refreshRemoteElements(peerUserId);
        this.onRemoteStreamChange(peerUserId, remoteStream);
      };

      pc.onicecandidate = (event) => {
        if (event.candidate && this.roomCode && this.selfUserId) {
          this.socket.emit('webrtc:ice-candidate', {
            roomCode: this.roomCode,
            fromUserId: this.selfUserId,
            toUserId: peerUserId,
            candidate: event.candidate
          });
        }
      };

      pc.onconnectionstatechange = () => {
        if (pc.connectionState === 'failed') {
          if (this.selfUserId && this.selfUserId < peerUserId) {
            this._initiateOffer(peerUserId, true);
          }
        }
      };

      this.peers.set(peerUserId, entry);
      this._refreshRemoteElements(peerUserId);
      return entry;
    }

    async _initiateOffer(peerUserId, iceRestart = false) {
      const entry = this._ensurePeer(peerUserId);
      if (entry.pc.signalingState !== 'stable') return;
      try {
        const offer = await entry.pc.createOffer({ iceRestart });
        await entry.pc.setLocalDescription(offer);
        this.socket.emit('webrtc:offer', {
          roomCode: this.roomCode,
          fromUserId: this.selfUserId,
          toUserId: peerUserId,
          sdp: entry.pc.localDescription
        });
      } catch (err) {
        console.error('[WebRTC] Gagal membuat offer:', err);
      }
    }

    _connectToPeer(peerUserId, forceIfSmaller = false) {
      if (!this.selfUserId || peerUserId === this.selfUserId) return;
      const alreadyExists = this.peers.has(peerUserId);
      this._ensurePeer(peerUserId);

      // Aturan deterministik agar tidak terjadi bentrok offer (glare)
      if (this.selfUserId < peerUserId && (!alreadyExists || forceIfSmaller)) {
        this._initiateOffer(peerUserId, false);
      }
    }

    syncPeers(connectedUserIds) {
      if (!this.selfUserId) return;
      const activeSet = new Set(connectedUserIds.filter((id) => id && id !== this.selfUserId));

      for (const existingId of [...this.peers.keys()]) {
        if (!activeSet.has(existingId)) {
          this.closePeer(existingId);
        }
      }

      for (const peerId of activeSet) {
        this._connectToPeer(peerId, false);
      }
    }

    closePeer(peerUserId) {
      const entry = this.peers.get(peerUserId);
      if (entry) {
        try {
          entry.pc.close();
        } catch (_) {}
        this.peers.delete(peerUserId);
      }
      this.remoteMediaElements.delete(peerUserId);
      this.extraVideoElements.delete(peerUserId);
    }

    closeAllPeers() {
      for (const peerId of [...this.peers.keys()]) {
        this.closePeer(peerId);
      }
    }

    async _replaceTrackOnPeers(kind, newTrack) {
      for (const entry of this.peers.values()) {
        const transceiver = kind === 'audio' ? entry.audioTransceiver : entry.videoTransceiver;
        if (transceiver && transceiver.sender) {
          try {
            await transceiver.sender.replaceTrack(newTrack || null);
          } catch (err) {
            console.warn(`[WebRTC] replaceTrack(${kind}) gagal:`, err);
          }
        }
      }
    }

    async setCameraEnabled(enable) {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        this.onError('Browser tidak mendukung akses kamera.');
        return false;
      }

      if (enable) {
        try {
          if (!this.localVideoTrack || this.localVideoTrack.readyState === 'ended') {
            const stream = await navigator.mediaDevices.getUserMedia({
              video: { width: { ideal: 640 }, height: { ideal: 360 }, facingMode: 'user' },
              audio: false
            });
            const track = stream.getVideoTracks()[0];
            if (!track) throw new Error('Track video tidak ditemukan.');
            this.localVideoTrack = track;
            this.localStream.getVideoTracks().forEach((t) => this.localStream.removeTrack(t));
            this.localStream.addTrack(track);
            await this._replaceTrackOnPeers('video', track);
          }
          this.localVideoTrack.enabled = true;
          this.camOn = true;
        } catch (err) {
          this.camOn = false;
          this.onError('Izin kamera ditolak atau perangkat kamera tidak tersedia.');
          return false;
        }
      } else {
        if (this.localVideoTrack) {
          this.localVideoTrack.enabled = false;
          this.localVideoTrack.stop();
          this.localStream.removeTrack(this.localVideoTrack);
          this.localVideoTrack = null;
          await this._replaceTrackOnPeers('video', null);
        }
        this.camOn = false;
      }

      this._refreshLocalElements();
      this.onLocalMediaChange({ camOn: this.camOn, micOn: this.micOn });
      return this.camOn;
    }

    async setMicEnabled(enable) {
      if (this.audioLocked && enable) {
        this.micOn = false;
        if (this.localAudioTrack) {
          this.localAudioTrack.enabled = false;
        }
        this.onError('Audio terkunci selama fase menggambar.');
        return false;
      }

      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        this.onError('Browser tidak mendukung akses mikrofon.');
        return false;
      }

      if (enable) {
        try {
          if (!this.localAudioTrack || this.localAudioTrack.readyState === 'ended') {
            const stream = await navigator.mediaDevices.getUserMedia({
              audio: {
                echoCancellation: true,
                noiseSuppression: true,
                autoGainControl: true
              },
              video: false
            });
            const track = stream.getAudioTracks()[0];
            if (!track) throw new Error('Track audio tidak ditemukan.');
            this.localAudioTrack = track;
            this.localStream.getAudioTracks().forEach((t) => this.localStream.removeTrack(t));
            this.localStream.addTrack(track);
            await this._replaceTrackOnPeers('audio', track);
          }
          this.localAudioTrack.enabled = true;
          this.micOn = true;
        } catch (err) {
          this.micOn = false;
          this.onError('Izin mikrofon ditolak atau perangkat mikrofon tidak tersedia.');
          return false;
        }
      } else {
        if (this.localAudioTrack) {
          this.localAudioTrack.enabled = false;
        }
        this.micOn = false;
      }

      this.onLocalMediaChange({ camOn: this.camOn, micOn: this.micOn });
      return this.micOn;
    }

    // Penguncian & Pembukaan Audio Otomatis (Mute & Deafen)
    setAudioLocked(locked) {
      this.audioLocked = Boolean(locked);

      if (this.audioLocked) {
        if (this.localAudioTrack) {
          this.localAudioTrack.enabled = false;
        }
        this.micOn = false;
      }

      // Bisukan / buka seluruh output suara lawan bicara secara serentak
      for (const remoteMediaElement of this.remoteMediaElements.values()) {
        remoteMediaElement.muted = this.audioLocked;
        if (!this.audioLocked && remoteMediaElement.paused) {
          remoteMediaElement.play().catch(() => {});
        }
      }

      this.onLocalMediaChange({ camOn: this.camOn, micOn: this.micOn, audioLocked: this.audioLocked });
    }

    bindLocalVideo(videoEl) {
      if (!videoEl) return;
      this.localVideoElements.add(videoEl);
      videoEl.srcObject = this.localStream;
      videoEl.muted = true;
      videoEl.playsInline = true;
      videoEl.autoplay = true;
      videoEl.classList.add('mirror-video');
      videoEl.play().catch(() => {});
    }

    bindRemoteVideo(userId, videoEl, { primary = true } = {}) {
      if (!videoEl || !userId) return;
      const entry = this._ensurePeer(userId);

      if (primary) {
        this.remoteMediaElements.set(userId, videoEl);
        videoEl.srcObject = entry.remoteStream;
        videoEl.muted = this.audioLocked;
      } else {
        if (!this.extraVideoElements.has(userId)) {
          this.extraVideoElements.set(userId, new Set());
        }
        this.extraVideoElements.get(userId).add(videoEl);
        // Video-only stream di overlay agar suara tidak bergema ganda
        videoEl.srcObject = new MediaStream(entry.remoteStream.getVideoTracks());
        videoEl.muted = true;
      }

      videoEl.playsInline = true;
      videoEl.autoplay = true;
      videoEl.play().catch(() => {});
    }

    _refreshLocalElements() {
      for (const el of this.localVideoElements) {
        if (el.srcObject !== this.localStream) {
          el.srcObject = this.localStream;
        }
        el.muted = true;
        el.play().catch(() => {});
      }
    }

    _refreshRemoteElements(userId) {
      const entry = this.peers.get(userId);
      if (!entry) return;

      const primaryEl = this.remoteMediaElements.get(userId);
      if (primaryEl) {
        if (primaryEl.srcObject !== entry.remoteStream) {
          primaryEl.srcObject = entry.remoteStream;
        }
        primaryEl.muted = this.audioLocked;
        primaryEl.play().catch(() => {});
      }

      const extras = this.extraVideoElements.get(userId);
      if (extras) {
        for (const el of extras) {
          el.srcObject = new MediaStream(entry.remoteStream.getVideoTracks());
          el.muted = true;
          el.play().catch(() => {});
        }
      }
    }

    stopAllLocalMedia() {
      if (this.localVideoTrack) {
        this.localVideoTrack.stop();
        this.localVideoTrack = null;
      }
      if (this.localAudioTrack) {
        this.localAudioTrack.stop();
        this.localAudioTrack = null;
      }
      this.localStream = new MediaStream();
      this.camOn = false;
      this.micOn = false;
    }
  }

  global.CoratCoretWebRTC = WebRTCManager;
})(window);
