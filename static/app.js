// Rural Classroom - With WebRTC Teacher Broadcasting Support
class RuralClassroom {
    constructor() {
        const urlParams = new URLSearchParams(window.location.search);
        this.userRole = urlParams.get('role') || 'student';

        // Existing properties
        this.isPlaying = false;
        this.currentSlide = 1;
        this.totalSlides = 15;
        this.isConnected = false;
        this.isMuted = true;
        this.ws = null;
        this.volume = 50;
        this.reconnectAttempts = 0;
        this.maxReconnectAttempts = 5;
        this.reconnectDelay = 1000;
        this.isFullscreen = false;
        this.slideImages = [];
        this.isAnnotating = false;

        // Annotation system
        this.annotationTool = 'pen';
        this.annotationColor = '#ff0000';
        this.brushSize = 3;
        this.annotationSettings = { color: '#ff0000', size: 4, tool: 'pen' };
        this.eraserSize = 15;
        this.annotations = new Map();
        this.canvas = null;
        this.ctx = null;
        this.isDrawing = false;
        this.pdfDoc = null;

        // ✅ MODIFIED: Separate teacher broadcasting from student mic control
        this.teacherBroadcasting = false;  // Teacher's broadcasting status
        this.studentMicEnabled = false;    // Student's mic status
        this.audioEnabled = false;         // Keep for compatibility
        this.localStream = null;
        this.peerId = null;
        this.peerConnections = new Map();
        this.remoteAudioElements = new Map();
        this.connectedPeers = new Set();
        this.teacherPeerId = null;  // Track teacher's peer ID

        this.rtcConfiguration = {
            iceServers: [
                { urls: 'stun:stun.l.google.com:19302' },
                {
                    urls: 'turn:numb.viagenie.ca',
                    username: 'webrtc@live.com',
                    credential: 'muazkh'
                }
            ]
        };

        this.initializeApp();
    }

    // ✅ Keep existing audio diagnostics
    async runAudioDiagnostics() {
        console.log('🔍 Running audio diagnostics...');

        try {
            const permission = await navigator.permissions.query({ name: 'microphone' });
            console.log('🎤 Microphone permission:', permission.state);
        } catch (e) {
            console.log('🎤 Permission query not supported');
        }

        try {
            const devices = await navigator.mediaDevices.enumerateDevices();
            const audioInputs = devices.filter(device => device.kind === 'audioinput');
            console.log('🎤 Available audio inputs:', audioInputs.length);
        } catch (e) {
            console.error('🎤 Device enumeration failed:', e);
        }

        console.log('🔗 Current peer connections:');
        for (const [peerId, pc] of this.peerConnections) {
            console.log(`  ${peerId}: ice=${pc.iceConnectionState}, connection=${pc.connectionState}`);
        }
    }

    initializeApp() {
        this.setupCanvas();
        this.setupEventListeners();
        this.updateCurrentDate();
        this.loadFromStorage();
        this.setupUnloadHandler();
        this.setupAudioPermissionMonitoring();
        console.log('🎓 Rural Classroom initialized with teacher broadcasting support');
    }

    setupCanvas() {
        this.canvas = document.getElementById('annotationCanvas');
        if (this.canvas) {
            this.ctx = this.canvas.getContext('2d');
            this.canvas.addEventListener('mousedown', (e) => this.startDrawing(e));
            this.canvas.addEventListener('mousemove', (e) => this.draw(e));
            this.canvas.addEventListener('mouseup', () => this.stopDrawing());
        }
    }

    setupEventListeners() {
        if (this.listenersSetup) return;
        this.listenersSetup = true;

        if (this.userRole === 'teacher') {
            document.getElementById('teacherControls').style.display = 'flex';

            // ✅ MODIFIED: Update teacher audio button text
            const audioBtn = document.getElementById('audioToggleBtn');
            audioBtn.textContent = '📢 Start Broadcasting';

            // Existing teacher listeners
            document.getElementById('uploadBtn')?.addEventListener('click', () => {
                document.getElementById('slideUpload').click();
            });

            document.getElementById('slideUpload')?.addEventListener('change', (e) => {
                this.uploadSlides(e.target.files[0]);
            });

            // ✅ Keep all annotation listeners unchanged
            document.getElementById('penToggleBtn')?.addEventListener('click', (e) => {
                if (this.isAnnotating) {
                    this.stopAnnotationMode();
                    e.preventDefault();
                }
            });

            document.querySelectorAll('.popup-tool-btn').forEach(btn => {
                btn.addEventListener('click', (e) => {
                    this.selectPopupTool(e.target);
                    if (e.target.dataset.tool === 'eraser') {
                        this.startAnnotationMode();
                    }
                });
            });

            document.querySelectorAll('.popup-color-btn').forEach(btn => {
                btn.addEventListener('click', (e) => {
                    this.selectPopupColor(e.target);
                    this.startAnnotationMode();
                });
            });

            document.getElementById('popupSize')?.addEventListener('input', (e) => {
                const newSize = Number(e.target.value);
                if (this.annotationTool === 'eraser') {
                    this.eraserSize = newSize;
                    this.brushSize = newSize;
                } else {
                    this.brushSize = newSize;
                }
                document.getElementById('sizeValue').textContent = newSize + 'px';
            });

            document.getElementById('closePopup')?.addEventListener('click', () => {
                document.getElementById('annotationPopup')?.hidePopover();
            });

            // ✅ Keep existing request audio permissions (for backwards compatibility)
            document.getElementById('requestAudioBtn')?.addEventListener('click', () => this.requestAudioPermissions());
        } else {
            // ✅ MODIFIED: Update student audio button text
            const audioBtn = document.getElementById('audioToggleBtn');
            audioBtn.textContent = '🎤 My Mic Off';
        }

        // ✅ MODIFIED: Different audio toggle behavior for teacher vs student
        document.getElementById('audioToggleBtn')?.addEventListener('click', () => {
            if (this.userRole === 'teacher') {
                this.toggleTeacherBroadcast();
            } else {
                this.toggleStudentMic();
            }
        });

        // ✅ Keep all existing event listeners unchanged
        document.getElementById('joinBtn').addEventListener('click', () => this.joinClass());
        document.getElementById('muteBtn').addEventListener('click', () => this.toggleMute());
        document.getElementById('playPauseBtn').addEventListener('click', () => this.togglePlayPause());
        document.getElementById('nextBtn').addEventListener('click', () => this.nextSlide());
        document.getElementById('prevBtn').addEventListener('click', () => this.prevSlide());
        document.getElementById('sendBtn').addEventListener('click', () => this.sendMessage());
        document.getElementById('messageInput').addEventListener('keypress', (e) => {
            if (e.key === 'Enter') this.sendMessage();
        });
        document.getElementById('volumeSlider').addEventListener('input', (e) => this.updateVolume(e.target.value));
        document.getElementById('volumeBtn').addEventListener('click', () => this.toggleVolume());
        document.getElementById('progressBar').addEventListener('click', (e) => this.seekTo(e));
        document.getElementById('slideDisplay').addEventListener('dblclick', () => this.toggleFullscreen());

        window.addEventListener('online', () => this.handleOnline());
        window.addEventListener('offline', () => this.handleOffline());
        document.addEventListener('keydown', (e) => this.handleKeyboard(e));

        console.log('✅ Event listeners configured with teacher broadcasting support');
    }

    // ✅ NEW: Teacher broadcasting toggle
    async toggleTeacherBroadcast() {
        const audioBtn = document.getElementById('audioToggleBtn');

        if (!this.teacherBroadcasting) {
            try {
                console.log('📢 Teacher starting audio broadcast...');

                // Stop any existing stream first
                if (this.localStream) {
                    this.localStream.getTracks().forEach(track => track.stop());
                    this.localStream = null;
                }

                this.localStream = await navigator.mediaDevices.getUserMedia({
                    audio: {
                        echoCancellation: true,
                        noiseSuppression: true,
                        autoGainControl: true,
                        sampleRate: 48000,
                        channelCount: 1
                    }
                });

                this.teacherBroadcasting = true;
                this.audioEnabled = true; // Keep for compatibility
                audioBtn.textContent = '📢 Broadcasting';
                audioBtn.style.backgroundColor = '#4CAF50';
                audioBtn.classList.add('active');

                // Notify server that teacher is broadcasting
                this.sendWSMessage('teacher-audio-toggle', { enabled: true });
                this.addChatMessage('System', '📢 Audio broadcast started - all students will receive your audio', 'system');

            } catch (error) {
                console.error('❌ Failed to start teacher broadcast:', error);
                audioBtn.textContent = '📢 Broadcast Failed';
                audioBtn.style.backgroundColor = '#f44336';
                this.addChatMessage('System', 'Failed to access microphone for broadcasting', 'error');
            }
        } else {
            // Stop broadcasting
            this.stopTeacherBroadcast();
            audioBtn.textContent = '📢 Start Broadcasting';
            audioBtn.style.backgroundColor = '#666';
            audioBtn.classList.remove('active');
            this.sendWSMessage('teacher-audio-toggle', { enabled: false });
            this.addChatMessage('System', '📢 Audio broadcast stopped', 'system');
        }
    }

    // ✅ NEW: Student microphone toggle
    async toggleStudentMic() {
        const audioBtn = document.getElementById('audioToggleBtn');

        if (!this.studentMicEnabled) {
            try {
                console.log('🎤 Student enabling microphone...');

                // Stop any existing stream first
                if (this.localStream) {
                    this.localStream.getTracks().forEach(track => track.stop());
                    this.localStream = null;
                }

                this.localStream = await navigator.mediaDevices.getUserMedia({
                    audio: {
                        echoCancellation: true,
                        noiseSuppression: true,
                        autoGainControl: true,
                        sampleRate: 48000,
                        channelCount: 1
                    }
                });

                this.studentMicEnabled = true;
                this.audioEnabled = true; // Keep for compatibility
                audioBtn.textContent = '🎤 My Mic On';
                audioBtn.style.backgroundColor = '#4CAF50';
                audioBtn.classList.add('active');

                // Notify server that student mic is on
                this.sendWSMessage('student-mic-toggle', { enabled: true });
                this.addChatMessage('System', '🎤 Your microphone is now on', 'system');

                // Connect to teacher if teacher is broadcasting
                if (this.teacherPeerId) {
                    this.createPeerConnection(this.teacherPeerId, true);
                }

            } catch (error) {
                console.error('❌ Failed to enable student microphone:', error);
                audioBtn.textContent = '🎤 Mic Failed';
                audioBtn.style.backgroundColor = '#f44336';
                this.addChatMessage('System', 'Failed to access your microphone', 'error');
            }
        } else {
            // Turn off mic (but keep receiving teacher audio)
            if (this.localStream) {
                this.localStream.getTracks().forEach(track => track.stop());
                this.localStream = null;
            }

            this.studentMicEnabled = false;
            this.audioEnabled = false; // Keep for compatibility
            audioBtn.textContent = '🎤 My Mic Off';
            audioBtn.style.backgroundColor = '#666';
            audioBtn.classList.remove('active');
            this.sendWSMessage('student-mic-toggle', { enabled: false });
            this.addChatMessage('System', '🎤 Your microphone is now off (you can still hear the teacher)', 'system');
        }
    }

    // ✅ KEEP existing toggleAudio method for backwards compatibility
    async toggleAudio() {
        if (this.userRole === 'teacher') {
            return this.toggleTeacherBroadcast();
        } else {
            return this.toggleStudentMic();
        }
    }

    // ✅ KEEP all existing audio retry methods
    async enableAudioWithRetry(maxAttempts = 3) {
        const audioBtn = document.getElementById('audioToggleBtn');

        for (let attempt = 1; attempt <= maxAttempts; attempt++) {
            try {
                console.log(`🎤 Attempt ${attempt}/${maxAttempts}: Requesting microphone access...`);

                if (this.localStream) {
                    this.localStream.getTracks().forEach(track => track.stop());
                    this.localStream = null;
                }

                this.localStream = await navigator.mediaDevices.getUserMedia({
                    audio: {
                        echoCancellation: true,
                        noiseSuppression: true,
                        autoGainControl: true,
                        sampleRate: 48000,
                        channelCount: 1
                    }
                });

                console.log(`✅ Attempt ${attempt}: Microphone access granted`);

                if (this.userRole === 'teacher') {
                    this.teacherBroadcasting = true;
                    audioBtn.textContent = '📢 Broadcasting';
                    this.sendWSMessage('teacher-audio-toggle', { enabled: true });
                } else {
                    this.studentMicEnabled = true;
                    audioBtn.textContent = '🎤 My Mic On';
                    this.sendWSMessage('student-mic-toggle', { enabled: true });
                }

                this.audioEnabled = true;
                audioBtn.classList.add('active');
                this.addChatMessage('System', `Audio enabled (attempt ${attempt})`, 'system');
                return;

            } catch (error) {
                console.error(`❌ Attempt ${attempt} failed:`, error);

                if (attempt === maxAttempts) {
                    audioBtn.textContent = this.userRole === 'teacher' ? '📢 Broadcast Failed' : '🎤 Mic Failed';
                    audioBtn.classList.remove('active');
                    this.addChatMessage('System',
                        `Failed to access microphone after ${maxAttempts} attempts. Please check permissions and try again.`,
                        'error');
                } else {
                    await new Promise(resolve => setTimeout(resolve, 1000));
                }
            }
        }
    }

    // ✅ NEW: Stop teacher broadcast
    stopTeacherBroadcast() {
        if (this.localStream) {
            this.localStream.getTracks().forEach(track => track.stop());
            this.localStream = null;
        }

        // Close all peer connections
        this.peerConnections.forEach((pc, peerId) => {
            pc.close();
            this.peerConnections.delete(peerId);
        });

        this.remoteAudioElements.forEach((element, peerId) => {
            element.remove();
            this.remoteAudioElements.delete(peerId);
        });

        this.teacherBroadcasting = false;
        this.audioEnabled = false;
    }

    // ✅ ENHANCED: Peer connection creation with teacher detection
    async createPeerConnection(peerId, isTeacherConnection = false) {
        console.log(`🔗 Creating peer connection with: ${peerId} (teacher: ${isTeacherConnection})`);

        // Clean up existing connection if any
        if (this.peerConnections.has(peerId)) {
            console.log(`🔄 Cleaning up existing connection with ${peerId}`);
            const existingPc = this.peerConnections.get(peerId);
            existingPc.close();
            this.peerConnections.delete(peerId);
        }

        const peerConnection = new RTCPeerConnection(this.rtcConfiguration);
        this.peerConnections.set(peerId, peerConnection);

        // Only add tracks if this user has audio enabled
        const hasAudioToSend = (this.userRole === 'teacher' && this.teacherBroadcasting) ||
            (this.userRole === 'student' && this.studentMicEnabled);

        if (this.localStream && this.localStream.getTracks().length > 0 && hasAudioToSend) {
            console.log(`🎤 Adding ${this.localStream.getTracks().length} local tracks to ${peerId}`);
            this.localStream.getTracks().forEach(track => {
                peerConnection.addTrack(track, this.localStream);
                console.log(`🎵 Added ${track.kind} track to ${peerId}`);
            });
        }

        peerConnection.ontrack = (event) => {
            console.log(`🎵 Remote stream from ${peerId}`);
            this.handleRemoteStream(peerId, event.streams[0], isTeacherConnection);
        };

        peerConnection.onicecandidate = (event) => {
            if (event.candidate) {
                console.log(`🧊 ICE candidate for ${peerId}:`, event.candidate.type);
                this.sendWSMessage('webrtc-ice-candidate', {
                    candidate: event.candidate,
                    targetPeer: peerId
                });
            }
        };

        // ✅ KEEP existing connection state handling
        peerConnection.oniceconnectionstatechange = () => {
            const state = peerConnection.iceConnectionState;
            console.log(`🧊 ICE connection with ${peerId}: ${state}`);

            if (state === 'connected' && isTeacherConnection) {
                this.addChatMessage('System', '📢 Connected to teacher audio', 'success');
            } else if (state === 'failed') {
                console.log(`❌ ICE connection failed with ${peerId}, attempting restart...`);
                this.restartIceConnection(peerId);
            } else if (state === 'disconnected') {
                console.log(`⚠️ ICE connection disconnected with ${peerId}, monitoring...`);
                setTimeout(() => {
                    if (peerConnection.iceConnectionState === 'disconnected') {
                        console.log(`🔄 Connection still disconnected with ${peerId}, restarting...`);
                        this.restartIceConnection(peerId);
                    }
                }, 5000);
            }
        };

        peerConnection.onconnectionstatechange = () => {
            const state = peerConnection.connectionState;
            console.log(`📡 Connection with ${peerId}: ${state}`);

            if (state === 'connected') {
                this.addChatMessage('System', '🎉 Audio connection established!', 'success');
            } else if (state === 'failed') {
                console.error(`❌ Connection failed with ${peerId}`);
                this.addChatMessage('System', '❌ Audio connection failed, retrying...', 'error');
                this.restartPeerConnection(peerId);
            }
        };

        try {
            console.log(`📤 Creating offer for ${peerId}`);
            const offer = await peerConnection.createOffer({
                offerToReceiveAudio: true,
                offerToReceiveVideo: false
            });

            await peerConnection.setLocalDescription(offer);
            console.log(`📤 Sending offer to ${peerId}`);

            this.sendWSMessage('webrtc-offer', {
                offer: offer,
                targetPeer: peerId
            });
        } catch (error) {
            console.error(`❌ Error creating offer for ${peerId}:`, error);
            this.peerConnections.delete(peerId);
        }
    }

    // ✅ KEEP all existing ICE restart methods
    async restartIceConnection(peerId) {
        const peerConnection = this.peerConnections.get(peerId);
        if (!peerConnection) return;

        try {
            console.log(`🔄 Restarting ICE connection with ${peerId}`);
            const offer = await peerConnection.createOffer({ iceRestart: true });
            await peerConnection.setLocalDescription(offer);

            this.sendWSMessage('webrtc-offer', {
                offer: offer,
                targetPeer: peerId
            });

            this.addChatMessage('System', 'Restarting audio connection...', 'system');
        } catch (error) {
            console.error(`❌ ICE restart failed for ${peerId}:`, error);
            this.restartPeerConnection(peerId);
        }
    }

    async restartPeerConnection(peerId) {
        console.log(`🔄 Completely restarting peer connection with ${peerId}`);

        if (this.peerConnections.has(peerId)) {
            this.peerConnections.get(peerId).close();
            this.peerConnections.delete(peerId);
        }

        if (this.remoteAudioElements.has(peerId)) {
            this.remoteAudioElements.get(peerId).remove();
            this.remoteAudioElements.delete(peerId);
        }

        setTimeout(() => {
            const isTeacherConnection = this.teacherPeerId === peerId;
            const shouldReconnect = (this.userRole === 'student') ||
                (this.userRole === 'teacher' && this.teacherBroadcasting);

            if (shouldReconnect) {
                this.createPeerConnection(peerId, isTeacherConnection);
            }
        }, 2000);
    }

    // ✅ ENHANCED: Handle remote stream with teacher detection
    handleRemoteStream(peerId, stream, isTeacherConnection = false) {
        console.log(`🎵 Receiving audio from peer: ${peerId} (teacher: ${isTeacherConnection})`);

        let audioElement = this.remoteAudioElements.get(peerId);
        if (!audioElement) {
            audioElement = document.createElement('audio');
            audioElement.autoplay = true;
            audioElement.controls = false;
            audioElement.muted = false;
            audioElement.style.display = 'none';
            audioElement.preload = 'none';
            audioElement.playsinline = true;

            let audioContainer = document.getElementById('audioContainer');
            if (!audioContainer) {
                audioContainer = document.createElement('div');
                audioContainer.id = 'audioContainer';
                audioContainer.style.display = 'none';
                document.body.appendChild(audioContainer);
            }

            audioContainer.appendChild(audioElement);
            this.remoteAudioElements.set(peerId, audioElement);

            // ✅ KEEP existing audio event handlers
            audioElement.addEventListener('canplay', () => {
                console.log(`🎵 Audio ready to play from ${peerId}`);
                if (audioElement.paused) {
                    audioElement.play().catch(err => {
                        console.warn(`Audio play failed for ${peerId}:`, err);
                    });
                }
            });

            audioElement.addEventListener('error', (e) => {
                console.error(`Audio error for ${peerId}:`, e);
            });
        }

        audioElement.srcObject = stream;

        if (isTeacherConnection) {
            this.addChatMessage('System', '📢 Now receiving teacher audio', 'success');
        } else {
            this.addChatMessage('System', 'Connected to participant audio', 'system');
        }
    }

    // ✅ KEEP existing stopAudio for compatibility
    stopAudio() {
        if (this.localStream) {
            this.localStream.getTracks().forEach(track => track.stop());
            this.localStream = null;
        }

        this.peerConnections.forEach((pc, peerId) => {
            pc.close();
            this.peerConnections.delete(peerId);
        });

        this.remoteAudioElements.forEach((element, peerId) => {
            element.remove();
            this.remoteAudioElements.delete(peerId);
        });

        this.audioEnabled = false;
        this.teacherBroadcasting = false;
        this.studentMicEnabled = false;
    }

    // ✅ MODIFIED: Updated message handler for teacher broadcasting
    handleWebSocketMessage(message) {
        console.log('📨 Received message:', message);

        switch (message.type) {
            case 'chat':
                if (message.role !== this.userRole) {
                    const authorName = message.role === 'teacher' ? 'Teacher' : 'Student';
                    this.addChatMessage(authorName, message.data.text, 'user');
                }
                break;

            case 'slides-loaded':
                const { fileName, fileURL, fileType } = message.data;
                if (fileType === '.pdf') {
                    this.loadPDFDirect(fileURL);
                } else if (fileType === '.pptx' || fileType === '.ppt') {
                    this.loadPPTXDirect(fileURL);
                }
                this.addChatMessage('System', `${fileName} loaded`, 'system');
                break;

            // ✅ NEW: Handle teacher broadcast status
            case 'teacher-broadcast-status':
                const { teacherPeerId, isEnabled } = message.data;
                this.teacherPeerId = teacherPeerId;

                if (this.userRole === 'student') {
                    if (isEnabled) {
                        this.addChatMessage('System', '📢 Teacher started broadcasting audio', 'success');
                        // Automatically connect to teacher (students always receive teacher audio)
                        this.createPeerConnection(teacherPeerId, true);
                    } else {
                        this.addChatMessage('System', '📢 Teacher stopped broadcasting', 'system');
                        // Clean up teacher connection
                        if (this.peerConnections.has(teacherPeerId)) {
                            this.peerConnections.get(teacherPeerId).close();
                            this.peerConnections.delete(teacherPeerId);
                        }
                        if (this.remoteAudioElements.has(teacherPeerId)) {
                            this.remoteAudioElements.get(teacherPeerId).remove();
                            this.remoteAudioElements.delete(teacherPeerId);
                        }
                    }
                }
                break;

            // ✅ MODIFIED: Updated peer list handling for new broadcasting model
            case 'peer-list':
                this.handlePeerList(message.data.peers);
                break;

            case 'slide-change':
                if (this.userRole === 'student') {
                    this.currentSlide = message.data.slide;
                    this.renderCurrentPage();
                    this.loadAnnotationForCurrentSlide();
                }
                break;

            case 'annotation':
                console.log('📝 Received annotation:', message.data);
                const slideNum = message.data.slideNum;
                const annotationData = message.data.annotation;
                this.annotations.set(slideNum, annotationData);
                if (slideNum === this.currentSlide) {
                    this.displayAnnotation(annotationData);
                }
                break;

            case 'webrtc-offer':
                this.handleWebRTCOffer(message.data);
                break;
            case 'webrtc-answer':
                this.handleWebRTCAnswer(message.data);
                break;
            case 'webrtc-ice-candidate':
                this.handleWebRTCIceCandidate(message.data);
                break;

            // ✅ KEEP existing handlers for compatibility
            case 'peer-audio-status':
                this.handlePeerAudioStatus(message.data);
                break;
            case 'audio-permission-request':
                this.handleAudioPermissionRequest(message.data);
                break;

            case 'system':
                this.addChatMessage('System', message.data.message, 'system');
                break;

            default:
                console.log('Unknown message type:', message.type);
        }
    }

    // ✅ MODIFIED: Enhanced peer list handling for teacher broadcasting
    async handlePeerList(peers) {
        console.log('📋 Received peer list:', peers);

        // Find teacher in peer list
        const teacher = peers.find(peer => peer.isTeacher);
        if (teacher) {
            this.teacherPeerId = teacher.id;

            // If student and teacher is broadcasting, auto-connect
            if (this.userRole === 'student' && teacher.teacherBroadcasting) {
                if (!this.peerConnections.has(teacher.id)) {
                    console.log(`📢 Auto-connecting to teacher broadcast: ${teacher.id}`);
                    this.createPeerConnection(teacher.id, true);
                }
            }
        }

        // For teacher: connect to students who have their mics on
        if (this.userRole === 'teacher' && this.teacherBroadcasting) {
            let delay = 0;
            for (const peer of peers) {
                if (!peer.isTeacher && peer.studentMicEnabled && !this.peerConnections.has(peer.id)) {
                    console.log(`🔗 Connecting to student with mic on: ${peer.id} (delay: ${delay}ms)`);
                    setTimeout(() => {
                        this.createPeerConnection(peer.id);
                    }, delay);
                    delay += 500;
                }
            }
        }

        // ✅ KEEP backwards compatibility - remove departed peers
        for (const [peerId, connection] of this.peerConnections) {
            const peerStillExists = peers.some(peer => peer.id === peerId);
            if (!peerStillExists) {
                console.log(`🗑️ Removing connection to departed peer ${peerId}`);
                connection.close();
                this.peerConnections.delete(peerId);

                if (this.remoteAudioElements.has(peerId)) {
                    this.remoteAudioElements.get(peerId).remove();
                    this.remoteAudioElements.delete(peerId);
                }
            }
        }
    }

    // ✅ KEEP existing methods for backwards compatibility
    requestAudioPermissions() {
        if (this.userRole === 'teacher') {
            this.sendWSMessage('request-audio-permissions', {});
            this.addChatMessage('System', 'Audio permission request sent to all students', 'system');
        }
    }

    handlePeerAudioStatus(data) {
        const { peerID, enabled, isTeacher } = data;
        const role = isTeacher ? 'Teacher' : 'Student';
        const status = enabled ? 'enabled' : 'disabled';
        this.addChatMessage('System', `${role} ${status} audio`, 'system');

        if (enabled && this.audioEnabled && !this.peerConnections.has(peerID)) {
            console.log(`Peer ${peerID} enabled audio, attempting connection`);
            setTimeout(() => this.createPeerConnection(peerID), 1000);
        }
    }

    handleAudioPermissionRequest(data) {
        const { fromPeer, isTeacher } = data;
        if (this.userRole === 'student' && isTeacher) {
            const response = confirm('Teacher is requesting audio permissions. Enable your microphone?');
            if (response) {
                this.toggleStudentMic();
            }
        }
    }

    // ✅ KEEP all existing WebRTC signal handlers
    async handleWebRTCOffer(data) {
        const { offer, fromPeer } = data;
        console.log(`📞 Received offer from ${fromPeer}`);

        const peerConnection = new RTCPeerConnection(this.rtcConfiguration);
        this.peerConnections.set(fromPeer, peerConnection);

        // Only add tracks if this user has audio to send
        const hasAudioToSend = (this.userRole === 'teacher' && this.teacherBroadcasting) ||
            (this.userRole === 'student' && this.studentMicEnabled);

        if (this.localStream && hasAudioToSend) {
            this.localStream.getTracks().forEach(track => {
                peerConnection.addTrack(track, this.localStream);
            });
        }

        peerConnection.ontrack = (event) => {
            const isTeacherConnection = this.teacherPeerId === fromPeer;
            this.handleRemoteStream(fromPeer, event.streams[0], isTeacherConnection);
        };

        peerConnection.onicecandidate = (event) => {
            if (event.candidate) {
                this.sendWSMessage('webrtc-ice-candidate', {
                    candidate: event.candidate,
                    targetPeer: fromPeer
                });
            }
        };

        try {
            await peerConnection.setRemoteDescription(offer);
            const answer = await peerConnection.createAnswer();
            await peerConnection.setLocalDescription(answer);

            console.log(`📞 Sending answer to ${fromPeer}`);
            this.sendWSMessage('webrtc-answer', {
                answer: answer,
                targetPeer: fromPeer
            });
        } catch (error) {
            console.error('Error handling offer:', error);
        }
    }

    async handleWebRTCAnswer(data) {
        const { answer, fromPeer } = data;
        console.log(`📞 Received answer from ${fromPeer}`);

        const peerConnection = this.peerConnections.get(fromPeer);
        if (peerConnection) {
            try {
                await peerConnection.setRemoteDescription(answer);
                console.log(`✅ Set remote description for ${fromPeer}`);
            } catch (error) {
                console.error('Error handling answer:', error);
            }
        }
    }

    async handleWebRTCIceCandidate(data) {
        const { candidate, fromPeer } = data;

        if (!fromPeer) {
            console.error('❌ ICE candidate missing fromPeer ID:', data);
            return;
        }

        console.log(`🧊 Received ICE candidate from ${fromPeer}`);

        const peerConnection = this.peerConnections.get(fromPeer);
        if (peerConnection && candidate) {
            try {
                await peerConnection.addIceCandidate(candidate);
                console.log(`✅ Added ICE candidate for ${fromPeer}`);
            } catch (error) {
                console.error('❌ Error adding ICE candidate:', error);
            }
        } else {
            console.warn(`⚠️ No peer connection found for ${fromPeer}`);
        }
    }

    // ✅ KEEP existing setupAudioPermissionMonitoring
    setupAudioPermissionMonitoring() {
        if (navigator.permissions && navigator.permissions.query) {
            navigator.permissions.query({ name: 'microphone' }).then(result => {
                console.log('🎤 Initial microphone permission:', result.state);

                result.addEventListener('change', () => {
                    console.log('🎤 Microphone permission changed to:', result.state);

                    if (result.state === 'denied') {
                        if (this.userRole === 'teacher' && this.teacherBroadcasting) {
                            this.stopTeacherBroadcast();
                            const audioBtn = document.getElementById('audioToggleBtn');
                            audioBtn.textContent = '📢 Permission Lost';
                            audioBtn.style.backgroundColor = '#f44336';
                            this.addChatMessage('System', 'Microphone permission lost - broadcasting stopped', 'error');
                        } else if (this.userRole === 'student' && this.studentMicEnabled) {
                            this.toggleStudentMic(); // Turn off mic
                            this.addChatMessage('System', 'Microphone permission lost', 'error');
                        }
                    }
                });
            }).catch(err => {
                console.log('Permission monitoring not supported:', err);
            });
        }
    }

    // ✅ KEEP all existing methods unchanged (annotation, slide control, etc.)
    selectPopupTool(toolBtn) {
        document.querySelectorAll('.popup-tool-btn').forEach(btn => {
            btn.classList.remove('active');
        });

        toolBtn.classList.add('active');
        this.annotationTool = toolBtn.dataset.tool;
        this.annotationSettings.tool = toolBtn.dataset.tool;

        const colorGroup = document.getElementById('colorGroup');
        const sizeGroup = document.getElementById('sizeGroup');

        if (this.annotationTool === 'eraser') {
            colorGroup?.classList.add('hidden');
            sizeGroup?.classList.remove('hidden');
            const sizeSlider = document.getElementById('popupSize');
            const sizeValue = document.getElementById('sizeValue');
            if (sizeSlider) sizeSlider.value = this.eraserSize;
            if (sizeValue) sizeValue.textContent = this.eraserSize + 'px';
        } else {
            colorGroup?.classList.remove('hidden');
            sizeGroup?.classList.remove('hidden');
            const sizeSlider = document.getElementById('popupSize');
            const sizeValue = document.getElementById('sizeValue');
            if (sizeSlider) sizeSlider.value = this.brushSize;
            if (sizeValue) sizeValue.textContent = this.brushSize + 'px';
        }

        console.log('🔧 Tool selected:', this.annotationTool);
    }

    selectPopupColor(colorBtn) {
        document.querySelectorAll('.popup-color-btn').forEach(btn => {
            btn.classList.remove('active');
        });

        colorBtn.classList.add('active');
        this.annotationColor = colorBtn.dataset.color;
        this.annotationSettings.color = colorBtn.dataset.color;

        console.log('🎨 Color selected - auto-starting:', this.annotationColor);

        setTimeout(() => {
            const popup = document.getElementById('annotationPopup');
            if (popup) {
                popup.hidePopover();
            }
        }, 150);
    }

    startAnnotationMode() {
        this.isAnnotating = true;
        document.getElementById('annotationPopup')?.hidePopover();

        const penBtn = document.getElementById('penToggleBtn');
        if (penBtn) {
            penBtn.textContent = '❌';
            penBtn.title = 'Stop Annotation';
            penBtn.classList.add('active');
            penBtn.removeAttribute('popovertarget');
        }

        this.canvas.style.display = 'block';
        this.canvas.classList.add('drawing');
        this.resizeCanvas();
        this.resetCanvasState();

        const settingsInfo = this.annotationTool === 'eraser'
            ? `Eraser - Size: ${this.eraserSize}px`
            : `${this.getColorName(this.annotationColor)} pen - Size: ${this.brushSize}px`;

        this.addChatMessage('System', `${settingsInfo}`, 'system');
        console.log('✏️ Annotation started:', this.annotationTool);
    }

    stopAnnotationMode() {
        this.isAnnotating = false;
        this.canvas.classList.remove('drawing');

        const penBtn = document.getElementById('penToggleBtn');
        if (penBtn) {
            penBtn.textContent = '🖊️';
            penBtn.title = 'Start Annotation';
            penBtn.classList.remove('active');
            penBtn.setAttribute('popovertarget', 'annotationPopup');
        }

        this.addChatMessage('System', 'Annotation stopped - drawings preserved', 'system');
        console.log('✏️ Annotation stopped - annotations remain visible');
    }

    getColorName(color) {
        const colorNames = {
            '#ff0000': 'Red',
            '#0066ff': 'Blue',
            '#00cc00': 'Green',
            '#ff9900': 'Orange',
            '#9900ff': 'Purple',
            '#000000': 'Black'
        };
        return colorNames[color] || 'Unknown';
    }

    resetCanvasState() {
        if (this.ctx && !this.isDrawing) {
            this.ctx.globalCompositeOperation = 'source-over';
            this.ctx.lineCap = 'round';
            this.ctx.lineJoin = 'round';
        }
    }

    startDrawing(e) {
        if (!this.isAnnotating || this.userRole !== 'teacher') return;

        this.isDrawing = true;
        const rect = this.canvas.getBoundingClientRect();
        this.lastX = e.clientX - rect.left;
        this.lastY = e.clientY - rect.top;

        this.ctx.beginPath();
        this.ctx.moveTo(this.lastX, this.lastY);

        if (this.annotationTool === 'eraser') {
            this.ctx.globalCompositeOperation = 'destination-out';
            this.ctx.strokeStyle = 'rgba(0,0,0,1)';
            this.ctx.lineWidth = this.eraserSize;
        } else {
            this.ctx.globalCompositeOperation = 'source-over';
            this.ctx.strokeStyle = this.annotationColor;
            this.ctx.lineWidth = this.brushSize;
        }

        this.ctx.lineCap = 'round';
        this.ctx.lineJoin = 'round';

        console.log('✏️ Started drawing:', this.annotationTool);
    }

    draw(e) {
        if (!this.isDrawing) return;

        const rect = this.canvas.getBoundingClientRect();
        const currentX = e.clientX - rect.left;
        const currentY = e.clientY - rect.top;

        this.ctx.lineTo(currentX, currentY);
        this.ctx.stroke();
        this.ctx.beginPath();
        this.ctx.moveTo(currentX, currentY);
    }

    stopDrawing() {
        if (!this.isDrawing) return;

        this.isDrawing = false;
        this.ctx.globalCompositeOperation = 'source-over';

        if (this.userRole === 'teacher') {
            const annotationData = this.canvas.toDataURL();
            this.annotations.set(this.currentSlide, annotationData);
            this.sendWSMessage('annotation', {
                slideNum: this.currentSlide,
                annotation: annotationData
            });
            console.log('📝 Saved annotation for slide', this.currentSlide);
        }
    }

    async joinClass() {
        console.log('🖱️ Join button clicked!');
        if (this.isConnected) {
            console.log('Already connected');
            return;
        }

        try {
            const joinBtn = document.getElementById('joinBtn');
            joinBtn.textContent = '🔄 Connecting...';
            joinBtn.disabled = true;

            await this.connectWebSocket();
            this.updateToConnectedState();

            if (this.userRole === 'teacher') {
                this.addChatMessage('System', 'Welcome Teacher! Click "Start Broadcasting" to share audio with students 📢', 'system');
            } else {
                this.addChatMessage('System', 'Welcome Student! You will automatically hear the teacher when they start broadcasting 🎓', 'system');
            }

            console.log('✅ Successfully joined class');
        } catch (error) {
            console.error('❌ Failed to join class:', error);
            this.handleConnectionError();
        }
    }

    async connectWebSocket() {
        const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
        const host = window.location.hostname === 'localhost' ? '127.0.0.1' : window.location.host;
        const port = window.location.port ? `:${window.location.port}` : '';
        const wsUrl = `${protocol}//${host}${port}/ws/main-classroom`;

        console.log('🔗 Connecting to WebSocket:', wsUrl);

        return new Promise((resolve, reject) => {
            this.ws = new WebSocket(wsUrl);

            const connectionTimeout = setTimeout(() => {
                console.error('❌ WebSocket connection timeout');
                this.ws.close();
                reject(new Error('Connection timeout'));
            }, 10000);

            this.ws.onopen = () => {
                clearTimeout(connectionTimeout);
                console.log('✅ WebSocket connected');
                this.isConnected = true;
                this.sendWSMessage('join', { role: this.userRole });
                resolve();
            };

            this.ws.onmessage = (event) => {
                try {
                    const message = JSON.parse(event.data);
                    this.handleWebSocketMessage(message);
                } catch (error) {
                    console.error('Error parsing WebSocket message:', error);
                }
            };

            this.ws.onclose = (event) => {
                clearTimeout(connectionTimeout);
                console.log(`🔌 WebSocket closed: ${event.code} - ${event.reason}`);
                this.isConnected = false;
                this.updateConnectionStatus(false);
            };

            this.ws.onerror = (error) => {
                clearTimeout(connectionTimeout);
                console.error('🔌 WebSocket error:', error);
                reject(error);
            };
        });
    }

    sendWSMessage(type, data) {
        if (this.ws && this.ws.readyState === WebSocket.OPEN) {
            const message = {
                type: type,
                role: this.userRole,
                data: data,
                timestamp: new Date().toISOString()
            };

            try {
                this.ws.send(JSON.stringify(message));
                console.log(`📤 Sent ${type} message:`, data);
            } catch (error) {
                console.error('Failed to send WebSocket message:', error);
            }
        } else {
            console.warn('WebSocket not connected, message not sent:', type);
        }
    }

    sendMessage() {
        const input = document.getElementById('messageInput');
        const message = input.value.trim();

        if (message && this.isConnected) {
            console.log(`💬 Sending message: "${message}" as ${this.userRole}`);
            this.addChatMessage('You', message, 'own');
            this.sendWSMessage('chat', { text: message, role: this.userRole });
            input.value = '';
        } else {
            console.log('❌ Cannot send message - not connected or empty message');
        }
    }

    addChatMessage(author, text, type = 'user') {
        const chatMessages = document.getElementById('chatMessages');
        const messageDiv = document.createElement('div');
        messageDiv.className = `message message-${type}`;

        const time = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        messageDiv.innerHTML = `
            <div class="message-author">${this.escapeHtml(author)} <span style="opacity: 0.6; font-size: 11px;">${time}</span></div>
            <div class="message-text">${this.escapeHtml(text)}</div>
        `;

        chatMessages.appendChild(messageDiv);
        chatMessages.scrollTop = chatMessages.scrollHeight;

        while (chatMessages.children.length > 100) {
            chatMessages.removeChild(chatMessages.firstChild);
        }
    }

    escapeHtml(text) {
        const div = document.createElement('div');
        div.textContent = text;
        return div.innerHTML;
    }

    updateToConnectedState() {
        const joinBtn = document.getElementById('joinBtn');
        const muteBtn = document.getElementById('muteBtn');
        const messageInput = document.getElementById('messageInput');
        const sendBtn = document.getElementById('sendBtn');
        const chatStatus = document.getElementById('chatStatus');

        joinBtn.textContent = '✅ Connected';
        joinBtn.classList.add('connected');
        muteBtn.disabled = false;
        messageInput.disabled = false;
        sendBtn.disabled = false;
        chatStatus.textContent = 'Live';
        chatStatus.classList.add('live');
        document.getElementById('chatMessages').innerHTML = '';
    }

    updateConnectionStatus(connected) {
        const joinBtn = document.getElementById('joinBtn');
        const chatStatus = document.getElementById('chatStatus');

        if (connected) {
            this.updateToConnectedState();
        } else {
            joinBtn.textContent = '🚀 Join Class';
            joinBtn.disabled = false;
            chatStatus.textContent = 'Offline';
            chatStatus.classList.remove('live');
        }
    }

    handleConnectionError() {
        const joinBtn = document.getElementById('joinBtn');
        joinBtn.textContent = '❌ Connection Failed';

        setTimeout(() => {
            joinBtn.textContent = '🚀 Join Class';
            joinBtn.disabled = false;
        }, 3000);
    }

    // ✅ KEEP all existing PDF and slide methods unchanged
    async loadPDFDirect(fileURL) {
        try {
            console.log('📄 Loading PDF:', fileURL);
            const loadingTask = pdfjsLib.getDocument(fileURL);
            this.pdfDoc = await loadingTask.promise;
            this.totalSlides = this.pdfDoc.numPages;
            this.currentSlide = 1;

            document.getElementById('pdfCanvas').style.display = 'block';
            document.getElementById('slideTitle').style.display = 'none';
            document.getElementById('slideText').style.display = 'none';
            document.getElementById('slideImage').style.display = 'none';
            this.canvas.style.display = 'block';

            this.renderCurrentPage();
            this.updateSlideDisplay();
            this.loadAnnotationForCurrentSlide();

            console.log(`✅ PDF loaded: ${this.totalSlides} pages`);
        } catch (error) {
            console.error('❌ PDF loading failed:', error);
            this.addChatMessage('System', 'Failed to load PDF', 'error');
        }
    }

    async loadPPTXDirect(fileURL) {
        console.log('📊 PPTX file uploaded:', fileURL);
        this.addChatMessage('System', 'PowerPoint files will be supported soon. Please use PDF for now.', 'system');
    }

    async renderCurrentPage() {
        if (!this.pdfDoc) return;

        try {
            const page = await this.pdfDoc.getPage(this.currentSlide);
            const canvas = document.getElementById('pdfCanvas');
            const ctx = canvas.getContext('2d');
            const slideDisplay = document.getElementById('slideDisplay');

            const containerWidth = slideDisplay.offsetWidth - 40;
            const containerHeight = slideDisplay.offsetHeight - 40;

            const viewport = page.getViewport({ scale: 1 });
            const scaleX = containerWidth / viewport.width;
            const scaleY = containerHeight / viewport.height;
            const scale = Math.min(scaleX, scaleY, 2);

            const scaledViewport = page.getViewport({ scale });
            canvas.width = scaledViewport.width;
            canvas.height = scaledViewport.height;

            await page.render({
                canvasContext: ctx,
                viewport: scaledViewport
            }).promise;

            console.log(`📄 Rendered page ${this.currentSlide}/${this.totalSlides}`);
        } catch (error) {
            console.error('❌ Page rendering failed:', error);
        }
    }

    loadAnnotationForCurrentSlide() {
        if (this.annotations.has(this.currentSlide)) {
            const annotationData = this.annotations.get(this.currentSlide);
            this.displayAnnotation(annotationData);
        } else {
            if (this.ctx) {
                this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
            }
        }
    }

    displayAnnotation(annotationData) {
        if (!this.ctx || !annotationData) return;

        this.canvas.style.display = 'block';
        this.resizeCanvas();

        const img = new Image();
        img.onload = () => {
            this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
            this.ctx.drawImage(img, 0, 0, this.canvas.width, this.canvas.height);
            console.log('✅ Annotation displayed for slide', this.currentSlide);
        };
        img.onerror = () => {
            console.error('❌ Failed to load annotation image');
        };
        img.src = annotationData;
    }

    nextSlide() {
        if (this.currentSlide < this.totalSlides && this.userRole === 'teacher') {
            this.currentSlide++;
            this.renderCurrentPage();
            this.updateSlideDisplay();
            this.loadAnnotationForCurrentSlide();
            this.sendWSMessage('slide-change', { slide: this.currentSlide });
        }
    }

    prevSlide() {
        if (this.currentSlide > 1 && this.userRole === 'teacher') {
            this.currentSlide--;
            this.renderCurrentPage();
            this.updateSlideDisplay();
            this.loadAnnotationForCurrentSlide();
            this.sendWSMessage('slide-change', { slide: this.currentSlide });
        }
    }

    resizeCanvas() {
        if (!this.canvas) return;

        const slideDisplay = document.getElementById('slideDisplay');
        const newWidth = slideDisplay.offsetWidth;
        const newHeight = slideDisplay.offsetHeight;

        if (this.canvas.width !== newWidth || this.canvas.height !== newHeight) {
            this.canvas.width = newWidth;
            this.canvas.height = newHeight;
            this.canvas.style.width = newWidth + 'px';
            this.canvas.style.height = newHeight + 'px';

            if (this.annotations.has(this.currentSlide)) {
                const annotationData = this.annotations.get(this.currentSlide);
                this.displayAnnotation(annotationData);
            }

            console.log('📐 Canvas resized:', newWidth, 'x', newHeight);
        }

        this.resetCanvasState();
    }

    updateSlideDisplay(slideNum = null) {
        if (slideNum !== null) {
            this.currentSlide = slideNum;
        }

        console.log('🖼️ Updating slide display:', this.currentSlide, 'Total:', this.totalSlides);
        document.getElementById('slideCounter').textContent = `Slide ${this.currentSlide}`;

        if (this.totalSlides > 0) {
            const progress = (this.currentSlide / this.totalSlides) * 100;
            document.getElementById('progressFilled').style.width = `${progress}%`;
        }

        document.getElementById('prevBtn').disabled = this.currentSlide <= 1;
        document.getElementById('nextBtn').disabled = this.currentSlide >= this.totalSlides;

        this.saveToStorage();
    }

    async uploadSlides(file) {
        if (!file) return;

        const formData = new FormData();
        formData.append('slides', file);
        formData.append('classId', '1');

        try {
            const uploadBtn = document.getElementById('uploadBtn');
            uploadBtn.textContent = '⏳ Uploading...';
            uploadBtn.disabled = true;

            const response = await fetch('/api/slides/upload', {
                method: 'POST',
                body: formData
            });

            const result = await response.json();
            if (result.success) {
                this.addChatMessage('System', `${result.fileName} uploaded successfully`, 'success');
            }

            uploadBtn.textContent = '📁 Upload Slides';
            uploadBtn.disabled = false;
        } catch (error) {
            console.error('Upload failed:', error);
            this.addChatMessage('System', 'Upload failed', 'error');
        }
    }

    updateCurrentDate() {
        const date = new Date().toLocaleDateString('en-US', {
            month: 'short',
            day: 'numeric',
            year: 'numeric'
        });
        document.getElementById('currentDate').textContent = date;
    }

    loadFromStorage() {
        const savedVolume = localStorage.getItem('classroom-volume');
        if (savedVolume) {
            this.volume = parseInt(savedVolume);
            document.getElementById('volumeSlider').value = this.volume;
            this.updateVolume(this.volume);
        }

        const savedSlide = localStorage.getItem('classroom-slide');
        if (savedSlide) {
            this.currentSlide = parseInt(savedSlide);
            this.updateSlideDisplay();
        }
    }

    saveToStorage() {
        localStorage.setItem('classroom-volume', this.volume);
        localStorage.setItem('classroom-slide', this.currentSlide);
    }

    setupUnloadHandler() {
        window.addEventListener('beforeunload', () => {
            if (this.ws && this.ws.readyState === WebSocket.OPEN) {
                this.ws.close(1000, 'Page unloading');
            }

            // Clean up audio streams
            if (this.localStream) {
                this.localStream.getTracks().forEach(track => track.stop());
            }
        });

        document.addEventListener('fullscreenchange', () => {
            this.handleFullscreenChange();
        });
    }

    toggleMute() {
        this.isMuted = !this.isMuted;
        const muteBtn = document.getElementById('muteBtn');
        muteBtn.textContent = this.isMuted ? '🔇 Mute' : '🎤 Unmute';
        this.sendWSMessage('mute-status', { muted: this.isMuted });
    }

    togglePlayPause() {
        this.isPlaying = !this.isPlaying;
        const btn = document.getElementById('playPauseBtn');
        btn.textContent = this.isPlaying ? '⏸' : '▶';
    }

    updateVolume(volume) {
        this.volume = parseInt(volume);
        const volumeBtn = document.getElementById('volumeBtn');

        if (this.volume === 0) {
            volumeBtn.textContent = '🔇';
        } else if (this.volume < 30) {
            volumeBtn.textContent = '🔈';
        } else if (this.volume < 70) {
            volumeBtn.textContent = '🔉';
        } else {
            volumeBtn.textContent = '🔊';
        }

        this.saveToStorage();
    }

    toggleVolume() {
        const volumeSlider = document.getElementById('volumeSlider');

        if (this.volume > 0) {
            this.previousVolume = this.volume;
            this.updateVolume(0);
            volumeSlider.value = 0;
        } else {
            const restoreVolume = this.previousVolume || 50;
            this.updateVolume(restoreVolume);
            volumeSlider.value = restoreVolume;
        }
    }

    seekTo(event) {
        const progressBar = document.getElementById('progressBar');
        const rect = progressBar.getBoundingClientRect();
        const clickX = event.clientX - rect.left;
        const percentage = clickX / rect.width;

        const newSlide = Math.ceil(percentage * this.totalSlides);
        this.currentSlide = Math.max(1, Math.min(newSlide, this.totalSlides));

        this.renderCurrentPage();
        this.updateSlideDisplay();

        if (this.userRole === 'teacher') {
            this.sendWSMessage('slide-change', { slide: this.currentSlide });
        }
    }

    toggleFullscreen() {
        const slideDisplay = document.getElementById('slideDisplay');

        if (!document.fullscreenElement) {
            slideDisplay.classList.add('fullscreen-mode');
            slideDisplay.requestFullscreen().catch(err => {
                console.log('Error attempting to enable fullscreen:', err);
                slideDisplay.classList.remove('fullscreen-mode');
            });
        } else {
            slideDisplay.classList.remove('fullscreen-mode');
            document.exitFullscreen();
        }
    }

    handleFullscreenChange() {
        const slideDisplay = document.getElementById('slideDisplay');

        if (document.fullscreenElement) {
            this.isFullscreen = true;
            console.log('📺 Entered fullscreen mode');
        } else {
            this.isFullscreen = false;
            slideDisplay.classList.remove('fullscreen-mode');
            console.log('📺 Exited fullscreen mode');
        }
    }

    handleKeyboard(event) {
        if (event.target.tagName === 'INPUT' || event.target.tagName === 'TEXTAREA') {
            return;
        }

        switch (event.key) {
            case ' ':
                event.preventDefault();
                this.togglePlayPause();
                break;
            case 'ArrowLeft':
                event.preventDefault();
                if (this.userRole === 'teacher') this.prevSlide();
                break;
            case 'ArrowRight':
                event.preventDefault();
                if (this.userRole === 'teacher') this.nextSlide();
                break;
            case 'm':
            case 'M':
                event.preventDefault();
                this.toggleMute();
                break;
            case 'f':
            case 'F':
                event.preventDefault();
                this.toggleFullscreen();
                break;
        }
    }

    handleOnline() {
        document.getElementById('offlineIndicator').style.display = 'none';
        this.addChatMessage('System', 'Back online! 🌐', 'success');
    }

    handleOffline() {
        document.getElementById('offlineIndicator').style.display = 'block';
        this.addChatMessage('System', 'You are offline. Some features may not work.', 'warning');
    }
}

// Initialize the application
document.addEventListener('DOMContentLoaded', () => {
    console.log('🎓 Rural Classroom - Loading with teacher broadcasting...');
    new RuralClassroom();
});

// Register Service Worker
if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js')
        .then(registration => {
            console.log('✅ Service Worker registered');
        })
        .catch(error => {
            console.log('❌ Service Worker registration failed:', error);
        });
}
