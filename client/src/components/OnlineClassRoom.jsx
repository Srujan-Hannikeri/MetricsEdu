import React, { useState, useEffect, useRef } from 'react';
import {
  Mic, MicOff, Video, VideoOff, ScreenShare, Hand, MessageSquare,
  Users, PhoneOff, Maximize2, Minimize2, CheckCircle2, AlertTriangle,
  Clock, ShieldCheck, Send, X, Radio, ChevronRight
} from 'lucide-react';
import { api, getToken } from '../services/api';
import { compareStudentUsn } from '../utils/studentOrder';

const RTC_CONFIG = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'stun:stun2.l.google.com:19302' },
    { urls: 'stun:stun.services.mozilla.com' },
    {
      urls: 'turn:openrelay.metered.ca:80',
      username: 'openrelayproject',
      credential: 'openrelayproject'
    },
    {
      urls: 'turn:openrelay.metered.ca:443',
      username: 'openrelayproject',
      credential: 'openrelayproject'
    },
    {
      urls: 'turn:openrelay.metered.ca:443?transport=tcp',
      username: 'openrelayproject',
      credential: 'openrelayproject'
    }
  ],
  iceCandidatePoolSize: 4
};

function playHandRaiseChime() {
  try {
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) return;
    const ctx = new AudioContextClass();
    if (ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
    }
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    const now = ctx.currentTime;
    osc.frequency.setValueAtTime(587.33, now); // D5
    osc.frequency.setValueAtTime(880, now + 0.15); // A5
    gain.gain.setValueAtTime(0.35, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.65);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.65);
  } catch (e) {
    console.warn('Audio chime warning:', e);
  }
}

function RemoteVideoTile({
  peerId,
  remote,
  raisedHands,
  isMainStage = false,
  isTeacher = false,
  onRemoteControl = null,
  isScreenShareActive = false
}) {
  const videoRef = useRef(null);
  const [mutedPlayback, setMutedPlayback] = useState(false);

  const isVideoOff = remote?.videoOff || false;
  const isMuted = remote?.isMuted || false;

  useEffect(() => {
    const videoEl = videoRef.current;
    if (!videoEl || !remote?.stream) return;

    if (videoEl.srcObject !== remote.stream) {
      videoEl.srcObject = remote.stream;
    }

    const attemptPlay = () => {
      if (!videoEl || videoEl.ended) return;
      const playPromise = videoEl.play();
      if (playPromise !== undefined) {
        playPromise.catch(err => {
          console.warn('Autoplay error on remote tile, attempting muted fallback:', err);
          videoEl.muted = true;
          setMutedPlayback(true);
          videoEl.play().catch(e => console.warn('Muted autoplay fallback error:', e));
        });
      }
    };

    attemptPlay();

    // Recover automatically if mobile browser pauses or track unmutes after network hiccup
    const stream = remote.stream;
    const handleTrackChange = () => attemptPlay();
    const handlePause = () => {
      if (!isVideoOff && videoEl.srcObject) {
        setTimeout(attemptPlay, 150);
      }
    };

    stream.addEventListener('addtrack', handleTrackChange);
    videoEl.addEventListener('pause', handlePause);
    const tracks = stream.getTracks();
    tracks.forEach(t => t.addEventListener('unmute', handleTrackChange));

    return () => {
      stream.removeEventListener('addtrack', handleTrackChange);
      videoEl.removeEventListener('pause', handlePause);
      tracks.forEach(t => t.removeEventListener('unmute', handleTrackChange));
    };
  }, [remote?.stream, remote?.version, isVideoOff]);

  const hasRaisedHand = raisedHands?.some(h => {
    const rhId = (h.studentId?._id || h.studentId)?.toString();
    const pId = (peerId?._id || peerId)?.toString();
    return rhId && pId && rhId === pId;
  });

  return (
    <div className={`relative rounded-2xl bg-[#071b34] border ${
      hasRaisedHand ? 'border-amber-400 ring-2 ring-amber-400/50' : 'border-[#133966]'
    } overflow-hidden flex items-center justify-center shadow-lg group w-full h-full min-h-0 min-w-0`}>
      <video
        ref={videoRef}
        autoPlay
        playsInline
        muted={isMuted || mutedPlayback}
        className={`w-full h-full ${isMainStage ? 'object-contain bg-black' : 'object-cover'} ${isVideoOff ? 'hidden' : ''}`}
      />
      {isVideoOff && (
        <div className="w-full h-full flex flex-col items-center justify-center bg-[#030d1a] text-slate-400 select-none p-2">
          <div className="w-10 h-10 sm:w-12 sm:h-12 rounded-full bg-[#071b34] border-2 border-[#133966] flex items-center justify-center text-white font-bold text-sm sm:text-base mb-1 shadow-inner">
            {remote?.name?.charAt(0) || 'S'}

    </div>
          <span className="text-[9px] sm:text-[10px] text-slate-400 font-mono flex items-center gap-1">
            <VideoOff className="w-3 h-3 text-rose-400" /> Camera Off
          </span>

    </div>
      )}

      {/* Screen Share Active Badge on Student View */}
      {isMainStage && isScreenShareActive && (
        <div className="absolute top-3 left-3 px-3 py-1 rounded-xl bg-cyan-950/85 border border-cyan-500/50 text-cyan-300 text-xs font-bold flex items-center gap-1.5 shadow-lg backdrop-blur-md">
          <ScreenShare className="w-4 h-4 text-cyan-400 animate-pulse" />
          <span>Faculty Presenting Screen</span>

    </div>
      )}

      {/* If autoplay muted fallback was triggered, show tap-to-unmute audio */}
      {mutedPlayback && !isMuted && (
        <button
          onClick={() => {
            if (videoRef.current) {
              videoRef.current.muted = false;
              videoRef.current.play().catch(() => {});
              setMutedPlayback(false);
            }
          }}
          className={`absolute ${isMainStage ? 'top-3 right-3 px-3 py-1.5 text-xs' : 'top-1.5 left-1.5 px-2 py-0.5 text-[10px]'} rounded-xl bg-rose-600/95 text-white font-bold flex items-center gap-1 shadow-lg hover:bg-rose-500 active:scale-95 transition-all z-20 pointer-events-auto touch-manipulation`}
        >
          <span>Tap to Unmute 🔊</span>
        </button>
      )}

      {/* Mic Status Badge on Tile */}
      {!isMainStage && (
        <div className="absolute top-1.5 right-1.5 z-10">
          {isMuted ? (
            <span className="p-1 rounded-md bg-rose-500/30 text-rose-300 border border-rose-500/50 text-[9px] flex items-center gap-0.5 shadow-sm" title="Microphone Muted">
              <MicOff className="w-2.5 h-2.5" />
            </span>
          ) : (
            <span className="p-1 rounded-md bg-[#00a896]/20 text-[#00C49F] border border-[#00a896]/40 text-[9px] flex items-center gap-0.5 shadow-sm" title="Microphone Active">
              <Mic className="w-2.5 h-2.5" />
            </span>
          )}

    </div>
      )}

      {/* Bottom Overlay Label */}
      <div className="absolute bottom-1 sm:bottom-2 left-1 sm:left-2 right-1 sm:right-2 flex items-center justify-between pointer-events-none">
        <div className="px-1.5 py-0.5 sm:px-2 sm:py-0.5 rounded-lg bg-[#040d1a]/90 backdrop-blur-md border border-[#133966] text-[10px] sm:text-xs font-bold text-white flex items-center gap-1 pointer-events-auto">
          <span className="truncate max-w-[70px] sm:max-w-[110px]">{remote?.name || 'Participant'}</span>
          {remote?.role === 'teacher' && (
            <span className="text-[9px] px-1 rounded bg-[#00a896]/30 text-[#00C49F]">Faculty</span>
          )}
          {hasRaisedHand && <span className="text-[10px] animate-bounce">✋ Doubt</span>}

    </div>

        {/* Teacher Controls on Student Tile: Unmute Doubt, Mute, Video */}
        {isTeacher && onRemoteControl && (
          <div className="flex items-center gap-1 pointer-events-auto">
            {hasRaisedHand && (
              <button
                onClick={() => onRemoteControl(peerId, 'unmute-audio')}
                className="px-1.5 py-0.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-black text-[9px] flex items-center gap-0.5 shadow-md transition-all active:scale-95"
                title="Unmute student to answer doubt"
              >
                <Mic className="w-2.5 h-2.5" />
                <span className="hidden sm:inline">Ask Doubt</span>
              </button>
            )}
            <button
              onClick={() => onRemoteControl(peerId, isMuted ? 'unmute-audio' : 'mute-audio')}
              className={`p-1 rounded-lg border transition-all ${
                isMuted
                  ? 'bg-rose-500/30 text-rose-300 border-rose-500/50 hover:bg-rose-500/40'
                  : 'bg-[#040d1a]/80 hover:bg-[#071b34] text-slate-300 hover:text-white border-[#133966]'
              }`}
              title={isMuted ? 'Unmute student' : 'Mute student'}
            >
              {isMuted ? <MicOff className="w-2.5 h-2.5 sm:w-3 sm:h-3 text-rose-400" /> : <Mic className="w-2.5 h-2.5 sm:w-3 sm:h-3 text-emerald-400" />}
            </button>

    </div>
        )}

    </div>

    </div>
  );
}

export default function OnlineClassRoom({ classId, user, onLeave, onClassEnded }) {
  const isTeacher = user?.role === 'teacher';

  // Room state
  const [classInfo, setClassInfo] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [streamError, setStreamError] = useState('');

  // Media state
  const [localStream, setLocalStream] = useState(null);
  const [screenStream, setScreenStream] = useState(null);
  const [isMicOn, setIsMicOn] = useState(false);
  const [isVideoOn, setIsVideoOn] = useState(false);
  const [isScreenSharing, setIsScreenSharing] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const roomContainerRef = useRef(null);
  const [teacherGridPage, setTeacherGridPage] = useState(0);
  const [teacherViewMode, setTeacherViewMode] = useState('grid'); // 'grid' | 'screen'

  // Fullscreen event listener to sync state with native browser fullscreen changes
  useEffect(() => {
    const handleFsChange = () => {
      setIsFullscreen(!!document.fullscreenElement);
    };
    document.addEventListener('fullscreenchange', handleFsChange);
    document.addEventListener('webkitfullscreenchange', handleFsChange);
    return () => {
      document.removeEventListener('fullscreenchange', handleFsChange);
      document.removeEventListener('webkitfullscreenchange', handleFsChange);
    };
  }, []);

  // Peer connections: map of peerId -> RTCPeerConnection
  const [remoteStreams, setRemoteStreams] = useState({}); // peerId -> { stream, name, role }
  const peerConnectionsRef = useRef(new Map());
  const peerMediaStatusRef = useRef(new Map());
  const iceCandidateQueueRef = useRef(new Map()); // Buffers candidates until remoteDescription is set
  const localStreamRef = useRef(null);

  // Interactive panels
  const [activePanel, setActivePanel] = useState('none'); // 'none' | 'chat' | 'participants'
  const [unreadChatCount, setUnreadChatCount] = useState(0);
  const [chatMessages, setChatMessages] = useState([]);
  const [chatInput, setChatInput] = useState('');

  // Raise hand (STUDENTS ONLY)
  const [isHandRaised, setIsHandRaised] = useState(false);
  const [raisedHands, setRaisedHands] = useState([]);

  // Live Attendance stats (for student and teacher display)
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [studentStats, setStudentStats] = useState({
    totalSecondsAttended: 0,
    attendancePercentage: 0,
    attendedEightyPercent: false
  });
  const [participantsList, setParticipantsList] = useState([]);

  // Confirmation modals
  const [showEndModal, setShowEndModal] = useState(false);
  const [endingClass, setEndingClass] = useState(false);
  const [endSummary, setEndSummary] = useState(null);
  const [studentClassEndedInfo, setStudentClassEndedInfo] = useState(null);

  // Refs for tracking and intervals
  const localVideoRef = useRef(null);
  const screenShareVideoRef = useRef(null);
  const lastSignalTimeRef = useRef(0);
  const lastSeqRef = useRef(0);
  const processedSignalIds = useRef(new Set());
  const chatScrollRef = useRef(null);
  const heartbeatIntervalRef = useRef(null);
  const signalTimeoutRef = useRef(null);
  const mountedRef = useRef(true);
  const classEndedRef = useRef(false);
  const lastOfferTimeRef = useRef(new Map());

  // Mutable state refs to prevent stale closures inside signaling/media callbacks
  const classInfoRef = useRef(null);
  const screenStreamRef = useRef(null);
  const isScreenSharingRef = useRef(false);
  const isMicOnRef = useRef(false);
  const isVideoOnRef = useRef(false);
  const cameraRequestRef = useRef(0);
  const cameraPendingRef = useRef(false);
  const micRequestRef = useRef(0);
  const micPendingRef = useRef(false);
  const activePanelRef = useRef('none');
  const handleIncomingSignalRef = useRef(null);

  useEffect(() => { classInfoRef.current = classInfo; }, [classInfo]);
  useEffect(() => { screenStreamRef.current = screenStream; }, [screenStream]);
  useEffect(() => { isScreenSharingRef.current = isScreenSharing; }, [isScreenSharing]);
  useEffect(() => { isMicOnRef.current = isMicOn; }, [isMicOn]);
  useEffect(() => { isVideoOnRef.current = isVideoOn; }, [isVideoOn]);
  useEffect(() => { activePanelRef.current = activePanel; }, [activePanel]);

  // Notifications and Remote Teacher Controls state
  const [handRaiseNotification, setHandRaiseNotification] = useState(null);
  const [userNotice, setUserNotice] = useState('');
  const [teacherScreenSharing, setTeacherScreenSharing] = useState(false);

  useEffect(() => {
    if (userNotice) {
      const timer = setTimeout(() => setUserNotice(''), 5000);
      return () => clearTimeout(timer);
    }
  }, [userNotice]);

  // Ensure local video element gets stream attached whenever localStream or isVideoOn changes
  useEffect(() => {
    if (localVideoRef.current && localStream && isVideoOn) {
      if (localVideoRef.current.srcObject !== localStream) {
        localVideoRef.current.srcObject = localStream;
      }
      localVideoRef.current.play().catch(e => console.warn('Local preview play warning:', e));
    }
  }, [localStream, loading, isVideoOn]);

  // Ensure screen share video element gets screenStream attached whenever teacher presents
  useEffect(() => {
    if (screenShareVideoRef.current && screenStream) {
      if (screenShareVideoRef.current.srcObject !== screenStream) {
        screenShareVideoRef.current.srcObject = screenStream;
      }
      screenShareVideoRef.current.play().catch(e => console.warn('Screen share play warning:', e));
    }
  }, [screenStream, isScreenSharing]);

  // Student proactive ping: only if no teacher stream AND no active connecting/connected peer
  useEffect(() => {
    if (!isTeacher && !loading) {
      const pingInterval = setInterval(() => {
        const tId = (classInfoRef.current?.teacher?._id || classInfoRef.current?.teacher)?.toString();
        const hasFacultyStream = Object.entries(remoteStreams).some(
          ([id, r]) => r.role === 'teacher' || (tId && id.toString() === tId)
        );
        if (!hasFacultyStream) {
          const teacherPc = tId ? peerConnectionsRef.current.get(tId) : null;
          const isNegotiating = teacherPc && (
            teacherPc.connectionState === 'connecting' ||
            teacherPc.connectionState === 'connected' ||
            teacherPc.iceConnectionState === 'checking'
          );
          if (!isNegotiating) {
            api.sendOnlineClassSignal(classId, {
              type: 'request-offer',
              payload: { role: user.role, name: user.name }
            }).catch(() => {});
          }
        }
      }, 4000);
      return () => clearInterval(pingInterval);
    }
  }, [loading, isTeacher, remoteStreams, classId]);

  // ───────────────────────────────────────────────────────────────────────────
  // 1. Initialize Room & Media (Non-blocking media so UI opens immediately)
  // ───────────────────────────────────────────────────────────────────────────
  useEffect(() => {
    mountedRef.current = true;

    async function init() {
      try {
        setLoading(true);

        // Devices are requested only when their controls are turned on.

        const joinRes = await api.joinOnlineClass(classId);
        if (!mountedRef.current) return;

        const info = joinRes.onlineClass || joinRes.session;
        classInfoRef.current = info;
        setClassInfo(info);
        setChatMessages(info?.chatMessages || []);
        setRaisedHands(info?.raisedHands || []);
        setParticipantsList((info?.participants || []).filter(p => p.isActive !== false));
        setLoading(false);

        // Start heartbeat and sequential signal polling immediately
        startHeartbeatLoop();
        startSignalLoop();

        // Notify peers that we joined
        api.sendOnlineClassSignal(classId, {
          type: 'user-joined',
          payload: { role: user.role, name: user.name }
        }).catch(() => {});

        // If student, immediately request WebRTC offer from teacher
        if (!isTeacher) {
          api.sendOnlineClassSignal(classId, {
            type: 'media-status-update',
            payload: { studentId: user._id.toString(), isMicOn: isMicOnRef.current, isVideoOn: isVideoOnRef.current }
          }).catch(() => {});
          api.sendOnlineClassSignal(classId, {
            type: 'request-offer',
            payload: { role: user.role, name: user.name }
          }).catch(() => {});
        }

        // If teacher, initiate call to any participants already in room
        const activeParts = info?.participants || [];
        if (isTeacher && activeParts.length > 0) {
          for (const p of activeParts) {
            const pId = (p.student?._id || p.student || '').toString();
            if (pId && pId !== user._id.toString()) {
              setTimeout(() => {
                if (mountedRef.current) initiateCallToPeer(pId, p.name, 'student');
              }, 200);
            }
          }
        }
      } catch (err) {
        if (!mountedRef.current) return;
        console.error('Failed to init online class:', err);
        setError(err.message || 'Unable to join the online class room.');
        setLoading(false);
      }
    }

    init();

    // Notify server if student closes tab/browser directly
    const handleBeforeUnload = () => {
      if (!isTeacher) {
        const token = getToken();
        if (token) {
          fetch(`/api/online-class/session/${classId}/leave`, {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${token}`,
              'Content-Type': 'application/json'
            },
            body: '{}',
            keepalive: true
          }).catch(() => {});
        }
      }
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    window.addEventListener('pagehide', handleBeforeUnload);

    return () => {
      mountedRef.current = false;
      window.removeEventListener('beforeunload', handleBeforeUnload);
      window.removeEventListener('pagehide', handleBeforeUnload);
      cleanup();
    };
  }, [classId]);

  // Clean up all tracks and connections on unmount
  const cleanup = () => {
    cameraRequestRef.current++;
    micRequestRef.current++;
    micPendingRef.current = false;
    cameraPendingRef.current = false;
    if (heartbeatIntervalRef.current) clearInterval(heartbeatIntervalRef.current);
    if (signalTimeoutRef.current) clearTimeout(signalTimeoutRef.current);

    if (localStreamRef.current) {
      localStreamRef.current.getTracks().forEach(t => t.stop());
      localStreamRef.current = null;
    }
    if (screenStreamRef.current) {
      screenStreamRef.current.getTracks().forEach(t => t.stop());
      screenStreamRef.current = null;
    }
    peerConnectionsRef.current.forEach(pc => pc.close());
    peerConnectionsRef.current.clear();
    iceCandidateQueueRef.current.clear();
  };

  // Attach local tracks to existing peer connections and renegotiate so remote peers receive video/audio
  const attachTracksAndRenegotiate = async (stream) => {
    if (!stream) return;
    const entries = Array.from(peerConnectionsRef.current.entries());
    for (const [peerId, pc] of entries) {
      if (pc.connectionState === 'closed') continue;
      let addedNewTrack = false;

      for (const track of stream.getTracks()) {
        // If teacher is currently screen sharing, do not overwrite the screen share video track
        if (isTeacher && isScreenSharingRef.current && track.kind === 'video') continue;

        try {
          const transceivers = pc.getTransceivers ? pc.getTransceivers() : [];
          const matchingTransceiver = transceivers.find(
            t => (t.sender?.track?.kind === track.kind) || (t.receiver?.track?.kind === track.kind)
          );
          if (matchingTransceiver && matchingTransceiver.sender) {
            await matchingTransceiver.sender.replaceTrack(track);
            if (matchingTransceiver.direction === 'recvonly') {
              matchingTransceiver.direction = 'sendrecv';
            }
            addedNewTrack = true;
          } else {
            const existingSender = pc.getSenders().find(s => s.track && s.track.kind === track.kind);
            if (existingSender) {
              await existingSender.replaceTrack(track);
            } else {
              pc.addTrack(track, stream);
              addedNewTrack = true;
            }
          }
        } catch (e) {
          console.warn('Attach track error:', e);
        }
      }

      if (addedNewTrack) {
        if (isTeacher) {
          initiateCallToPeer(peerId, undefined, 'student', { force: true });
        }
      }
    }

    // If student acquired tracks after initial offer/answer, ask teacher for fresh offer so answer includes tracks
    if (!isTeacher && entries.length > 0) {
      api.sendOnlineClassSignal(classId, {
        type: 'request-offer',
        payload: { role: user.role, name: user.name }
      }).catch(() => {});
    }
  };

  // ───────────────────────────────────────────────────────────────────────────
  // 2. Camera & Microphone Setup
  // ───────────────────────────────────────────────────────────────────────────
  const publishLocalStream = stream => {
    localStreamRef.current = stream;
    setLocalStream(stream);
  };

  const setMicEnabled = async enabled => {
    const requestId = ++micRequestRef.current;
    micPendingRef.current = enabled;
    const broadcast = value => {
      if (!isTeacher) api.sendOnlineClassSignal(classId, {
        type: 'media-status-update',
        payload: { studentId: user._id.toString(), isMicOn: value, isVideoOn: isVideoOnRef.current }
      }).catch(() => {});
    };
    if (!enabled) {
      const stream = localStreamRef.current;
      (stream?.getAudioTracks() || []).forEach(track => { track.stop(); stream.removeTrack(track); });
      isMicOnRef.current = false;
      setIsMicOn(false);
      if (stream) publishLocalStream(new MediaStream(stream.getTracks()));
      broadcast(false);
      await Promise.all(Array.from(peerConnectionsRef.current.values()).map(async pc => {
        const transceiver = pc.getTransceivers?.().find(t => t.sender?.track?.kind === 'audio' || t.receiver?.track?.kind === 'audio');
        if (transceiver?.sender) await transceiver.sender.replaceTrack(null).catch(() => {});
      }));
      return false;
    }
    if (isMicOnRef.current && localStreamRef.current?.getAudioTracks().some(t => t.readyState === 'live')) {
      micPendingRef.current = false;
      return true;
    }
    try {
      if (!navigator.mediaDevices?.getUserMedia) throw new Error('Microphone API unavailable');
      const audio = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true }, video: false
      });
      if (!mountedRef.current || requestId !== micRequestRef.current) {
        audio.getTracks().forEach(track => track.stop());
        return false;
      }
      const old = localStreamRef.current;
      const stream = new MediaStream([...(old?.getVideoTracks() || []), ...audio.getAudioTracks()]);
      old?.getAudioTracks().forEach(track => track.stop());
      publishLocalStream(stream);
      isMicOnRef.current = true;
      setIsMicOn(true);
      audio.getAudioTracks().forEach(track => {
        track.onended = () => {
          if (isMicOnRef.current && localStreamRef.current?.getAudioTracks().includes(track)) setMicEnabled(false);
        };
      });
      micPendingRef.current = false;
      broadcast(true);
      await attachTracksAndRenegotiate(stream).catch(error => console.warn('Could not send microphone track:', error));
      return true;
    } catch (error) {
      if (requestId === micRequestRef.current && mountedRef.current) {
        micPendingRef.current = false;
        isMicOnRef.current = false;
        setIsMicOn(false);
        setUserNotice('Microphone permission denied or unavailable.');
      }
      return false;
    }
  };

  const toggleMic = () => setMicEnabled(!isMicOnRef.current && !micPendingRef.current);

  const setCameraEnabled = async enabled => {
    const requestId = ++cameraRequestRef.current;
    cameraPendingRef.current = enabled;
    const broadcast = value => {
      if (!isTeacher) api.sendOnlineClassSignal(classId, {
        type: 'media-status-update',
        payload: { studentId: user._id.toString(), isMicOn: isMicOnRef.current, isVideoOn: value }
      }).catch(() => {});
    };
    if (!enabled) {
      // Stop the hardware immediately, including when a permission prompt is still pending.
      const stream = localStreamRef.current;
      const tracks = stream?.getVideoTracks() || [];
      tracks.forEach(track => { track.stop(); stream.removeTrack(track); });
      isVideoOnRef.current = false;
      setIsVideoOn(false);
      if (stream) publishLocalStream(new MediaStream(stream.getTracks()));
      if (localVideoRef.current) localVideoRef.current.srcObject = null;
      broadcast(false);
      if (!(isTeacher && isScreenSharingRef.current)) {
        await Promise.all(Array.from(peerConnectionsRef.current.values()).map(async pc => {
          const transceiver = pc.getTransceivers?.().find(t => t.sender?.track?.kind === 'video' || t.receiver?.track?.kind === 'video');
          if (transceiver?.sender) await transceiver.sender.replaceTrack(null).catch(() => {});
        }));
      }
      return false;
    }
    if (isVideoOnRef.current && localStreamRef.current?.getVideoTracks().some(t => t.readyState === 'live')) {
      cameraPendingRef.current = false;
      return true;
    }
    try {
      if (!navigator.mediaDevices?.getUserMedia) throw new Error('Camera API unavailable');
      const camera = await navigator.mediaDevices.getUserMedia({ audio: false, video: {
        facingMode: 'user', width: { ideal: 480, max: 640 },
        height: { ideal: 360, max: 480 }, frameRate: { ideal: 20, max: 24 }
      } });
      if (!mountedRef.current || requestId !== cameraRequestRef.current) {
        camera.getTracks().forEach(track => track.stop());
        return false;
      }
      const old = localStreamRef.current;
      const stream = new MediaStream([...(old?.getAudioTracks() || []), ...camera.getVideoTracks()]);
      old?.getVideoTracks().forEach(track => track.stop());
      publishLocalStream(stream);
      isVideoOnRef.current = true;
      setIsVideoOn(true);
      camera.getVideoTracks().forEach(track => {
        track.onended = () => {
          if (isVideoOnRef.current && localStreamRef.current?.getVideoTracks().includes(track)) setCameraEnabled(false);
        };
      });
      cameraPendingRef.current = false;
      broadcast(true);
      await attachTracksAndRenegotiate(stream).catch(error => console.warn('Could not send camera track:', error));
      return true;
    } catch (error) {
      if (requestId === cameraRequestRef.current && mountedRef.current) {
        cameraPendingRef.current = false;
        isVideoOnRef.current = false;
        setIsVideoOn(false);
        setUserNotice('Camera permission denied or unavailable.');
      }
      return false;
    }
  };

  const toggleCamera = () => setCameraEnabled(!isVideoOnRef.current && !cameraPendingRef.current);

  // Stop Screen Share (instant parallel track restore)
  const stopScreenShare = async () => {
    if (!isScreenSharingRef.current && !screenStreamRef.current) return;

    const oldScreen = screenStreamRef.current;
    screenStreamRef.current = null;
    setScreenStream(null);
    isScreenSharingRef.current = false;
    setIsScreenSharing(false);
    setTeacherViewMode('grid');

    if (oldScreen) {
      oldScreen.getTracks().forEach(t => t.stop());
    }

    // Broadcast screen share stopped immediately
    api.sendOnlineClassSignal(classId, {
      type: 'screen-share-status',
      payload: { isSharing: false, by: user.name }
    }).catch(() => {});

    // Restore camera track across all peer connections in parallel
    const camTrack = localStreamRef.current?.getVideoTracks()[0] || null;
    await Promise.all(
      Array.from(peerConnectionsRef.current.entries()).map(async ([peerId, pc]) => {
        if (pc.connectionState === 'closed') return;
        const sender = pc.getSenders().find(s => s.track && s.track.kind === 'video') ||
          pc.getTransceivers?.().find(t => t.receiver?.track?.kind === 'video')?.sender;
        if (sender) {
          await sender.replaceTrack(camTrack).catch(() => {});
          applySenderBitrate(pc, false);
        } else if (camTrack && localStreamRef.current) {
          try {
            pc.addTrack(camTrack, localStreamRef.current);
            initiateCallToPeer(peerId, undefined, 'student', { force: true });
          } catch (e) {}
        }
      })
    );
  };

  // Toggle Screen Sharing (TEACHER ONLY - parallel track swap for instant start)
  const toggleScreenShare = async () => {
    if (!isTeacher) return;

    if (isScreenSharingRef.current) {
      stopScreenShare();
      return;
    }

    if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) {
      setUserNotice('Screen sharing is not supported on this device/browser.');
      return;
    }

    try {
      let screen;
      try {
        screen = await navigator.mediaDevices.getDisplayMedia({
          video: { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 15, max: 24 } },
          audio: false
        });
      } catch (constraintErr) {
        // Do not reopen picker if user explicitly cancelled or denied permission
        if (constraintErr?.name === 'NotAllowedError' || constraintErr?.name === 'AbortError') {
          return;
        }
        screen = await navigator.mediaDevices.getDisplayMedia({ video: true });
      }

      screenStreamRef.current = screen;
      isScreenSharingRef.current = true;
      setScreenStream(screen);
      setIsScreenSharing(true);

      const screenTrack = screen.getVideoTracks()[0];
      screenTrack.onended = () => {
        stopScreenShare();
      };

      // Broadcast screen share active immediately
      api.sendOnlineClassSignal(classId, {
        type: 'screen-share-status',
        payload: { isSharing: true, by: user.name }
      }).catch(() => {});

      // Replace video track in all peer connections in parallel
      await Promise.all(
        Array.from(peerConnectionsRef.current.entries()).map(async ([peerId, pc]) => {
          if (pc.connectionState === 'closed') return;
          const transceivers = pc.getTransceivers ? pc.getTransceivers() : [];
          const videoTransceiver = transceivers.find(
            t => (t.sender?.track?.kind === 'video') || (t.receiver?.track?.kind === 'video')
          );
          if (videoTransceiver && videoTransceiver.sender) {
            await videoTransceiver.sender.replaceTrack(screenTrack).catch(() => {});
            applySenderBitrate(pc, true);
            if (videoTransceiver.direction === 'recvonly') {
              videoTransceiver.direction = 'sendrecv';
              initiateCallToPeer(peerId, undefined, 'student', { force: true });
            }
          } else {
            const sender = pc.getSenders().find(s => s.track && s.track.kind === 'video');
            if (sender) {
              await sender.replaceTrack(screenTrack).catch(() => {});
              applySenderBitrate(pc, true);
            } else {
              try {
                pc.addTrack(screenTrack, screen);
                initiateCallToPeer(peerId, undefined, 'student', { force: true });
              } catch (e) {}
            }
          }
        })
      );
    } catch (err) {
      console.warn('Screen share cancelled or failed:', err);
    }
  };

  // ───────────────────────────────────────────────────────────────────────────
  // 3. Robust Peer Connection Management with ICE Buffering
  // ───────────────────────────────────────────────────────────────────────────
  const drainIceCandidates = async (peerId, pc) => {
    const queue = iceCandidateQueueRef.current.get(peerId);
    if (queue && queue.length > 0 && pc && pc.remoteDescription) {
      for (const candidate of queue) {
        try {
          await pc.addIceCandidate(new RTCIceCandidate(candidate));
        } catch (e) {
          console.warn('Drain candidate err:', e);
        }
      }
      iceCandidateQueueRef.current.delete(peerId);
    }
  };

  // Cap video bitrate and prioritize smooth framerate so video doesn't freeze on mobile/TURN
  const applySenderBitrate = async (pc, isScreen = false) => {
    try {
      const videoSender = pc.getSenders().find(s => s.track && s.track.kind === 'video');
      if (!videoSender || !videoSender.getParameters) return;
      const params = videoSender.getParameters();
      if (!params.encodings || params.encodings.length === 0) {
        params.encodings = [{}];
      }
      params.encodings[0].maxBitrate = isScreen ? 1200000 : (isTeacher ? 600000 : 350000);
      params.encodings[0].maxFramerate = isScreen ? 20 : 24;
      params.degradationPreference = isScreen ? 'maintain-resolution' : 'maintain-framerate';
      await videoSender.setParameters(params).catch(() => {});
    } catch (e) {}
  };

  const getOrCreatePeerConnection = (peerId, peerName, peerRole) => {
    if (peerConnectionsRef.current.has(peerId)) {
      const existingPc = peerConnectionsRef.current.get(peerId);
      if (existingPc.connectionState !== 'closed') {
        return existingPc;
      }
      peerConnectionsRef.current.delete(peerId);
    }

    const tUserId = (classInfoRef.current?.teacher?._id || classInfoRef.current?.teacher)?.toString();
    const isThisPeerTeacher = peerRole === 'teacher' || (tUserId && peerId?.toString() === tUserId);
    const resolvedRole = isThisPeerTeacher ? 'teacher' : (peerRole || 'student');

    const pc = new RTCPeerConnection(RTC_CONFIG);

    // Add local tracks (or screen share video + mic audio if teacher is sharing screen)
    if (isTeacher && isScreenSharingRef.current && screenStreamRef.current) {
      screenStreamRef.current.getVideoTracks().forEach(track => {
        try { pc.addTrack(track, screenStreamRef.current); } catch (e) {}
      });
      if (localStreamRef.current) {
        localStreamRef.current.getAudioTracks().forEach(track => {
          try { pc.addTrack(track, localStreamRef.current); } catch (e) {}
        });
      }
    } else if (localStreamRef.current) {
      localStreamRef.current.getTracks().forEach(track => {
        try { pc.addTrack(track, localStreamRef.current); } catch (e) {}
      });
    }

    // Handle incoming remote stream tracks without resetting existing stream unnecessarily
    pc.ontrack = (event) => {
      let stream = event.streams && event.streams[0];
      if (!stream) {
        stream = new MediaStream();
      }
      if (event.track && !stream.getTracks().some(t => t.id === event.track.id)) {
        stream.addTrack(event.track);
      }

      setRemoteStreams(prev => {
        const existing = prev[peerId]?.stream;
        let finalStream = stream;
        if (existing) {
          // Remove ended tracks or replaced tracks of the same kind in-place to avoid video element reset
          existing.getTracks().forEach(t => {
            if (t.readyState === 'ended' || (event.track && t.kind === event.track.kind && t.id !== event.track.id)) {
              existing.removeTrack(t);
            }
          });
          if (event.track && !existing.getTracks().some(t => t.id === event.track.id)) {
            existing.addTrack(event.track);
          }
          finalStream = existing;
        }
        return {
          ...prev,
          [peerId]: {
            ...prev[peerId],
            ...(peerMediaStatusRef.current.get(peerId) || {}),
            stream: finalStream,
            name: peerName || prev[peerId]?.name || (isThisPeerTeacher ? (classInfoRef.current?.teacherName || 'Faculty') : 'Participant'),
            role: resolvedRole,
            version: Date.now()
          }
        };
      });
    };

    // Send ICE candidates to peer
    pc.onicecandidate = (event) => {
      if (event.candidate) {
        api.sendOnlineClassSignal(classId, {
          to: peerId,
          type: 'ice-candidate',
          payload: { candidate: event.candidate }
        }).catch(e => console.warn('ICE candidate send err:', e));
      }
    };

    let disconnectTimer = null;
    const handleStateCheck = () => {
      const state = pc.connectionState;
      const iceState = pc.iceConnectionState;

      if (state === 'connected' || iceState === 'connected' || iceState === 'completed') {
        if (disconnectTimer) {
          clearTimeout(disconnectTimer);
          disconnectTimer = null;
        }
        applySenderBitrate(pc, isTeacher && isScreenSharingRef.current);
        return;
      }

      if (state === 'failed' || iceState === 'failed') {
        if (disconnectTimer) {
          clearTimeout(disconnectTimer);
          disconnectTimer = null;
        }
        console.warn(`Peer ${peerId} connection failed, restarting ICE.`);
        if (isTeacher) {
          initiateCallToPeer(peerId, peerName, peerRole, { iceRestart: true, force: true });
        } else {
          api.sendOnlineClassSignal(classId, {
            type: 'request-offer',
            payload: { role: user.role, name: user.name }
          }).catch(() => {});
        }
      } else if ((state === 'disconnected' || iceState === 'disconnected') && !disconnectTimer) {
        // Recover from stuck disconnected state after 3 seconds
        disconnectTimer = setTimeout(() => {
          disconnectTimer = null;
          if (pc.connectionState === 'disconnected' || pc.iceConnectionState === 'disconnected') {
            console.warn(`Peer ${peerId} stuck disconnected for 3s, restarting ICE.`);
            if (isTeacher) {
              initiateCallToPeer(peerId, peerName, peerRole, { iceRestart: true, force: true });
            } else {
              api.sendOnlineClassSignal(classId, {
                type: 'request-offer',
                payload: { role: user.role, name: user.name }
              }).catch(() => {});
            }
          }
        }, 3000);
      }
    };

    pc.onconnectionstatechange = handleStateCheck;
    pc.oniceconnectionstatechange = handleStateCheck;

    peerConnectionsRef.current.set(peerId, pc);
    return pc;
  };

  // Initiate call to a joined peer (Teacher offers to Students)
  const initiateCallToPeer = async (peerId, peerName, peerRole, options = {}) => {
    try {
      const now = Date.now();
      const lastOffer = lastOfferTimeRef.current.get(peerId) || 0;
      if (!options.force && !options.iceRestart && now - lastOffer < 1000) {
        return;
      }

      const pc = getOrCreatePeerConnection(peerId, peerName, peerRole);

      if (pc.signalingState !== 'stable' && !options.force && !options.iceRestart) {
        return;
      }

      // Ensure teacher's SDP offer ALWAYS includes video & audio m-lines even if teacher camera/mic isn't ready yet,
      // so students can still send their camera/mic back in the answer!
      if (isTeacher && pc.getTransceivers) {
        const transceivers = pc.getTransceivers();
        if (!transceivers.some(t => t.sender?.track?.kind === 'video' || t.receiver?.track?.kind === 'video')) {
          pc.addTransceiver('video', { direction: 'recvonly' });
        }
        if (!transceivers.some(t => t.sender?.track?.kind === 'audio' || t.receiver?.track?.kind === 'audio')) {
          pc.addTransceiver('audio', { direction: 'recvonly' });
        }
      }

      lastOfferTimeRef.current.set(peerId, now);
      const offer = await pc.createOffer(options.iceRestart ? { iceRestart: true } : undefined);
      await pc.setLocalDescription(offer);

      await api.sendOnlineClassSignal(classId, {
        to: peerId,
        type: 'offer',
        payload: { sdp: offer, senderRole: user.role, senderName: user.name }
      });
    } catch (err) {
      console.warn('Failed to create offer for peer:', peerId, err);
    }
  };

  // Handle incoming signals from other peers
  const handleIncomingSignal = async (sig) => {
    const { from, fromName, type, payload } = sig;

    switch (type) {
      case 'user-joined': {
        if (isTeacher) {
          await initiateCallToPeer(from, fromName, payload?.role);
          if (isScreenSharingRef.current) {
            api.sendOnlineClassSignal(classId, {
              to: from,
              type: 'screen-share-status',
              payload: { isSharing: true, by: user.name }
            }).catch(() => {});
          }
        } else if (payload?.role === 'teacher') {
          // If teacher joined, notify them we are ready
          await api.sendOnlineClassSignal(classId, {
            to: from,
            type: 'user-joined',
            payload: { role: user.role, name: user.name }
          });
        }
        break;
      }

      case 'request-offer': {
        if (isTeacher) {
          await initiateCallToPeer(from, fromName, payload?.role || 'student');
          if (isScreenSharingRef.current) {
            api.sendOnlineClassSignal(classId, {
              to: from,
              type: 'screen-share-status',
              payload: { isSharing: true, by: user.name }
            }).catch(() => {});
          }
        }
        break;
      }

      case 'offer': {
        try {
          const pc = getOrCreatePeerConnection(from, fromName, payload?.senderRole);
          if (pc.signalingState !== 'stable') {
            await pc.setLocalDescription({ type: 'rollback' }).catch(() => {});
          }
          await pc.setRemoteDescription(new RTCSessionDescription(payload.sdp));
          await drainIceCandidates(from, pc);

          const answer = await pc.createAnswer();
          await pc.setLocalDescription(answer);

          await api.sendOnlineClassSignal(classId, {
            to: from,
            type: 'answer',
            payload: { sdp: answer, senderRole: user.role, senderName: user.name }
          });
        } catch (err) {
          console.warn('Error handling offer from peer:', from, err);
        }
        break;
      }

      case 'answer': {
        try {
          const pc = peerConnectionsRef.current.get(from);
          if (pc && pc.signalingState !== 'stable') {
            await pc.setRemoteDescription(new RTCSessionDescription(payload.sdp));
            await drainIceCandidates(from, pc);
          }
        } catch (err) {
          console.warn('Error handling answer from peer:', from, err);
        }
        break;
      }

      case 'ice-candidate': {
        const pc = peerConnectionsRef.current.get(from);
        if (payload?.candidate) {
          if (pc && pc.remoteDescription && pc.remoteDescription.type) {
            try {
              await pc.addIceCandidate(new RTCIceCandidate(payload.candidate));
            } catch (err) {
              console.warn('Error adding ICE candidate:', err);
            }
          } else {
            // Buffer candidate until remote description is set
            if (!iceCandidateQueueRef.current.has(from)) {
              iceCandidateQueueRef.current.set(from, []);
            }
            iceCandidateQueueRef.current.get(from).push(payload.candidate);
          }
        }
        break;
      }

      case 'chat-message': {
        setChatMessages(prev => {
          const exists = prev.some(
            m => m.senderId === payload.senderId &&
              m.message === payload.message &&
              Math.abs(new Date(m.timestamp).getTime() - new Date(payload.timestamp).getTime()) < 3000
          );
          if (exists) return prev;
          return [...prev, payload];
        });
        if (activePanelRef.current !== 'chat') {
          setUnreadChatCount(prev => prev + 1);
        }
        break;
      }

      case 'hand-raised': {
        const sId = (payload.studentId?._id || payload.studentId)?.toString();
        if (payload.isRaised) {
          if (isTeacher) {
            playHandRaiseChime();
            setHandRaiseNotification({
              studentId: sId,
              studentName: payload.studentName
            });
          }
          setRaisedHands(prev => {
            if (prev.some(h => (h.studentId?._id || h.studentId)?.toString() === sId)) return prev;
            return [...prev, { studentId: sId, studentName: payload.studentName, raisedAt: new Date() }];
          });
        } else {
          setRaisedHands(prev => prev.filter(h => (h.studentId?._id || h.studentId)?.toString() !== sId));
          setHandRaiseNotification(prev => (prev?.studentId?._id || prev?.studentId)?.toString() === sId ? null : prev);
        }
        break;
      }

      case 'remote-control': {
        if (!isTeacher) {
          const { action, by } = payload;
          let nextMic = isMicOnRef.current;
          let nextVideo = isVideoOnRef.current;

          if (action === 'mute-audio' || action === 'mute-all') {
            await setMicEnabled(false);
            nextMic = false;
            setUserNotice(`Faculty (${by || 'Teacher'}) muted your microphone.`);
          } else if (action === 'unmute-audio' || action === 'unmute-all') {
            setUserNotice(`Faculty (${by || 'Teacher'}) requested your microphone. Use the mic button to speak.`);
          } else if (action === 'disable-video' || action === 'stop-all-video') {
            await setCameraEnabled(false);
            nextVideo = false;
            setUserNotice(`Faculty (${by || 'Teacher'}) turned off your camera.`);
          } else if (action === 'enable-video' || action === 'enable-all-video') {
            setUserNotice(`Faculty (${by || 'Teacher'}) requested your camera. Use the camera button to turn it on.`);
          }

          // Broadcast media status back to faculty for instant desk indicator sync
          api.sendOnlineClassSignal(classId, {
            type: 'media-status-update',
            payload: {
              studentId: user._id.toString(),
              isMicOn: nextMic,
              isVideoOn: nextVideo
            }
          }).catch(() => {});
        }
        break;
      }

      case 'media-status-update': {
        if (isTeacher && payload?.studentId) {
          const sId = payload.studentId.toString();
          peerMediaStatusRef.current.set(sId, { isMuted: payload.isMicOn === false, videoOff: payload.isVideoOn === false });
          setRemoteStreams(prev => {
            if (!prev[sId]) return prev;
            return {
              ...prev,
              [sId]: {
                ...prev[sId],
                isMuted: payload.isMicOn === false,
                videoOff: payload.isVideoOn === false,
                version: Date.now()
              }
            };
          });
        }
        break;
      }

      case 'screen-share-status': {
        setTeacherScreenSharing(payload.isSharing);
        setRemoteStreams(prev => {
          const copy = { ...prev };
          for (const [id, peer] of Object.entries(copy)) {
            if (peer.role === 'teacher') {
              copy[id] = { ...peer, version: Date.now() };
            }
          }
          return copy;
        });
        break;
      }

      case 'user-left': {
        const leftId = (payload?.userId || from)?.toString();
        if (leftId) {
          const pc = peerConnectionsRef.current.get(leftId);
          if (pc) {
            try { pc.close(); } catch (e) {}
            peerConnectionsRef.current.delete(leftId);
          }
          iceCandidateQueueRef.current.delete(leftId);
          setRemoteStreams(prev => {
            if (!prev[leftId]) return prev;
            const copy = { ...prev };
            delete copy[leftId];
            return copy;
          });
          setParticipantsList(prev =>
            prev.filter(p => (p.student?._id || p.student)?.toString() !== leftId)
          );
          setRaisedHands(prev =>
            prev.filter(h => (h.studentId?._id || h.studentId)?.toString() !== leftId)
          );
          setHandRaiseNotification(prev =>
            (prev?.studentId?._id || prev?.studentId)?.toString() === leftId ? null : prev
          );
        }
        break;
      }

      case 'class-ended': {
        cleanup();
        if (!isTeacher) {
          setStudentClassEndedInfo(payload || { ended: true });
        } else if (!classEndedRef.current && onClassEnded) {
          onClassEnded(payload);
        }
        break;
      }

      default:
        break;
    }
  };

  // Always keep latest handler in ref for the polling loop
  handleIncomingSignalRef.current = handleIncomingSignal;

  const handleRemoteControl = async (targetId, action) => {
    if (!isTeacher) return;

    // 1. Instant local state updates on teacher's dashboard for zero latency
    if (action === 'mute-all') {
      setUserNotice('All student microphones have been muted.');
      setRemoteStreams(prev => {
        const copy = { ...prev };
        for (const k of Object.keys(copy)) {
          if (copy[k].role !== 'teacher') {
            copy[k] = { ...copy[k], isMuted: true, version: Date.now() };
          }
        }
        return copy;
      });
    } else if (action === 'unmute-all') {
      setUserNotice('Microphone request sent to all students.');
    } else if (action === 'stop-all-video') {
      setUserNotice('All student cameras turned off.');
      setRemoteStreams(prev => {
        const copy = { ...prev };
        for (const k of Object.keys(copy)) {
          if (copy[k].role !== 'teacher') {
            copy[k] = { ...copy[k], videoOff: true, version: Date.now() };
          }
        }
        return copy;
      });
    } else if (action === 'enable-all-video') {
      setUserNotice('Camera turn-on request sent to all students.');
    } else if (action === 'mute-audio' && targetId) {
      setRemoteStreams(prev => {
        if (!prev[targetId]) return prev;
        return {
          ...prev,
          [targetId]: { ...prev[targetId], isMuted: true, version: Date.now() }
        };
      });
      setUserNotice('Student microphone muted.');
    } else if (action === 'unmute-audio' && targetId) {
      setUserNotice('Microphone request sent to the student.');
    }

    // 2. Broadcast signaling message to student peers
    try {
      await api.sendOnlineClassSignal(classId, {
        to: targetId || 'all',
        type: 'remote-control',
        payload: { action, by: user.name }
      });
    } catch (err) {
      console.warn('Remote control error:', err);
    }
  };

  // ───────────────────────────────────────────────────────────────────────────
  // 4. Sequential Safe Fast Polling Signal Loop (non-overlapping)
  // ───────────────────────────────────────────────────────────────────────────
  const startSignalLoop = () => {
    let idlePolls = 0;
    const poll = async () => {
      if (!mountedRef.current) return;
      try {
        const res = await api.getOnlineClassSignals(classId, lastSignalTimeRef.current, lastSeqRef.current);
        if (!mountedRef.current) return;
        idlePolls = res.signals?.length ? 0 : Math.min(idlePolls + 1, 4);

        if (res.latestSeq && res.latestSeq > lastSeqRef.current && (!res.signals || res.signals.length === 0)) {
          lastSeqRef.current = res.latestSeq;
        }

        if (res.signals && res.signals.length > 0) {
          for (const sig of res.signals) {
            if (sig.id && processedSignalIds.current.has(sig.id)) continue;
            if (sig.id) processedSignalIds.current.add(sig.id);

            if (handleIncomingSignalRef.current) {
              await handleIncomingSignalRef.current(sig);
            }

            if (sig.seq && sig.seq > lastSeqRef.current) {
              lastSeqRef.current = sig.seq;
            }
            if (sig.timestamp && sig.timestamp > lastSignalTimeRef.current) {
              lastSignalTimeRef.current = sig.timestamp;
            }
          }
        }
      } catch (err) {
        // Silent poll error
        idlePolls = Math.min(idlePolls + 1, 4);
      }
      if (mountedRef.current) {
        signalTimeoutRef.current = setTimeout(poll, [350, 500, 750, 1000, 1500][idlePolls]);
      }
    };

    poll();
  };

  // ───────────────────────────────────────────────────────────────────────────
  // 5. Heartbeat & Live 80% Attendance Tracking
  // ───────────────────────────────────────────────────────────────────────────
  const startHeartbeatLoop = () => {
    sendHeartbeatPing();
    heartbeatIntervalRef.current = setInterval(sendHeartbeatPing, 7000);
  };

  const sendHeartbeatPing = async () => {
    if (classEndedRef.current) return;
    try {
      const res = await api.pingOnlineClassHeartbeat(classId, 7);
      if (classEndedRef.current) return;
      if (res.classStatus === 'ended') {
        cleanup();
        if (!isTeacher) {
          setStudentClassEndedInfo(prev => prev || { ended: true });
        } else if (onClassEnded) {
          onClassEnded();
        }
        return;
      }

      if (res.elapsedSeconds) setElapsedSeconds(res.elapsedSeconds);
      if (res.studentStats) setStudentStats(res.studentStats);
      if (res.raisedHands) setRaisedHands(res.raisedHands);
      if (res.participants) {
        setParticipantsList(res.participants);
        // Prune any student video tiles that are no longer active
        const activeIds = new Set(
          res.participants.map(p => (p.student?._id || p.student)?.toString()).filter(Boolean)
        );
        const tId = (classInfoRef.current?.teacher?._id || classInfoRef.current?.teacher)?.toString();
        setRemoteStreams(prev => {
          let changed = false;
          const copy = { ...prev };
          for (const [peerId, peer] of Object.entries(copy)) {
            if (peer.role !== 'teacher' && (!tId || peerId !== tId) && !activeIds.has(peerId)) {
              const pc = peerConnectionsRef.current.get(peerId);
              if (pc) {
                try { pc.close(); } catch (e) {}
                peerConnectionsRef.current.delete(peerId);
              }
              delete copy[peerId];
              changed = true;
            }
          }
          return changed ? copy : prev;
        });
      }
    } catch (err) {
      console.warn('Heartbeat ping error:', err);
    }
  };

  // ───────────────────────────────────────────────────────────────────────────
  // 6. Chat and Hand Raise Actions (Optimistic for zero-latency feel)
  // ───────────────────────────────────────────────────────────────────────────
  const handleSendMessage = (e) => {
    e?.preventDefault();
    if (!chatInput.trim()) return;

    const text = chatInput.trim();
    setChatInput('');

    const optimisticMsg = {
      senderId: user._id,
      senderName: user.name,
      senderRole: user.role,
      message: text,
      timestamp: new Date().toISOString()
    };
    setChatMessages(prev => [...prev, optimisticMsg]);

    api.sendOnlineClassMessage(classId, text).catch(err => {
      console.error('Failed to send message:', err);
    });
  };

  useEffect(() => {
    if (activePanel === 'chat' && chatScrollRef.current) {
      chatScrollRef.current.scrollTop = chatScrollRef.current.scrollHeight;
    }
  }, [chatMessages, activePanel]);

  // Raise hand (STUDENTS ONLY - optimistic instant update)
  const toggleRaiseHand = () => {
    if (isTeacher) return;
    const nextRaised = !isHandRaised;
    const sId = user._id.toString();

    setIsHandRaised(nextRaised);
    if (nextRaised) {
      playHandRaiseChime();
      setUserNotice('Hand raised! Faculty has been notified with audio alert.');
      setRaisedHands(prev => {
        if (prev.some(h => (h.studentId?._id || h.studentId)?.toString() === sId)) return prev;
        return [...prev, { studentId: sId, studentName: user.name, raisedAt: new Date() }];
      });
    } else {
      setUserNotice('Hand lowered.');
      setRaisedHands(prev => prev.filter(h => (h.studentId?._id || h.studentId)?.toString() !== sId));
    }

    // Direct signal broadcast for instant notification
    api.sendOnlineClassSignal(classId, {
      type: 'hand-raised',
      payload: {
        studentId: sId,
        studentName: user.name,
        isRaised: nextRaised
      }
    }).catch(() => {});

    // Persist in DB in background
    api.toggleOnlineClassRaiseHand(classId)
      .then(res => {
        if (res.raisedHands) setRaisedHands(res.raisedHands);
      })
      .catch(err => {
        console.warn('Hand raise DB sync warning:', err);
      });
  };

  const lowerStudentHand = (studentId) => {
    const sId = studentId.toString();
    setRaisedHands(prev => prev.filter(h => (h.studentId?._id || h.studentId)?.toString() !== sId));

    api.sendOnlineClassSignal(classId, {
      type: 'hand-raised',
      payload: {
        studentId: sId,
        isRaised: false
      }
    }).catch(() => {});

    api.lowerOnlineClassHand(classId, studentId)
      .then(res => {
        if (res.raisedHands) setRaisedHands(res.raisedHands);
      })
      .catch(err => {
        console.error('Failed to lower hand:', err);
      });
  };

  // ───────────────────────────────────────────────────────────────────────────
  // 7. End Class (Teacher) & Leave Class (Student)
  // ───────────────────────────────────────────────────────────────────────────
  const handleEndClass = async () => {
    try {
      setEndingClass(true);
      classEndedRef.current = true;
      const res = await api.endOnlineClass(classId);
      cleanup();
      setShowEndModal(false);
      setEndSummary(res.summary || {
        totalDurationSeconds: elapsedSeconds,
        totalEnrolled: participantsList.length,
        totalPresent: 0,
        totalAbsent: participantsList.length,
        studentAttendance: []
      });
    } catch (err) {
      classEndedRef.current = false;
      alert('Error ending class: ' + err.message);
      setEndingClass(false);
    }
  };

  const handleStudentLeave = () => {
    const confirmed = window.confirm(
      studentStats.attendancePercentage < 80
        ? `⚠️ Warning: You have attended ${studentStats.attendancePercentage}% of this class. The minimum required attendance is 80%. If you leave now, you may be marked ABSENT. Are you sure you want to leave?`
        : 'Are you sure you want to leave the live class session?'
    );
    if (confirmed) {
      api.sendOnlineClassSignal(classId, {
        type: 'user-left',
        payload: { userId: user._id.toString(), name: user.name }
      }).catch(() => {});
      api.leaveOnlineClass(classId).catch(() => {});
      cleanup();
      if (onLeave) onLeave();
    }
  };

  const toggleFullscreen = () => {
    const elem = roomContainerRef.current || document.documentElement;
    if (!document.fullscreenElement) {
      if (elem.requestFullscreen) {
        elem.requestFullscreen().then(() => setIsFullscreen(true)).catch(() => {});
      } else if (elem.webkitRequestFullscreen) {
        elem.webkitRequestFullscreen();
        setIsFullscreen(true);
      }
    } else {
      if (document.exitFullscreen) {
        document.exitFullscreen().then(() => setIsFullscreen(false)).catch(() => {});
      } else if (document.webkitExitFullscreen) {
        document.webkitExitFullscreen();
        setIsFullscreen(false);
      }
    }
  };

  const formatTime = (secs) => {
    const total = Math.max(0, Math.floor(Number(secs) || 0));
    const m = Math.floor(total / 60);
    const s = total % 60;
    return `${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
  };

  // Smooth 1-second clock ticker so elapsed time and student attendance tick every second without stalling
  useEffect(() => {
    if (loading || endSummary || studentClassEndedInfo) return;
    const ticker = setInterval(() => {
      setElapsedSeconds(prev => prev + 1);
      if (!isTeacher) {
        setStudentStats(prev => {
          const nextAttended = (prev.totalSecondsAttended || 0) + 1;
          const nextElapsed = Math.max(1, (prev.classElapsedSeconds || elapsedSeconds || 0) + 1);
          const pct = Math.min(100, Math.round((nextAttended / nextElapsed) * 100));
          return {
            totalSecondsAttended: nextAttended,
            attendancePercentage: pct,
            attendedEightyPercent: pct >= 80,
            classElapsedSeconds: nextElapsed
          };
        });
      }
    }, 1000);
    return () => clearInterval(ticker);
  }, [loading, endSummary, studentClassEndedInfo, isTeacher]);

  if (loading) {
    return (
      <div className="min-h-[500px] flex flex-col items-center justify-center bg-[#040d1a] text-white p-6 rounded-3xl border border-[#133966]">
        <div className="w-12 h-12 rounded-2xl border-4 border-[#00C49F] border-t-transparent animate-spin mb-4" />
        <h3 className="text-base font-bold">Connecting to Live Online Class...</h3>
        <p className="text-xs text-slate-400 mt-1">Establishing real-time audio & video media stream</p>

    </div>
    );
  }

  if (error) {
    return (
      <div className="p-8 bg-[#071b34] text-white rounded-3xl border border-rose-500/40 text-center max-w-lg mx-auto my-12">
        <AlertTriangle className="w-12 h-12 text-rose-400 mx-auto mb-3" />
        <h3 className="text-lg font-bold">Class Connection Failed</h3>
        <p className="text-xs text-slate-300 mt-2">{error}</p>
        <button
          onClick={onLeave}
          className="mt-6 px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-bold text-white transition-all"
        >
          Return to Dashboard
        </button>

    </div>
    );
  }

  // For students: identify the teacher peer stream
  const teacherUserId = (classInfo?.teacher?._id || classInfo?.teacher)?.toString();
  const teacherPeer = Object.entries(remoteStreams).find(([id, r]) => 
    r.role === 'teacher' || (teacherUserId && id?.toString() === teacherUserId)
  ) || (!isTeacher && Object.entries(remoteStreams).length > 0 ? Object.entries(remoteStreams)[0] : null);

  // For teacher: identify all student peer streams and pagination for 4x4 grid (16 per page)
  const participantById = new Map(participantsList.map(p => [String(p.student?._id || p.student), p]));
  const studentPeers = Object.entries(remoteStreams).filter(([id, r]) => 
    r.role !== 'teacher' && (!teacherUserId || id?.toString() !== teacherUserId)
  ).sort(([a], [b]) => compareStudentUsn(participantById.get(a) || { _id: a }, participantById.get(b) || { _id: b }));
  const totalStudentPages = Math.max(1, Math.ceil(studentPeers.length / 16));
  const currentStudents = studentPeers.slice(teacherGridPage * 16, (teacherGridPage + 1) * 16);

  // Dynamic Auto-Fit Grid Calculations (1 student fills 100%, 2 fills 50% each, etc.)
  const studentCount = currentStudents.length;
  let gridCols = 1;
  let gridRows = 1;

  if (studentCount <= 1) {
    gridCols = 1;
    gridRows = 1;
  } else if (studentCount === 2) {
    gridCols = 2;
    gridRows = 1;
  } else if (studentCount <= 4) {
    gridCols = 2;
    gridRows = 2;
  } else if (studentCount <= 6) {
    gridCols = 3;
    gridRows = 2;
  } else if (studentCount <= 9) {
    gridCols = 3;
    gridRows = 3;
  } else if (studentCount <= 12) {
    gridCols = 4;
    gridRows = 3;
  } else {
    gridCols = 4;
    gridRows = 4;
  }

  return (
    <div
      ref={roomContainerRef}
      className={`relative w-full ${
        isFullscreen
          ? 'fixed inset-0 z-[9999] h-screen w-screen rounded-none border-0'
          : 'h-[88vh] min-h-[580px] rounded-2xl sm:rounded-3xl border border-[#133966]'
      } bg-[#020813] text-white overflow-hidden flex flex-col shadow-2xl`}
    >
      
      {/* ── Top Bar: Class info, Live badge, 80% Attendance progress ─────────── */}
      <div className="shrink-0 min-h-[3.5rem] h-auto py-1.5 bg-[#040d1a]/95 backdrop-blur-md border-b border-[#133966] px-3 sm:px-6 flex flex-wrap items-center justify-between gap-2 z-20">
        
        {/* Left: Class details */}
        <div className="flex items-center gap-2 sm:gap-3 min-w-0">
          <div className="flex items-center gap-1.5 px-2 sm:px-2.5 py-1 rounded-full bg-rose-500/20 border border-rose-500/40 text-rose-400 text-[10px] sm:text-xs font-black tracking-wider uppercase shrink-0">
            <Radio className="w-3 sm:w-3.5 h-3 sm:h-3.5 animate-pulse text-rose-500" />
            LIVE

    </div>
          <div className="min-w-0">
            <h2 className="text-xs sm:text-base font-extrabold text-white truncate flex items-center gap-1.5 sm:gap-2">
              <span className="truncate">{classInfo?.title || 'Live Online Class'}</span>
              <span className="text-[10px] sm:text-[11px] font-mono font-bold px-1.5 sm:px-2 py-0.5 rounded-md bg-[#00a896]/20 text-[#00C49F] border border-[#00a896]/40 shrink-0">
                Div {classInfo?.division}
              </span>
            </h2>
            <p className="text-[10px] sm:text-[11px] text-cyan-200/70 truncate hidden sm:block">
              {classInfo?.courseCode} · Faculty: {classInfo?.teacherName}
            </p>

    </div>

    </div>

        {/* Center / Right: Real-time Attendance & Elapsed Timer */}
        <div className="flex items-center gap-2 sm:gap-3 shrink-0">
          
          {/* Class duration timer */}
          <div className="flex items-center gap-1 sm:gap-1.5 px-2.5 sm:px-3 py-1 rounded-xl bg-[#071b34] border border-[#133966] text-[11px] sm:text-xs font-mono font-bold text-slate-300">
            <Clock className="w-3.5 h-3.5 text-[#00C49F]" />
            <span>{formatTime(elapsedSeconds)}</span>

    </div>

          {/* Student's Live 80% Attendance Eligibility Badge */}
          {!isTeacher && (
            <div className={`hidden sm:flex items-center gap-2 px-3 py-1 rounded-xl border text-xs font-bold transition-all ${
              studentStats.attendancePercentage >= 80
                ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                : 'bg-amber-500/15 border-amber-500/40 text-amber-300'
            }`}>
              {studentStats.attendancePercentage >= 80 ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-400" />
              ) : (
                <Clock className="w-4 h-4 text-amber-400 animate-spin" />
              )}
              <div className="flex flex-col text-left leading-none">
                <span className="text-[10px] uppercase font-mono tracking-wider opacity-80">
                  {studentStats.attendancePercentage >= 80 ? 'Attendance Earned' : '80% Required'}
                </span>
                <span className="font-extrabold text-[11px]">
                  {studentStats.attendancePercentage}% ({formatTime(studentStats.totalSecondsAttended)})
                </span>

    </div>

    </div>
          )}

          {/* Teacher: Connected count & Global Controls */}
          {isTeacher && (
            <div className="flex items-center gap-1.5 flex-wrap">
              <div className="hidden sm:flex items-center gap-1.5 px-2.5 py-1 rounded-xl bg-[#071b34] border border-[#133966] text-xs font-bold text-cyan-300">
                <Users className="w-3.5 h-3.5 text-[#00C49F]" />
                <span>{participantsList.length} Connected</span>

    </div>

              {/* Mute All / Unmute All */}
              <button
                onClick={() => handleRemoteControl('all', 'mute-all')}
                className="px-2.5 py-1 rounded-xl bg-rose-500/20 hover:bg-rose-500/30 border border-rose-500/40 text-rose-300 text-xs font-bold flex items-center gap-1 shadow-sm transition-all active:scale-95 cursor-pointer"
                title="Mute all students' microphones"
              >
                <MicOff className="w-3.5 h-3.5" />
                <span>Mute All</span>
              </button>

              <button
                onClick={() => handleRemoteControl('all', 'unmute-all')}
                className="px-2.5 py-1 rounded-xl bg-[#00a896]/20 hover:bg-[#00a896]/30 border border-[#00a896]/40 text-[#00C49F] text-xs font-bold flex items-center gap-1 shadow-sm transition-all active:scale-95 cursor-pointer"
                title="Unmute all students' microphones"
              >
                <Mic className="w-3.5 h-3.5" />
                <span>Unmute All</span>
              </button>

              {/* Video Off All / Enable All Video */}
              <button
                onClick={() => handleRemoteControl('all', 'stop-all-video')}
                className="flex px-2 py-1 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-300 text-xs font-bold items-center gap-1 shadow-sm transition-all active:scale-95 cursor-pointer"
                title="Turn off all students' video"
              >
                <VideoOff className="w-3.5 h-3.5" />
                <span>Stop Video All</span>
              </button>

              <button
                onClick={() => handleRemoteControl('all', 'enable-all-video')}
                className="flex px-2 py-1 rounded-xl bg-[#071b34] hover:bg-[#0b2444] border border-[#133966] text-[#00C49F] text-xs font-bold items-center gap-1 shadow-sm transition-all active:scale-95 cursor-pointer"
                title="Enable all students' video"
              >
                <Video className="w-3.5 h-3.5" />
                <span>Enable Video All</span>
              </button>

    </div>
          )}

          {/* Fullscreen Button */}
          <button
            onClick={toggleFullscreen}
            className="p-1.5 sm:p-2 rounded-xl text-slate-400 hover:text-white hover:bg-[#071b34] border border-transparent hover:border-[#133966] transition-all cursor-pointer"
            title="Toggle Fullscreen"
          >
            {isFullscreen ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
          </button>

    </div>


    </div>

      {/* ── Main Stage Area: Video Grid + Sidebar Panels ──────────────────────── */}
      <div className="flex-1 flex overflow-hidden relative">
        
        {/* Stream Error alert banner if camera was denied */}
        {streamError && (
          <div className="absolute top-3 left-1/2 -translate-x-1/2 z-40 max-w-md bg-amber-500/90 text-slate-950 font-bold text-xs px-4 py-2 rounded-xl shadow-xl flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>{streamError}</span>
            <button onClick={() => setStreamError('')} className="ml-auto p-1 text-slate-900 hover:text-black">
              <X className="w-3.5 h-3.5" />
            </button>

    </div>
        )}

        {/* Hand Raise Alert Banner for Teacher */}
        {isTeacher && handRaiseNotification && (
          <div className="absolute top-3 left-1/2 -translate-x-1/2 z-40 bg-gradient-to-r from-amber-500 to-amber-600 text-slate-950 px-4 py-2 rounded-2xl shadow-2xl flex items-center gap-3 border border-amber-300 animate-in slide-in-from-top duration-200">
            <Hand className="w-4 h-4 animate-bounce" />
            <span className="text-xs font-black">
              {handRaiseNotification.studentName} has a doubt!
            </span>
            <button
              onClick={() => {
                handleRemoteControl(handRaiseNotification.studentId, 'unmute-audio');
                setHandRaiseNotification(null);
              }}
              className="px-3 py-1 bg-[#040d1a] hover:bg-black text-[#00C49F] font-bold text-xs rounded-xl transition-all shadow-md flex items-center gap-1 cursor-pointer"
            >
              <Mic className="w-3.5 h-3.5 text-[#00C49F]" />
              <span>Unmute to Ask Doubts</span>
            </button>
            <button
              onClick={() => {
                lowerStudentHand(handRaiseNotification.studentId);
                setHandRaiseNotification(null);
              }}
              className="p-1 text-slate-900 hover:text-black rounded-lg cursor-pointer"
              title="Dismiss"
            >
              <X className="w-4 h-4" />
            </button>

    </div>
        )}

        {/* User Notification Pill for BOTH teacher and students */}
        {userNotice && (
          <div className="absolute top-3 left-1/2 -translate-x-1/2 z-40 bg-slate-900/95 text-cyan-300 px-4 py-2 rounded-2xl shadow-2xl flex items-center gap-2 border border-[#00C49F] text-xs font-bold animate-in fade-in duration-200">
            <span>{userNotice}</span>
            <button onClick={() => setUserNotice('')} className="p-1 text-slate-400 hover:text-white cursor-pointer">
              <X className="w-3.5 h-3.5" />
            </button>

    </div>
        )}

        {/* Main Video Presentation Stage */}
        <div className="flex-1 flex flex-col relative overflow-hidden bg-[#020813] p-1.5 sm:p-2 min-h-0">
          
          {/* ── TEACHER VIEW: 4 COLUMNS × 4 ROWS OF STUDENTS ──────────────────── */}
          {isTeacher ? (
            <div className="flex-1 flex flex-col min-h-0 w-full relative rounded-2xl overflow-hidden border border-[#133966] bg-[#040d1a]">
              
              {/* Teacher Top Control Strip for 4x4 Grid & Screen Share */}
              <div className="shrink-0 h-10 px-3 bg-[#071b34] border-b border-[#133966] flex items-center justify-between gap-2 z-10">
                <div className="flex items-center gap-2">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-slate-300 font-mono flex items-center gap-1.5">
                    <Users className="w-3.5 h-3.5 text-[#00C49F]" />
                    {studentCount === 1 ? 'Student Live Video (Full Stage)' : `Students Monitor (${studentCount} Views)`}
                  </span>
                  <span className="px-2 py-0.5 rounded-full bg-[#00a896]/20 text-[#00C49F] border border-[#00a896]/40 text-[10px] font-mono font-bold">
                    {studentPeers.length} Active
                  </span>

    </div>

                <div className="flex items-center gap-2">
                  {/* View Switcher if Teacher is Screen Sharing */}
                  {isScreenSharing && (
                    <div className="flex items-center gap-1 p-0.5 rounded-xl bg-[#040d1a] border border-[#133966] text-xs font-bold">
                      <button
                        onClick={() => setTeacherViewMode('grid')}
                        className={`px-2.5 py-0.5 rounded-lg transition-all ${
                          teacherViewMode === 'grid'
                            ? 'bg-[#00a896] text-[#040d1a]'
                            : 'text-slate-400 hover:text-white'
                        }`}
                      >
                        Student Grid
                      </button>
                      <button
                        onClick={() => setTeacherViewMode('screen')}
                        className={`px-2.5 py-0.5 rounded-lg transition-all ${
                          teacherViewMode === 'screen'
                            ? 'bg-cyan-500 text-slate-950'
                            : 'text-slate-400 hover:text-white'
                        }`}
                      >
                        Screen Share
                      </button>

    </div>
                  )}

                  {/* Multi-page Pagination for more than 16 students */}
                  {totalStudentPages > 1 && (
                    <div className="flex items-center gap-1 bg-[#040d1a] px-2 py-0.5 rounded-lg border border-[#133966] text-[10px] font-mono">
                      <button
                        onClick={() => setTeacherGridPage(prev => Math.max(0, prev - 1))}
                        disabled={teacherGridPage === 0}
                        className="text-slate-400 hover:text-white disabled:opacity-30 px-1"
                        title="Previous 16 students"
                      >
                        ◀
                      </button>
                      <span className="text-cyan-300 px-1">
                        Page {teacherGridPage + 1}/{totalStudentPages}
                      </span>
                      <button
                        onClick={() => setTeacherGridPage(prev => Math.min(totalStudentPages - 1, prev + 1))}
                        disabled={teacherGridPage >= totalStudentPages - 1}
                        className="text-slate-400 hover:text-white disabled:opacity-30 px-1"
                        title="Next 16 students"
                      >
                        ▶
                      </button>

    </div>
                  )}

                  {/* Dedicated Fullscreen Button */}
                  <button
                    onClick={toggleFullscreen}
                    className="px-2.5 py-1 rounded-xl bg-[#040d1a] hover:bg-[#0b2444] border border-[#133966] hover:border-[#00C49F] text-[#00C49F] text-xs font-bold flex items-center gap-1.5 transition-all shadow-sm cursor-pointer"
                    title="Toggle Fullscreen"
                  >
                    {isFullscreen ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
                    <span className="hidden sm:inline">{isFullscreen ? 'Exit Fullscreen' : 'Fullscreen'}</span>
                  </button>

    </div>

    </div>

              {/* Grid Body: Teacher Screen Share OR Dynamic Responsive Students Grid */}
              {isScreenSharing && teacherViewMode === 'screen' ? (
                <div className="flex-1 w-full relative bg-black flex items-center justify-center min-h-0">
                  <video
                    ref={(el) => {
                      screenShareVideoRef.current = el;
                      if (el && screenStream && el.srcObject !== screenStream) {
                        el.srcObject = screenStream;
                        el.play().catch(e => console.warn('Screen play warning:', e));
                      }
                    }}
                    autoPlay
                    playsInline
                    muted
                    className="w-full h-full object-contain"
                  />
                  <div className="absolute top-3 left-3 px-3 py-1 rounded-xl bg-cyan-950/85 border border-cyan-500/50 text-cyan-300 text-xs font-bold flex items-center gap-1.5 shadow-lg backdrop-blur-md">
                    <ScreenShare className="w-4 h-4 text-cyan-400 animate-pulse" />
                    <span>Presenting Your Screen</span>

    </div>

    </div>
              ) : currentStudents.length === 0 ? (
                /* No students connected yet: Waiting Room */
                <div className="flex-1 w-full h-full flex flex-col items-center justify-center p-6 text-center bg-[#020813]">
                  <div className="w-16 h-16 rounded-2xl bg-[#071b34] border border-[#133966] flex items-center justify-center text-[#00C49F] mb-3 animate-pulse">
                    <Users className="w-8 h-8" />

    </div>
                  <h3 className="text-base font-bold text-white">Live Classroom Ready</h3>
                  <p className="text-xs text-slate-400 max-w-sm mt-1">
                    Waiting for students of Division {classInfo?.division || 'A'} to join. Once joined, video will immediately fill the screen.
                  </p>

    </div>
              ) : (
                /* Dynamic Responsive Student Grid: 1 student fills 100%, 2 fills 50% each, etc. */
                <div
                  className="flex-1 min-h-0 w-full p-1.5 sm:p-2 grid gap-1.5 sm:gap-2 overflow-hidden bg-[#020813]"
                  style={{
                    gridTemplateColumns: `repeat(${gridCols}, minmax(0, 1fr))`,
                    gridTemplateRows: `repeat(${gridRows}, minmax(0, 1fr))`
                  }}
                >
                  {currentStudents.map(([peerId, remote]) => (
                    <div key={peerId} className="w-full h-full min-h-0 min-w-0 overflow-hidden rounded-2xl">
                      <RemoteVideoTile
                        peerId={peerId}
                        remote={remote}
                        raisedHands={raisedHands}
                        isMainStage={currentStudents.length === 1}
                        isTeacher={true}
                        onRemoteControl={handleRemoteControl}
                      />

    </div>
                  ))}

    </div>
              )}


    </div>
          ) : (
            /* ── STUDENT VIEW: ONLY TEACHER IS VISIBLE (CAMERA OR SCREEN SHARE) ─── */
            <div className="flex-1 w-full h-full relative bg-black flex items-center justify-center rounded-2xl overflow-hidden border border-[#133966] min-h-0">
              {teacherPeer ? (
                <>
                  <RemoteVideoTile
                    peerId={teacherPeer[0]}
                    remote={teacherPeer[1]}
                    raisedHands={raisedHands}
                    isMainStage={true}
                    isScreenShareActive={teacherScreenSharing}
                  />
                  {/* Fullscreen Button on Teacher's Video */}
                  <button
                    onClick={toggleFullscreen}
                    className="absolute top-3 right-3 z-30 px-3 py-1.5 rounded-xl bg-[#040d1a]/85 hover:bg-[#071b34] text-white border border-[#133966] hover:border-[#00C49F] text-xs font-bold flex items-center gap-1.5 shadow-lg backdrop-blur-md transition-all group"
                    title="Fullscreen Faculty Video"
                  >
                    {isFullscreen ? <Minimize2 className="w-3.5 h-3.5 text-[#00C49F]" /> : <Maximize2 className="w-3.5 h-3.5 text-[#00C49F]" />}
                    <span className="hidden sm:inline">{isFullscreen ? 'Exit Fullscreen' : 'Fullscreen'}</span>
                  </button>
                </>
              ) : (
                <div className="flex flex-col items-center justify-center p-6 text-center">
                  <div className="w-16 h-16 rounded-2xl bg-[#071b34] border border-[#133966] flex items-center justify-center text-[#00C49F] mb-3 animate-pulse">
                    <Video className="w-8 h-8" />

    </div>
                  <h3 className="text-base font-bold text-white">Connecting to Faculty Live Stream...</h3>
                  <p className="text-xs text-slate-400 max-w-sm mt-1">
                    Synchronizing lecture feed with {classInfo?.teacherName || 'Faculty'}. Audio and video are establishing.
                  </p>

    </div>
              )}

    </div>
          )}

          {/* ── FLOATING SELF-PREVIEW WINDOW (Picture-in-Picture at Right Bottom for BOTH) ─── */}
          <div className="absolute bottom-3 right-3 sm:bottom-4 sm:right-4 z-30 w-28 h-20 sm:w-48 sm:h-32 rounded-2xl border-2 border-[#00C49F] overflow-hidden shadow-2xl bg-[#071b34]/95 backdrop-blur-md group transition-all hover:scale-105">
            {isVideoOn ? (
              <video
                ref={(el) => {
                  localVideoRef.current = el;
                  if (el && localStream && el.srcObject !== localStream) {
                    el.srcObject = localStream;
                    el.play().catch(e => console.warn('Preview play warning:', e));
                  }
                }}
                autoPlay
                playsInline
                muted
                className="w-full h-full object-cover -scale-x-100"
              />
            ) : (
              <div className="w-full h-full flex flex-col items-center justify-center p-2 bg-[#040d1a]">
                <div className="w-9 h-9 rounded-full bg-[#071b34] border border-[#00C49F] flex items-center justify-center font-bold text-white text-xs">
                  {user?.name?.charAt(0) || 'U'}

    </div>
                <span className="text-[9px] text-slate-400 mt-1 font-mono">Camera Off</span>

    </div>
            )}

            {/* Self Preview Label */}
            <div className="absolute bottom-1 left-1 right-1 flex items-center justify-between pointer-events-none">
              <div className="px-1.5 py-0.5 rounded-md bg-[#040d1a]/90 border border-[#133966] text-[9px] font-bold text-white flex items-center gap-1">
                <span className="truncate max-w-[75px]">{user.name}</span>
                <span className="text-[8px] text-[#00C49F]">(You)</span>
                {isHandRaised && !isTeacher && <span>✋</span>}

    </div>
              <div className="flex items-center gap-1">
                {!isMicOn && (
                  <span className="p-0.5 rounded bg-rose-500 text-white">
                    <MicOff className="w-2.5 h-2.5" />
                  </span>
                )}

    </div>

    </div>

    </div>


    </div>

        {/* ── Slide-Out Sidebar: Chat Panel or Participants Panel ────────────── */}
        {activePanel !== 'none' && (
          <aside className="w-full sm:w-80 md:w-96 bg-[#040d1a] border-l border-[#133966] flex flex-col z-20 animate-in slide-in-from-right duration-200 absolute sm:relative inset-y-0 right-0">
            
            {/* Panel Header */}
            <div className="h-14 border-b border-[#133966] px-4 flex items-center justify-between">
              <div className="flex items-center gap-2">
                {activePanel === 'chat' ? (
                  <>
                    <MessageSquare className="w-4 h-4 text-[#00C49F]" />
                    <span className="text-xs font-bold text-white uppercase tracking-wider">Live Class Chat</span>
                  </>
                ) : (
                  <>
                    <Users className="w-4 h-4 text-[#00C49F]" />
                    <span className="text-xs font-bold text-white uppercase tracking-wider">
                      Participants ({participantsList.length})
                    </span>
                  </>
                )}

    </div>
              <button
                onClick={() => setActivePanel('none')}
                className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-[#071b34]"
              >
                <X className="w-4 h-4" />
              </button>

    </div>

            {/* Panel Body: CHAT */}
            {activePanel === 'chat' && (
              <div className="flex-1 flex flex-col overflow-hidden">
                <div ref={chatScrollRef} className="flex-1 p-3 space-y-3 overflow-y-auto">
                  {chatMessages.length === 0 ? (
                    <div className="text-center py-12 text-slate-500 text-xs">
                      No messages yet. Send a message to start the lecture discussion!

    </div>
                  ) : (
                    chatMessages.map((msg, idx) => (
                      <div
                        key={idx}
                        className={`p-2.5 rounded-2xl text-xs space-y-1 ${
                          msg.senderId === user._id
                            ? 'bg-[#00a896]/20 border border-[#00a896]/40 ml-6 text-white'
                            : 'bg-[#071b34] border border-[#133966] mr-6 text-slate-200'
                        }`}
                      >
                        <div className="flex items-center justify-between text-[10px] text-slate-400 font-mono">
                          <span className="font-bold flex items-center gap-1 text-[#00C49F]">
                            {msg.senderName}
                            {msg.senderRole === 'teacher' && (
                              <span className="px-1 py-0.2 rounded bg-rose-500/20 text-rose-300 text-[9px] uppercase">
                                Faculty
                              </span>
                            )}
                          </span>
                          <span>
                            {new Date(msg.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                          </span>

    </div>
                        <p className="text-xs leading-relaxed break-words">{msg.message}</p>

    </div>
                    ))
                  )}

    </div>

                {/* Chat Input Bar */}
                <form onSubmit={handleSendMessage} className="p-3 border-t border-[#133966] bg-[#071b34] flex gap-2">
                  <input
                    type="text"
                    value={chatInput}
                    onChange={(e) => setChatInput(e.target.value)}
                    placeholder="Type a message to class..."
                    className="flex-1 px-3 py-2 rounded-xl bg-[#040d1a] border border-[#133966] text-white text-xs placeholder:text-slate-500 focus:outline-none focus:border-[#00C49F]"
                  />
                  <button
                    type="submit"
                    disabled={!chatInput.trim()}
                    className="p-2 rounded-xl bg-gradient-to-r from-[#00a896] to-[#00C49F] text-[#040d1a] disabled:opacity-40 hover:scale-105 transition-all shadow-md font-bold"
                  >
                    <Send className="w-4 h-4" />
                  </button>
                </form>

    </div>
            )}

            {/* Panel Body: PARTICIPANTS & ATTENDANCE STATUS */}
            {activePanel === 'participants' && (
              <div className="flex-1 p-3 overflow-y-auto space-y-2">
                
                {/* Raised Hands Section (Teacher can lower student hands) */}
                {raisedHands.length > 0 && (
                  <div className="p-3 rounded-2xl bg-amber-500/10 border border-amber-500/30 mb-3 space-y-2">
                    <span className="text-[10px] font-bold uppercase tracking-wider text-amber-300 flex items-center gap-1">
                      <Hand className="w-3.5 h-3.5 text-amber-400" />
                      Raised Hands ({raisedHands.length})
                    </span>
                    {raisedHands.map((rh, idx) => (
                      <div key={idx} className="flex items-center justify-between text-xs p-1.5 rounded-lg bg-[#040d1a]">
                        <span className="font-bold text-white">{rh.studentName}</span>
                        {isTeacher && (
                          <button
                            onClick={() => lowerStudentHand(rh.studentId)}
                            className="text-[10px] text-amber-400 hover:text-white underline font-semibold"
                          >
                            Lower Hand
                          </button>
                        )}

    </div>
                    ))}

    </div>
                )}

                {/* All Participants with Live 80% indicator */}
                <div className="text-[10px] font-mono text-slate-400 uppercase tracking-wider px-1">
                  Enrolled Students (Division {classInfo?.division})

    </div>

                {[...participantsList].sort(compareStudentUsn).map((p, idx) => {
                  const currentPercent = elapsedSeconds > 0
                    ? Math.min(100, Math.round(((p.totalSecondsAttended || 0) / elapsedSeconds) * 100))
                    : 0;
                  const isEligible = currentPercent >= 80;

                  return (
                    <div
                      key={idx}
                      className="p-2.5 rounded-xl bg-[#071b34] border border-[#133966] flex items-center justify-between gap-2"
                    >
                      <div className="min-w-0">
                        <div className="font-bold text-xs text-white truncate flex items-center gap-1.5">
                          <span>{p.name}</span>
                          {raisedHands.some(h => h.studentId === p.student) && <span>✋</span>}

    </div>
                        <div className="text-[10px] font-mono text-slate-400 truncate">
                          {p.usn} · Attended: {formatTime(p.totalSecondsAttended || 0)}

    </div>

    </div>

                      {/* 80% Threshold Status Pill */}
                      <div className="shrink-0 text-right">
                        <span className={`text-[10px] font-mono font-bold px-2 py-0.5 rounded-md border ${
                          isEligible
                            ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
                            : 'bg-amber-500/15 text-amber-300 border-amber-500/40'
                        }`}>
                          {currentPercent}% {isEligible ? '✓' : ''}
                        </span>
                        <span className="block text-[9px] text-slate-400 mt-0.5">
                          {isEligible ? 'Eligible' : '<80%'}
                        </span>

    </div>

    </div>
                  );
                })}

    </div>
            )}

          </aside>
        )}


    </div>

      {/* ── Bottom Control Dock: All Buttons & Interactive Functions ─────────── */}
      <div className="shrink-0 h-16 sm:h-20 bg-[#040d1a] border-t border-[#133966] px-2 sm:px-6 flex items-center justify-between gap-1.5 sm:gap-2 z-20">
        
        {/* Left: Division & Live Status indicator */}
        <div className="hidden lg:flex items-center gap-2 text-xs text-slate-400 font-mono">
          <span className="w-2.5 h-2.5 rounded-full bg-[#00C49F] animate-ping" />
          <span>Live Connected · Div {classInfo?.division}</span>

    </div>

        {/* Center: Essential Controls */}
        <div className="flex items-center gap-1.5 sm:gap-3 mx-auto">
          
          {/* Mic Toggle Button */}
          <button
            onClick={toggleMic}
            className={`p-2.5 sm:p-3 rounded-2xl border transition-all active:scale-95 touch-manipulation cursor-pointer ${
              isMicOn
                ? 'bg-[#071b34] hover:bg-[#0b2444] border-[#133966] text-white hover:border-[#00C49F]'
                : 'bg-rose-500/20 hover:bg-rose-500/30 border-rose-500/40 text-rose-400'
            }`}
            title={isMicOn ? 'Mute Microphone' : 'Unmute Microphone'}
          >
            {isMicOn ? <Mic className="w-4 h-4 sm:w-5 sm:h-5 text-[#00C49F]" /> : <MicOff className="w-4 h-4 sm:w-5 sm:h-5" />}
          </button>

          {/* Camera Toggle Button */}
          <button
            onClick={toggleCamera}
            className={`p-2.5 sm:p-3 rounded-2xl border transition-all active:scale-95 touch-manipulation cursor-pointer ${
              isVideoOn
                ? 'bg-[#071b34] hover:bg-[#0b2444] border-[#133966] text-white hover:border-[#00C49F]'
                : 'bg-rose-500/20 hover:bg-rose-500/30 border-rose-500/40 text-rose-400'
            }`}
            title={isVideoOn ? 'Turn Camera Off' : 'Turn Camera On'}
          >
            {isVideoOn ? <Video className="w-4 h-4 sm:w-5 sm:h-5 text-[#00C49F]" /> : <VideoOff className="w-4 h-4 sm:w-5 sm:h-5" />}
          </button>

          {/* Screen Share Button - TEACHER ONLY (PER REQUIREMENT: students cannot share screen) */}
          {isTeacher && (
            <button
              onClick={toggleScreenShare}
              className={`p-2.5 sm:p-3 rounded-2xl border transition-all active:scale-95 touch-manipulation cursor-pointer ${
                isScreenSharing
                  ? 'bg-cyan-500 text-slate-950 font-bold border-cyan-400 shadow-lg shadow-cyan-500/20'
                  : 'bg-[#071b34] hover:bg-[#0b2444] border-[#133966] text-white hover:border-[#00C49F]'
              }`}
              title={isScreenSharing ? 'Stop Screen Sharing' : 'Share Screen (Faculty Only)'}
            >
              <ScreenShare className="w-4 h-4 sm:w-5 sm:h-5" />
            </button>
          )}

          {/* Raise Hand Button - STUDENTS ONLY (PER REQUIREMENT: removed for teacher) */}
          {!isTeacher && (
            <button
              onClick={toggleRaiseHand}
              className={`relative p-2.5 sm:p-3 rounded-2xl border transition-all active:scale-95 touch-manipulation cursor-pointer ${
                isHandRaised
                  ? 'bg-amber-500 text-slate-950 font-bold border-amber-400 scale-105 shadow-lg shadow-amber-500/20'
                  : 'bg-[#071b34] hover:bg-[#0b2444] border-[#133966] text-white hover:border-amber-400'
              }`}
              title={isHandRaised ? 'Lower Hand' : 'Raise Hand'}
            >
              <Hand className="w-4 h-4 sm:w-5 sm:h-5" />
            </button>
          )}

          {/* Live Chat Panel Toggle */}
          <button
            onClick={() => {
              setActivePanel(prev => prev === 'chat' ? 'none' : 'chat');
              setUnreadChatCount(0);
            }}
            className={`relative p-2.5 sm:p-3 rounded-2xl border transition-all active:scale-95 touch-manipulation cursor-pointer ${
              activePanel === 'chat'
                ? 'bg-[#00a896]/20 border-[#00C49F] text-[#00C49F]'
                : 'bg-[#071b34] hover:bg-[#0b2444] border-[#133966] text-white hover:border-[#00C49F]'
            }`}
            title="Open Live Chat"
          >
            <MessageSquare className="w-4 h-4 sm:w-5 sm:h-5" />
            {unreadChatCount > 0 && (
              <span className="absolute -top-1 -right-1 w-5 h-5 rounded-full bg-[#00C49F] text-slate-950 text-[10px] font-black flex items-center justify-center animate-bounce">
                {unreadChatCount}
              </span>
            )}
          </button>

          {/* Participants Panel Toggle (Shows raised hands counter badge to teacher) */}
          <button
            onClick={() => setActivePanel(prev => prev === 'participants' ? 'none' : 'participants')}
            className={`relative p-2.5 sm:p-3 rounded-2xl border transition-all active:scale-95 touch-manipulation cursor-pointer ${
              activePanel === 'participants'
                ? 'bg-[#00a896]/20 border-[#00C49F] text-[#00C49F]'
                : 'bg-[#071b34] hover:bg-[#0b2444] border-[#133966] text-white hover:border-[#00C49F]'
            }`}
            title="View Participants & Attendance Status"
          >
            <Users className="w-4 h-4 sm:w-5 sm:h-5" />
            {raisedHands.length > 0 && isTeacher && (
              <span className="absolute -top-1 -right-1 w-5 h-5 rounded-full bg-amber-500 text-slate-950 text-[10px] font-black flex items-center justify-center animate-bounce" title={`${raisedHands.length} student(s) raised hand`}>
                ✋{raisedHands.length}
              </span>
            )}
          </button>


    </div>

        {/* Right: End Class (Teacher) or Leave Class (Student) */}
        <div className="flex items-center gap-2">
          {isTeacher ? (
            <button
              onClick={() => setShowEndModal(true)}
              className="px-3 sm:px-4 py-2 sm:py-2.5 rounded-2xl bg-rose-600 hover:bg-rose-500 text-white font-bold text-xs flex items-center gap-1.5 sm:gap-2 shadow-lg shadow-rose-600/30 transition-all hover:scale-105 active:scale-95 touch-manipulation cursor-pointer"
            >
              <PhoneOff className="w-4 h-4" />
              <span className="hidden sm:inline">End Class & Record Attendance</span>
              <span className="sm:hidden">End</span>
            </button>
          ) : (
            <button
              onClick={handleStudentLeave}
              className="px-3 sm:px-4 py-2 sm:py-2.5 rounded-2xl bg-rose-500/20 hover:bg-rose-500/30 text-rose-300 border border-rose-500/40 font-bold text-xs flex items-center gap-1.5 sm:gap-2 transition-all active:scale-95 touch-manipulation cursor-pointer"
            >
              <PhoneOff className="w-4 h-4" />
              <span className="hidden sm:inline">Leave Class</span>
              <span className="sm:hidden">Leave</span>
            </button>
          )}

    </div>


    </div>

      {/* ── Modal: Teacher End Class Confirmation & 80% Rule Summary ────────── */}
      {showEndModal && (
        <div className="fixed inset-0 z-50 bg-[#040d1a]/85 backdrop-blur-md flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-[#071b34] border border-[#133966] rounded-3xl p-6 shadow-2xl text-white space-y-4 animate-in zoom-in-95">
            <div className="w-12 h-12 rounded-2xl bg-rose-500/20 text-rose-400 border border-rose-500/30 flex items-center justify-center">
              <ShieldCheck className="w-6 h-6 text-[#00C49F]" />

    </div>

            <div>
              <h3 className="text-lg font-black text-white">End Class & Finalize Attendance?</h3>
              <p className="text-xs text-slate-300 mt-1">
                This will terminate the live session and automatically record attendance in the official database
                for Division <strong className="text-white">{classInfo?.division}</strong>.
              </p>

    </div>

            {/* 80% Threshold Rule Explainer */}
            <div className="p-3 rounded-2xl bg-[#040d1a] border border-[#133966] space-y-2 text-xs">
              <div className="flex items-center justify-between text-slate-400">
                <span>Class Duration:</span>
                <span className="font-bold text-white font-mono">{formatTime(elapsedSeconds)}</span>

    </div>
              <div className="flex items-center justify-between text-slate-400">
                <span>Rule Applied:</span>
                <span className="font-bold text-[#00C49F]">80% Attendance Threshold</span>

    </div>
              <p className="text-[11px] text-cyan-200/80 pt-1 border-t border-[#133966]">
                Students who stayed for at least 80% of this duration will be automatically marked <strong className="text-emerald-400">Present</strong>.
                Students with less than 80% attendance will be marked <strong className="text-rose-400">Absent</strong>.
              </p>

    </div>

            <div className="flex items-center justify-end gap-3 pt-2">
              <button
                type="button"
                onClick={() => setShowEndModal(false)}
                disabled={endingClass}
                className="px-4 py-2 rounded-xl text-xs font-bold text-slate-400 hover:text-white"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleEndClass}
                disabled={endingClass}
                className="px-5 py-2.5 rounded-xl bg-gradient-to-r from-rose-600 to-rose-500 hover:from-rose-500 hover:to-rose-400 text-white text-xs font-bold shadow-lg shadow-rose-600/30 transition-all flex items-center gap-2"
              >
                {endingClass ? (
                  <>
                    <div className="w-3.5 h-3.5 border-2 border-white border-t-transparent rounded-full animate-spin" />
                    Recording Attendance...
                  </>
                ) : (
                  <>
                    <CheckCircle2 className="w-4 h-4" />
                    Confirm & Record Attendance
                  </>
                )}
              </button>

    </div>

    </div>

    </div>
      )}

      {/* ── Modal: Class Summary Report after Ended ─────────────────────────── */}
      {endSummary && (
        <div className="fixed inset-0 z-50 bg-[#040d1a]/90 backdrop-blur-md flex items-center justify-center p-4">
          <div className="relative w-full max-w-lg bg-[#071b34] border border-[#00C49F] rounded-3xl p-5 sm:p-6 shadow-2xl text-white space-y-4 text-center max-h-[90vh] flex flex-col">
            <button
              onClick={() => {
                if (onClassEnded) onClassEnded(endSummary);
                else if (onLeave) onLeave();
              }}
              aria-label="Close attendance summary"
              className="absolute top-4 right-4 p-2 rounded-xl bg-[#040d1a] hover:bg-[#0b2444] text-slate-300 hover:text-white border border-[#133966] transition-colors cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
            <div className="w-14 h-14 rounded-2xl bg-[#00a896]/20 border border-[#00a896]/40 text-[#00C49F] flex items-center justify-center mx-auto shrink-0">
              <CheckCircle2 className="w-8 h-8 text-[#00C49F]" />

    </div>

            <div className="shrink-0">
              <h3 className="text-xl font-extrabold text-white">Attendance Recorded Successfully!</h3>
              <p className="text-xs text-slate-300 mt-1">
                Duration: <strong className="text-white font-mono">{formatTime(endSummary.totalDurationSeconds || (endSummary.totalDurationMinutes * 60))}</strong> · Saved to official attendance records.
              </p>

    </div>

            <div className="grid grid-cols-3 gap-2 p-3 rounded-2xl bg-[#040d1a] border border-[#133966] text-xs shrink-0">
              <div>
                <span className="block text-slate-400 text-[10px]">Total</span>
                <span className="font-extrabold text-base text-white">{endSummary.totalEnrolled}</span>

    </div>
              <div>
                <span className="block text-emerald-400 text-[10px]">Present (≥80%)</span>
                <span className="font-extrabold text-base text-emerald-300">{endSummary.totalPresent}</span>

    </div>
              <div>
                <span className="block text-rose-400 text-[10px]">Absent (&lt;80%)</span>
                <span className="font-extrabold text-base text-rose-300">{endSummary.totalAbsent}</span>

    </div>

    </div>

            {/* Per-Student Attendance Duration Breakdown */}
            {endSummary.studentAttendance && endSummary.studentAttendance.length > 0 && (
              <div className="flex-1 min-h-0 overflow-y-auto rounded-2xl bg-[#040d1a] border border-[#133966] p-3 text-left space-y-2">
                <div className="text-[10px] font-mono uppercase tracking-wider text-cyan-300 font-bold sticky top-0 bg-[#040d1a] pb-1 border-b border-[#133966]">
                  Student Attendance Breakdown ({endSummary.studentAttendance.length})

    </div>
                {endSummary.studentAttendance.map((s, idx) => (
                  <div
                    key={s.studentId || idx}
                    className="flex items-center justify-between gap-2 p-2 rounded-xl bg-[#071b34]/80 border border-[#133966]/70 text-xs"
                  >
                    <div className="min-w-0">
                      <div className="font-bold text-white truncate">{s.name}</div>
                      <div className="text-[10px] font-mono text-slate-400 truncate">
                        {s.usn} · Attended: <strong className="text-cyan-300">{formatTime(s.secondsAttended || 0)}</strong>

    </div>

    </div>
                    <div className="shrink-0 flex items-center gap-2">
                      <span className="font-mono font-bold text-slate-200">{s.attendancePercent}%</span>
                      <span className={`px-2 py-0.5 rounded-md text-[10px] font-bold border ${
                        s.status === 'Present'
                          ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
                          : 'bg-rose-500/20 text-rose-300 border-rose-500/40'
                      }`}>
                        {s.status}
                      </span>

    </div>

    </div>
                ))}

    </div>
            )}

            <button
              onClick={() => {
                if (onClassEnded) onClassEnded(endSummary);
                else if (onLeave) onLeave();
              }}
              className="w-full py-3 rounded-xl bg-gradient-to-r from-[#00a896] to-[#00C49F] text-[#040d1a] font-black text-xs shadow-lg transition-all shrink-0 active:scale-95 touch-manipulation cursor-pointer"
            >
              Return to Dashboard
            </button>

    </div>

    </div>
      )}

      {/* ── Modal: Student Notification When Teacher Ends Class ─────────────── */}
      {!isTeacher && studentClassEndedInfo && (
        <div className="fixed inset-0 z-50 bg-[#040d1a]/90 backdrop-blur-md flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-[#071b34] border border-rose-500/60 rounded-3xl p-6 shadow-2xl text-white space-y-4 text-center">
            <div className="w-14 h-14 rounded-2xl bg-rose-500/20 border border-rose-500/40 text-rose-400 flex items-center justify-center mx-auto">
              <CheckCircle2 className="w-8 h-8 text-[#00C49F]" />
            </div>

            <div>
              <h3 className="text-xl font-extrabold text-white">Online Class Has Ended</h3>
              <p className="text-xs text-slate-300 mt-1.5 leading-relaxed">
                Your teacher ({classInfo?.teacherName || 'Faculty'}) has ended this live session. Your attendance has been calculated and recorded automatically.
              </p>
            </div>

            <div className="grid grid-cols-2 gap-2 p-3 rounded-2xl bg-[#040d1a] border border-[#133966] text-xs">
              <div>
                <span className="block text-slate-400 text-[10px]">Time Attended</span>
                <span className="font-extrabold text-base text-cyan-300 font-mono">
                  {formatTime(Math.round(studentStats.totalSecondsAttended || 0))}
                </span>
              </div>
              <div>
                <span className="block text-slate-400 text-[10px]">Attendance %</span>
                <span className={`font-extrabold text-base font-mono ${
                  studentStats.attendancePercentage >= 80 ? 'text-emerald-400' : 'text-amber-400'
                }`}>
                  {studentStats.attendancePercentage}%
                </span>
              </div>
            </div>

            <button
              onClick={() => {
                if (onClassEnded) onClassEnded(studentClassEndedInfo);
                else if (onLeave) onLeave();
              }}
              className="w-full py-3 rounded-xl bg-gradient-to-r from-[#00a896] to-[#00C49F] text-[#040d1a] font-black text-xs shadow-lg transition-all active:scale-95 touch-manipulation cursor-pointer"
            >
              Return to Dashboard
            </button>
          </div>
        </div>
      )}

    </div>
  );
}
