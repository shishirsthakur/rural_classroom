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

	"github.com/gorilla/mux"
	"github.com/gorilla/websocket"
	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
)

// Database Models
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

// WebSocket structures
type Peer struct {
	ID        string
	Conn      *websocket.Conn
	IsTeacher bool
	UserID    uint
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

func main() {
	fmt.Println("🎓 Rural Classroom - Starting Server...")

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

	// PWA Routes
	r.HandleFunc("/", servePWA).Methods("GET")
	r.HandleFunc("/manifest.json", serveManifest).Methods("GET")
	r.HandleFunc("/sw.js", serveServiceWorker).Methods("GET")

	// API Routes
	api := r.PathPrefix("/api").Subrouter()
	api.HandleFunc("/auth/login", handleLogin).Methods("POST")
	api.HandleFunc("/classes", handleGetClasses).Methods("GET")
	api.HandleFunc("/slides/upload", handleSlideUpload).Methods("POST")

	// WebSocket route
	r.HandleFunc("/ws/{roomId}", handleWebSocket)

	// Static file routes
	r.PathPrefix("/static/uploads/").Handler(http.StripPrefix("/static/uploads/", http.FileServer(http.Dir("static/uploads/"))))
	r.PathPrefix("/static/").Handler(http.StripPrefix("/static/", http.FileServer(http.Dir("static/"))))

	fmt.Println("🎓 Rural Classroom Server starting on :8080")
	fmt.Println("📱 Access at: http://localhost:8080")
	fmt.Println("📺 PDF.js direct display - no conversion needed")
	log.Fatal(http.ListenAndServe(":8080", r))
}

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

func handleWebSocket(w http.ResponseWriter, r *http.Request) {
	vars := mux.Vars(r)
	roomID := vars["roomId"]

	conn, err := upgrader.Upgrade(w, r, nil)
	if err != nil {
		log.Printf("WebSocket upgrade error: %v", err)
		return
	}
	defer conn.Close()

	peerID := conn.RemoteAddr().String()
	peer := &Peer{
		ID:   peerID,
		Conn: conn,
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
				log.Printf("Teacher joined room %s", roomID)
			} else {
				log.Printf("Student joined room %s", roomID)
			}

		case "chat":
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
			for _, peer := range room.Peers {
				if err := peer.Conn.WriteJSON(broadcastMessage); err != nil {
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

		default:
			broadcastToRoom(room, msg)
		}
	}

	roomsMu.Lock()
	delete(room.Peers, peerID)
	if room.TeacherPeer != nil && room.TeacherPeer.ID == peerID {
		room.TeacherPeer = nil
	}
	roomsMu.Unlock()
}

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
    <link rel="apple-touch-icon" href="/static/icon-192.png">
    <meta name="apple-mobile-web-app-capable" content="yes">
    <meta name="apple-mobile-web-app-status-bar-style" content="default">
    <meta name="apple-mobile-web-app-title" content="Rural Classroom">
</head>
<body>
    <div class="app-container">
        <!-- Header -->
        <header class="header">
            <div class="class-info">
                <h1>Lecture Name</h1>
                <p>Lecture Topic</p>
            </div>
            <div class="lesson-info">
                <span>Teacher</span>
                <span>•</span>
                <span>Session 1</span>
                <span>•</span>
                <span id="currentDate">Aug 31, 2025</span>
            </div>
            <div class="header-actions">
                <button id="joinBtn" class="btn btn-primary">🚀 Join Class</button>
                <button id="muteBtn" class="btn btn-secondary" disabled>🔇 Mute</button>
            </div>
        </header>

        <!-- Main Content Area -->
        <main class="main-content">
            <div class="slide-container">
                <div id="slideDisplay" class="slide-display">
                    <canvas id="pdfCanvas" style="display: none;"></canvas>
                    <div class="slide-content" id="slideContent">
                        <h2 id="slideTitle">Upload Slides to Begin</h2>
                        <p id="slideText">Teacher: Upload PDF or PowerPoint to start the lesson</p>
                        <img id="slideImage" src="" alt="" style="display: none;">
                    </div>
                    <canvas id="annotationCanvas" style="display: none;"></canvas>
                    <div id="slideCounter" class="slide-counter">Slide 1</div>
                </div>
            </div>
        </main>

        <!-- Chat Sidebar -->
        <aside class="chat-sidebar">
            <div class="chat-header">
                <h3>💬 Chat</h3>
                <span id="chatStatus" class="chat-status">Live</span>
            </div>
            <div id="chatMessages" class="chat-messages">
                <!-- Messages will be populated here -->
            </div>
            <div class="chat-input-area">
                <div class="chat-input-group">
                    <input type="text" id="messageInput" class="chat-input" placeholder="Type your message..." disabled>
                    <button id="sendBtn" class="btn-send" disabled>➤</button>
                </div>
            </div>
        </aside>

        <!-- Player Controls -->
        <section class="player-controls">
            <div class="playback-controls">
                <button id="prevBtn" class="control-btn" title="Previous Slide">⏮</button>
                <button id="playPauseBtn" class="control-btn" title="Play/Pause">▶</button>
                <button id="nextBtn" class="control-btn" title="Next Slide">⏭</button>
            </div>

            <div class="progress-area">
                <span class="time-display" id="currentTime">00:00</span>
                <div id="progressBar" class="progress-bar">
                    <div id="progressFilled" class="progress-filled"></div>
                </div>
                <span class="time-display" id="totalTime">--:--</span>
            </div>

            <div class="volume-controls">
                <button id="volumeBtn" class="control-btn" title="Volume">🔊</button>
                <input type="range" id="volumeSlider" class="volume-slider" min="0" max="100" value="50">
            </div>

            <!-- Teacher Controls -->
            <div id="teacherControls" class="teacher-controls" style="display: none;">
                <button id="uploadBtn" class="btn-teacher" title="Upload Slides">📁 Upload Slides</button>
                <input type="file" id="slideUpload" accept=".pdf,.ppt,.pptx" style="display: none;">
                <button id="penToggleBtn" class="btn-teacher" popovertarget="annotationPopup" title="Start Annotation">🖊️</button>
            </div>
        </section>
    </div>

    <!-- Annotation Settings Popup -->
    <div id="annotationPopup" popover="manual" class="annotation-settings-popup">
        <h3>Annotation Tools</h3>
        
        <div class="setting-group">
            <label>Tools</label>
            <div class="tool-options">
                <button class="popup-tool-btn active" data-tool="pen" title="Pen">🖊️</button>
                <button class="popup-tool-btn" data-tool="eraser" title="Eraser">🧹</button>
            </div>
        </div>

        <div id="colorGroup" class="setting-group">
            <label>Colors</label>
            <div class="color-grid">
                <button class="popup-color-btn active" data-color="#ff0000" style="background-color: #ff0000;" title="Red"></button>
                <button class="popup-color-btn" data-color="#0066ff" style="background-color: #0066ff;" title="Blue"></button>
                <button class="popup-color-btn" data-color="#00cc00" style="background-color: #00cc00;" title="Green"></button>
                <button class="popup-color-btn" data-color="#ff9900" style="background-color: #ff9900;" title="Orange"></button>
                <button class="popup-color-btn" data-color="#9900ff" style="background-color: #9900ff;" title="Purple"></button>
                <button class="popup-color-btn" data-color="#000000" style="background-color: #000000;" title="Black"></button>
            </div>
        </div>

        <div id="sizeGroup" class="setting-group">
            <label>Size: <span id="sizeValue">4px</span></label>
            <input type="range" id="popupSize" min="1" max="50" value="4">
        </div>

        <div class="popup-actions">
            <button id="closePopup" class="btn-secondary">Close</button>
        </div>
    </div>

    <!-- Offline Indicator -->
    <div id="offlineIndicator" class="offline-indicator" style="display: none;">
        📡 You are offline - some features may not work
    </div>

    <!-- Scripts -->
    <script src="https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js"></script>
    <script>pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';</script>
    <script src="/static/app.js?v=%s"></script>
</body>
</html>`, timestamp, timestamp)

	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Write([]byte(pwaHTML))
}

func serveManifest(w http.ResponseWriter, r *http.Request) {
	manifest := map[string]interface{}{
		"name":             "Rural Classroom",
		"short_name":       "Classroom",
		"description":      "Remote learning platform for rural areas",
		"start_url":        "/",
		"display":          "standalone",
		"background_color": "#ffffff",
		"theme_color":      "#4285f4",
		"icons": []map[string]string{
			{
				"src":   "/static/icon-192.png",
				"sizes": "192x192",
				"type":  "image/png",
			},
			{
				"src":   "/static/icon-512.png",
				"sizes": "512x512",
				"type":  "image/png",
			},
		},
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(manifest)
}

func serveServiceWorker(w http.ResponseWriter, r *http.Request) {
	swContent := `
const CACHE_NAME = 'rural-classroom-v1';
const urlsToCache = [
  '/',
  '/static/style.css',
  '/static/app.js',
  'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js',
  'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js'
];

self.addEventListener('install', function(event) {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(function(cache) {
        return cache.addAll(urlsToCache);
      })
  );
});

self.addEventListener('fetch', function(event) {
  event.respondWith(
    caches.match(event.request)
      .then(function(response) {
        if (response) {
          return response;
        }
        return fetch(event.request);
      }
    )
  );
});`

	w.Header().Set("Content-Type", "application/javascript")
	w.Write([]byte(swContent))
}

func handleLogin(w http.ResponseWriter, r *http.Request) {
	// Simple mock login
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]interface{}{
		"success": true,
		"user": map[string]interface{}{
			"id":       1,
			"username": "teacher",
			"role":     "teacher",
		},
	})
}

func handleGetClasses(w http.ResponseWriter, r *http.Request) {
	// Mock classes
	classes := []map[string]interface{}{
		{
			"id":          1,
			"title":       "Mathematics Grade 10",
			"description": "Basic algebra and geometry",
			"is_live":     true,
		},
		{
			"id":          2,
			"title":       "Science Grade 9",
			"description": "Physics and chemistry fundamentals",
			"is_live":     false,
		},
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(classes)
}
