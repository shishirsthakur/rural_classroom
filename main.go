package main

import (
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/glebarez/sqlite"
	"github.com/gorilla/mux"
	"github.com/gorilla/websocket"
	"gorm.io/gorm"
)

// Database Models (keeping existing ones)
type User struct {
	ID       uint   `json:"id" gorm:"primarykey"`
	Username string `json:"username" gorm:"unique"`
	Role     string `json:"role"`
	Email    string `json:"email"`
}

type Class struct {
	ID          uint      `json:"id" gorm:"primarykey"`
	Title       string    `json:"title"`
	Description string    `json:"description"`
	TeacherID   uint      `json:"teacher_id"`
	Teacher     User      `json:"teacher" gorm:"foreignKey:TeacherID"`
	CreatedAt   time.Time `json:"created_at"`
	IsLive      bool      `json:"is_live"`
}

type Recording struct {
	ID        uint      `json:"id" gorm:"primarykey"`
	ClassID   uint      `json:"class_id"`
	Class     Class     `json:"class" gorm:"foreignKey:ClassID"`
	AudioPath string    `json:"audio_path"`
	SlideData string    `json:"slide_data"`
	Duration  int       `json:"duration"`
	FileSize  int64     `json:"file_size"`
	CreatedAt time.Time `json:"created_at"`
}

// ✅ MODIFIED: Updated Peer struct for teacher broadcasting
type Peer struct {
	ID                  string
	Conn                *websocket.Conn
	IsTeacher           bool
	UserID              uint
	TeacherBroadcasting bool // Teacher's broadcasting status
	StudentMicEnabled   bool // Student's mic status
}

type Room struct {
	ID             string
	ClassID        uint
	Peers          map[string]*Peer
	TeacherPeer    *Peer
	CurrentSlide   int
	SlideImages    []string
	AnnotationData map[int]string
	mu             sync.RWMutex
}

type Message struct {
	Type      string      `json:"type"`
	Role      string      `json:"role"`
	Data      interface{} `json:"data"`
	Timestamp time.Time   `json:"timestamp"`
}

type SlideEvent struct {
	Timestamp time.Time `json:"timestamp"`
	SlideNum  int       `json:"slide_num"`
	Action    string    `json:"action"`
}

// Global variables
var (
	db       *gorm.DB
	rooms    = make(map[string]*Room)
	roomsMu  sync.RWMutex
	upgrader = websocket.Upgrader{
		CheckOrigin: func(r *http.Request) bool {
			return true
		},
	}
)

func broadcastToRoom(room *Room, msg Message) {
	room.mu.RLock()
	defer room.mu.RUnlock()
	for _, peer := range room.Peers {
		if err := peer.Conn.WriteJSON(msg); err != nil {
			log.Printf("Broadcast error: %v", err)
		}
	}
}

// ✅ MODIFIED: Updated peer list broadcasting for teacher broadcasting model
func broadcastPeerList(room *Room) {
	room.mu.RLock()
	peerList := make([]map[string]interface{}, 0)
	for peerID, peer := range room.Peers {
		peerList = append(peerList, map[string]interface{}{
			"id":                  peerID,
			"isTeacher":           peer.IsTeacher,
			"teacherBroadcasting": peer.TeacherBroadcasting,
			"studentMicEnabled":   peer.StudentMicEnabled,
		})
	}
	room.mu.RUnlock()

	broadcastMessage := Message{
		Type: "peer-list",
		Role: "system",
		Data: map[string]interface{}{
			"peers": peerList,
		},
		Timestamp: time.Now(),
	}
	broadcastToRoom(room, broadcastMessage)
	log.Printf("📋 Broadcasting peer list with %d peers", len(peerList))
}

// ✅ NEW: Handle teacher audio broadcasting toggle
func handleTeacherAudioToggle(room *Room, peer *Peer, data interface{}) {
	if !peer.IsTeacher {
		log.Printf("❌ Non-teacher tried to toggle broadcasting: %s", peer.ID)
		return
	}

	audioData := data.(map[string]interface{})
	peer.TeacherBroadcasting = audioData["enabled"].(bool)

	// Broadcast teacher's broadcasting status to all students
	broadcastMessage := Message{
		Type: "teacher-broadcast-status",
		Role: "system",
		Data: map[string]interface{}{
			"teacherPeerId": peer.ID,
			"isEnabled":     peer.TeacherBroadcasting,
		},
		Timestamp: time.Now(),
	}

	// Send to all students in the room
	room.mu.RLock()
	for _, otherPeer := range room.Peers {
		if !otherPeer.IsTeacher {
			if err := otherPeer.Conn.WriteJSON(broadcastMessage); err != nil {
				log.Printf("Error sending teacher broadcast status: %v", err)
			}
		}
	}
	room.mu.RUnlock()

	status := "stopped"
	if peer.TeacherBroadcasting {
		status = "started"
	}
	log.Printf("📢 Teacher %s %s broadcasting", peer.ID, status)

	// Update peer list to reflect teacher's broadcasting status
	broadcastPeerList(room)
}

// ✅ NEW: Handle student microphone toggle
func handleStudentMicToggle(room *Room, peer *Peer, data interface{}) {
	if peer.IsTeacher {
		log.Printf("❌ Teacher tried to use student mic toggle: %s", peer.ID)
		return
	}

	audioData := data.(map[string]interface{})
	peer.StudentMicEnabled = audioData["enabled"].(bool)

	status := "disabled"
	if peer.StudentMicEnabled {
		status = "enabled"
	}
	log.Printf("🎤 Student %s mic %s", peer.ID, status)

	// Update peer list to reflect student's mic status
	broadcastPeerList(room)
}

// Keep existing WebRTC signaling handlers with minor updates
func handleWebRTCOffer(room *Room, fromPeer *Peer, data interface{}) {
	offerData := data.(map[string]interface{})
	targetPeerID := offerData["targetPeer"].(string)

	log.Printf("📞 Processing offer from %s to %s", fromPeer.ID, targetPeerID)

	room.mu.RLock()
	if targetPeer, exists := room.Peers[targetPeerID]; exists {
		broadcastMessage := Message{
			Type: "webrtc-offer",
			Role: map[bool]string{true: "teacher", false: "student"}[fromPeer.IsTeacher],
			Data: map[string]interface{}{
				"offer":      offerData["offer"],
				"fromPeer":   fromPeer.ID,
				"targetPeer": targetPeerID,
			},
			Timestamp: time.Now(),
		}
		targetPeer.Conn.WriteJSON(broadcastMessage)
		log.Printf("✅ WebRTC offer sent from %s to %s", fromPeer.ID, targetPeerID)
	} else {
		log.Printf("❌ Target peer %s not found", targetPeerID)
	}
	room.mu.RUnlock()
}

func handleWebRTCAnswer(room *Room, fromPeer *Peer, data interface{}) {
	answerData := data.(map[string]interface{})
	targetPeerID := answerData["targetPeer"].(string)

	log.Printf("📞 Processing answer from %s to %s", fromPeer.ID, targetPeerID)

	room.mu.RLock()
	if targetPeer, exists := room.Peers[targetPeerID]; exists {
		broadcastMessage := Message{
			Type: "webrtc-answer",
			Role: map[bool]string{true: "teacher", false: "student"}[fromPeer.IsTeacher],
			Data: map[string]interface{}{
				"answer":     answerData["answer"],
				"fromPeer":   fromPeer.ID,
				"targetPeer": targetPeerID,
			},
			Timestamp: time.Now(),
		}
		targetPeer.Conn.WriteJSON(broadcastMessage)
		log.Printf("✅ WebRTC answer sent from %s to %s", fromPeer.ID, targetPeerID)
	} else {
		log.Printf("❌ Target peer %s not found", targetPeerID)
	}
	room.mu.RUnlock()
}

func handleWebRTCIceCandidate(room *Room, fromPeer *Peer, data interface{}) {
	candidateData := data.(map[string]interface{})
	targetPeerID := candidateData["targetPeer"].(string)

	// Add fromPeer to ICE candidate data
	candidateData["fromPeer"] = fromPeer.ID

	log.Printf("🧊 Processing ICE candidate from %s to %s", fromPeer.ID, targetPeerID)

	room.mu.RLock()
	if targetPeer, exists := room.Peers[targetPeerID]; exists {
		broadcastMessage := Message{
			Type:      "webrtc-ice-candidate",
			Role:      map[bool]string{true: "teacher", false: "student"}[fromPeer.IsTeacher],
			Data:      candidateData,
			Timestamp: time.Now(),
		}
		targetPeer.Conn.WriteJSON(broadcastMessage)
		log.Printf("✅ ICE candidate sent from %s to %s", fromPeer.ID, targetPeerID)
	} else {
		log.Printf("❌ Target peer %s not found for ICE candidate", targetPeerID)
	}
	room.mu.RUnlock()
}

// Keep existing slide upload handler
func handleSlideUpload(w http.ResponseWriter, r *http.Request) {
	err := r.ParseMultipartForm(50 << 20) // 50 MB max
	if err != nil {
		http.Error(w, "File too large", http.StatusBadRequest)
		return
	}

	file, handler, err := r.FormFile("slides")
	if err != nil {
		http.Error(w, "No file uploaded", http.StatusBadRequest)
		return
	}
	defer file.Close()

	classID := r.FormValue("classId")
	fileExt := strings.ToLower(filepath.Ext(handler.Filename))

	uploadDir := filepath.Join("static", "uploads", classID)
	os.MkdirAll(uploadDir, 0755)

	filename := fmt.Sprintf("%d_%s", time.Now().Unix(), handler.Filename)
	filePath := filepath.Join(uploadDir, filename)

	dst, err := os.Create(filePath)
	if err != nil {
		http.Error(w, "Cannot save file", http.StatusInternalServerError)
		return
	}
	defer dst.Close()

	io.Copy(dst, file)

	fileURL := fmt.Sprintf("/static/uploads/%s/%s", classID, filename)

	roomID := "main-classroom"
	roomsMu.RLock()
	if room, exists := rooms[roomID]; exists {
		broadcastMessage := Message{
			Type: "slides-loaded",
			Role: "system",
			Data: map[string]interface{}{
				"fileName": handler.Filename,
				"fileURL":  fileURL,
				"fileType": fileExt,
			},
			Timestamp: time.Now(),
		}

		for _, peer := range room.Peers {
			peer.Conn.WriteJSON(broadcastMessage)
		}
	}
	roomsMu.RUnlock()

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]interface{}{
		"success":  true,
		"fileName": handler.Filename,
		"fileURL":  fileURL,
		"fileType": fileExt,
	})
}

// ✅ UPDATED: WebSocket handler with teacher broadcasting support
func handleWebSocket(w http.ResponseWriter, r *http.Request) {
	vars := mux.Vars(r)
	roomID := vars["roomId"]

	conn, err := upgrader.Upgrade(w, r, nil)
	if err != nil {
		log.Printf("WebSocket upgrade error: %v", err)
		return
	}
	defer conn.Close()

	// Fix IPv6 issue: Extract IP and force IPv4 format
	remoteAddr := conn.RemoteAddr().String()
	if strings.Contains(remoteAddr, "[::1]") {
		remoteAddr = strings.Replace(remoteAddr, "[::1]", "127.0.0.1", 1)
	}

	peerID := remoteAddr
	log.Printf("🆔 Using peer ID: %s (converted from %s)", peerID, conn.RemoteAddr().String())

	peer := &Peer{
		ID:                  peerID,
		Conn:                conn,
		TeacherBroadcasting: false,
		StudentMicEnabled:   false,
	}

	roomsMu.Lock()
	room, exists := rooms[roomID]
	if !exists {
		room = &Room{
			ID:             roomID,
			Peers:          make(map[string]*Peer),
			CurrentSlide:   1,
			SlideImages:    make([]string, 0),
			AnnotationData: make(map[int]string),
		}
		rooms[roomID] = room
	}
	room.Peers[peerID] = peer
	roomsMu.Unlock()

	log.Printf("👤 Peer %s connected to room %s", peerID, roomID)

	for {
		var msg Message
		err := conn.ReadJSON(&msg)
		if err != nil {
			log.Printf("Read error: %v", err)
			break
		}

		msg.Timestamp = time.Now()

		switch msg.Type {
		case "join":
			data := msg.Data.(map[string]interface{})
			if role, ok := data["role"].(string); ok && role == "teacher" {
				room.mu.Lock()
				room.TeacherPeer = peer
				peer.IsTeacher = true
				room.mu.Unlock()
				log.Printf("✅ Teacher joined room %s with ID %s", roomID, peerID)
			} else {
				log.Printf("✅ Student joined room %s with ID %s", roomID, peerID)

				// ✅ NEW: Auto-notify student if teacher is already broadcasting
				room.mu.RLock()
				if room.TeacherPeer != nil && room.TeacherPeer.TeacherBroadcasting {
					// Send teacher broadcast status to new student
					teacherBroadcastMsg := Message{
						Type: "teacher-broadcast-status",
						Role: "system",
						Data: map[string]interface{}{
							"teacherPeerId": room.TeacherPeer.ID,
							"isEnabled":     true,
						},
						Timestamp: time.Now(),
					}
					peer.Conn.WriteJSON(teacherBroadcastMsg)
				}
				room.mu.RUnlock()
			}
			broadcastPeerList(room)

		case "chat":
			log.Printf("💬 Chat from %s (%s): %v", peerID, msg.Role, msg.Data)
			broadcastMessage := Message{
				Type: "chat",
				Role: msg.Role,
				Data: map[string]interface{}{
					"text": msg.Data.(map[string]interface{})["text"],
					"role": msg.Role,
				},
				Timestamp: time.Now(),
			}

			room.mu.RLock()
			for _, otherPeer := range room.Peers {
				if err := otherPeer.Conn.WriteJSON(broadcastMessage); err != nil {
					log.Printf("Error broadcasting chat: %v", err)
				}
			}
			room.mu.RUnlock()

		case "slide-change":
			if peer.IsTeacher {
				data := msg.Data.(map[string]interface{})
				slideNum := int(data["slide"].(float64))

				room.mu.Lock()
				room.CurrentSlide = slideNum
				room.mu.Unlock()

				broadcastToRoom(room, msg)
			}

		case "annotation":
			if peer.IsTeacher {
				data := msg.Data.(map[string]interface{})
				slideNum := int(data["slideNum"].(float64))
				annotationData := data["annotation"].(string)

				room.mu.Lock()
				if room.AnnotationData == nil {
					room.AnnotationData = make(map[int]string)
				}
				room.AnnotationData[slideNum] = annotationData
				room.mu.Unlock()

				log.Printf("📝 Saved annotation for slide %d", slideNum)

				broadcastMessage := Message{
					Type: "annotation",
					Role: "teacher",
					Data: map[string]interface{}{
						"slideNum":   slideNum,
						"annotation": annotationData,
					},
					Timestamp: time.Now(),
				}

				room.mu.RLock()
				for _, otherPeer := range room.Peers {
					if err := otherPeer.Conn.WriteJSON(broadcastMessage); err != nil {
						log.Printf("Error broadcasting annotation: %v", err)
					}
				}
				room.mu.RUnlock()
			}

		// ✅ NEW: Teacher and student audio toggle handlers
		case "teacher-audio-toggle":
			handleTeacherAudioToggle(room, peer, msg.Data)
		case "student-mic-toggle":
			handleStudentMicToggle(room, peer, msg.Data)

		// WebRTC Audio Chat Cases
		case "webrtc-offer":
			handleWebRTCOffer(room, peer, msg.Data)
		case "webrtc-answer":
			handleWebRTCAnswer(room, peer, msg.Data)
		case "webrtc-ice-candidate":
			handleWebRTCIceCandidate(room, peer, msg.Data)

		default:
			broadcastToRoom(room, msg)
		}
	}

	// Cleanup when peer disconnects
	roomsMu.Lock()
	delete(room.Peers, peerID)
	if room.TeacherPeer != nil && room.TeacherPeer.ID == peerID {
		room.TeacherPeer = nil

		// ✅ NEW: Notify all students that teacher left
		teacherLeftMsg := Message{
			Type: "teacher-broadcast-status",
			Role: "system",
			Data: map[string]interface{}{
				"teacherPeerId": peerID,
				"isEnabled":     false,
			},
			Timestamp: time.Now(),
		}

		for _, otherPeer := range room.Peers {
			if !otherPeer.IsTeacher {
				otherPeer.Conn.WriteJSON(teacherLeftMsg)
			}
		}
	}
	roomsMu.Unlock()

	log.Printf("👤 Peer %s disconnected from room %s", peerID, roomID)
	broadcastPeerList(room)
}

// Keep all existing functions (CORS middleware, main, stub handlers)
func corsMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Access-Control-Allow-Origin", "*")
		w.Header().Set("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS")
		w.Header().Set("Access-Control-Allow-Headers", "Content-Type, Authorization")
		w.Header().Set("Access-Control-Allow-Credentials", "true")

		if r.Method == "OPTIONS" {
			w.WriteHeader(http.StatusOK)
			return
		}

		next.ServeHTTP(w, r)
	})
}

func main() {
	fmt.Println("🎓 Rural Classroom - Starting Server with Teacher Broadcasting...")

	port := os.Getenv("PORT")
	if port == "" {
		port = "8080"
	}

	var err error

	db, err = gorm.Open(sqlite.Open("classroom.db"), &gorm.Config{})
	if err != nil {
		log.Fatal("Failed to connect to database:", err)
	}

	db.AutoMigrate(&User{}, &Class{}, &Recording{})

	// Create directories
	os.MkdirAll("recordings", 0755)
	os.MkdirAll("static/uploads", 0755)
	os.MkdirAll("static", 0755)

	r := mux.NewRouter()

	// Add CORS middleware for Railway
	r.Use(corsMiddleware)

	// PWA Routes
	r.HandleFunc("/", servePWA).Methods("GET")
	r.HandleFunc("/manifest.json", serveManifest).Methods("GET")
	r.HandleFunc("/sw.js", serveServiceWorker).Methods("GET")

	// API Routes with OPTIONS support
	api := r.PathPrefix("/api").Subrouter()
	api.HandleFunc("/auth/login", handleLogin).Methods("POST", "OPTIONS")
	api.HandleFunc("/classes", handleGetClasses).Methods("GET", "OPTIONS")
	api.HandleFunc("/slides/upload", handleSlideUpload).Methods("POST", "OPTIONS")

	// WebSocket route
	r.HandleFunc("/ws/{roomId}", handleWebSocket)

	// Static file routes
	r.PathPrefix("/static/uploads/").Handler(http.StripPrefix("/static/uploads/", http.FileServer(http.Dir("static/uploads/"))))
	r.PathPrefix("/static/").Handler(http.StripPrefix("/static/", http.FileServer(http.Dir("static/"))))

	fmt.Printf("🎓 Rural Classroom Server starting on port %s\n", port)
	fmt.Printf("🌐 Ready for Railway deployment!\n")
	fmt.Printf("📱 WebSocket support enabled\n")
	fmt.Printf("📢 Teacher broadcasting mode enabled\n")
	fmt.Printf("📺 PDF.js direct display - no conversion needed\n")

	log.Fatal(http.ListenAndServe(":"+port, r))
}

// Keep all existing stub functions
func servePWA(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-cache, no-store, must-revalidate")
	w.Header().Set("Pragma", "no-cache")
	w.Header().Set("Expires", "0")

	timestamp := fmt.Sprintf("%d", time.Now().Unix())

	pwaHTML := fmt.Sprintf(`<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Rural Classroom</title>
    <link rel="stylesheet" href="/static/style.css?v=%s">
    <link rel="manifest" href="/manifest.json">
    <meta name="theme-color" content="#4285f4">
</head>
<body>
    <div class="app-container">
        <div class="header">
            <div class="class-info">
                <h1>📚 Rural Classroom</h1>
                <p>Interactive Learning Platform</p>
            </div>
            <div class="lesson-info">
                <span id="currentDate">Today</span>
                <div class="status-indicator live">🟢 Live</div>
            </div>
            <div class="header-actions">
                <button id="joinBtn" class="btn btn-primary">🚀 Join Class</button>
            </div>
        </div>

        <div class="main-content">
            <div class="slide-container">
                <div id="slideDisplay" class="slide-display">
                    <div class="slide-content">
                        <h2>Welcome to Rural Classroom</h2>
                        <p>Teacher: Upload PDF or PowerPoint to start the lesson</p>
                    </div>
                    <div id="slideCounter" class="slide-counter">Slide 1</div>
                    
                    <canvas id="pdfCanvas" style="display: none; max-width: 100%%; max-height: 100%%; object-fit: contain;"></canvas>
                    <img id="slideImage" style="display: none; max-width: 100%%; max-height: 100%%; object-fit: contain;">
                    <h3 id="slideTitle" style="display: none;"></h3>
                    <p id="slideText" style="display: none;"></p>
                    
                    <canvas id="annotationCanvas" style="position: absolute; top: 0; left: 0; display: none; pointer-events: none;"></canvas>
                </div>
            </div>
        </div>

        <div class="chat-sidebar">
            <div class="chat-header">
                <h3>💬 Class Chat</h3>
                <span id="chatStatus" class="chat-status">Offline</span>
            </div>
            <div id="chatMessages" class="chat-messages"></div>
            <div class="chat-input-area">
                <div class="chat-input-group">
                    <input type="text" id="messageInput" class="chat-input" placeholder="Type your message..." disabled>
                    <button id="sendBtn" class="btn-send" disabled>➤</button>
                </div>
            </div>
        </div>

        <div class="player-controls">
            <div class="playback-controls">
                <button id="muteBtn" class="control-btn" disabled>🔇 Mute</button>
                <button id="playPauseBtn" class="control-btn">▶</button>
                <button id="prevBtn" class="control-btn">⏮</button>
                <button id="nextBtn" class="control-btn">⏭</button>
            </div>

            <div class="progress-area">
                <span class="time-display">00:00</span>
                <div id="progressBar" class="progress-bar">
                    <div id="progressFilled" class="progress-filled"></div>
                </div>
                <span class="time-display">15:00</span>
            </div>

            <div class="volume-controls">
                <button id="volumeBtn" class="control-btn">🔊</button>
                <input type="range" id="volumeSlider" class="volume-slider" min="0" max="100" value="50">
            </div>

            <div class="audio-controls">
                <button id="audioToggleBtn" class="control-btn">🎤 Audio Off</button>
            </div>

            <div id="teacherControls" class="teacher-controls" style="display: none;">
                <button id="uploadBtn" class="btn-teacher">📁 Upload Slides</button>
                <input type="file" id="slideUpload" accept=".pdf,.ppt,.pptx" style="display: none;">
                <button id="penToggleBtn" class="btn-teacher" popovertarget="annotationPopup">🖊️</button>
            </div>
        </div>
    </div>

    <div id="offlineIndicator" class="offline-indicator" style="display: none;">
        📡 You are offline - Some features may not work
    </div>

    <div id="annotationPopup" popover="auto" class="annotation-settings-popup">
        <h3>🖊️ Annotation Tools</h3>
        
        <div class="setting-group">
            <label>Tool</label>
            <div class="tool-options">
                <button class="popup-tool-btn active" data-tool="pen">🖊️</button>
                <button class="popup-tool-btn" data-tool="eraser">🧽</button>
            </div>
        </div>

        <div id="colorGroup" class="setting-group">
            <label>Color</label>
            <div class="color-grid">
                <button class="popup-color-btn active" data-color="#ff0000" style="background: #ff0000;"></button>
                <button class="popup-color-btn" data-color="#0066ff" style="background: #0066ff;"></button>
                <button class="popup-color-btn" data-color="#00cc00" style="background: #00cc00;"></button>
                <button class="popup-color-btn" data-color="#ff9900" style="background: #ff9900;"></button>
                <button class="popup-color-btn" data-color="#9900ff" style="background: #9900ff;"></button>
                <button class="popup-color-btn" data-color="#000000" style="background: #000000;"></button>
            </div>
        </div>

        <div id="sizeGroup" class="setting-group">
            <label>Size</label>
            <input type="range" id="popupSize" min="1" max="20" value="4">
            <span id="sizeValue">4px</span>
        </div>

        <div class="popup-actions">
            <button id="closePopup" class="btn-secondary">Close</button>
        </div>
    </div>

    <div id="audioContainer" style="display: none;"></div>

    <script src="https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js"></script>
    <script>pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';</script>
    <script src="/static/app.js?v=%s"></script>
</body>
</html>`, timestamp, timestamp)

	w.Header().Set("Content-Type", "text/html")
	w.Write([]byte(pwaHTML))
}

func serveManifest(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	w.Write([]byte(`{"name": "Rural Classroom", "short_name": "Classroom"}`))
}

func serveServiceWorker(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/javascript")
	w.Write([]byte(`console.log('Service Worker loaded');`))
}

func handleLogin(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	w.Write([]byte(`{"success": true}`))
}

func handleGetClasses(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	w.Write([]byte(`{"classes": []}`))
}
