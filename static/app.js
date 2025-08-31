// Rural Classroom - ACTUALLY WORKING Eraser Implementation
class RuralClassroom {
    constructor() {
        const urlParams = new URLSearchParams(window.location.search);
        this.userRole = urlParams.get('role') || 'student';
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

        // ✅ KEEP: Original working annotation system
        this.annotationTool = 'pen';
        this.annotationColor = '#ff0000';
        this.brushSize = 3;

        // ✅ UI enhancement variables
        this.annotationSettings = {
            color: '#ff0000',
            size: 4,
            tool: 'pen'
        };
        this.eraserSize = 15;

        this.annotations = new Map();
        this.canvas = null;
        this.ctx = null;
        this.isDrawing = false;
        this.pdfDoc = null;

        this.initializeApp();
    }

    initializeApp() {
        this.setupCanvas();
        this.setupEventListeners();
        this.updateCurrentDate();
        this.loadFromStorage();
        this.setupUnloadHandler();
        console.log('🎓 Rural Classroom initialized with ACTUALLY working eraser');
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

            // Original teacher event listeners
            document.getElementById('uploadBtn')?.addEventListener('click', () => {
                document.getElementById('slideUpload').click();
            });

            document.getElementById('slideUpload')?.addEventListener('change', (e) => {
                this.uploadSlides(e.target.files[0]);
            });

            document.getElementById('annotateBtn')?.addEventListener('click', () => this.toggleAnnotation());
            document.getElementById('penBtn')?.addEventListener('click', () => this.setAnnotationTool('pen'));
            document.getElementById('highlighterBtn')?.addEventListener('click', () => this.setAnnotationTool('highlighter'));
            document.getElementById('eraserBtn')?.addEventListener('click', () => this.setAnnotationTool('eraser'));
            document.getElementById('colorPicker')?.addEventListener('change', (e) => this.annotationColor = e.target.value);
            document.getElementById('brushSize')?.addEventListener('input', (e) => this.brushSize = e.target.value);

            // Enhanced UI listeners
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
        }

        // Common event listeners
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

        console.log('✅ Event listeners configured');
    }

    // ✅ FIXED: Tool selection without affecting existing annotations
    selectPopupTool(toolBtn) {
        document.querySelectorAll('.popup-tool-btn').forEach(btn => {
            btn.classList.remove('active');
        });

        toolBtn.classList.add('active');

        // ✅ CRITICAL FIX: Only update tool type, don't touch canvas context yet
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

        // ✅ IMPORTANT: Don't change canvas context here - wait until actual drawing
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

    // ✅ UPDATED: Start annotation mode without affecting existing annotations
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

        // ✅ IMPORTANT: Ensure canvas is in correct state but don't clear existing content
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

    // ✅ NEW: Method to ensure canvas context is always in correct state
    resetCanvasState() {
        if (this.ctx && !this.isDrawing) {
            this.ctx.globalCompositeOperation = 'source-over';
            this.ctx.lineCap = 'round';
            this.ctx.lineJoin = 'round';
        }
    }

    // ✅ FIXED: Only set composite operation when actually starting to draw
    startDrawing(e) {
        if (!this.isAnnotating || this.userRole !== 'teacher') return;

        this.isDrawing = true;

        const rect = this.canvas.getBoundingClientRect();
        this.lastX = e.clientX - rect.left;
        this.lastY = e.clientY - rect.top;

        // ✅ CRITICAL FIX: Set composite operation only when drawing starts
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

    // ✅ FIXED: Maintain composite operation during drawing
    draw(e) {
        if (!this.isDrawing) return;

        const rect = this.canvas.getBoundingClientRect();
        const currentX = e.clientX - rect.left;
        const currentY = e.clientY - rect.top;

        // ✅ IMPORTANT: Don't reset composite operation during drawing
        // It's already set in startDrawing()

        this.ctx.lineTo(currentX, currentY);
        this.ctx.stroke();
        this.ctx.beginPath();
        this.ctx.moveTo(currentX, currentY);
    }

    // ✅ FIXED: Always reset to normal mode after drawing
    stopDrawing() {
        if (!this.isDrawing) return;
        this.isDrawing = false;

        // ✅ CRITICAL FIX: Always reset to source-over after any drawing operation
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
            this.addChatMessage('System', 'Welcome to the class! 🎓', 'system');
            console.log('✅ Successfully joined class');
        } catch (error) {
            console.error('❌ Failed to join class:', error);
            this.handleConnectionError();
        }
    }

    async connectWebSocket() {
        const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
        const wsUrl = `${protocol}//${window.location.host}/ws/main-classroom`;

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

            case 'system':
                this.addChatMessage('System', message.data.message, 'system');
                break;

            default:
                console.log('Unknown message type:', message.type);
        }
    }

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

    toggleAnnotation() {
        this.isAnnotating = !this.isAnnotating;
        const annotateBtn = document.getElementById('annotateBtn');
        const annotationControls = document.getElementById('annotationControls');

        if (this.isAnnotating) {
            annotateBtn.textContent = '❌ Stop';
            annotationControls.style.display = 'flex';
            this.canvas.style.display = 'block';
            this.resizeCanvas();
        } else {
            annotateBtn.textContent = '✏️ Annotate';
            annotationControls.style.display = 'none';
            this.canvas.style.display = 'none';
        }
    }

    // ✅ UPDATED: Original tool buttons should also not affect canvas immediately
    setAnnotationTool(tool) {
        this.annotationTool = tool;

        // Update UI
        document.querySelectorAll('.annotation-controls .control-btn').forEach(btn => {
            btn.classList.remove('active');
        });
        document.getElementById(`${tool}Btn`)?.classList.add('active');

        // ✅ IMPORTANT: Don't change canvas context here either
        console.log('🔧 Original tool selected:', tool);
    }

    // ✅ UPDATED: Enhanced canvas resizing to preserve annotations
    resizeCanvas() {
        if (!this.canvas) return;

        const slideDisplay = document.getElementById('slideDisplay');
        const newWidth = slideDisplay.offsetWidth;
        const newHeight = slideDisplay.offsetHeight;

        // Only resize if dimensions actually changed
        if (this.canvas.width !== newWidth || this.canvas.height !== newHeight) {
            this.canvas.width = newWidth;
            this.canvas.height = newHeight;
            this.canvas.style.width = newWidth + 'px';
            this.canvas.style.height = newHeight + 'px';

            // ✅ Restore annotations if they exist for current slide
            if (this.annotations.has(this.currentSlide)) {
                const annotationData = this.annotations.get(this.currentSlide);
                this.displayAnnotation(annotationData);
            }

            console.log('📐 Canvas resized:', newWidth, 'x', newHeight);
        }

        // ✅ Always reset canvas state after any resize
        this.resetCanvasState();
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
            const roleDisplay = this.userRole === 'teacher' ? 'Teacher' : 'Student';
            this.addChatMessage('You', message, 'own');

            this.sendWSMessage('chat', {
                text: message,
                role: this.userRole
            });

            input.value = '';
            console.log(`📤 Sent message as: ${this.userRole}`);
        }
    }

    addChatMessage(author, text, type = 'user') {
        const chatMessages = document.getElementById('chatMessages');
        const messageDiv = document.createElement('div');
        messageDiv.className = `message message-${type}`;

        const time = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        messageDiv.innerHTML = `
            <div class="message-author">${this.escapeHtml(author)} <span class="message-time">${time}</span></div>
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
            month: 'short', day: 'numeric', year: 'numeric'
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
    console.log('🎓 Rural Classroom - Loading with ACTUALLY working eraser...');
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
