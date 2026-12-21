import { RoomLink } from './RoomLink';
import type { DataConnection, MediaConnection } from 'peerjs';
import { computeLivePlaybackState } from '../config';
import type { Participant, PlaybackState, ChatMessage, SignalingMessage } from '../types';

export interface RoomCallbacks {
  onParticipantJoined: (p: Participant) => void;
  onParticipantLeft: (pId: string, name?: string) => void;
  onParticipantUpdated: (p: Participant) => void;
  onPlaybackSync: (state: PlaybackState) => void;
  onChatMessage: (msg: ChatMessage) => void;
  onHostTransferred: (newHostId: string) => void;
  onKicked: () => void;
  onError: (err: string) => void;
  onConnectionStatusChange: (status: 'connecting' | 'connected' | 'disconnected' | 'reconnecting') => void;
  onLatencyChange?: (ms: number | null) => void;
  onChannelAvailability?: (available: boolean) => void;
  onIncomingStream: (stream: MediaStream, senderId: string, isScreenShare: boolean) => void;
  onStreamStopped?: (senderId: string, isScreenShare: boolean) => void;
  onActiveStreamerChanged?: (streamerId: string | null, streamerName?: string) => void;
}

export class RoomManager {
  private link: RoomLink | null = null;
  private owner = false;
  public myId: string = '';
  public roomId: string = '';
  public isHost: boolean = false;
  public myProfile: Participant;
  private mediaCalls: Map<string, MediaConnection> = new Map();
  private callbacks: RoomCallbacks;
  private bitrateTimer?: ReturnType<typeof setTimeout>;
  private streamRecoveryTimers: Array<ReturnType<typeof setTimeout>> = [];
  private activeLocalStream: MediaStream | null = null;
  private activeVoiceStream: MediaStream | null = null;
  private isScreenSharing: boolean = false;
  private hasRemoteScreenStream: boolean = false;
  private activeStreamerId: string | null = null;
  private activeStreamerName: string = '';
  private messageCounters: Map<string, { count: number; resetTime: number }> = new Map();
  private currentHostId: string = '';
  private participantsMap: Map<string, Participant> = new Map();
  private lastPlaybackState: PlaybackState | null = null;

  private freshIce: boolean;
  constructor(myProfile: Participant, callbacks: RoomCallbacks, freshIce = false) {
    this.freshIce = freshIce;
    this.myProfile = myProfile;
    this.callbacks = callbacks;
  }

  private getTargetPeerIds(): string[] {
    return Array.from(this.participantsMap.keys()).filter((id) => id !== this.myId);
  }

  private packet(type: SignalingMessage['type'], payload: unknown): SignalingMessage {
    return { type, payload, roomId: this.roomId, senderId: this.myId, timestamp: Date.now() };
  }

  private clearStreamRecoveryTimers() {
    this.streamRecoveryTimers.forEach((t) => clearTimeout(t));
    this.streamRecoveryTimers = [];
  }

  private scheduleStreamRecovery() {
    this.clearStreamRecoveryTimers();
    if (!this.activeStreamerId || this.activeStreamerId === this.myId) return;

    const delays = [3500, 9000, 19000];
    delays.forEach((delay) => {
      const timer = setTimeout(() => {
        if (
          !this.hasRemoteScreenStream &&
          !this.isScreenSharing &&
          this.activeStreamerId &&
          this.activeStreamerId !== this.myId
        ) {
          this.requestScreenStream();
        }
      }, delay);
      this.streamRecoveryTimers.push(timer);
    });
  }

  public initHost(roomCode: string) {
    return this.connect(roomCode, true);
  }
  public joinRoom(roomCode: string) {
    return this.connect(roomCode, false);
  }
  public retryConnection() {
    this.link?.retryNow();
  }

  private connect(roomCode: string, owner: boolean): Promise<string> {
    this.roomId = roomCode.toUpperCase();
    this.owner = this.isHost = owner;
    this.currentHostId = 'syncwave-room-' + this.roomId;
    this.link = new RoomLink({
      owner,
      room: this.roomId,
      freshIce: this.freshIce,
      profile: () => this.myProfile,
      onIdentity: (id) => {
        this.myId = id;
        this.myProfile = { ...this.myProfile, id };
        this.participantsMap.set(id, this.myProfile);
      },
      onStatus: (status) => {
        this.callbacks.onConnectionStatusChange(status);
        this.notifyChannels();
      },
      onLatency: (ms) => this.callbacks.onLatencyChange?.(ms),
      onData: (message, conn) => this.handleMessage(message, conn),
      onLeave: (id) => {
        this.notifyChannels();
        this.removeParticipant(id);
        this.broadcast(this.packet('participant_left', { participantId: id }));
        if (this.currentHostId === id) this.changeHost(this.myId);
      },
      onCall: (call) => {
        // Voice and screen are separate one-way calls. Never answer with a microphone.
        if (!this.participantsMap.has(call.peer)) {
          call.close();
          return;
        }
        this.handleIncomingMediaCall(call);
        call.answer();
      },
    });
    return this.link.start();
  }

  private notifyChannels() {
    const live = this.link && Array.from(this.link.connections.values()).some((ch) => ch.open);
    this.callbacks.onChannelAvailability?.(navigator.onLine !== false && Boolean(live));
  }

  private removeParticipant(id: string) {
    const leaving = this.participantsMap.get(id);
    if (!leaving) return;
    this.participantsMap.delete(id);
    this.messageCounters.delete(id);
    this.balanceScreenVideo();
    this.mediaCalls.forEach((call) => {
      if (call.peer === id) call.close();
    });
    if (this.activeStreamerId === id) this.clearRemoteScreen(id);
    this.callbacks.onParticipantLeft(id, leaving.name);
  }

  private clearRemoteScreen(id: string) {
    this.activeStreamerId = null;
    this.activeStreamerName = '';
    this.hasRemoteScreenStream = false;
    this.clearStreamRecoveryTimers();
    this.callbacks.onActiveStreamerChanged?.(null);
    this.callbacks.onStreamStopped?.(id, true);
  }

  private offerStreams(id: string) {
    if (id === this.myId) return;
    if (this.activeLocalStream) this.callPeerWithStream(id, this.activeLocalStream, true);
    if (this.activeVoiceStream) this.callPeerWithStream(id, this.activeVoiceStream, false);
  }

  public callPeerWithStream(peerId: string, stream: MediaStream, isScreenShare: boolean) {
    const peer = this.link?.peer;
    if (!peer?.open || !this.participantsMap.has(peerId) || peerId === this.myId) return;
    const callKey = `out_${peerId}_${isScreenShare ? 'screen' : 'voice'}`;

    const existingCall = this.mediaCalls.get(callKey);
    if (existingCall) {
      try {
        existingCall.removeAllListeners();
        existingCall.close();
      } catch {}
      this.mediaCalls.delete(callKey);
    }

    try {
      const call = peer.call(peerId, stream, {
        metadata: {
          isScreenShare,
          streamerName: this.myProfile.name,
        },
      });
      if (call) {
        this.mediaCalls.set(callKey, call);

        if (isScreenShare) this.balanceScreenVideo();

        call.on('close', () => {
          if (this.mediaCalls.get(callKey) === call) this.mediaCalls.delete(callKey);
        });
        call.on('error', (err) => {
          console.warn(`Outgoing media call error on ${callKey}:`, err);
          if (this.mediaCalls.get(callKey) === call) this.mediaCalls.delete(callKey);
        });
      }
    } catch (err) {
      console.warn(`Error calling peer ${peerId} with ${isScreenShare ? 'screen' : 'voice'}:`, err);
    }
  }

  // An extra viewer shares the same upstream connection. Update existing
  // senders too, and restore quality when people leave.
  private balanceScreenVideo() {
    clearTimeout(this.bitrateTimer);
    if (!this.isScreenSharing) return;
    this.bitrateTimer = setTimeout(() => {
      const count = Math.max(1, this.getTargetPeerIds().length);
      const budget = Math.min(3_500_000, Math.floor(7_000_000 / count));
      this.mediaCalls.forEach((call, key) => {
        if (!key.startsWith('out_') || !key.endsWith('_screen')) return;
        const sender = call.peerConnection?.getSenders().find((s) => s.track?.kind === 'video');
        if (!sender?.getParameters || !sender.setParameters) return;
        const params = sender.getParameters();
        const encoding = params.encodings?.[0];
        if (!encoding) return;
        encoding.maxBitrate = budget;
        encoding.maxFramerate = count > 2 ? 30 : 60;
        sender.setParameters(params).catch(() => {
          /* browser-managed bitrate */
        });
      });
    }, 500);
  }

  private handleIncomingMediaCall(call: MediaConnection) {
    const isScreen = call.metadata?.isScreenShare === true;
    const callKey = `in_${call.peer}_${isScreen ? 'screen' : 'voice'}`;

    const existingCall = this.mediaCalls.get(callKey);
    if (existingCall && existingCall !== call) {
      try {
        existingCall.removeAllListeners();
        existingCall.close();
      } catch {}
      this.mediaCalls.delete(callKey);
    }

    this.mediaCalls.set(callKey, call);

    const lost = () => {
      if (this.mediaCalls.get(callKey) !== call) return;
      this.mediaCalls.delete(callKey);
      if (isScreen) {
        if (this.activeStreamerId !== call.peer) return;
        this.hasRemoteScreenStream = false;
        this.scheduleStreamRecovery();
      }
      this.callbacks.onStreamStopped?.(call.peer, isScreen);
    };
    call.on('stream', (stream) => {
      if (this.mediaCalls.get(callKey) !== call) return;
      if (isScreen) {
        if (this.activeStreamerId && this.activeStreamerId !== call.peer) return;
        this.hasRemoteScreenStream = true;
        this.activeStreamerId = call.peer;
        this.activeStreamerName = this.participantsMap.get(call.peer)?.name || 'Участник';
        this.clearStreamRecoveryTimers();
        this.callbacks.onActiveStreamerChanged?.(call.peer, this.activeStreamerName);
      }
      this.callbacks.onIncomingStream(stream, call.peer, isScreen);
      const tracks = isScreen ? stream.getVideoTracks() : stream.getAudioTracks();
      tracks.forEach((track) => {
        track.onended = lost;
      });
    });
    call.on('close', lost);
    call.on('error', lost);
  }

  private checkRateLimit(peerId: string): boolean {
    const now = Date.now();
    const tracker = this.messageCounters.get(peerId) || { count: 0, resetTime: now + 1000 };
    if (now > tracker.resetTime) {
      tracker.count = 1;
      tracker.resetTime = now + 1000;
    } else {
      tracker.count++;
      if (tracker.count > 20) {
        return true;
      }
    }
    this.messageCounters.set(peerId, tracker);
    return false;
  }

  private upsert(p: Participant) {
    if (!p?.id || typeof p.name !== 'string') return;
    const exists = this.participantsMap.has(p.id);
    this.participantsMap.set(p.id, p);
    if (exists) this.callbacks.onParticipantUpdated(p);
    else this.callbacks.onParticipantJoined(p);
  }

  private admit(conn: DataConnection, profile: Participant) {
    this.notifyChannels();
    const participant: Participant = {
      ...profile,
      id: conn.peer,
      name: profile.name.slice(0, 20),
      role: conn.peer === this.currentHostId ? 'host' : 'viewer',
      connectedAt: Date.now(),
    };
    this.messageCounters.delete(conn.peer);
    this.upsert(participant);
    conn.send(
      this.packet('room_state', {
        activeStreamerId: this.activeStreamerId,
        activeStreamerName: this.activeStreamerName,
        hostId: this.currentHostId,
        hostProfile: this.participantsMap.get(this.currentHostId),
        participants: Array.from(this.participantsMap.values()),
        playbackState: this.lastPlaybackState ? computeLivePlaybackState(this.lastPlaybackState) : null,
      })
    );
    this.broadcast(this.packet('participant_joined', participant), conn.peer);
    this.offerStreams(conn.peer);
  }

  private syncRoom(msg: SignalingMessage) {
    const { participants, activeStreamerId, activeStreamerName, playbackState, hostId } = msg.payload;
    const ids = new Set(participants.map((p: Participant) => p?.id));
    for (const id of this.participantsMap.keys()) {
      if (!ids.has(id)) this.removeParticipant(id);
    }
    participants.forEach((p: Participant) => this.upsert(p));
    if (hostId && hostId !== this.currentHostId) this.changeHost(hostId);
    if (playbackState) {
      this.lastPlaybackState = playbackState;
      this.callbacks.onPlaybackSync(playbackState);
    }
    if (this.activeLocalStream && (!activeStreamerId || activeStreamerId === this.myId)) {
      this.sendScreenStream(this.activeLocalStream);
    } else if (activeStreamerId) {
      this.setStreamer(activeStreamerId, activeStreamerName);
    } else if (this.activeStreamerId) {
      this.clearRemoteScreen(this.activeStreamerId);
    }
    if (this.activeVoiceStream) this.sendVoiceStream(this.activeVoiceStream);
  }

  private setStreamer(id: string, name: string) {
    if (id !== this.myId && this.activeLocalStream) this.stopScreenStream();
    if (this.activeStreamerId !== id) {
      if (this.activeStreamerId) this.clearRemoteScreen(this.activeStreamerId);
      this.hasRemoteScreenStream = false;
    }
    this.activeStreamerId = id;
    this.activeStreamerName = name || 'Участник';
    this.callbacks.onActiveStreamerChanged?.(id, this.activeStreamerName);
    if (id !== this.myId && !this.hasRemoteScreenStream) this.scheduleStreamRecovery();
  }

  private handleMessage(msg: SignalingMessage, conn: DataConnection) {
    if (msg.type === 'join_request' && this.owner) {
      this.admit(conn, msg.payload);
      return;
    }
    if (msg.type === 'room_state' && !this.owner) {
      this.syncRoom(msg);
      return;
    }
    if (
      this.owner &&
      ['chat_message', 'participant_update', 'request_screen_stream'].includes(msg.type) &&
      this.checkRateLimit(conn.peer)
    )
      return;
    // Only the creator can announce membership. A delegated host's requests
    // must reach the creator over that participant's own connection.
    const canControl = !this.owner || conn.peer === this.currentHostId;
    const { payload } = msg;
    switch (msg.type) {
      case 'participant_joined':
        if (!this.owner && payload?.id) {
          this.upsert(payload);
          this.offerStreams(payload.id);
        }
        return;
      case 'participant_left':
        if (!this.owner) this.removeParticipant(payload?.participantId);
        return;
      case 'participant_update': {
        if (payload?.id !== msg.senderId || typeof payload.name !== 'string') return;
        const p = this.participantsMap.get(payload.id);
        if (!p) return;
        msg.payload = { ...payload, role: p.role, name: payload.name.slice(0, 20) };
        this.upsert(msg.payload);
        break;
      }
      case 'stream_started': {
        if (payload?.streamerId !== msg.senderId) return;
        const streamer = this.participantsMap.get(msg.senderId);
        if (!streamer) return;
        this.setStreamer(streamer.id, streamer.name);
        break;
      }
      case 'request_screen_stream': {
        const requesterId = this.owner ? conn.peer : payload?.requesterId;
        if (this.activeLocalStream) this.callPeerWithStream(requesterId, this.activeLocalStream, true);
        else if (this.owner && this.activeStreamerId) {
          this.link?.connections
            .get(this.activeStreamerId)
            ?.send(this.packet('request_screen_stream', { requesterId }));
        }
        return;
      }
      case 'stream_stopped':
        if (payload?.isScreen === false) this.callbacks.onStreamStopped?.(msg.senderId, false);
        else if (this.activeStreamerId === msg.senderId) this.clearRemoteScreen(msg.senderId);
        break;
      case 'playback_sync':
        if (!canControl || typeof payload?.sourceUrl !== 'string' || !Number.isFinite(payload.currentTime))
          return;
        this.lastPlaybackState = { ...payload, lastUpdated: Date.now() };
        this.callbacks.onPlaybackSync(this.lastPlaybackState!);
        break;
      case 'chat_message': {
        const p = this.participantsMap.get(msg.senderId);
        if (!p || typeof payload?.text !== 'string' || payload.text.length > 1000) return;
        const file = payload.file;
        if (
          file &&
          (typeof file.type !== 'string' ||
            typeof file.name !== 'string' ||
            typeof file.dataUrl !== 'string' ||
            file.size > 15 * 1024 * 1024 ||
            file.dataUrl.length > 22 * 1024 * 1024)
        )
          return;
        msg.payload = { ...payload, senderId: p.id, senderName: p.name, isSystem: false };
        this.callbacks.onChatMessage(msg.payload);
        break;
      }
      case 'transfer_host':
        if (canControl && this.participantsMap.has(payload?.newHostId)) this.changeHost(payload.newHostId);
        return;
      case 'kick':
        if (this.owner) {
          if (canControl && payload?.targetId !== conn.peer) this.link?.kick(payload?.targetId);
        } else if (payload?.targetId === this.myId) {
          this.callbacks.onKicked();
          this.destroy();
        }
        return;
      default:
        return;
    }
    if (this.owner) this.broadcast(msg, conn.peer);
  }

  private broadcast(msg: SignalingMessage, excludePeerId?: string) {
    this.link?.connections.forEach((conn, peerId) => {
      if (peerId !== excludePeerId && conn.open) conn.send(msg);
    });
  }

  public sendPlaybackSync(state: PlaybackState) {
    if (!this.isHost) return;
    this.lastPlaybackState = state;
    const msg: SignalingMessage = {
      type: 'playback_sync',
      roomId: this.roomId,
      senderId: this.myId,
      payload: state,
      timestamp: Date.now(),
    };
    this.broadcast(msg);
  }

  public updateMyProfile(partial: Partial<Participant>) {
    this.myProfile = {
      ...this.myProfile,
      ...partial,
      id: this.myId || this.myProfile.id,
    };
    if (this.myProfile.id) {
      this.participantsMap.set(this.myProfile.id, this.myProfile);
      this.callbacks.onParticipantUpdated(this.myProfile);
    }

    const msg: SignalingMessage = {
      type: 'participant_update',
      roomId: this.roomId,
      senderId: this.myId,
      payload: this.myProfile,
      timestamp: Date.now(),
    };
    this.broadcast(msg);
  }

  public requestScreenStream() {
    if (this.owner && this.activeStreamerId) {
      this.link?.connections
        .get(this.activeStreamerId)
        ?.send(this.packet('request_screen_stream', { requesterId: this.myId }));
      return;
    }
    const msg: SignalingMessage = {
      type: 'request_screen_stream',
      roomId: this.roomId,
      senderId: this.myId,
      payload: { requesterId: this.myId },
      timestamp: Date.now(),
    };
    this.broadcast(msg);
  }

  public sendChatMessage(text: string, file?: import('../types').ChatAttachment) {
    const chatMsg: ChatMessage = {
      id: `msg-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
      senderId: this.myId,
      senderName: this.myProfile.name,
      text: text.slice(0, 1000),
      timestamp: Date.now(),
      file,
    };

    const msg: SignalingMessage = {
      type: 'chat_message',
      roomId: this.roomId,
      senderId: this.myId,
      payload: chatMsg,
      timestamp: Date.now(),
    };

    this.broadcast(msg);
    this.callbacks.onChatMessage(chatMsg);
  }

  public sendVoiceStream(stream: MediaStream) {
    this.activeVoiceStream = stream;

    this.getTargetPeerIds().forEach((peerId) => {
      this.callPeerWithStream(peerId, stream, false);
    });
  }

  public stopVoiceStream() {
    this.activeVoiceStream = null;
    this.getTargetPeerIds().forEach((peerId) => {
      const callKey = `out_${peerId}_voice`;
      if (this.mediaCalls.has(callKey)) {
        try {
          this.mediaCalls.get(callKey)?.close();
        } catch {}
        this.mediaCalls.delete(callKey);
      }
    });

    const msg: SignalingMessage = {
      type: 'stream_stopped',
      roomId: this.roomId,
      senderId: this.myId,
      payload: { isScreen: false },
      timestamp: Date.now(),
    };
    this.broadcast(msg);
  }

  public sendScreenStream(stream: MediaStream) {
    this.activeLocalStream = stream;
    this.isScreenSharing = true;
    this.activeStreamerId = this.myId;
    this.activeStreamerName = this.myProfile.name;
    this.updateMyProfile({ isStreamingScreen: true });
    this.callbacks.onActiveStreamerChanged?.(this.myId, this.myProfile.name);

    const startMsg: SignalingMessage = {
      type: 'stream_started',
      roomId: this.roomId,
      senderId: this.myId,
      payload: {
        streamerId: this.myId,
        streamerName: this.myProfile.name,
      },
      timestamp: Date.now(),
    };
    this.broadcast(startMsg);

    this.getTargetPeerIds().forEach((peerId) => {
      this.callPeerWithStream(peerId, stream, true);
    });
  }

  public stopScreenStream() {
    if (this.activeLocalStream || this.isScreenSharing) {
      if (this.activeLocalStream) {
        this.activeLocalStream.getTracks().forEach((track) => track.stop());
      }
      this.activeLocalStream = null;
      this.isScreenSharing = false;
      if (this.activeStreamerId === this.myId) {
        this.activeStreamerId = null;
        this.activeStreamerName = '';
        this.callbacks.onActiveStreamerChanged?.(null);
      }
      this.updateMyProfile({ isStreamingScreen: false });

      this.getTargetPeerIds().forEach((peerId) => {
        const callKey = `out_${peerId}_screen`;
        if (this.mediaCalls.has(callKey)) {
          try {
            this.mediaCalls.get(callKey)?.close();
          } catch {}
          this.mediaCalls.delete(callKey);
        }
      });

      const msg: SignalingMessage = {
        type: 'stream_stopped',
        roomId: this.roomId,
        senderId: this.myId,
        payload: { isScreen: true },
        timestamp: Date.now(),
      };
      this.broadcast(msg);
    }
  }

  public kickParticipant(targetId: string) {
    if (!this.isHost || targetId === this.myId) return;
    if (this.owner) this.link?.kick(targetId);
    else if (targetId !== this.link?.hub) this.broadcast(this.packet('kick', { targetId }));
    else this.callbacks.onError('Создатель поддерживает связь зала. Его нельзя исключить.');
  }

  private changeHost(newHostId: string) {
    this.currentHostId = newHostId;
    this.isHost = this.myId === newHostId;
    this.participantsMap.forEach((p, id) => {
      this.participantsMap.set(id, { ...p, role: id === newHostId ? 'host' : 'viewer' });
    });
    this.myProfile = { ...this.myProfile, role: this.isHost ? 'host' : 'viewer' };
    if (this.owner) this.broadcast(this.packet('transfer_host', { newHostId }));
    this.callbacks.onHostTransferred(newHostId);
  }

  public transferHost(newHostId: string) {
    if (!this.isHost || !this.participantsMap.has(newHostId)) return;
    if (this.owner) this.changeHost(newHostId);
    else this.broadcast(this.packet('transfer_host', { newHostId }));
  }

  public destroy() {
    const link = this.link;
    if (!link) return;
    this.link = null;
    clearTimeout(this.bitrateTimer);
    this.clearStreamRecoveryTimers();
    this.activeLocalStream?.getTracks().forEach((track) => track.stop());
    this.activeLocalStream = this.activeVoiceStream = null;
    this.mediaCalls.forEach((call) => {
      call.removeAllListeners();
      call.close();
    });
    this.mediaCalls.clear();
    link.destroy();
    this.messageCounters.clear();
    this.participantsMap.clear();
    this.lastPlaybackState = null;
    this.activeStreamerId = null;
    this.hasRemoteScreenStream = false;
    this.callbacks.onChannelAvailability?.(false);
    this.callbacks.onConnectionStatusChange('disconnected');
  }
}
