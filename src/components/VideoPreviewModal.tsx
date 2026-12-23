'use client';

import React, { useEffect, useRef, useState, useCallback } from 'react';
import {
  X,
  Eye,
  Video,
  VideoOff,
  PhoneOff,
  Shield,
  Maximize2,
  Minimize2,
  AlertTriangle,
  FlipHorizontal,
  SwitchCamera,
  ArrowLeftRight,
  ArrowUpDown,
  Plus,
  Minus,
  Columns,
  Rows,
} from 'lucide-react';
import { WebRTCSignal } from '@/lib/chatStore';

interface VideoPreviewModalProps {
  isOpen: boolean;
  isInitiator: boolean;
  currentAuthorId: string; // 'author-1' | 'author-2'
  peerAuthorName: string;
  roomId: string;
  onClose: () => void;
  sendSignal: (type: WebRTCSignal['type'], data?: unknown) => Promise<void>;
  registerSignalListener: (listener: (sig: WebRTCSignal) => void) => () => void;
  onPanicCutAndWipe?: () => void;
  peerTyping?: boolean;
  darkMode?: boolean;
  // Docked split-screen controls
  dockSide?: 'left' | 'right';
  onToggleDockSide?: () => void;
  splitPercent?: number; // 25 to 50
  onSetSplitPercent?: (pct: number) => void;
  isMobilePortrait?: boolean;
  layoutOrientation?: 'horizontal' | 'vertical';
  onToggleLayoutOrientation?: () => void;
  isFullScreen?: boolean;
  onToggleFullScreen?: () => void;
}

const RTC_CONFIG: RTCConfiguration = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'stun:stun2.l.google.com:19302' },
    { urls: 'stun:stun.cloudflare.com:3478' },
    { urls: 'stun:global.stun.twilio.com:3478' },
  ],
  iceCandidatePoolSize: 10,
  bundlePolicy: 'max-bundle',
  rtcpMuxPolicy: 'require',
};

export const VideoPreviewModal: React.FC<VideoPreviewModalProps> = ({
  isOpen,
  isInitiator,
  currentAuthorId,
  peerAuthorName,
  onClose,
  sendSignal,
  registerSignalListener,
  onPanicCutAndWipe,
  peerTyping = false,
  darkMode = false,
  dockSide = 'right',
  onToggleDockSide,
  splitPercent = 35,
  onSetSplitPercent,
  isMobilePortrait = false,
  layoutOrientation = 'horizontal',
  onToggleLayoutOrientation,
  isFullScreen: isFullScreenProp,
  onToggleFullScreen,
}) => {
  const [status, setStatusState] = useState<'requesting' | 'connecting' | 'connected' | 'ended' | 'error'>(
    isInitiator ? 'requesting' : 'connecting'
  );
  const statusRef = useRef(status);
  const setStatus = useCallback((s: 'requesting' | 'connecting' | 'connected' | 'ended' | 'error') => {
    statusRef.current = s;
    setStatusState(s);
  }, []);

  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [cameraNotice, setCameraNotice] = useState<string | null>(null);
  const [facingMode, setFacingMode] = useState<'user' | 'environment'>('user');
  const facingModeRef = useRef<'user' | 'environment'>('user');
  const [isLocalMirrored, setIsLocalMirrored] = useState<boolean>(true); // Front camera starts mirrored, back camera starts unmirrored
  const [isRemoteMirrored, setIsRemoteMirrored] = useState<boolean>(false);
  const [isCameraOff, setIsCameraOff] = useState<boolean>(false);
  const isCameraOffRef = useRef<boolean>(false);
  const [peerCameraOff, setPeerCameraOff] = useState<boolean>(false);
  const peerCameraOffRef = useRef<boolean>(false);
  const [internalFullScreen, setInternalFullScreen] = useState<boolean>(false);

  const isFullScreen = typeof isFullScreenProp === 'boolean' ? isFullScreenProp : internalFullScreen;
  const toggleFullScreen = useCallback(() => {
    if (onToggleFullScreen) {
      onToggleFullScreen();
    } else {
      setInternalFullScreen((prev) => !prev);
    }
  }, [onToggleFullScreen]);

  const localVideoRef = useRef<HTMLVideoElement | null>(null);
  const remoteVideoRef = useRef<HTMLVideoElement | null>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  const remoteStreamRef = useRef<MediaStream | null>(null);
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const videoSenderRef = useRef<RTCRtpSender | null>(null);
  const isCleaningUpRef = useRef<boolean>(false);
  const isSwitchingCameraRef = useRef<boolean>(false);
  const iceCandidatesQueueRef = useRef<RTCIceCandidateInit[]>([]);
  const pendingRawSignalsRef = useRef<WebRTCSignal[]>([]);
  const hasCreatedOfferRef = useRef<boolean>(false);
  const hasAnsweredRef = useRef<boolean>(false);
  const lastRemoteOfferSdpRef = useRef<string | null>(null);
  const wakeLockRef = useRef<WakeLockSentinel | null>(null);
  const cameraNoticeTimeoutRef = useRef<NodeJS.Timeout | null>(null);

  const sendSignalRef = useRef(sendSignal);
  const onCloseRef = useRef(onClose);
  const isInitiatorRef = useRef(isInitiator);
  const onPanicCutAndWipeRef = useRef(onPanicCutAndWipe);

  // Keep screen and hardware decoder awake to prevent mobile OS battery-saver freeze
  const acquireWakeLock = useCallback(async () => {
    try {
      if (typeof navigator !== 'undefined' && 'wakeLock' in navigator && !wakeLockRef.current) {
        wakeLockRef.current = await navigator.wakeLock.request('screen');
        wakeLockRef.current.addEventListener('release', () => {
          wakeLockRef.current = null;
        });
      }
    } catch {
      // ignore
    }
  }, []);

  const releaseWakeLock = useCallback(() => {
    try {
      if (wakeLockRef.current) {
        wakeLockRef.current.release().catch(() => {});
        wakeLockRef.current = null;
      }
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    sendSignalRef.current = sendSignal;
    onCloseRef.current = onClose;
    isInitiatorRef.current = isInitiator;
    onPanicCutAndWipeRef.current = onPanicCutAndWipe;
  });

  const showCameraNotice = useCallback((msg: string) => {
    setCameraNotice(msg);
    if (cameraNoticeTimeoutRef.current) clearTimeout(cameraNoticeTimeoutRef.current);
    cameraNoticeTimeoutRef.current = setTimeout(() => {
      setCameraNotice(null);
    }, 3500);
  }, []);

  // Safely stop all hardware camera tracks and close connection
  const stopAllMedia = useCallback(() => {
    if (isCleaningUpRef.current) return;
    isCleaningUpRef.current = true;

    releaseWakeLock();
    if (cameraNoticeTimeoutRef.current) {
      clearTimeout(cameraNoticeTimeoutRef.current);
      cameraNoticeTimeoutRef.current = null;
    }

    if (localStreamRef.current) {
      localStreamRef.current.getTracks().forEach((track) => {
        try {
          track.stop();
        } catch {
          // ignore
        }
      });
      localStreamRef.current = null;
    }

    if (localVideoRef.current) {
      localVideoRef.current.pause();
      localVideoRef.current.srcObject = null;
    }
    if (remoteVideoRef.current) {
      remoteVideoRef.current.pause();
      remoteVideoRef.current.srcObject = null;
    }
    remoteStreamRef.current = null;

    if (pcRef.current) {
      try {
        pcRef.current.onicecandidate = null;
        pcRef.current.ontrack = null;
        pcRef.current.oniceconnectionstatechange = null;
        pcRef.current.onconnectionstatechange = null;
        pcRef.current.close();
      } catch {
        // ignore
      }
      pcRef.current = null;
    }
    videoSenderRef.current = null;
  }, [releaseWakeLock]);

  const handleEndPreview = useCallback(() => {
    try {
      sendSignalRef.current('preview-end');
    } catch {
      // ignore
    }
    stopAllMedia();
    onCloseRef.current();
  }, [stopAllMedia]);

  const handleEndAll = useCallback(() => {
    handleEndPreview();
    if (onPanicCutAndWipeRef.current) {
      onPanicCutAndWipeRef.current();
    }
  }, [handleEndPreview]);

  // Stop local hardware camera tracks cleanly (turns off hardware camera LED)
  const stopLocalCameraTracks = useCallback(() => {
    if (localStreamRef.current) {
      localStreamRef.current.getTracks().forEach((t) => {
        try {
          t.stop();
        } catch {
          // ignore
        }
      });
      localStreamRef.current = null;
    }
    if (localVideoRef.current) {
      localVideoRef.current.pause();
      localVideoRef.current.srcObject = null;
    }
  }, []);

  // Start local camera (supports desktop universal webcams + mobile front/back switching)
  const startCamera = useCallback(
    async (
      mode: 'user' | 'environment',
      suppressFatalError = false,
      requireExact = false
    ): Promise<MediaStream | null> => {
      try {
        // Release previous track before opening next lens on Android Chrome hardware
        stopLocalCameraTracks();

        let stream: MediaStream | null = null;

        if (requireExact) {
          // Explicit mobile camera flip: force exact front/back lens first
          try {
            stream = await navigator.mediaDevices.getUserMedia({
              video: {
                width: { ideal: 640, max: 1280 },
                height: { ideal: 480, max: 720 },
                frameRate: { ideal: 24, max: 30 },
                facingMode: { exact: mode },
              },
              audio: false,
            });
          } catch {
            // Fall through to ideal / generic camera below
          }
        }

        if (!stream) {
          try {
            stream = await navigator.mediaDevices.getUserMedia({
              video: {
                width: { ideal: 640, max: 1280 },
                height: { ideal: 480, max: 720 },
                frameRate: { ideal: 24, max: 30 },
                facingMode: { ideal: mode },
              },
              audio: false,
            });
          } catch {
            // Universal fallback: handles webcams/devices rejecting resolution/facingMode constraints
            stream = await navigator.mediaDevices.getUserMedia({
              video: true,
              audio: false,
            });
          }
        }

        localStreamRef.current = stream;
        if (localVideoRef.current) {
          if (localVideoRef.current.srcObject !== stream) {
            localVideoRef.current.srcObject = stream;
          }
          localVideoRef.current.muted = true;
          localVideoRef.current.playsInline = true;
          localVideoRef.current.play().catch(() => {});
        }
        setErrorMessage(null);
        return stream;
      } catch (err) {
        console.error('Camera access error:', err);
        if (!suppressFatalError) {
          setErrorMessage('Camera unavailable — viewing collaborator stream only.');
        }
        return null;
      }
    },
    [stopLocalCameraTracks]
  );

  // Get active video RTCRtpSender even if its track is currently null (camera switched off)
  const getVideoSender = useCallback((): RTCRtpSender | null => {
    if (videoSenderRef.current) return videoSenderRef.current;
    const pc = pcRef.current;
    if (!pc) return null;
    const byTrack = pc.getSenders().find((s) => s.track?.kind === 'video');
    if (byTrack) {
      videoSenderRef.current = byTrack;
      return byTrack;
    }
    const byTransceiver = pc.getTransceivers().find((t) => t.receiver?.track?.kind === 'video')?.sender;
    if (byTransceiver) {
      videoSenderRef.current = byTransceiver;
      return byTransceiver;
    }
    return pc.getSenders()[0] || null;
  }, []);

  // Initialize WebRTC Peer Connection with auto-recovery
  const initPeerConnection = useCallback((stream: MediaStream | null) => {
    if (pcRef.current) {
      try {
        pcRef.current.close();
      } catch {
        // ignore
      }
    }

    const pc = new RTCPeerConnection(RTC_CONFIG);
    pcRef.current = pc;
    videoSenderRef.current = null;

    if (stream && stream.getVideoTracks().length > 0) {
      stream.getVideoTracks().forEach((track) => {
        const sender = pc.addTrack(track, stream);
        if (!videoSenderRef.current) {
          videoSenderRef.current = sender;
        }
      });
    } else {
      // No local camera stream at startup (e.g. denied/unavailable): add sendrecv transceiver with a stream so peer video works & camera can turn on later
      const placeholderStream = new MediaStream();
      const transceiver = pc.addTransceiver('video', {
        direction: 'sendrecv',
        streams: [placeholderStream],
      });
      videoSenderRef.current = transceiver.sender;
    }

    // Handle remote track with robust fallback
    pc.ontrack = (event) => {
      let remoteStream = event.streams && event.streams[0];
      if (!remoteStream) {
        remoteStream = new MediaStream([event.track]);
      }
      remoteStreamRef.current = remoteStream;
      if (remoteVideoRef.current) {
        if (remoteVideoRef.current.srcObject !== remoteStream) {
          remoteVideoRef.current.srcObject = remoteStream;
        }
        remoteVideoRef.current.muted = true;
        remoteVideoRef.current.playsInline = true;
        remoteVideoRef.current.play().catch(() => {});
      }
      setStatus('connected');

      // Auto-resume playback if track gets unmuted (e.g. after packet drop or peer turned Cam On)
      event.track.onunmute = () => {
        if (remoteVideoRef.current) {
          if (remoteStreamRef.current && remoteVideoRef.current.srcObject !== remoteStreamRef.current) {
            remoteVideoRef.current.srcObject = remoteStreamRef.current;
          }
          remoteVideoRef.current.play().catch(() => {});
        }
      };
    };

    // Handle ICE candidates
    pc.onicecandidate = (event) => {
      if (event.candidate) {
        sendSignalRef.current('candidate', event.candidate.toJSON());
      }
    };

    // Auto-reconnect watchdog on ICE connection state change
    pc.oniceconnectionstatechange = () => {
      const state = pc.iceConnectionState;
      if (state === 'connected' || state === 'completed') {
        setStatus('connected');
        if (remoteVideoRef.current && remoteVideoRef.current.paused) {
          remoteVideoRef.current.play().catch(() => {});
        }
      } else if (state === 'disconnected') {
        if (remoteVideoRef.current) {
          remoteVideoRef.current.play().catch(() => {});
        }
      } else if (state === 'failed') {
        // Auto-recover via ICE restart if initiator
        if (isInitiatorRef.current && pc.signalingState !== 'closed') {
          pc.createOffer({ iceRestart: true })
            .then((offer) => pc.setLocalDescription(offer).then(() => sendSignalRef.current('offer', offer)))
            .catch(() => setStatus('ended'));
        }
      }
    };

    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'connected') {
        setStatus('connected');
        if (remoteVideoRef.current && remoteVideoRef.current.paused) {
          remoteVideoRef.current.play().catch(() => {});
        }
      }
    };

    return pc;
  }, [setStatus]);

  // Direct signal processor
  const processSignal = useCallback(async (sig: WebRTCSignal) => {
    const { type, data } = sig;

    if (type === 'preview-decline' || type === 'preview-end') {
      stopAllMedia();
      onCloseRef.current();
      return;
    }

    if (type === 'preview-camera-state') {
      const cameraOff = Boolean((data as { cameraOff?: boolean })?.cameraOff);
      peerCameraOffRef.current = cameraOff;
      setPeerCameraOff(cameraOff);
      if (!cameraOff && remoteVideoRef.current) {
        remoteVideoRef.current.play().catch(() => {});
      }
      return;
    }

    const pc = pcRef.current;
    if (!pc) {
      // Buffer handshake signals arriving while getUserMedia permission prompt is open
      pendingRawSignalsRef.current.push(sig);
      return;
    }

    try {
      if (type === 'preview-accept') {
        // Peer accepted our invite! Offerer creates SDP offer
        if (isInitiatorRef.current) {
          if (pc.signalingState === 'stable' && !hasCreatedOfferRef.current) {
            hasCreatedOfferRef.current = true;
            setStatus('connecting');
            const offer = await pc.createOffer({
              offerToReceiveVideo: true,
              offerToReceiveAudio: false,
            });
            await pc.setLocalDescription(offer);
            await sendSignalRef.current('offer', offer);
            if (isCameraOffRef.current) {
              sendSignalRef.current('preview-camera-state', { cameraOff: true }).catch(() => {});
            }
          } else if (pc.signalingState === 'have-local-offer' && pc.localDescription) {
            await sendSignalRef.current('offer', pc.localDescription);
          }
        }
      } else if (type === 'offer') {
        // Peer sent offer (or ICE restart offer): set remote description and create answer
        if (!isInitiatorRef.current) {
          const sessionDescInit = data as RTCSessionDescriptionInit;
          const isNewOffer = Boolean(sessionDescInit?.sdp && sessionDescInit.sdp !== lastRemoteOfferSdpRef.current);

          if ((pc.signalingState === 'stable' && !hasAnsweredRef.current) || isNewOffer) {
            hasAnsweredRef.current = true;
            lastRemoteOfferSdpRef.current = sessionDescInit?.sdp || null;
            setStatus('connecting');
            const sessionDesc = new RTCSessionDescription(sessionDescInit);
            await pc.setRemoteDescription(sessionDesc);

            // Drain queued ICE candidates
            while (iceCandidatesQueueRef.current.length > 0) {
              const cand = iceCandidatesQueueRef.current.shift();
              if (cand) {
                await pc.addIceCandidate(new RTCIceCandidate(cand)).catch(() => {});
              }
            }

            const answer = await pc.createAnswer();
            await pc.setLocalDescription(answer);
            await sendSignalRef.current('answer', answer);
            if (isCameraOffRef.current) {
              sendSignalRef.current('preview-camera-state', { cameraOff: true }).catch(() => {});
            }
          } else if (hasAnsweredRef.current && pc.localDescription) {
            await sendSignalRef.current('answer', pc.localDescription);
          }
        }
      } else if (type === 'answer') {
        // Initiator received answer: set remote description
        if (isInitiatorRef.current && pc.signalingState === 'have-local-offer') {
          const sessionDesc = new RTCSessionDescription(data as RTCSessionDescriptionInit);
          await pc.setRemoteDescription(sessionDesc);

          while (iceCandidatesQueueRef.current.length > 0) {
            const cand = iceCandidatesQueueRef.current.shift();
            if (cand) {
              await pc.addIceCandidate(new RTCIceCandidate(cand)).catch(() => {});
            }
          }
        }
      } else if (type === 'candidate') {
        if (data) {
          const candInit = data as RTCIceCandidateInit;
          if (pc.remoteDescription && pc.remoteDescription.type) {
            await pc.addIceCandidate(new RTCIceCandidate(candInit)).catch(() => {});
          } else {
            iceCandidatesQueueRef.current.push(candInit);
          }
        }
      }
    } catch (err) {
      console.error('Error processing WebRTC signal:', err);
    }
  }, [setStatus, stopAllMedia]);

  const processSignalRef = useRef(processSignal);
  processSignalRef.current = processSignal;

  const startCameraRef = useRef(startCamera);
  startCameraRef.current = startCamera;

  const initPeerConnectionRef = useRef(initPeerConnection);
  initPeerConnectionRef.current = initPeerConnection;

  const stopAllMediaRef = useRef(stopAllMedia);
  stopAllMediaRef.current = stopAllMedia;

  const acquireWakeLockRef = useRef(acquireWakeLock);
  acquireWakeLockRef.current = acquireWakeLock;

  const registerSignalListenerRef = useRef(registerSignalListener);
  registerSignalListenerRef.current = registerSignalListener;

  // Main lifecycle: starts camera once on open and tears down strictly on close
  useEffect(() => {
    if (!isOpen) return;

    isCleaningUpRef.current = false;
    isSwitchingCameraRef.current = false;
    hasCreatedOfferRef.current = false;
    hasAnsweredRef.current = false;
    lastRemoteOfferSdpRef.current = null;
    iceCandidatesQueueRef.current = [];
    pendingRawSignalsRef.current = [];
    isCameraOffRef.current = false;
    setIsCameraOff(false);
    peerCameraOffRef.current = false;
    setPeerCameraOff(false);
    setErrorMessage(null);
    setCameraNotice(null);
    facingModeRef.current = 'user';
    setFacingMode('user');
    setIsLocalMirrored(true);
    setIsRemoteMirrored(false);

    let isMounted = true;
    let inviteInterval: NodeJS.Timeout | null = null;
    let acceptInterval: NodeJS.Timeout | null = null;

    // Keep screen awake while preview is open
    acquireWakeLockRef.current();

    // Anti-freeze watchdog: resumes stalled remote video & clears stale peerCameraOff if live frames advance
    let lastVideoTime = -1;
    let stuckCount = 0;
    const watchdogInterval = setInterval(() => {
      if (!isMounted || statusRef.current !== 'connected') return;

      const videoEl = remoteVideoRef.current;
      if (!videoEl) return;

      if (videoEl.paused && !peerCameraOffRef.current) {
        videoEl.play().catch(() => {});
      }

      if (videoEl.currentTime > 0) {
        if (videoEl.currentTime === lastVideoTime) {
          stuckCount++;
          if (stuckCount >= 2 && !peerCameraOffRef.current) {
            videoEl.play().catch(() => {});
          }
        } else {
          // Video frames are actively advancing: clear stale peerCameraOff if a resume signal lagged
          if (peerCameraOffRef.current && videoEl.videoWidth > 0) {
            peerCameraOffRef.current = false;
            setPeerCameraOff(false);
          }
          lastVideoTime = videoEl.currentTime;
          stuckCount = 0;
        }
      }
    }, 2500);

    // Direct listener registration (no React tree re-renders or camera restarts)
    const unregisterListener = registerSignalListenerRef.current((sig) => {
      if (isMounted) {
        processSignalRef.current(sig);
      }
    });

    const setup = async () => {
      // On startup, never require exact facingMode so laptops and all mobile cameras open immediately
      const stream = await startCameraRef.current('user', false, false);
      if (!isMounted) {
        if (stream) {
          stream.getTracks().forEach((t) => t.stop());
        }
        return;
      }

      // If camera permission was denied or no camera available, keep call alive in Camera Off mode
      if (!stream) {
        isCameraOffRef.current = true;
        setIsCameraOff(true);
      }

      initPeerConnectionRef.current(stream);

      // Process any signals that arrived while awaiting camera permission
      while (pendingRawSignalsRef.current.length > 0 && isMounted) {
        const queuedSig = pendingRawSignalsRef.current.shift();
        if (queuedSig) {
          await processSignalRef.current(queuedSig);
        }
      }

      if (isInitiatorRef.current) {
        setStatus('requesting');
        await sendSignalRef.current('preview-invite');
        if (isCameraOffRef.current) {
          sendSignalRef.current('preview-camera-state', { cameraOff: true }).catch(() => {});
        }

        let retries = 0;
        inviteInterval = setInterval(() => {
          if (!isMounted || retries >= 12 || statusRef.current !== 'requesting') {
            if (inviteInterval) clearInterval(inviteInterval);
            return;
          }
          retries++;
          sendSignalRef.current('preview-invite').catch(() => {});
        }, 2500);
      } else {
        setStatus('connecting');
        await sendSignalRef.current('preview-accept');
        if (isCameraOffRef.current) {
          sendSignalRef.current('preview-camera-state', { cameraOff: true }).catch(() => {});
        }

        let acceptRetries = 0;
        acceptInterval = setInterval(() => {
          const pc = pcRef.current;
          const iceState = pc?.iceConnectionState;
          const isIceConnected = iceState === 'connected' || iceState === 'completed';
          if (!isMounted || acceptRetries >= 12 || isIceConnected) {
            if (acceptInterval) clearInterval(acceptInterval);
            return;
          }
          acceptRetries++;
          if (!hasAnsweredRef.current) {
            sendSignalRef.current('preview-accept').catch(() => {});
          } else if (pc?.localDescription?.type === 'answer') {
            // Re-send answer if ICE has not yet connected in case the original answer packet was dropped
            sendSignalRef.current('answer', pc.localDescription).catch(() => {});
          }
        }, 1500);
      }
    };

    setup();

    return () => {
      isMounted = false;
      if (inviteInterval) clearInterval(inviteInterval);
      if (acceptInterval) clearInterval(acceptInterval);
      clearInterval(watchdogInterval);
      unregisterListener();
      stopAllMediaRef.current();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen]); // STABLE: strictly depends only on isOpen!

  // Ensure local & remote video elements always retain their attached MediaStreams across camera/layout toggles
  useEffect(() => {
    if (!isCameraOff && localVideoRef.current && localStreamRef.current) {
      if (localVideoRef.current.srcObject !== localStreamRef.current) {
        localVideoRef.current.srcObject = localStreamRef.current;
      }
      localVideoRef.current.muted = true;
      localVideoRef.current.playsInline = true;
      localVideoRef.current.play().catch(() => {});
    }
    if (remoteVideoRef.current && remoteStreamRef.current) {
      if (remoteVideoRef.current.srcObject !== remoteStreamRef.current) {
        remoteVideoRef.current.srcObject = remoteStreamRef.current;
      }
      remoteVideoRef.current.muted = true;
      remoteVideoRef.current.playsInline = true;
      remoteVideoRef.current.play().catch(() => {});
    }
  }, [isCameraOff, isFullScreen, peerCameraOff, status]);

  // Switch Off / Switch On Local Camera without ending the call or dropping WebRTC peer connection
  const toggleCamera = useCallback(async () => {
    if (isSwitchingCameraRef.current) return;
    isSwitchingCameraRef.current = true;

    try {
      const sender = getVideoSender();

      if (!isCameraOffRef.current) {
        // Switch OFF camera: stop hardware camera tracks (turns off camera LED) and clear outgoing track
        isCameraOffRef.current = true;
        setIsCameraOff(true);
        stopLocalCameraTracks();
        if (sender) {
          await sender.replaceTrack(null).catch(() => {});
        }
        sendSignalRef.current('preview-camera-state', { cameraOff: true }).catch(() => {});
      } else {
        // Switch ON camera: re-acquire current facingMode lens and attach seamlessly via replaceTrack
        const newStream = await startCamera(facingModeRef.current, true, false);
        if (newStream && newStream.getVideoTracks().length > 0) {
          const newTrack = newStream.getVideoTracks()[0];
          isCameraOffRef.current = false;
          setIsCameraOff(false);
          if (sender) {
            await sender.replaceTrack(newTrack).catch(() => {});
          }
          sendSignalRef.current('preview-camera-state', { cameraOff: false }).catch(() => {});
        } else {
          isCameraOffRef.current = true;
          setIsCameraOff(true);
          showCameraNotice('Could not start camera. Check camera permission.');
        }
      }
    } finally {
      isSwitchingCameraRef.current = false;
    }
  }, [getVideoSender, showCameraNotice, startCamera, stopLocalCameraTracks]);

  // Flip mobile camera (front vs back) using seamless replaceTrack without renegotiation
  const toggleFacingMode = useCallback(async () => {
    if (isSwitchingCameraRef.current) return;
    isSwitchingCameraRef.current = true;

    const prevMode = facingModeRef.current;
    const nextMode = prevMode === 'user' ? 'environment' : 'user';

    try {
      facingModeRef.current = nextMode;
      setFacingMode(nextMode);
      // Back camera should NEVER be mirrored! Front camera mirrors by default
      setIsLocalMirrored(nextMode === 'user');

      // Require exact lens only on explicit mobile camera flip
      const newStream = await startCamera(nextMode, true, true);
      if (newStream && newStream.getVideoTracks().length > 0) {
        const newTrack = newStream.getVideoTracks()[0];
        const sender = getVideoSender();
        if (sender) {
          await sender.replaceTrack(newTrack).catch(() => {});
        }
        if (isCameraOffRef.current) {
          isCameraOffRef.current = false;
          setIsCameraOff(false);
          sendSignalRef.current('preview-camera-state', { cameraOff: false }).catch(() => {});
        }
      } else {
        // Restore previous facing mode state if device doesn't have a second camera or failed
        facingModeRef.current = prevMode;
        setFacingMode(prevMode);
        setIsLocalMirrored(prevMode === 'user');
        if (!isCameraOffRef.current) {
          const fallbackStream = await startCamera(prevMode, true, false);
          if (fallbackStream && fallbackStream.getVideoTracks().length > 0) {
            const sender = getVideoSender();
            await sender?.replaceTrack(fallbackStream.getVideoTracks()[0]).catch(() => {});
          }
        }
        showCameraNotice('Secondary camera not available on this device.');
      }
    } finally {
      isSwitchingCameraRef.current = false;
    }
  }, [getVideoSender, showCameraNotice, startCamera]);

  if (!isOpen) return null;

  return (
    <div
      className={
        isFullScreen
          ? 'fixed inset-0 z-[90] flex items-center justify-center bg-black/80 backdrop-blur-[2px] p-2 sm:p-4 select-none animate-in fade-in duration-200'
          : 'flex-1 min-h-0 min-w-0 w-full h-full flex flex-col bg-[#1e1e1e] text-white select-none overflow-hidden relative'
      }
      onDoubleClick={(e) => {
        // Double-click outside modal instantly closes in fullscreen mode
        if (isFullScreen && e.target === e.currentTarget) handleEndPreview();
      }}
    >
      {/* Inner frame: centered modal card when full screen, direct panel when docked */}
      <div
        className={
          isFullScreen
            ? 'w-full max-w-4xl h-[92vh] max-h-[92vh] bg-[#1e1e1e] text-white rounded-2xl shadow-2xl border border-[#3e3e42] flex flex-col overflow-hidden transition-all duration-200'
            : 'flex-1 min-h-0 min-w-0 w-full h-full flex flex-col overflow-hidden bg-[#1e1e1e]'
        }
      >
        {/* Office Title Bar */}
        <div className="bg-[#185abd] text-white px-2 sm:px-3 py-1.5 flex items-center justify-between shrink-0 shadow-sm gap-1 select-none min-w-0">
          {/* Left: Office Word Logo & Stealth Title */}
          <div className="flex items-center space-x-1.5 sm:space-x-2 min-w-0 shrink">
            <div className="w-5 h-5 bg-white/20 rounded flex items-center justify-center font-bold text-xs shrink-0">
              W
            </div>
            <div className="flex items-center space-x-1.5 truncate">
              <span className="font-semibold text-[11px] sm:text-xs truncate">
                <span className="sm:hidden">Scanner</span>
                <span className="hidden sm:inline">Optical Scanner</span>
              </span>
              <span
                className={`w-2 h-2 rounded-full shrink-0 ${
                  status === 'connected' ? 'bg-emerald-400 animate-pulse' : 'bg-amber-400'
                }`}
                title={status === 'connected' ? 'Connected (Live Feed)' : status}
              />
            </div>
          </div>

          {/* Center: Frame Size Controls & Placement Controls (when docked) */}
          {!isFullScreen && (
            <div className="flex items-center space-x-0.5 sm:space-x-1 shrink-0 text-white/90">
              {/* Decrease frame size (-) */}
              <button
                type="button"
                onClick={() => onSetSplitPercent && splitPercent && onSetSplitPercent(Math.max(25, splitPercent - 5))}
                disabled={splitPercent !== undefined && splitPercent <= 25}
                title="Decrease Video Frame Size (-5%)"
                className="w-5 h-5 sm:w-6 sm:h-6 flex items-center justify-center bg-white/10 hover:bg-white/25 active:bg-white/35 disabled:opacity-40 disabled:cursor-not-allowed rounded text-xs font-bold cursor-pointer transition"
              >
                <Minus className="w-3 h-3" />
              </button>

              {/* Current size indicator */}
              <span className="text-[9.5px] sm:text-[10px] font-mono font-semibold px-1 sm:px-1.5 py-0.5 bg-black/30 rounded border border-white/20 min-w-[30px] sm:min-w-[34px] text-center">
                {splitPercent || 35}%
              </span>

              {/* Increase frame size (+) */}
              <button
                type="button"
                onClick={() => onSetSplitPercent && splitPercent && onSetSplitPercent(Math.min(50, splitPercent + 5))}
                disabled={splitPercent !== undefined && splitPercent >= 50}
                title="Increase Video Frame Size (+5%)"
                className="w-5 h-5 sm:w-6 sm:h-6 flex items-center justify-center bg-white/10 hover:bg-white/25 active:bg-white/35 disabled:opacity-40 disabled:cursor-not-allowed rounded text-xs font-bold cursor-pointer transition"
              >
                <Plus className="w-3 h-3" />
              </button>

              {/* Quick preset frame size buttons (shown when there's room on desktop) */}
              <div className="hidden xl:flex items-center space-x-0.5 ml-1">
                {[30, 35, 40, 45].map((pct) => (
                  <button
                    key={pct}
                    type="button"
                    onClick={() => onSetSplitPercent?.(pct)}
                    title={`Set Frame Size to ${pct}% (Chat ${100 - pct}%)`}
                    className={`px-1.5 py-0.5 rounded text-[9.5px] font-mono cursor-pointer transition ${
                      splitPercent === pct
                        ? 'bg-white text-[#185abd] font-bold shadow-xs'
                        : 'bg-white/10 hover:bg-white/20 text-white/90'
                    }`}
                  >
                    {pct}%
                  </button>
                ))}
              </div>

              {/* Placement Swap Button: Left <-> Right or Top <-> Bottom */}
              {onToggleDockSide && (
                <button
                  type="button"
                  onClick={onToggleDockSide}
                  title={
                    isMobilePortrait && layoutOrientation === 'vertical'
                      ? `Swap Position (Current: ${dockSide === 'left' ? 'Top' : 'Bottom'})`
                      : `Swap Placement (Current: ${dockSide === 'left' ? 'Left' : 'Right'} side)`
                  }
                  className="ml-0.5 sm:ml-1 px-1.5 py-1 bg-white/15 hover:bg-white/30 active:bg-white/40 rounded text-[10px] font-medium flex items-center space-x-1 cursor-pointer transition border border-white/20"
                >
                  {isMobilePortrait && layoutOrientation === 'vertical' ? (
                    <ArrowUpDown className="w-3 h-3" />
                  ) : (
                    <ArrowLeftRight className="w-3 h-3" />
                  )}
                  <span className="hidden md:inline text-[10px]">
                    {dockSide === 'left' ? 'To Right' : 'To Left'}
                  </span>
                </button>
              )}

              {/* On Mobile Portrait: Orientation toggle */}
              {isMobilePortrait && onToggleLayoutOrientation && (
                <button
                  type="button"
                  onClick={onToggleLayoutOrientation}
                  title={layoutOrientation === 'vertical' ? 'Switch to Side-by-Side' : 'Switch to Stacked (Top/Bottom)'}
                  className="px-1.5 py-1 bg-white/15 hover:bg-white/30 rounded text-[10px] cursor-pointer transition"
                >
                  {layoutOrientation === 'vertical' ? (
                    <Columns className="w-3 h-3" />
                  ) : (
                    <Rows className="w-3 h-3" />
                  )}
                </button>
              )}
            </div>
          )}

          {/* Right: Window Controls */}
          <div className="flex items-center space-x-0.5 sm:space-x-1 shrink-0">
            {/* Reset Scanner (Emergency Panic Wipe) */}
            <button
              type="button"
              onClick={handleEndAll}
              title="Reset Scanner, Discard Cache & Lock Document Immediately"
              className="px-1.5 sm:px-2 py-0.5 bg-red-600/90 hover:bg-red-700 active:bg-red-800 text-white rounded text-[10px] sm:text-[11px] font-bold flex items-center space-x-1 transition shadow-xs cursor-pointer border border-red-400/40"
            >
              <AlertTriangle className="w-3 h-3" />
              <span className="hidden md:inline">Reset Scanner</span>
            </button>

            {/* Fullscreen / Dock toggle */}
            <button
              type="button"
              onClick={toggleFullScreen}
              title={isFullScreen ? 'Return to Split Screen Alongside Chat' : 'Expand to Full Screen'}
              className="p-1 hover:bg-white/20 rounded transition text-white/90 cursor-pointer"
            >
              {isFullScreen ? (
                <Minimize2 className="w-3.5 h-3.5" />
              ) : (
                <Maximize2 className="w-3.5 h-3.5" />
              )}
            </button>

            {/* End / Close preview */}
            <button
              type="button"
              onClick={handleEndPreview}
              title="Close Scanner / End Call (Esc)"
              className="p-1 hover:bg-red-600 rounded transition text-white cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Video Canvas Container (min-h-0 guarantees footer toolbar is NEVER clipped on mobile!) */}
        <div className="relative flex-1 min-h-0 bg-black flex items-center justify-center overflow-hidden">
          {/* Main Remote Video feed (The other author) */}
          <video
            ref={remoteVideoRef}
            autoPlay
            playsInline
            muted
            onLoadedMetadata={() => remoteVideoRef.current?.play().catch(() => {})}
            onCanPlay={() => remoteVideoRef.current?.play().catch(() => {})}
            onWaiting={() => remoteVideoRef.current?.play().catch(() => {})}
            onStalled={() => remoteVideoRef.current?.play().catch(() => {})}
            className={`w-full h-full object-cover transition-all duration-300 ${
              isRemoteMirrored ? 'scale-x-[-1]' : 'scale-x-100'
            } ${status === 'connected' && !peerCameraOff ? 'opacity-100' : 'opacity-0'}`}
          />

          {/* Remote Peer Camera Turned Off Overlay */}
          {status === 'connected' && peerCameraOff && (
            <div className="absolute inset-0 flex flex-col items-center justify-center text-white/90 p-3 text-center space-y-2 z-10 bg-neutral-950/95">
              <div className="w-10 sm:w-12 h-10 sm:h-12 rounded-full bg-white/10 border border-white/20 flex items-center justify-center text-white/75">
                <VideoOff className="w-5 sm:w-6 h-5 sm:h-6" />
              </div>
              <div className="space-y-0.5">
                <p className="text-xs sm:text-sm font-semibold">Collaborator camera is off</p>
                <p className="text-[10px] sm:text-[11px] text-white/55">
                  Session remains active &bull; Continue reading &amp; chatting
                </p>
              </div>
            </div>
          )}

          {/* Fallback / Loading Status Overlay */}
          {status !== 'connected' && (
            <div className="absolute inset-0 flex flex-col items-center justify-center text-white/90 p-3 sm:p-4 text-center space-y-2 sm:space-y-3 z-10 bg-black/80">
              <div className="w-9 sm:w-12 h-9 sm:h-12 rounded-full bg-[#185abd]/30 border border-[#185abd] flex items-center justify-center text-blue-300 animate-pulse">
                <Eye className="w-4 sm:w-6 h-4 sm:h-6" />
              </div>
              <div className="space-y-1">
                <p className="text-xs sm:text-sm font-semibold tracking-wide">
                  {status === 'requesting'
                    ? 'Waiting for collaborator to connect scanner...'
                    : status === 'connecting'
                    ? 'Calibrating optical document stream...'
                    : status === 'error'
                    ? errorMessage || 'Optical scanner error'
                    : 'Scanner session closed'}
                </p>
                <p className="text-[10px] sm:text-[11px] text-white/60">
                  Optical document inspection stream &bull; Muted &bull; Secure P2P
                </p>
              </div>

              {status === 'requesting' && (
                <div className="pt-0.5">
                  <span className="text-[9.5px] sm:text-[10px] bg-white/10 px-2 py-0.5 rounded text-white/80 animate-pulse">
                    Scan request sent to collaborator
                  </span>
                </div>
              )}
            </div>
          )}

          {/* Temporary Camera Switch Notice Banner */}
          {cameraNotice && (
            <div className="absolute bottom-2.5 right-2.5 z-30 bg-amber-600/95 text-white text-[10px] font-medium px-2.5 py-1 rounded-md shadow-lg border border-amber-400/50 max-w-[220px] text-center">
              {cameraNotice}
            </div>
          )}

          {/* Picture-in-Picture Local Video (Self) in Corner — <video> remains mounted so toggling Cam Off -> Cam On preserves srcObject */}
          <div className="absolute top-2 right-2 w-16 h-20 sm:w-24 sm:h-32 md:w-28 md:h-36 rounded-xl overflow-hidden border border-white/30 shadow-lg z-20 bg-neutral-900 group flex items-center justify-center">
            <video
              ref={localVideoRef}
              autoPlay
              playsInline
              muted
              onLoadedMetadata={() => localVideoRef.current?.play().catch(() => {})}
              className={`w-full h-full object-cover transition-transform duration-200 ${
                isLocalMirrored ? 'scale-x-[-1]' : 'scale-x-100'
              } ${isCameraOff ? 'hidden' : 'block'}`}
            />
            {isCameraOff ? (
              <button
                type="button"
                onClick={toggleCamera}
                title="Camera is off — Tap to switch camera ON"
                className="w-full h-full flex flex-col items-center justify-center space-y-1 bg-neutral-900/95 hover:bg-neutral-800 text-white/80 cursor-pointer p-1 transition"
              >
                <VideoOff className="w-4 h-4 sm:w-5 sm:h-5 text-red-400" />
                <span className="text-[8.5px] sm:text-[10px] font-semibold text-red-300 leading-tight text-center">
                  Cam Off
                </span>
                <span className="text-[7px] sm:text-[8px] text-white/50 hidden sm:inline">
                  Tap to enable
                </span>
              </button>
            ) : (
              <>
                {/* Quick Flip Camera + Mirror overlay buttons in PiP corner (always visible on mobile touchscreens) */}
                <div className="absolute top-1 right-1 flex items-center space-x-1 opacity-95 sm:opacity-0 group-hover:opacity-100 transition-opacity">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      toggleFacingMode();
                    }}
                    title={facingMode === 'user' ? 'Flip to Back Camera' : 'Flip to Front Camera'}
                    className="p-1 bg-black/75 hover:bg-black text-white rounded-md cursor-pointer shadow-xs border border-white/25"
                  >
                    <SwitchCamera className="w-3 h-3" />
                  </button>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setIsLocalMirrored((prev) => !prev);
                    }}
                    title={isLocalMirrored ? 'Disable Mirror (Normal View)' : 'Enable Mirror View'}
                    className="p-1 bg-black/75 hover:bg-black text-white rounded-md cursor-pointer shadow-xs border border-white/25 hidden sm:block"
                  >
                    <FlipHorizontal className="w-3 h-3" />
                  </button>
                </div>
                <div className="absolute bottom-1 left-1 right-1 flex items-center justify-between text-[7.5px] sm:text-[8px] font-semibold text-white/90 bg-black/65 px-1 py-0.5 rounded select-none">
                  <span className="truncate">You</span>
                  <span className="text-[7px] sm:text-[7.5px] text-emerald-300 font-mono">
                    {facingMode === 'environment' ? 'Back' : 'Front'}
                  </span>
                </div>
              </>
            )}
          </div>

          {/* Top Left Stealth Badge */}
          <div className="absolute top-2 left-2 flex items-center space-x-1.5 bg-black/60 backdrop-blur-xs text-white/90 px-2 py-0.5 sm:py-1 rounded text-[9px] sm:text-[10px] z-20 max-w-[calc(100%-5.25rem)] truncate">
            <span
              className={`w-2 h-2 rounded-full shrink-0 ${
                status === 'connected' ? 'bg-emerald-400 animate-pulse' : 'bg-amber-400'
              }`}
            />
            <span className="font-medium truncate">
              {status === 'connected' ? 'Optical Feed' : 'Standby'}
            </span>
            <span className="text-white/50 text-[8.5px] border-l border-white/20 pl-1.5 shrink-0">
              Muted
            </span>
          </div>

          {/* Peer Drafting Presence Flag Overlay */}
          {peerTyping && (
            <div className="absolute bottom-2 left-2 flex items-center space-x-2 bg-black/85 backdrop-blur-xs text-white/95 px-2.5 py-1 rounded-full text-[9.5px] sm:text-[10px] font-medium z-20 border border-emerald-500/50 shadow-lg animate-in fade-in duration-150">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-ping" />
              <span className="italic">Collaborator drafting revision...</span>
            </div>
          )}
        </div>

        {/* Office Footer Control Toolbar (Always visible & non-clipping on mobile & desktop split screens) */}
        <div
          className={`px-2 sm:px-3 py-1.5 border-t text-xs select-none shrink-0 flex flex-wrap items-center justify-between gap-1.5 ${
            darkMode ? 'bg-[#2b2b2b] border-[#3e3e42] text-white/80' : 'bg-[#f3f2f1] border-[#c8c6c4] text-[#323130]'
          }`}
        >
          <div className="hidden lg:flex items-center space-x-1.5 text-[11px] text-[#605e5c] dark:text-[#a19f9d] min-w-0 truncate">
            <Shield className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
            <span className="truncate">Encrypted P2P Stream &bull; Esc to panic</span>
          </div>

          <div className="w-full lg:w-auto flex flex-wrap items-center justify-between sm:justify-end gap-1 sm:gap-1.5">
            {/* Switch Off / On Camera Toggle */}
            <button
              type="button"
              onClick={toggleCamera}
              title={isCameraOff ? 'Switch Camera ON' : 'Switch Camera OFF (Stop Video Feed)'}
              className={`px-2 py-1 rounded transition flex items-center space-x-1 cursor-pointer text-[10.5px] font-medium ${
                isCameraOff
                  ? 'bg-red-600 hover:bg-red-700 text-white shadow-xs border border-red-400/50'
                  : 'bg-black/5 hover:bg-black/10 dark:bg-white/10 dark:hover:bg-white/15 text-[#323130] dark:text-white/90 border border-black/10 dark:border-white/10'
              }`}
            >
              {isCameraOff ? (
                <Video className="w-3.5 h-3.5 shrink-0" />
              ) : (
                <VideoOff className="w-3.5 h-3.5 shrink-0" />
              )}
              <span>{isCameraOff ? 'Cam On' : 'Cam Off'}</span>
            </button>

            {/* Flip Camera (Front <-> Back) — Always clearly visible on mobile & desktop */}
            <button
              type="button"
              onClick={toggleFacingMode}
              title={facingMode === 'user' ? 'Flip to Back Camera' : 'Flip to Front Camera'}
              className="px-2 py-1 bg-black/5 hover:bg-black/10 dark:bg-white/10 dark:hover:bg-white/15 rounded transition text-[#323130] dark:text-white/90 flex items-center space-x-1 cursor-pointer text-[10.5px] font-medium border border-black/10 dark:border-white/10"
            >
              <SwitchCamera className="w-3.5 h-3.5 shrink-0" />
              <span className="sm:hidden">Flip</span>
              <span className="hidden sm:inline">
                {facingMode === 'user' ? 'Front' : 'Back'}
              </span>
            </button>

            {/* Toggle Mirror for Local Camera */}
            <button
              type="button"
              onClick={() => setIsLocalMirrored((prev) => !prev)}
              title={isLocalMirrored ? 'Disable Mirroring (Normal View)' : 'Enable Mirroring'}
              className={`px-2 py-1 rounded transition flex items-center space-x-1 cursor-pointer text-[10.5px] ${
                isLocalMirrored
                  ? 'bg-blue-600/15 text-blue-600 dark:text-blue-400 border border-blue-500/30'
                  : 'bg-black/5 hover:bg-black/10 dark:bg-white/5 dark:hover:bg-white/10 text-[#605e5c] dark:text-white/80'
              }`}
            >
              <FlipHorizontal className="w-3.5 h-3.5 shrink-0" />
              <span className="hidden md:inline font-medium">
                {isLocalMirrored ? 'Mirror' : 'Normal'}
              </span>
            </button>

            {/* Flip Remote Video */}
            {status === 'connected' && !peerCameraOff && (
              <button
                type="button"
                onClick={() => setIsRemoteMirrored((prev) => !prev)}
                title="Flip peer video horizontally (useful to read paper or whiteboard)"
                className={`px-2 py-1 rounded transition flex items-center space-x-1 cursor-pointer text-[10.5px] ${
                  isRemoteMirrored
                    ? 'bg-amber-600/20 text-amber-700 dark:text-amber-400 border border-amber-500/40'
                    : 'bg-black/5 hover:bg-black/10 dark:bg-white/5 dark:hover:bg-white/10 text-[#605e5c] dark:text-white/80'
                }`}
              >
                <FlipHorizontal className="w-3.5 h-3.5 rotate-180 shrink-0" />
                <span className="hidden md:inline font-medium">Flip Peer</span>
              </button>
            )}

            {/* End Call & End All Actions */}
            <div className="flex items-center space-x-1 ml-auto sm:ml-0">
              <button
                type="button"
                onClick={handleEndPreview}
                title="End visual preview only (keep messages & chat active)"
                className="px-2 sm:px-2.5 py-1 bg-neutral-600 hover:bg-neutral-700 text-white rounded text-[10.5px] sm:text-[11px] font-medium flex items-center space-x-1 shadow-xs transition-colors cursor-pointer"
              >
                <PhoneOff className="w-3.5 h-3.5 shrink-0" />
                <span>End</span>
              </button>

              <button
                type="button"
                onClick={handleEndAll}
                title="End All: Cut Video, Wipe All Messages, & Logout Immediately"
                className="px-2 sm:px-2.5 py-1 bg-red-600 hover:bg-red-700 active:bg-red-800 text-white rounded text-[10.5px] sm:text-[11px] font-bold flex items-center space-x-1 shadow-md transition-all cursor-pointer border border-red-500/50"
              >
                <AlertTriangle className="w-3.5 h-3.5 text-white shrink-0" />
                <span>End All</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
