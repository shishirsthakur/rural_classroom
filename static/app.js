// app.js
// Rural Classroom - With WebRTC Teacher Broadcasting Support (auth-integrated)
// - Role is fetched from /api/me (session) instead of URL params
// - All classroom features kept intact

class RuralClassroom {
    constructor() {
        // Configure PDF.js worker
        if (typeof pdfjsLib !== 'undefined') {
            pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
        }
        this.userRole = 'student';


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

        // Poll properties
        this.activePoll = null;
        this.pollTimer = null;
        this.selectedCorrectAnswer = 'A';
        this.userPollAnswer = null;

        // Slides and annotation
        this.slideImages = [];
        this.isAnnotating = false;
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

        // Manage slide assets announced in chat
        this.uploadedSlideUrls = [];

        // Audio / WebRTC
        this.teacherBroadcasting = false;  // teacher broadcasting status
        this.studentMicEnabled = false;    // student mic-on status
        this.audioEnabled = false;         // retained for compatibility
        this.localStream = null;
        this.peerId = null;
        this.peerConnections = new Map();
        this.remoteAudioElements = new Map();
        this.connectedPeers = new Set();
        this.teacherPeerId = null;

        this.rtcConfiguration = {
            iceServers: [
                { urls: 'stun:stun.l.google.com:19302' },
                { urls: 'turn:numb.viagenie.ca', username: 'webrtc@live.com', credential: 'muazkh' }
            ]
        };

        // Initialize
        this.initializeApp();
    }

    // --- Diagnostics ---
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
            console.log(` ${peerId}: ice=${pc.iceConnectionState}, connection=${pc.connectionState}`);
        }
    }
    async fetchUserRole() {
        try {
            const response = await fetch('/api/me', {
                credentials: 'same-origin' // Include session cookie
            });

            if (response.ok) {
                const user = await response.json();
                this.userRole = user.role;
                console.log('✅ User role from session:', this.userRole);
            } else {
                // If not authenticated, redirect to login
                window.location.href = '/login';
            }
        } catch (error) {
            console.error('❌ Failed to fetch user role:', error);
            window.location.href = '/login';
        }
    }



    // --- App lifecycle ---
    async initializeApp() {

        await this.fetchUserRole();

        // Role-specific button setup immediately after role is fetched
        const joinBtn = document.getElementById('joinBtn');
        if (joinBtn) {
            if (this.userRole === 'teacher') {
                joinBtn.innerHTML = '<svg  class= "icon-grey" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" width="1.25em" height="1.25em" style="vertical-align: middle;"><path d="M11.7 2.805a.75.75 0 0 1 .6 0A60.65 60.65 0 0 1 22.83 8.72a.75.75 0 0 1-.231 1.337 49.948 49.948 0 0 0-9.902 3.912l-.003.002c-.114.06-.227.119-.34.18a.75.75 0 0 1-.707 0A50.88 50.88 0 0 0 7.5 12.173v-.224c0-.131.067-.248.172-.311a54.615 54.615 0 0 1 4.653-2.52.75.75 0 0 0-.65-1.352 56.123 56.123 0 0 0-4.78 2.589 1.858 1.858 0 0 0-.859 1.228 49.803 49.803 0 0 0-4.634-1.527.75.75 0 0 1-.231-1.337A60.653 60.653 0 0 1 11.7 2.805Z"/><path d="M13.06 15.473a48.45 48.45 0 0 1 7.666-3.282c.134 1.414.22 2.843.255 4.284a.75.75 0 0 1-.46.711 47.87 47.87 0 0 0-8.105 4.342.75.75 0 0 1-.832 0 47.87 47.87 0 0 0-8.104-4.342.75.75 0 0 1-.461-.71c.035-1.442.121-2.87.255-4.286.921.304 1.83.634 2.726.99v1.27a1.5 1.5 0 0 0-.14 2.508c-.09.38-.222.753-.397 1.11.452.213.901.434 1.346.66a6.727 6.727 0 0 0 .551-1.607 1.5 1.5 0 0 0 .14-2.67v-.645a48.549 48.549 0 0 1 3.44 1.667 2.25 2.25 0 0 0 2.12 0Z"/><path d="M4.462 19.462c.42-.419.753-.89 1-1.395.453.214.902.435 1.347.662a6.742 6.742 0 0 1-1.286 1.794.75.75 0 0 1-1.06-1.06Z"/></svg> Start Class';
                joinBtn.style.background = '#2e7d32';
                joinBtn.style.color = 'white';
            } else {
                joinBtn.textContent = '🚀 Join Class';
                joinBtn.style.background = '#4285f4';
                joinBtn.style.color = 'white';
            }
            joinBtn.style.display = 'inline-flex';
            joinBtn.style.visibility = 'visible';
            joinBtn.style.opacity = '1';
        }

        this.setupCanvas();
        this.setupEventListeners();
        this.updateCurrentDate();
        this.loadFromStorage();
        this.setupUnloadHandler();
        this.setupAudioPermissionMonitoring();
        console.log('Classroom initialized with teacher broadcasting support');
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

        // Role-specific button display
        const joinBtn = document.getElementById('joinBtn');
        const endClassBtn = document.getElementById('endClassBtn');
        const leaveClassBtn = document.getElementById('leaveClassBtn');
        
        if (joinBtn) {
            if (this.userRole === 'teacher') {
                joinBtn.innerHTML = '<svg class="icon-grey" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" width="1.25em" height="1.25em" style="vertical-align: middle;"><path d="M11.7 2.805a.75.75 0 0 1 .6 0A60.65 60.65 0 0 1 22.83 8.72a.75.75 0 0 1-.231 1.337 49.948 49.948 0 0 0-9.902 3.912l-.003.002c-.114.06-.227.119-.34.18a.75.75 0 0 1-.707 0A50.88 50.88 0 0 0 7.5 12.173v-.224c0-.131.067-.248.172-.311a54.615 54.615 0 0 1 4.653-2.52.75.75 0 0 0-.65-1.352 56.123 56.123 0 0 0-4.78 2.589 1.858 1.858 0 0 0-.859 1.228 49.803 49.803 0 0 0-4.634-1.527.75.75 0 0 1-.231-1.337A60.653 60.653 0 0 1 11.7 2.805Z"/><path d="M13.06 15.473a48.45 48.45 0 0 1 7.666-3.282c.134 1.414.22 2.843.255 4.284a.75.75 0 0 1-.46.711 47.87 47.87 0 0 0-8.105 4.342.75.75 0 0 1-.832 0 47.87 47.87 0 0 0-8.104-4.342.75.75 0 0 1-.461-.71c.035-1.442.121-2.87.255-4.286.921.304 1.83.634 2.726.99v1.27a1.5 1.5 0 0 0-.14 2.508c-.09.38-.222.753-.397 1.11.452.213.901.434 1.346.66a6.727 6.727 0 0 0 .551-1.607 1.5 1.5 0 0 0 .14-2.67v-.645a48.549 48.549 0 0 1 3.44 1.667 2.25 2.25 0 0 0 2.12 0Z"/><path d="M4.462 19.462c.42-.419.753-.89 1-1.395.453.214.902.435 1.347.662a6.742 6.742 0 0 1-1.286 1.794.75.75 0 0 1-1.06-1.06Z"/></svg> Start Class';
                joinBtn.style.display = 'inline-flex';
                joinBtn.style.visibility = 'visible';
                joinBtn.style.background = '#2e7d32';
                joinBtn.style.color = 'white';
            } else {
                joinBtn.textContent = '🚀 Join Class';
                joinBtn.style.display = 'inline-flex';
                joinBtn.style.visibility = 'visible';
                joinBtn.style.background = '#4285f4';
                joinBtn.style.color = 'white';
            }
        }

        if (this.userRole === 'teacher') {
            document.getElementById('teacherControls').style.display = 'flex';
            const audioBtn = document.getElementById('audioToggleBtn');
            audioBtn.innerHTML = '<svg class="icon-grey" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" width="22" height="22" style="vertical-align: middle; margin-right: 6px;"><path d="M16.881 4.345A23.112 23.112 0 0 1 8.25 6H7.5a5.25 5.25 0 0 0-.88 10.427 21.593 21.593 0 0 0 1.378 3.94c.464 1.004 1.674 1.32 2.582.796l.657-.379c.88-.508 1.165-1.593.772-2.468a17.116 17.116 0 0 1-.628-1.607c1.918.258 3.76.75 5.5 1.446A21.727 21.727 0 0 0 18 11.25c0-2.414-.393-4.735-1.119-6.905ZM18.26 3.74a23.22 23.22 0 0 1 1.24 7.51 23.22 23.22 0 0 1-1.41 7.992.75.75 0 1 0 1.409.516 24.555 24.555 0 0 0 1.415-6.43 2.992 2.992 0 0 0 .836-2.078c0-.807-.319-1.54-.836-2.078a24.65 24.65 0 0 0-1.415-6.43.75.75 0 1 0-1.409.516c.059.16.116.321.17.483Z"/></svg>';


            // Upload slides controls
            document.getElementById('uploadBtn')?.addEventListener('click', () => {
                document.getElementById('slideUpload')?.click();
            });
            document.getElementById('slideUpload')?.addEventListener('change', (e) => {
                this.uploadSlides(e.target.files[0]);
            });



            // Annotation tool controls
            document.getElementById('penToggleBtn')?.addEventListener('click', (e) => {
                if (this.isAnnotating) {
                    this.stopAnnotationMode();
                    e.preventDefault();
                }
            });
            document.querySelectorAll('.popup-tool-btn').forEach(btn => {
                btn.addEventListener('click', (e) => {
                    this.selectPopupTool(e.currentTarget);
                    if (e.currentTarget.dataset.tool === 'eraser') {
                        this.startAnnotationMode();
                    }
                });
            });
            document.querySelectorAll('.popup-color-btn').forEach(btn => {
                btn.addEventListener('click', (e) => {
                    this.selectPopupColor(e.currentTarget);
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
                const sizeValue = document.getElementById('sizeValue');
                if (sizeValue) sizeValue.textContent = newSize + 'px';
            });
            document.getElementById('closePopup')?.addEventListener('click', () => {
                document.getElementById('annotationPopup')?.hidePopover();
            });

            // Optional: request permissions (legacy)
            document.getElementById('requestAudioBtn')?.addEventListener('click', () => this.requestAudioPermissions());

            // Poll controls
            this.setupPollControls();
        } else {
            const audioBtn = document.getElementById('audioToggleBtn');
            audioBtn.innerHTML = '<i class="fa-solid fa-microphone-slash icon-grey"></i>Mic Off';
        }


        // Role-specific audio toggle
        document.getElementById('audioToggleBtn')?.addEventListener('click', () => {
            if (this.userRole === 'teacher') {
                this.toggleTeacherBroadcast();
            } else {
                this.toggleStudentMic();
            }
        });

        // Role-specific classroom controls
        document.getElementById('joinBtn')?.addEventListener('click', () => {
            if (this.userRole === 'teacher') {
                this.startClass();
            } else {
                this.joinClass();
            }
        });
        document.getElementById('endClassBtn')?.addEventListener('click', () => this.endClass());
        document.getElementById('leaveClassBtn')?.addEventListener('click', () => this.leaveClass());
        document.getElementById('muteBtn')?.addEventListener('click', () => this.toggleMute());
        document.getElementById('playPauseBtn')?.addEventListener('click', () => this.togglePlayPause());
        document.getElementById('nextBtn')?.addEventListener('click', () => this.nextSlide());
        document.getElementById('prevBtn')?.addEventListener('click', () => this.prevSlide());
        document.getElementById('sendBtn')?.addEventListener('click', () => this.sendMessage());
        document.getElementById('messageInput')?.addEventListener('keypress', (e) => {
            if (e.key === 'Enter') this.sendMessage();
        });
        document.getElementById('volumeSlider')?.addEventListener('input', (e) => this.updateVolume(e.target.value));
        document.getElementById('volumeBtn')?.addEventListener('click', () => this.toggleVolume());
        document.getElementById('progressBar')?.addEventListener('click', (e) => this.seekTo(e));
        document.getElementById('slideDisplay')?.addEventListener('dblclick', () => this.toggleFullscreen());
        document.getElementById('toggleChatBtn')?.addEventListener('click', () => this.toggleChat());
        document.getElementById('downloadSlidesBtn')?.addEventListener('click', () => this.downloadAllSlides());
        window.addEventListener('online', () => this.handleOnline());
        window.addEventListener('offline', () => this.handleOffline());

        // Responsive: re-render PDF and reposition overlay on resize (debounced)
        let resizeTimeout = null;
        window.addEventListener('resize', () => {
            if (resizeTimeout) clearTimeout(resizeTimeout);
            resizeTimeout = setTimeout(() => {
                this.renderCurrentPage();
                this.resizeCanvas();
                const slideImage = document.getElementById('slideImage');
                if (slideImage && slideImage.style.display !== 'none' && slideImage.naturalWidth) {
                    this.sizeAndPositionImage(slideImage);
                    this.positionAnnotationOverlay(slideImage.width, slideImage.height, true);
                }
            }, 100);
        });
        document.addEventListener('keydown', (e) => this.handleKeyboard(e));

        // Student poll answer controls - use event delegation for all users
        document.addEventListener('click', (e) => {
            if (e.target.classList.contains('poll-answer-btn') || e.target.classList.contains('poll-answer-btn-horizontal')) {
                if (this.activePoll && !this.userPollAnswer) {
                    document.querySelectorAll('.poll-answer-btn, .poll-answer-btn-horizontal').forEach(b => {
                        b.classList.remove('selected');
                        b.disabled = true;
                    });
                    e.target.classList.add('selected');
                    this.userPollAnswer = e.target.dataset.answer;
                    this.submitPollAnswer(this.userPollAnswer);
                }
            }
        });

        console.log('✅ Event listeners configured with teacher broadcasting support');
    }

    // --- Teacher broadcasting ---
    async toggleTeacherBroadcast() {
        const audioBtn = document.getElementById('audioToggleBtn');
        if (!this.teacherBroadcasting) {
            try {
                console.log('📢 Teacher starting audio broadcast...');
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
                this.audioEnabled = true;

                if (audioBtn) {
                    audioBtn.innerHTML = '<svg class= "icon-grey" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" width="20" height="20" style="vertical-align: middle; margin-right: 6px;"><path d="M16.881 4.345A23.112 23.112 0 0 1 8.25 6H7.5a5.25 5.25 0 0 0-.88 10.427 21.593 21.593 0 0 0 1.378 3.94c.464 1.004 1.674 1.32 2.582.796l.657-.379c.88-.508 1.165-1.593.772-2.468a17.116 17.116 0 0 1-.628-1.607c1.918.258 3.76.75 5.5 1.446A21.727 21.727 0 0 0 18 11.25c0-2.414-.393-4.735-1.119-6.905ZM18.26 3.74a23.22 23.22 0 0 1 1.24 7.51 23.22 23.22 0 0 1-1.41 7.992.75.75 0 1 0 1.409.516 24.555 24.555 0 0 0 1.415-6.43 2.992 2.992 0 0 0 .836-2.078c0-.807-.319-1.54-.836-2.078a24.65 24.65 0 0 0-1.415-6.43.75.75 0 1 0-1.409.516c.059.16.116.321.17.483Z"/></svg>';
                    audioBtn.style.backgroundColor = '#4CAF50';
                    audioBtn.classList.add('active');
                }

                this.sendWSMessage('teacher-audio-toggle', { enabled: true });
                this.addChatMessage('System', '📢 Audio broadcast started - all students will receive your audio', 'system');

                // When teacher starts broadcasting, connect to students with mic on (will be orchestrated on peer-list updates)
            } catch (error) {
                console.error('❌ Failed to start teacher broadcast:', error);
                if (audioBtn) {
                    audioBtn.innerHTML = '<svg class = "icon-grey" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" width="20" height="20" style="vertical-align: middle; margin-right: 6px;"><path d="M16.881 4.345A23.112 23.112 0 0 1 8.25 6H7.5a5.25 5.25 0 0 0-.88 10.427 21.593 21.593 0 0 0 1.378 3.94c.464 1.004 1.674 1.32 2.582.796l.657-.379c.88-.508 1.165-1.593.772-2.468a17.116 17.116 0 0 1-.628-1.607c1.918.258 3.76.75 5.5 1.446A21.727 21.727 0 0 0 18 11.25c0-2.414-.393-4.735-1.119-6.905ZM18.26 3.74a23.22 23.22 0 0 1 1.24 7.51 23.22 23.22 0 0 1-1.41 7.992.75.75 0 1 0 1.409.516 24.555 24.555 0 0 0 1.415-6.43 2.992 2.992 0 0 0 .836-2.078c0-.807-.319-1.54-.836-2.078a24.65 24.65 0 0 0-1.415-6.43.75.75 0 1 0-1.409.516c.059.16.116.321.17.483Z"/></svg> Broadcast Failed';
                    audioBtn.style.backgroundColor = '#f44336';
                }
                this.addChatMessage('System', 'Failed to access microphone for broadcasting', 'error');
            }
        } else {
            this.stopTeacherBroadcast();
            if (audioBtn) {
                audioBtn.innerHTML = '<svg class = "icon=grey" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" width="20" height="20" style="vertical-align: middle; margin-right: 6px;"><path d="M16.881 4.345A23.112 23.112 0 0 1 8.25 6H7.5a5.25 5.25 0 0 0-.88 10.427 21.593 21.593 0 0 0 1.378 3.94c.464 1.004 1.674 1.32 2.582.796l.657-.379c.88-.508 1.165-1.593.772-2.468a17.116 17.116 0 0 1-.628-1.607c1.918.258 3.76.75 5.5 1.446A21.727 21.727 0 0 0 18 11.25c0-2.414-.393-4.735-1.119-6.905ZM18.26 3.74a23.22 23.22 0 0 1 1.24 7.51 23.22 23.22 0 0 1-1.41 7.992.75.75 0 1 0 1.409.516 24.555 24.555 0 0 0 1.415-6.43 2.992 2.992 0 0 0 .836-2.078c0-.807-.319-1.54-.836-2.078a24.65 24.65 0 0 0-1.415-6.43.75.75 0 1 0-1.409.516c.059.16.116.321.17.483Z"/></svg>';
                audioBtn.style.backgroundColor = '#666';
                audioBtn.classList.remove('active');
            }
            this.sendWSMessage('teacher-audio-toggle', { enabled: false });
            this.addChatMessage('System', '📢 Audio broadcast stopped', 'system');
        }
    }

    // --- Student microphone toggle ---
    async toggleStudentMic() {
        const audioBtn = document.getElementById('audioToggleBtn');
        if (!this.studentMicEnabled) {
            try {
                console.log('🎤 Student enabling microphone...');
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
                this.audioEnabled = true;

                if (audioBtn) {
                    audioBtn.innerHTML = '<i class="fa-solid fa-microphone icon-grey"></i> My Mic On';
                    audioBtn.style.backgroundColor = '#4CAF50';
                    audioBtn.classList.add('active');
                }

                this.sendWSMessage('student-mic-toggle', { enabled: true });
                this.addChatMessage('System', '🎤 Your microphone is now on', 'system');

                // Connect to teacher if broadcasting
                if (this.teacherPeerId) {
                    this.createPeerConnection(this.teacherPeerId, true);
                }
                
                // Request updated peer list to connect to other students with audio
                this.sendWSMessage('request-peer-list', {});
            } catch (error) {
                console.error('❌ Failed to enable student microphone:', error);
                if (audioBtn) {
                    audioBtn.innerHTML = '<i class="fa-solid fa-microphone-slash icon-grey"></i> Mic Failed';
                    audioBtn.style.backgroundColor = '#f44336';
                }
                this.addChatMessage('System', 'Failed to access your microphone', 'error');
            }
        } else {
            if (this.localStream) {
                this.localStream.getTracks().forEach(track => track.stop());
                this.localStream = null;
            }
            this.studentMicEnabled = false;
            this.audioEnabled = false;

            if (audioBtn) {
                audioBtn.innerHTML = '<i class="fa-solid fa-microphone-slash icon-grey"></i> My Mic Off';
                audioBtn.style.backgroundColor = '#666';
                audioBtn.classList.remove('active');
            }
            this.sendWSMessage('student-mic-toggle', { enabled: false });
            this.addChatMessage('System', '🎤 Your microphone is now off (you can still hear the teacher)', 'system');
        }
    }

    // Compatibility wrapper
    async toggleAudio() {
        if (this.userRole === 'teacher') return this.toggleTeacherBroadcast();
        return this.toggleStudentMic();
    }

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
                    if (audioBtn) audioBtn.innerHTML = '<svg class = "icon-grey" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" width="20" height="20" style="vertical-align: middle; margin-right: 6px;"><path d="M16.881 4.345A23.112 23.112 0 0 1 8.25 6H7.5a5.25 5.25 0 0 0-.88 10.427 21.593 21.593 0 0 0 1.378 3.94c.464 1.004 1.674 1.32 2.582.796l.657-.379c.88-.508 1.165-1.593.772-2.468a17.116 17.116 0 0 1-.628-1.607c1.918.258 3.76.75 5.5 1.446A21.727 21.727 0 0 0 18 11.25c0-2.414-.393-4.735-1.119-6.905ZM18.26 3.74a23.22 23.22 0 0 1 1.24 7.51 23.22 23.22 0 0 1-1.41 7.992.75.75 0 1 0 1.409.516 24.555 24.555 0 0 0 1.415-6.43 2.992 2.992 0 0 0 .836-2.078c0-.807-.319-1.54-.836-2.078a24.65 24.65 0 0 0-1.415-6.43.75.75 0 1 0-1.409.516c.059.16.116.321.17.483Z"/></svg>';
                    this.sendWSMessage('teacher-audio-toggle', { enabled: true });
                } else {
                    this.studentMicEnabled = true;
                    if (audioBtn) audioBtn.innerHTML = '<i class="fa-solid fa-microphone icon-grey"></i> My Mic On';
                    this.sendWSMessage('student-mic-toggle', { enabled: true });
                }
                this.audioEnabled = true;
                audioBtn?.classList.add('active');
                this.addChatMessage('System', `Audio enabled (attempt ${attempt})`, 'system');
                return;
            } catch (error) {
                console.error(`❌ Attempt ${attempt} failed:`, error);
                if (attempt === maxAttempts) {
                    if (audioBtn) {
                        audioBtn.innerHTML = this.userRole === 'teacher' ? '<svg class = "icon-grey" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" width="20" height="20" style="vertical-align: middle; margin-right: 6px;"><path d="M16.881 4.345A23.112 23.112 0 0 1 8.25 6H7.5a5.25 5.25 0 0 0-.88 10.427 21.593 21.593 0 0 0 1.378 3.94c.464 1.004 1.674 1.32 2.582.796l.657-.379c.88-.508 1.165-1.593.772-2.468a17.116 17.116 0 0 1-.628-1.607c1.918.258 3.76.75 5.5 1.446A21.727 21.727 0 0 0 18 11.25c0-2.414-.393-4.735-1.119-6.905ZM18.26 3.74a23.22 23.22 0 0 1 1.24 7.51 23.22 23.22 0 0 1-1.41 7.992.75.75 0 1 0 1.409.516 24.555 24.555 0 0 0 1.415-6.43 2.992 2.992 0 0 0 .836-2.078c0-.807-.319-1.54-.836-2.078a24.65 24.65 0 0 0-1.415-6.43.75.75 0 1 0-1.409.516c.059.16.116.321.17.483Z"/></svg> Broadcast Failed' : '<i class="fa-solid fa-microphone-slash icon-grey"></i> Mic Failed';
                        audioBtn.classList.remove('active');
                    }
                    this.addChatMessage('System', `Failed to access microphone after ${maxAttempts} attempts. Please check permissions and try again.`, 'error');
                } else {
                    await new Promise(resolve => setTimeout(resolve, 1000));
                }
            }
        }
    }

    stopTeacherBroadcast() {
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
        this.teacherBroadcasting = false;
        this.audioEnabled = false;
    }

    // --- WebRTC ---
    async createPeerConnection(peerId, isTeacherConnection = false) {
        console.log(`🔗 Creating peer connection with: ${peerId} (teacher: ${isTeacherConnection})`);
        if (this.peerConnections.has(peerId)) {
            console.log(`🔄 Cleaning up existing connection with ${peerId}`);
            const existingPc = this.peerConnections.get(peerId);
            existingPc.close();
            this.peerConnections.delete(peerId);
        }

        const peerConnection = new RTCPeerConnection(this.rtcConfiguration);
        this.peerConnections.set(peerId, peerConnection);

        const hasAudioToSend =
            (this.userRole === 'teacher' && this.teacherBroadcasting) ||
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
                console.log(`🧊 ICE candidate for ${peerId}`);
                this.sendWSMessage('webrtc-ice-candidate', { candidate: event.candidate, targetPeer: peerId });
            }
        };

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
            const offer = await peerConnection.createOffer({ offerToReceiveAudio: true, offerToReceiveVideo: false });
            await peerConnection.setLocalDescription(offer);
            console.log(`📤 Sending offer to ${peerId}`);
            this.sendWSMessage('webrtc-offer', { offer: offer, targetPeer: peerId });
        } catch (error) {
            console.error(`❌ Error creating offer for ${peerId}:`, error);
            this.peerConnections.delete(peerId);
        }
    }

    async restartIceConnection(peerId) {
        const peerConnection = this.peerConnections.get(peerId);
        if (!peerConnection) return;
        try {
            console.log(`🔄 Restarting ICE connection with ${peerId}`);
            const offer = await peerConnection.createOffer({ iceRestart: true });
            await peerConnection.setLocalDescription(offer);
            this.sendWSMessage('webrtc-offer', { offer: offer, targetPeer: peerId });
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
            const shouldReconnect = (this.userRole === 'student') || (this.userRole === 'teacher' && this.teacherBroadcasting);
            if (shouldReconnect) {
                this.createPeerConnection(peerId, isTeacherConnection);
            }
        }, 2000);
    }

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
            audioElement.playsInline = true;

            let audioContainer = document.getElementById('audioContainer');
            if (!audioContainer) {
                audioContainer = document.createElement('div');
                audioContainer.id = 'audioContainer';
                audioContainer.style.display = 'none';
                document.body.appendChild(audioContainer);
            }
            audioContainer.appendChild(audioElement);
            this.remoteAudioElements.set(peerId, audioElement);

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

    // --- Poll functionality ---
    setupPollControls() {
        // Poll setup controls for teachers
        document.querySelectorAll('.poll-option-btn').forEach(btn => {
            btn.addEventListener('click', (e) => {
                document.querySelectorAll('.poll-option-btn').forEach(b => b.classList.remove('active'));
                e.currentTarget.classList.add('active');
                this.selectedCorrectAnswer = e.currentTarget.dataset.answer;
            });
        });

        document.getElementById('cancelPoll')?.addEventListener('click', () => {
            document.getElementById('pollSetupPopup')?.hidePopover();
        });

        document.getElementById('launchPoll')?.addEventListener('click', () => {
            this.startPoll();
        });

    }

    startPoll() {
        const duration = parseInt(document.getElementById('pollDuration').value);
        
        this.sendWSMessage('start-poll', {
            duration: duration,
            correctAnswer: this.selectedCorrectAnswer
        });

        document.getElementById('pollSetupPopup')?.hidePopover();
        this.addChatMessage('System', `📊 Poll started for ${duration} seconds. Correct answer: ${this.selectedCorrectAnswer}`, 'system');
    }

    handlePollStarted(data) {
        if (this.userRole === 'student') {
            this.activePoll = data;
            this.userPollAnswer = null;
            this.showPollDisplay(data);
            this.startPollTimer(data.duration);
            this.addChatMessage('System', '📊 New poll started! Select your answer.', 'system');
        }
    }

    showPollDisplay(pollData) {
        const pollDisplay = document.getElementById('pollDisplay');
        const pollTimer = document.getElementById('pollTimer');
        const pollResult = document.getElementById('pollResult');
        
        // Reset poll buttons
        document.querySelectorAll('.poll-answer-btn').forEach(btn => {
            btn.classList.remove('selected');
            btn.disabled = false;
        });
        
        // Hide result and show poll
        pollResult.style.display = 'none';
        pollTimer.textContent = pollData.duration;
        pollDisplay.style.display = 'block';
    }

    startPollTimer(duration) {
        let timeLeft = duration;
        const pollTimer = document.getElementById('pollTimer');
        
        this.pollTimer = setInterval(() => {
            timeLeft--;
            pollTimer.textContent = timeLeft;
            
            if (timeLeft <= 10) {
                pollTimer.style.background = '#ff4444';
            }
            
            if (timeLeft <= 0) {
                clearInterval(this.pollTimer);
                this.disablePollAnswers();
            }
        }, 1000);
    }

    submitPollAnswer(answer) {
        this.sendWSMessage('poll-answer', {
            answer: answer
        });
    }

    handlePollAnswerReceived(data) {
        this.addChatMessage('System', `✅ Your answer "${data.answer}" has been recorded.`, 'success');
    }

    handlePollResult(data) {
        const pollResult = document.getElementById('pollResult');
        const pollResultText = document.getElementById('pollResultText');
        
        const isCorrect = data.isCorrect;
        const correctAnswer = data.correctAnswer;
        const userAnswer = data.userAnswer || 'No answer';
        
        pollResultText.innerHTML = `
            <div>Correct Answer: <strong>${correctAnswer}</strong></div>
            <div>Your Answer: <strong>${userAnswer}</strong></div>
            <div style="margin-top: 8px; font-size: 18px;">
                ${isCorrect ? '✅ Correct!' : '❌ Incorrect'}
            </div>
            <div style="margin-top: 8px; font-size: 14px; color: #666;">
                ${data.correctCount}/${data.totalResponses} students got it right
            </div>
        `;
        
        pollResult.className = `poll-result ${isCorrect ? 'correct' : 'incorrect'}`;
        pollResult.style.display = 'block';
        
        // Hide poll after 5 seconds
        setTimeout(() => {
            document.getElementById('pollDisplay').style.display = 'none';
            this.activePoll = null;
        }, 5000);
    }

    handlePollEnded(data) {
        if (this.userRole === 'teacher') {
            this.addChatMessage('System', `📊 Poll ended. ${data.correctCount}/${data.totalResponses} students answered correctly.`, 'system');
        }
        this.disablePollAnswers();
    }

    disablePollAnswers() {
        document.querySelectorAll('.poll-answer-btn').forEach(btn => {
            btn.disabled = true;
        });
        if (this.pollTimer) {
            clearInterval(this.pollTimer);
            this.pollTimer = null;
        }
    }

    // --- WebSocket messaging ---
    handleWebSocketMessage(message) {
        console.log('📨 Received message:', message);
        switch (message.type) {
            case 'chat': {
                if (message.role !== this.userRole) {
                    const authorName = message.role === 'teacher' ? 'Teacher' : 'Student';
                    this.addChatMessage(authorName, message.data.text, 'user');
                }
                break;
            }
            case 'slides-loaded': {
                const { fileName, fileURL, fileType } = message.data;
                if (fileType === '.pdf') {
                    this.loadPDFDirect(fileURL);
                } else if (fileType === '.pptx' || fileType === '.ppt') {
                    this.loadPPTXDirect(fileURL);
                }
                else if (fileType === '.png' || fileType === '.jpg'){
                    this.loadImageDirect(fileURL);
                }
                this.addChatMessage('System', `${fileName} loaded`, 'system');
                // Track uploaded slide URLs for bulk download
                if (fileURL) {
                    this.uploadedSlideUrls.push(fileURL);
                }
                break;
            }
            case 'teacher-broadcast-status': {
                const { teacherPeerId, isEnabled } = message.data;
                this.teacherPeerId = teacherPeerId;
                if (this.userRole === 'student') {
                    if (isEnabled) {
                        this.addChatMessage('System', '📢 Teacher started broadcasting audio', 'success');
                        this.createPeerConnection(teacherPeerId, true);
                    } else {
                        this.addChatMessage('System', '📢 Teacher stopped broadcasting', 'system');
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
            }
            case 'peer-list': {
                this.handlePeerList(message.data.peers);
                break;
            }
            case 'slide-change': {
                if (this.userRole === 'student') {
                    this.currentSlide = message.data.slide;
                    this.renderCurrentPage();
                    this.loadAnnotationForCurrentSlide();
                }
                break;
            }
            case 'annotation': {
                const slideNum = message.data.slideNum;
                const annotationData = message.data.annotation;
                this.annotations.set(slideNum, annotationData);
                if (slideNum === this.currentSlide) {
                    this.displayAnnotation(annotationData);
                }
                break;
            }
            case 'webrtc-offer': {
                this.handleWebRTCOffer(message.data);
                break;
            }
            case 'webrtc-answer': {
                this.handleWebRTCAnswer(message.data);
                break;
            }
            case 'webrtc-ice-candidate': {
                this.handleWebRTCIceCandidate(message.data);
                break;
            }
            case 'peer-audio-status': {
                this.handlePeerAudioStatus(message.data);
                break;
            }
            case 'audio-permission-request': {
                this.handleAudioPermissionRequest(message.data);
                break;
            }
            case 'class-ended': {
                this.addChatMessage('System', message.data.message, 'error');
                this.clearClassroomState();
                this.disconnectFromClass();
                alert('Class has been ended by the teacher.');
                break;
            }
            case 'student-left': {
                this.addChatMessage('System', message.data.message, 'system');
                break;
            }
            case 'system': {
                this.addChatMessage('System', message.data.message, 'system');
                break;
            }
            case 'poll-started': {
                this.handlePollStarted(message.data);
                break;
            }
            case 'poll-result': {
                this.handlePollResult(message.data);
                break;
            }
            case 'poll-answer-received': {
                this.handlePollAnswerReceived(message.data);
                break;
            }
            case 'poll-ended': {
                this.handlePollEnded(message.data);
                break;
            }
            default:
                console.log('Unknown message type:', message.type);
        }
    }

    async handlePeerList(peers) {
        console.log('📋 Received peer list:', peers);

        const teacher = peers.find(p => p.isTeacher);
        if (teacher) {
            this.teacherPeerId = teacher.id;
            if (this.userRole === 'student' && teacher.teacherBroadcasting) {
                if (!this.peerConnections.has(teacher.id)) {
                    console.log(`📢 Auto-connecting to teacher broadcast: ${teacher.id}`);
                    this.createPeerConnection(teacher.id, true);
                }
            }
        }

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

        // Students: connect to ANYONE with audio enabled (teacher or student) to listen
        if (this.userRole === 'student') {
            let delay = 0;
            for (const peer of peers) {
                const hasAudio = (peer.isTeacher && peer.teacherBroadcasting) || (!peer.isTeacher && peer.studentMicEnabled);
                if (hasAudio && !this.peerConnections.has(peer.id)) {
                    console.log(`🔗 Student connecting to peer with audio: ${peer.id} (delay: ${delay}ms)`);
                    setTimeout(() => {
                        this.createPeerConnection(peer.id, peer.isTeacher);
                    }, delay);
                    delay += 500;
                }
            }
        }

        // Remove departed peers
        for (const [peerId, connection] of this.peerConnections) {
            const stillHere = peers.some(p => p.id === peerId);
            if (!stillHere) {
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
        // Connect to peers with audio enabled even if our own mic is off
        if (enabled && !this.peerConnections.has(peerID)) {
            console.log(`Peer ${peerID} enabled audio, attempting connection`);
            setTimeout(() => this.createPeerConnection(peerID), 1000);
        }
    }

    handleAudioPermissionRequest(data) {
        const { isTeacher } = data;
        if (this.userRole === 'student' && isTeacher) {
            const response = confirm('Teacher is requesting audio permissions. Enable your microphone?');
            if (response) this.toggleStudentMic();
        }
    }

    // WebRTC signal handlers
    async handleWebRTCOffer(data) {
        const { offer, fromPeer } = data;
        console.log(`📞 Received offer from ${fromPeer}`);
        const peerConnection = new RTCPeerConnection(this.rtcConfiguration);
        this.peerConnections.set(fromPeer, peerConnection);

        const hasAudioToSend =
            (this.userRole === 'teacher' && this.teacherBroadcasting) ||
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
                this.sendWSMessage('webrtc-ice-candidate', { candidate: event.candidate, targetPeer: fromPeer });
            }
        };

        try {
            await peerConnection.setRemoteDescription(offer);
            const answer = await peerConnection.createAnswer();
            await peerConnection.setLocalDescription(answer);
            console.log(`📞 Sending answer to ${fromPeer}`);
            this.sendWSMessage('webrtc-answer', { answer: answer, targetPeer: fromPeer });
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

    // --- Permission monitoring ---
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
                            if (audioBtn) {
                                audioBtn.innerHTML = '<svg class = "icon-grey" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" width="20" height="20" style="vertical-align: middle; margin-right: 6px;"><path d="M16.881 4.345A23.112 23.112 0 0 1 8.25 6H7.5a5.25 5.25 0 0 0-.88 10.427 21.593 21.593 0 0 0 1.378 3.94c.464 1.004 1.674 1.32 2.582.796l.657-.379c.88-.508 1.165-1.593.772-2.468a17.116 17.116 0 0 1-.628-1.607c1.918.258 3.76.75 5.5 1.446A21.727 21.727 0 0 0 18 11.25c0-2.414-.393-4.735-1.119-6.905ZM18.26 3.74a23.22 23.22 0 0 1 1.24 7.51 23.22 23.22 0 0 1-1.41 7.992.75.75 0 1 0 1.409.516 24.555 24.555 0 0 0 1.415-6.43 2.992 2.992 0 0 0 .836-2.078c0-.807-.319-1.54-.836-2.078a24.65 24.65 0 0 0-1.415-6.43.75.75 0 1 0-1.409.516c.059.16.116.321.17.483Z"/></svg> Permission Lost';
                                audioBtn.style.backgroundColor = '#f44336';
                            }
                            this.addChatMessage('System', 'Microphone permission lost - broadcasting stopped', 'error');
                        } else if (this.userRole === 'student' && this.studentMicEnabled) {
                            this.toggleStudentMic();
                            this.addChatMessage('System', 'Microphone permission lost', 'error');
                        }
                    }
                });
            }).catch(err => {
                console.log('Permission monitoring not supported:', err);
            });
        }
    }

    // --- Annotation ---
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
            if (popup) popup.hidePopover();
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
        if (this.canvas) {
            this.canvas.style.display = 'block';
            this.canvas.classList.add('drawing');
            this.resizeCanvas();
            this.resetCanvasState();
        }
        const settingsInfo = this.annotationTool === 'eraser'
            ? `Eraser - Size: ${this.eraserSize}px`
            : `${this.getColorName(this.annotationColor)} pen - Size: ${this.brushSize}px`;
        this.addChatMessage('System', `${settingsInfo}`, 'system');
        console.log('✏️ Annotation started:', this.annotationTool);
    }

    stopAnnotationMode() {
        this.isAnnotating = false;
        this.canvas?.classList.remove('drawing');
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
        if (!this.isAnnotating || this.userRole !== 'teacher' || !this.canvas || !this.ctx) return;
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
        if (!this.isDrawing || !this.canvas || !this.ctx) return;
        const rect = this.canvas.getBoundingClientRect();
        const currentX = e.clientX - rect.left;
        const currentY = e.clientY - rect.top;
        this.ctx.lineTo(currentX, currentY);
        this.ctx.stroke();
        this.ctx.beginPath();
        this.ctx.moveTo(currentX, currentY);
    }

    stopDrawing() {
        if (!this.isDrawing || !this.canvas || !this.ctx) return;
        this.isDrawing = false;
        this.ctx.globalCompositeOperation = 'source-over';
        if (this.userRole === 'teacher') {
            const annotationData = this.canvas.toDataURL();
            this.annotations.set(this.currentSlide, annotationData);
            this.sendWSMessage('annotation', { slideNum: this.currentSlide, annotation: annotationData });
            console.log('📝 Saved annotation for slide', this.currentSlide);
        }
    }

    async startClass() {
        if (this.isConnected) {
            console.log('Class already started');
            return;
        }
        try {
            const joinBtn = document.getElementById('joinBtn');
            if (joinBtn) {
                joinBtn.textContent = '🔄 Starting Class...';
                joinBtn.disabled = true;
            }
            await this.connectWebSocket();
            this.updateToConnectedState();
            this.addChatMessage('System', 'Class started! You can now upload slides and start broadcasting 📢', 'system');
            console.log('✅ Successfully started class');
        } catch (error) {
            console.error('❌ Failed to start class:', error);
            this.handleConnectionError();
        }
    }

    async joinClass() {
        if (this.isConnected) {
            console.log('Already connected to class');
            return;
        }
        try {
            const joinBtn = document.getElementById('joinBtn');
            if (joinBtn) {
                joinBtn.textContent = '🔄 Connecting...';
                joinBtn.disabled = true;
            }
            await this.connectWebSocket();
            this.updateToConnectedState();
            this.addChatMessage('System', 'Welcome Student! You will automatically hear the teacher when they start broadcasting 🎓', 'system');
            console.log('✅ Successfully joined class');
        } catch (error) {
            console.error('❌ Failed to join class:', error);
            this.handleConnectionError();
        }
    }

    // End class (teacher only)
    endClass() {
        if (this.userRole !== 'teacher') {
            console.warn('Only teachers can end class');
            return;
        }
        
        const confirmed = confirm('Are you sure you want to end the class? This will disconnect all students.');
        if (!confirmed) return;
        
        console.log('🛑 Teacher ending class...');
        this.sendWSMessage('end-class', { reason: 'Teacher ended class' });
        this.addChatMessage('System', '🛑 Ending class...', 'system');
        
        // Disconnect and reset UI
        this.disconnectFromClass();
    }

    // Leave class (student only)
    leaveClass() {
        if (this.userRole !== 'student') {
            console.warn('Only students can leave class');
            return;
        }
        
        const confirmed = confirm('Are you sure you want to leave the class?');
        if (!confirmed) return;
        
        console.log('🚪 Student leaving class...');
        this.sendWSMessage('leave-class', { reason: 'Student left class' });
        this.addChatMessage('System', '🚪 Leaving class...', 'system');
        
        // Disconnect and reset UI
        this.disconnectFromClass();
    }

    // Common disconnect logic
    disconnectFromClass() {
        // Close WebSocket connection
        if (this.ws) {
            this.ws.close();
            this.ws = null;
        }
        
        // Stop audio
        this.stopAudio();
        
        // Reset state
        this.isConnected = false;
        this.teacherBroadcasting = false;
        this.studentMicEnabled = false;
        
        // Reset UI
        this.resetUIToDisconnected();
        
        console.log('✅ Disconnected from class');
    }

    // Clear classroom state (slides, annotations, chat)
    clearClassroomState() {
        console.log('🧹 Clearing classroom state...');
        
        // Clear slides
        this.slideImages = [];
        this.currentSlide = 1;
        this.totalSlides = 15;
        this.uploadedSlideUrls = [];
        
        // Clear annotations
        this.annotations.clear();
        
        // Clear slide display
        const slideImage = document.getElementById('slideImage');
        const pdfCanvas = document.getElementById('pdfCanvas');
        const slideTitle = document.getElementById('slideTitle');
        const slideText = document.getElementById('slideText');
        const slideCounter = document.getElementById('slideCounter');
        
        if (slideImage) {
            slideImage.style.display = 'none';
            slideImage.src = '';
        }
        if (pdfCanvas) {
            pdfCanvas.style.display = 'none';
            const ctx = pdfCanvas.getContext('2d');
            ctx.clearRect(0, 0, pdfCanvas.width, pdfCanvas.height);
        }
        if (slideTitle) slideTitle.textContent = 'Lecture Topic';
        if (slideText) slideText.textContent = 'Teacher: Upload Lecture PDF to start the lesson';
        if (slideCounter) slideCounter.textContent = 'Slide 1';
        
        // Clear annotation canvas
        if (this.canvas && this.ctx) {
            this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
            this.canvas.style.display = 'none';
        }
        
        // Clear chat messages
        const chatMessages = document.getElementById('chatMessages');
        if (chatMessages) {
            chatMessages.innerHTML = '';
        }
        
        // Reset PDF document
        this.pdfDoc = null;
        
        console.log('✅ Classroom state cleared');
    }

    // Reset UI to disconnected state
    resetUIToDisconnected() {
        const joinBtn = document.getElementById('joinBtn');
        const endClassBtn = document.getElementById('endClassBtn');
        const leaveClassBtn = document.getElementById('leaveClassBtn');
        const chatStatus = document.getElementById('chatStatus');
        const messageInput = document.getElementById('messageInput');
        const sendBtn = document.getElementById('sendBtn');
        const muteBtn = document.getElementById('muteBtn');
        const audioBtn = document.getElementById('audioToggleBtn');
        
        // Show join button, hide end/leave buttons
        if (joinBtn) {
            joinBtn.style.display = 'inline-flex';
            joinBtn.disabled = false;
            joinBtn.innerHTML = this.userRole === 'teacher' ? '<svg class = "icon-grey" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" width="22" height="22" style="vertical-align: middle;"><path d="M11.7 2.805a.75.75 0 0 1 .6 0A60.65 60.65 0 0 1 22.83 8.72a.75.75 0 0 1-.231 1.337 49.948 49.948 0 0 0-9.902 3.912l-.003.002c-.114.06-.227.119-.34.18a.75.75 0 0 1-.707 0A50.88 50.88 0 0 0 7.5 12.173v-.224c0-.131.067-.248.172-.311a54.615 54.615 0 0 1 4.653-2.52.75.75 0 0 0-.65-1.352 56.123 56.123 0 0 0-4.78 2.589 1.858 1.858 0 0 0-.859 1.228 49.803 49.803 0 0 0-4.634-1.527.75.75 0 0 1-.231-1.337A60.653 60.653 0 0 1 11.7 2.805Z"/><path d="M13.06 15.473a48.45 48.45 0 0 1 7.666-3.282c.134 1.414.22 2.843.255 4.284a.75.75 0 0 1-.46.711 47.87 47.87 0 0 0-8.105 4.342.75.75 0 0 1-.832 0 47.87 47.87 0 0 0-8.104-4.342.75.75 0 0 1-.461-.71c.035-1.442.121-2.87.255-4.286.921.304 1.83.634 2.726.99v1.27a1.5 1.5 0 0 0-.14 2.508c-.09.38-.222.753-.397 1.11.452.213.901.434 1.346.66a6.727 6.727 0 0 0 .551-1.607 1.5 1.5 0 0 0 .14-2.67v-.645a48.549 48.549 0 0 1 3.44 1.667 2.25 2.25 0 0 0 2.12 0Z"/><path d="M4.462 19.462c.42-.419.753-.89 1-1.395.453.214.902.435 1.347.662a6.742 6.742 0 0 1-1.286 1.794.75.75 0 0 1-1.06-1.06Z"/></svg> Start Class' : '🚀 Join Class';
        }
        if (endClassBtn) endClassBtn.style.display = 'none';
        if (leaveClassBtn) leaveClassBtn.style.display = 'none';
        
        // Update status
        if (chatStatus) {
            chatStatus.textContent = 'Offline';
            chatStatus.className = 'chat-status offline';
        }
        
        // Disable controls
        if (messageInput) messageInput.disabled = true;
        if (sendBtn) sendBtn.disabled = true;
        if (muteBtn) muteBtn.disabled = true;
        
        // Reset audio button
        if (audioBtn) {
            audioBtn.innerHTML = this.userRole === 'teacher' ? '<svg class = "icon-grey broadcastBtn" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" width="20" height="20" style="vertical-align: middle; margin-right: 6px;"><path d="M16.881 4.345A23.112 23.112 0 0 1 8.25 6H7.5a5.25 5.25 0 0 0-.88 10.427 21.593 21.593 0 0 0 1.378 3.94c.464 1.004 1.674 1.32 2.582.796l.657-.379c.88-.508 1.165-1.593.772-2.468a17.116 17.116 0 0 1-.628-1.607c1.918.258 3.76.75 5.5 1.446A21.727 21.727 0 0 0 18 11.25c0-2.414-.393-4.735-1.119-6.905ZM18.26 3.74a23.22 23.22 0 0 1 1.24 7.51 23.22 23.22 0 0 1-1.41 7.992.75.75 0 1 0 1.409.516 24.555 24.555 0 0 0 1.415-6.43 2.992 2.992 0 0 0 .836-2.078c0-.807-.319-1.54-.836-2.078a24.65 24.65 0 0 0-1.415-6.43.75.75 0 1 0-1.409.516c.059.16.116.321.17.483Z"/></svg>' : '<i class="fa-solid fa-microphone-slash icon-grey"></i> My Mic Off';
            audioBtn.style.backgroundColor = '#666';
            audioBtn.classList.remove('active');
        }
    }

    async connectWebSocket() {
        const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
        const host = window.location.hostname === 'localhost' ? '127.0.0.1' : window.location.host;
        const port = window.location.port ? `:${window.location.port}` : '';
        const wsUrl = `${protocol}//${window.location.host}/ws/main-classroom`;
        console.log('🔗 Connecting to WebSocket:', wsUrl);

        return new Promise((resolve, reject) => {
            this.ws = new WebSocket(wsUrl);

            const connectionTimeout = setTimeout(() => {
                console.error('❌ WebSocket connection timeout');
                try { this.ws.close(); } catch (e) {}
                reject(new Error('Connection timeout'));
            }, 10000);

            this.ws.onopen = () => {
                clearTimeout(connectionTimeout);
                console.log('✅ WebSocket connected');
                this.isConnected = true;
                // Client still sends role for UI, server enforces session role anyway
                this.sendWSMessage('join', { role: this.userRole });
                // Load persistent data after connection
                this.loadPersistentData();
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
            const message = { type, role: this.userRole, data, timestamp: new Date().toISOString() };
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

    // Load persistent data when joining
    async loadPersistentData() {
        try {
            console.log('📚 Loading persistent classroom data...');
            const response = await fetch('/api/room/main-classroom/data', {
                credentials: 'same-origin'
            });
            
            if (!response.ok) {
                console.warn('Failed to load persistent data:', response.statusText);
                return;
            }
            
            const data = await response.json();
            console.log('📚 Loaded persistent data:', data);
            
            // Load slides
            if (data.slides && data.slides.length > 0) {
                const latestSlide = data.slides[data.slides.length - 1];
                console.log('📄 Loading latest slide:', latestSlide.file_name);
                
                // Simulate slides-loaded message
                const slideMessage = {
                    type: 'slides-loaded',
                    data: {
                        fileName: latestSlide.file_name,
                        fileURL: latestSlide.file_url,
                        fileType: latestSlide.file_type
                    }
                };
                this.handleWebSocketMessage(slideMessage);
                
                // Navigate to current slide after loading
                if (data.currentSlide && data.currentSlide > 1) {
                    console.log('🎯 Navigating to current slide:', data.currentSlide);
                    setTimeout(() => {
                        this.currentSlide = data.currentSlide;
                        this.renderCurrentPage();
                        this.loadAnnotationForCurrentSlide();
                        this.updateSlideCounter();
                    }, 1000); // Wait for PDF to load
                }
            }
            
            // Load annotations
            if (data.annotations && data.annotations.length > 0) {
                console.log('🖊️ Loading annotations:', data.annotations.length);
                data.annotations.forEach(annotation => {
                    const annotationMessage = {
                        type: 'annotation',
                        data: {
                            slideNum: annotation.slide_number,
                            annotation: annotation.data
                        }
                    };
                    this.handleWebSocketMessage(annotationMessage);
                });
            }
            
            // Load chat messages
            if (data.chat && data.chat.length > 0) {
                console.log('💬 Loading chat history:', data.chat.length, 'messages');
                data.chat.forEach(chatMsg => {
                    const authorName = chatMsg.user ? 
                        (chatMsg.role === 'teacher' ? 'Teacher' : chatMsg.user.username) : 
                        'System';
                    this.addChatMessage(authorName, chatMsg.message, chatMsg.type || 'user');
                });
            }
            
            this.addChatMessage('System', '📚 Loaded previous classroom content', 'system');
            
        } catch (error) {
            console.error('❌ Failed to load persistent data:', error);
            this.addChatMessage('System', 'Failed to load previous classroom content', 'error');
        }
    }

    // --- Chat UI ---
    sendMessage() {
        const input = document.getElementById('messageInput');
        if (!input) return;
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
        if (!chatMessages) return;
        const messageDiv = document.createElement('div');
        messageDiv.className = `message message-${type}`;
        const time = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        messageDiv.innerHTML = `
      <div class="message-author">${this.escapeHtml(author)} <span style="color:#999;font-weight:400;font-size:12px;">${time}</span></div>
      <div class="message-text">${this.escapeHtml(text)}</div>
    `;
        chatMessages.appendChild(messageDiv);
        
        // Smooth scroll to bottom
        setTimeout(() => {
            chatMessages.scrollTop = chatMessages.scrollHeight;
        }, 10);

        // cap at 100 messages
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
        const endClassBtn = document.getElementById('endClassBtn');
        const leaveClassBtn = document.getElementById('leaveClassBtn');
        const chatStatus = document.getElementById('chatStatus');
        const messageInput = document.getElementById('messageInput');
        const sendBtn = document.getElementById('sendBtn');
        const muteBtn = document.getElementById('muteBtn');
        const playPauseBtn = document.getElementById('playPauseBtn');
        const nextBtn = document.getElementById('nextBtn');
        const prevBtn = document.getElementById('prevBtn');
        
        // Change join button to show connected state
        if (joinBtn) {
            joinBtn.textContent = '✅ Connected';
            joinBtn.style.backgroundColor = '#28a745';
            joinBtn.disabled = true;
        }
        
        // Show appropriate end/leave button
        if (this.userRole === 'teacher' && endClassBtn) {
            endClassBtn.style.display = 'inline-flex';
        } else if (this.userRole === 'student' && leaveClassBtn) {
            leaveClassBtn.style.display = 'inline-flex';
        }
        
        if (chatStatus) {
            chatStatus.textContent = 'Live';
            chatStatus.classList.add('live');
        }
        
        // Enable controls
        if (messageInput) messageInput.disabled = false;
        if (sendBtn) sendBtn.disabled = false;
        if (muteBtn) muteBtn.disabled = false;
        if (playPauseBtn) playPauseBtn.disabled = false;
        if (nextBtn) nextBtn.disabled = false;
        if (prevBtn) prevBtn.disabled = false;
    }

    updateConnectionStatus(connected) {
        const joinBtn = document.getElementById('joinBtn');
        const endClassBtn = document.getElementById('endClassBtn');
        const leaveClassBtn = document.getElementById('leaveClassBtn');
        const chatStatus = document.getElementById('chatStatus');
        if (connected) {
            this.updateToConnectedState();
        } else {
            // Hide end/leave buttons when disconnected
            if (endClassBtn) endClassBtn.style.display = 'none';
            if (leaveClassBtn) leaveClassBtn.style.display = 'none';
            
            if (joinBtn) {
                joinBtn.textContent = '🚀 Join Class';
                joinBtn.style.backgroundColor = '';
                joinBtn.disabled = false;
            }
            if (chatStatus) {
                chatStatus.textContent = 'Offline';
                chatStatus.classList.remove('live');
            }
        }
    }

    // --- Chat sidebar controls ---
    toggleChat() {
        const root = document.querySelector('.app-container');
        if (!root) return;
        root.classList.toggle('chat-collapsed');
        // Re-render to adapt to new available width/height
        this.renderCurrentPage();
        const slideImage = document.getElementById('slideImage');
        if (slideImage && slideImage.style.display !== 'none' && slideImage.naturalWidth) {
            this.sizeAndPositionImage(slideImage);
            this.positionAnnotationOverlay(slideImage.width, slideImage.height, true);
        }
    }

    async downloadAllSlides() {
        if (!this.uploadedSlideUrls || this.uploadedSlideUrls.length === 0) {
            this.addChatMessage('System', 'No slides to download yet.', 'system');
            return;
        }
        // For simplicity, trigger downloads one by one
        for (const url of this.uploadedSlideUrls) {
            const a = document.createElement('a');
            a.href = url;
            a.download = '';
            document.body.appendChild(a);
            a.click();
            a.remove();
            await new Promise(r => setTimeout(r, 150));
        }
        this.addChatMessage('System', `Started downloads for ${this.uploadedSlideUrls.length} file(s).`, 'system');
    }

    handleConnectionError() {
        const joinBtn = document.getElementById('joinBtn');
        if (!joinBtn) return;
        joinBtn.textContent = '❌ Connection Failed';
        setTimeout(() => {
            joinBtn.textContent = '🚀 Join Class';
            joinBtn.disabled = false;
        }, 3000);
    }

    // --- PDF & slides ---
    async loadPDFDirect(fileURL) {
        try {
            console.log('📄 Loading PDF:', fileURL);
            
            // Check if PDF.js is available
            if (typeof pdfjsLib === 'undefined') {
                throw new Error('PDF.js library not loaded');
            }
            
            // Test if file URL is accessible first
            try {
                const response = await fetch(fileURL);
                if (!response.ok) {
                    throw new Error(`PDF file not accessible: ${response.status} ${response.statusText}`);
                }
                console.log('✅ PDF file accessible');
            } catch (fetchError) {
                console.error('❌ Cannot fetch PDF file:', fetchError);
                throw new Error(`Cannot access PDF file: ${fetchError.message}`);
            }
            
            const loadingTask = pdfjsLib.getDocument(fileURL);
            this.pdfDoc = await loadingTask.promise;
            this.totalSlides = this.pdfDoc.numPages;
            this.currentSlide = 1;

            // Show PDF canvas and hide other elements
            const pdfCanvas = document.getElementById('pdfCanvas');
            const slideTitle = document.getElementById('slideTitle');
            const slideText = document.getElementById('slideText');
            const slideImage = document.getElementById('slideImage');
            
            if (pdfCanvas) pdfCanvas.style.display = 'block';
            if (slideTitle) slideTitle.style.display = 'none';
            if (slideText) slideText.style.display = 'none';
            if (slideImage) slideImage.style.display = 'none';
            if (this.canvas) this.canvas.style.display = 'block';

            await this.renderCurrentPage();
            this.updateSlideDisplay();
            this.loadAnnotationForCurrentSlide();

            console.log(`✅ PDF loaded: ${this.totalSlides} pages`);
            this.addChatMessage('System', `PDF loaded with ${this.totalSlides} slides`, 'success');

        } catch (error) {
            console.error('❌ PDF loading failed:', error);
            this.addChatMessage('System', `Failed to load PDF: ${error.message}`, 'error');
            
            // Show fallback content
            const pdfCanvas = document.getElementById('pdfCanvas');
            const slideTitle = document.getElementById('slideTitle');
            const slideText = document.getElementById('slideText');
            
            if (pdfCanvas) pdfCanvas.style.display = 'none';
            if (slideTitle) slideTitle.style.display = 'block';
            if (slideText) slideText.style.display = 'block';
            if (slideTitle) slideTitle.textContent = 'PDF Loading Failed';
            if (slideText) slideText.textContent = `Error: ${error.message}`;
        }
    }


    async loadPPTXDirect(fileURL) {
        console.log('📊 PPTX file uploaded:', fileURL);
        this.addChatMessage('System', 'PowerPoint files will be supported soon. Please use PDF for now.', 'system');
    }
    async loadImageDirect(fileURL) {
        // Hide PDF and PPTX viewers
        const pdfCanvas = document.getElementById('pdfCanvas');
        const slideImage = document.getElementById('slideImage');
        if (pdfCanvas) pdfCanvas.style.display = 'none';
        // Show and center image
        if (slideImage) {
            slideImage.onload = () => {
                this.sizeAndPositionImage(slideImage);
                this.positionAnnotationOverlay(slideImage.width, slideImage.height, false);
            };
            slideImage.src = fileURL;
            slideImage.style.display = 'block';
        }
        this.addChatMessage('System', `Image loaded as slide.`, 'success');
    };
    
    
    
    async renderCurrentPage() {
        if (!this.pdfDoc) {
            console.warn('❌ No PDF document loaded');
            return;
        }
        
        try {
            const page = await this.pdfDoc.getPage(this.currentSlide);
            const canvas = document.getElementById('pdfCanvas');
            if (!canvas) {
                console.error('❌ PDF canvas element not found');
                return;
            }
            
            const ctx = canvas.getContext('2d');
            const slideDisplay = document.getElementById('slideDisplay');
            
            if (!slideDisplay) {
                console.error('❌ Slide display element not found');
                return;
            }
            
            const containerRect = slideDisplay.getBoundingClientRect();
            const containerWidth = Math.max(0, containerRect.width);
            const containerHeight = Math.max(0, containerRect.height);

            // If layout not ready yet, retry shortly
            if (containerWidth < 20 || containerHeight < 20) {
                console.log('⏳ Slide container not laid out yet, retrying render...');
                setTimeout(() => this.renderCurrentPage(), 60);
                return;
            }
            
            console.log(`📐 Container size: ${containerWidth}x${containerHeight}`);
            
            const viewport = page.getViewport({ scale: 1 });
            const scaleX = containerWidth / viewport.width;
            const scaleY = containerHeight / viewport.height;
            const scale = Math.min(scaleX, scaleY, 2);
            const scaledViewport = page.getViewport({ scale });

            canvas.width = scaledViewport.width;
            canvas.height = scaledViewport.height;
            canvas.style.width = scaledViewport.width + 'px';
            canvas.style.height = scaledViewport.height + 'px';

            // Center the PDF canvas within slideDisplay
            const left = Math.max(0, (containerWidth - scaledViewport.width) / 2);
            const top = Math.max(0, (containerHeight - scaledViewport.height) / 2);
            canvas.style.left = left + 'px';
            canvas.style.top = top + 'px';
            
            console.log(`📄 Rendering page ${this.currentSlide}/${this.totalSlides} at scale ${scale}`);
            
            await page.render({ canvasContext: ctx, viewport: scaledViewport }).promise;
            console.log(`✅ Rendered page ${this.currentSlide}/${this.totalSlides}`);

            // Align annotation overlay with rendered PDF area (no bitmap preserve on slide render)
            this.positionAnnotationOverlay(scaledViewport.width, scaledViewport.height, false);
            
        } catch (error) {
            console.error('❌ Page rendering failed:', error);
            this.addChatMessage('System', `Failed to render page ${this.currentSlide}: ${error.message}`, 'error');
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
        if (!this.ctx || !annotationData || !this.canvas) return;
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
            // Load only the annotation tied to the new slide
            this.loadAnnotationForCurrentSlide();
            this.sendWSMessage('slide-change', { slide: this.currentSlide });
        }
    }

    prevSlide() {
        if (this.currentSlide > 1 && this.userRole === 'teacher') {
            this.currentSlide--;
            this.renderCurrentPage();
            this.updateSlideDisplay();
            // Load only the annotation tied to the new slide
            this.loadAnnotationForCurrentSlide();
            this.sendWSMessage('slide-change', { slide: this.currentSlide });
        }
    }

    resizeCanvas() {
        if (!this.canvas) return;
        const pdfCanvas = document.getElementById('pdfCanvas');
        if (!pdfCanvas) return;
        const targetWidth = pdfCanvas.width;
        const targetHeight = pdfCanvas.height;
        this.positionAnnotationOverlay(targetWidth, targetHeight);
        this.resetCanvasState();
    }

    positionAnnotationOverlay(targetWidth, targetHeight, preserveBitmap = true) {
        if (!this.canvas) return;
        const slideDisplay = document.getElementById('slideDisplay');
        if (!slideDisplay) return;
        const containerRect = slideDisplay.getBoundingClientRect();
        const left = Math.max(0, (containerRect.width - targetWidth) / 2);
        const top = Math.max(0, (containerRect.height - targetHeight) / 2);
        // If user is actively drawing, avoid resizing to prevent losing strokes
        if (this.isDrawing) {
            // Still update position for alignment
            this.canvas.style.left = left + 'px';
            this.canvas.style.top = top + 'px';
            return;
        }
        // Preserve current bitmap before any resize
        let currentBitmap = null;
        if (preserveBitmap && this.canvas.width > 0 && this.canvas.height > 0) {
            try {
                currentBitmap = this.canvas.toDataURL();
            } catch (e) {
                currentBitmap = null;
            }
        }
        // Only resize if dimensions actually changed
        if (this.canvas.width !== targetWidth || this.canvas.height !== targetHeight) {
            this.canvas.width = targetWidth;
            this.canvas.height = targetHeight;
            this.canvas.style.width = targetWidth + 'px';
            this.canvas.style.height = targetHeight + 'px';
        }
        // Position centered within container
        this.canvas.style.left = left + 'px';
        this.canvas.style.top = top + 'px';
        // Redraw existing annotation (prefer on-canvas bitmap if available during size change)
        if (currentBitmap) {
            const img = new Image();
            img.onload = () => {
                this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
                this.ctx.drawImage(img, 0, 0, this.canvas.width, this.canvas.height);
            };
            img.src = currentBitmap;
        } else if (this.annotations.has(this.currentSlide)) {
            const annotationData = this.annotations.get(this.currentSlide);
            this.displayAnnotation(annotationData);
        } else if (this.ctx) {
            this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
        }
        console.log('📌 Overlay positioned at', left, top, 'size', targetWidth, 'x', targetHeight);
    }

    sizeAndPositionImage(imgElement) {
        const slideDisplay = document.getElementById('slideDisplay');
        if (!slideDisplay || !imgElement || !imgElement.naturalWidth || !imgElement.naturalHeight) return;
        const containerRect = slideDisplay.getBoundingClientRect();
        const containerWidth = Math.max(0, containerRect.width);
        const containerHeight = Math.max(0, containerRect.height);
        const scaleX = containerWidth / imgElement.naturalWidth;
        const scaleY = containerHeight / imgElement.naturalHeight;
        const scale = Math.min(scaleX, scaleY, 2);
        const targetWidth = Math.floor(imgElement.naturalWidth * scale);
        const targetHeight = Math.floor(imgElement.naturalHeight * scale);
        const left = Math.max(0, (containerWidth - targetWidth) / 2);
        const top = Math.max(0, (containerHeight - targetHeight) / 2);
        imgElement.style.width = targetWidth + 'px';
        imgElement.style.height = targetHeight + 'px';
        imgElement.style.left = left + 'px';
        imgElement.style.top = top + 'px';
        // Keep track of current visual size for overlay sync
        imgElement.width = targetWidth;
        imgElement.height = targetHeight;
        console.log('🖼️ Image positioned at', left, top, 'size', targetWidth, 'x', targetHeight);
    }

    updateSlideDisplay(slideNum = null) {
        if (slideNum !== null) {
            this.currentSlide = slideNum;
        }
        console.log('🖼️ Updating slide display:', this.currentSlide, 'Total:', this.totalSlides);
        document.getElementById('slideCounter').textContent = `Slide ${this.currentSlide}`;

        if (this.totalSlides > 0) {
            const progress = (this.currentSlide / this.totalSlides) * 100;
            const progressFilled = document.getElementById('progressFilled');
            if (progressFilled) progressFilled.style.width = `${progress}%`;
        }
        const prevBtn = document.getElementById('prevBtn');
        const nextBtn = document.getElementById('nextBtn');
        if (prevBtn) prevBtn.disabled = this.currentSlide <= 1;
        if (nextBtn) nextBtn.disabled = this.currentSlide >= this.totalSlides;
        this.saveToStorage();
    }

    async uploadSlides(file) {
        if (!file) return;
        const formData = new FormData();
        formData.append('slides', file);
        // Don't hardcode classId - let backend determine from active session
        formData.append('classId', 'current');
        try {
            const uploadBtn = document.getElementById('uploadBtn');
            if (uploadBtn) {
                uploadBtn.textContent = '⏳ Uploading...';
                uploadBtn.disabled = true;
            }
            const response = await fetch('/api/slides/upload', { method: 'POST', body: formData });
            const result = await response.json();
            if (result.success) {
                this.addChatMessage('System', `${result.fileName} uploaded successfully`, 'success');
            }
            if (uploadBtn) {
                uploadBtn.innerHTML = '<svg class = "icon-grey" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" width="20" height="20"><path d="M19.5 21a3 3 0 0 0 3-3v-4.5a3 3 0 0 0-3-3h-15a3 3 0 0 0-3 3V18a3 3 0 0 0 3 3h15ZM1.5 10.146V6a3 3 0 0 1 3-3h5.379a2.25 2.25 0 0 1 1.59.659l2.122 2.121c.14.141.331.22.53.22H19.5a3 3 0 0 1 3 3v1.146A4.483 4.483 0 0 0 19.5 9h-15a4.483 4.483 0 0 0-3 1.146Z"/></svg> Upload Slides';
                uploadBtn.disabled = false;
            }
        } catch (error) {
            console.error('Upload failed:', error);
            this.addChatMessage('System', 'Upload failed', 'error');
            const uploadBtn = document.getElementById('uploadBtn');
            if (uploadBtn) {
                uploadBtn.innerHTML = '<svg class = "icon-grey" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" width="20" height="20"><path d="M19.5 21a3 3 0 0 0 3-3v-4.5a3 3 0 0 0-3-3h-15a3 3 0 0 0-3 3V18a3 3 0 0 0 3 3h15ZM1.5 10.146V6a3 3 0 0 1 3-3h5.379a2.25 2.25 0 0 1 1.59.659l2.122 2.121c.14.141.331.22.53.22H19.5a3 3 0 0 1 3 3v1.146A4.483 4.483 0 0 0 19.5 9h-15a4.483 4.483 0 0 0-3 1.146Z"/></svg> Upload Slides';
                uploadBtn.disabled = false;
            }
        }
    }

    // --- Misc UI ---
    updateCurrentDate() {
        const date = new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
        const el = document.getElementById('currentDate');
        if (el) el.textContent = date;
    }

    loadFromStorage() {
        const savedVolume = localStorage.getItem('classroom-volume');
        if (savedVolume) {
            this.volume = parseInt(savedVolume);
            const slider = document.getElementById('volumeSlider');
            if (slider) slider.value = this.volume;
            this.updateVolume(this.volume);
        }
        const savedSlide = localStorage.getItem('classroom-slide');
        if (savedSlide) {
            this.currentSlide = parseInt(savedSlide);
            this.updateSlideDisplay();
        }
    }

    saveToStorage() {
        localStorage.setItem('classroom-volume', String(this.volume));
        localStorage.setItem('classroom-slide', String(this.currentSlide));
    }

    setupUnloadHandler() {
        window.addEventListener('beforeunload', () => {
            if (this.ws && this.ws.readyState === WebSocket.OPEN) {
                try { this.ws.close(1000, 'Page unloading'); } catch (e) {}
            }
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
        if (muteBtn) muteBtn.innerHTML = this.isMuted ? '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" width="22" height="22" style="vertical-align: middle;"><path d="M13.5 4.06c0-1.336-1.616-2.005-2.56-1.06l-4.5 4.5H4.508c-1.141 0-2.318.664-2.66 1.905A9.76 9.76 0 0 0 1.5 12c0 .898.121 1.768.35 2.595.341 1.24 1.518 1.905 2.659 1.905h1.93l4.5 4.5c.945.945 2.561.276 2.561-1.06V4.06ZM17.78 9.22a.75.75 0 1 0-1.06 1.06L18.44 12l-1.72 1.72a.75.75 0 1 0 1.06 1.06l1.72-1.72 1.72 1.72a.75.75 0 1 0 1.06-1.06L20.56 12l1.72-1.72a.75.75 0 1 0-1.06-1.06l-1.72 1.72-1.72-1.72Z"/></svg> Mute' : '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" width="22" height="22" style="vertical-align: middle;"><path d="M13.5 4.06c0-1.336-1.616-2.005-2.56-1.06l-4.5 4.5H4.508c-1.141 0-2.318.664-2.66 1.905A9.76 9.76 0 0 0 1.5 12c0 .898.121 1.768.35 2.595.341 1.24 1.518 1.905 2.659 1.905h1.93l4.5 4.5c.945.945 2.561.276 2.561-1.06V4.06ZM18.584 5.106a.75.75 0 0 1 1.06 0c3.808 3.807 3.808 9.98 0 13.788a.75.75 0 0 1-1.06-1.06 8.25 8.25 0 0 0 0-11.668.75.75 0 0 1 0-1.06Z"/><path d="M15.932 7.757a.75.75 0 0 1 1.061 0 6 6 0 0 1 0 8.486.75.75 0 0 1-1.06-1.061 4.5 4.5 0 0 0 0-6.364.75.75 0 0 1 0-1.06Z"/></svg> Unmute';
        this.sendWSMessage('mute-status', { muted: this.isMuted });
    }

    togglePlayPause() {
        this.isPlaying = !this.isPlaying;
        const btn = document.getElementById('playPauseBtn');
        if (btn) btn.textContent = this.isPlaying ? '⏸' : '▶';
    }

    updateVolume(volume) {
        this.volume = parseInt(volume);
        const volumeBtn = document.getElementById('volumeBtn');
        if (volumeBtn) {
            if (this.volume === 0) {
                volumeBtn.innerHTML = '<svg class = "icon-grey" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" width="22" height="22" style="vertical-align: middle;"><path d="M13.5 4.06c0-1.336-1.616-2.005-2.56-1.06l-4.5 4.5H4.508c-1.141 0-2.318.664-2.66 1.905A9.76 9.76 0 0 0 1.5 12c0 .898.121 1.768.35 2.595.341 1.24 1.518 1.905 2.659 1.905h1.93l4.5 4.5c.945.945 2.561.276 2.561-1.06V4.06ZM17.78 9.22a.75.75 0 1 0-1.06 1.06L18.44 12l-1.72 1.72a.75.75 0 1 0 1.06 1.06l1.72-1.72 1.72 1.72a.75.75 0 1 0 1.06-1.06L20.56 12l1.72-1.72a.75.75 0 1 0-1.06-1.06l-1.72 1.72-1.72-1.72Z"/></svg>';
            } else if (this.volume < 30) {
                volumeBtn.innerHTML = '<svg class = "icon-grey" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" width="22" height="22"><path d="M13.5 4.06c0-1.336-1.616-2.005-2.56-1.06l-4.5 4.5H4.5A3 3 0 0 0 1.5 10.5v3A3 3 0 0 0 4.5 16.5h1.94l4.5 4.5c.944.944 2.56.275 2.56-1.06V4.06Z"/></svg>';
            } else if (this.volume < 70) {
                volumeBtn.innerHTML = '<svg class = "icon-grey" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" width="22" height="22"><path d="M13.5 4.06c0-1.336-1.616-2.005-2.56-1.06l-4.5 4.5H4.5A3 3 0 0 0 1.5 10.5v3A3 3 0 0 0 4.5 16.5h1.94l4.5 4.5c.944.944 2.56.275 2.56-1.06V4.06Z"/><path d="M15.932 7.757a.75.75 0 0 1 1.061 0 6 6 0 0 1 0 8.486.75.75 0 0 1-1.06-1.061 4.5 4.5 0 0 0 0-6.364.75.75 0 0 1 0-1.06Z"/></svg>';
            } else {
                volumeBtn.innerHTML = '<svg class = "icon-grey" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" width="22" height="22"><path d="M13.5 4.06c0-1.336-1.616-2.005-2.56-1.06l-4.5 4.5H4.5A3 3 0 0 0 1.5 10.5v3A3 3 0 0 0 4.5 16.5h1.94l4.5 4.5c.944.944 2.56.275 2.56-1.06V4.06Z"/><path d="M15.932 7.757a.75.75 0 0 1 1.061 0 6 6 0 0 1 0 8.486.75.75 0 0 1-1.06-1.061 4.5 4.5 0 0 0 0-6.364.75.75 0 0 1 0-1.06Z"/><path d="M18.584 5.106a.75.75 0 0 1 1.06 0c3.808 3.807 3.808 9.98 0 13.788a.75.75 0 0 1-1.06-1.06 8.25 8.25 0 0 0 0-11.668.75.75 0 0 1 0-1.06Z"/></svg>';
            }
        }
        this.saveToStorage();
    }

    toggleVolume() {
        const volumeSlider = document.getElementById('volumeSlider');
        if (!volumeSlider) return;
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
        if (!progressBar) return;
        const rect = progressBar.getBoundingClientRect();
        const clickX = event.clientX - rect.left;
        const percentage = clickX / rect.width;
        const newSlide = Math.ceil(percentage * this.totalSlides);
        this.currentSlide = Math.max(1, Math.min(newSlide, this.totalSlides));
        this.renderCurrentPage();
        this.updateSlideDisplay();
        // Load only the annotation for the selected slide
        this.loadAnnotationForCurrentSlide();
        if (this.userRole === 'teacher') {
            this.sendWSMessage('slide-change', { slide: this.currentSlide });
        }
    }

    toggleFullscreen() {
        const slideDisplay = document.getElementById('slideDisplay');
        if (!slideDisplay) return;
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
        if (!slideDisplay) return;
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
        const tag = event.target.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA') return;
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
        const bar = document.getElementById('offlineIndicator');
        if (bar) bar.style.display = 'none';
        this.addChatMessage('System', 'Back online! 🌐', 'success');
    }

    handleOffline() {
        const bar = document.getElementById('offlineIndicator');
        if (bar) bar.style.display = 'block';
        this.addChatMessage('System', 'You are offline. Some features may not work.', 'warning');
    }
}

// Initialize the application
document.addEventListener('DOMContentLoaded', () => {
    console.log('🎓 Classroom - Loading with teacher broadcasting...');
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
