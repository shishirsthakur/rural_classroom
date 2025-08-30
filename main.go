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

// Database Models (keep your existing ones)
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

// Updated Message struct with Role field
type Message struct {
	Type      string      `json:"type"`
	Role      string      `json:"role"` // Added Role field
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
		CheckOrigin: func(r *http.Request) bool { return true },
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
	os.MkdirAll("static/uploads", 0755) // Create uploads directory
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

// Updated slide upload handler - NO IMAGE CONVERSION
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

	// Save original file for direct viewing (NO CONVERSION)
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

	// Send file URL instead of converted images
	fileURL := fmt.Sprintf("/static/uploads/%s/%s", classID, filename)

	// Broadcast to room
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

// Updated WebSocket handler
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

	// Get or create room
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

	// Handle messages
	for {
		var msg Message
		err := conn.ReadJSON(&msg)
		if err != nil {
			log.Printf("Read error: %v", err)
			break
		}
		msg.Timestamp = time.Now()

		// Handle different message types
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
			// Extract role and broadcast to all peers
			broadcastMessage := Message{
				Type: "chat",
				Role: msg.Role, // Preserve sender's role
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

				// Broadcast slide change to all peers
				broadcastToRoom(room, msg)
			}

		case "annotation":
			if peer.IsTeacher {
				data := msg.Data.(map[string]interface{})
				slideNum := int(data["slideNum"].(float64))
				annotationData := data["annotation"].(string)

				// Store annotation for this specific slide
				room.mu.Lock()
				if room.AnnotationData == nil {
					room.AnnotationData = make(map[int]string)
				}
				room.AnnotationData[slideNum] = annotationData
				room.mu.Unlock()

				log.Printf("📝 Saved annotation for slide %d", slideNum)

				// Broadcast annotation to all students with correct structure
				broadcastMessage := Message{
					Type: "annotation",
					Role: "teacher",
					Data: map[string]interface{}{
						"slideNum":   slideNum,
						"annotation": annotationData,
					},
					Timestamp: time.Now(),
				}

				// Send to all peers (students will receive this)
				room.mu.RLock()
				for _, otherPeer := range room.Peers {
					if err := otherPeer.Conn.WriteJSON(broadcastMessage); err != nil {
						log.Printf("Error broadcasting annotation: %v", err)
					}
				}
				room.mu.RUnlock()
			}
		default:
			// Broadcast other messages
			broadcastToRoom(room, msg)
		}
	}

	// Cleanup
	roomsMu.Lock()
	delete(room.Peers, peerID)
	if room.TeacherPeer != nil && room.TeacherPeer.ID == peerID {
		room.TeacherPeer = nil
	}
	roomsMu.Unlock()
}

// PWA Handler with PDF.js support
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
   <link rel="manifest" href="/manifest.json">
   <link rel="stylesheet" href="/static/style.css?v=%s">
   <script src="https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js"></script>
   <meta name="theme-color" content="#2196F3">
</head>
<body>
   <div class="offline-indicator" id="offlineIndicator">
       📶 You're offline. Content will sync when connection returns.
   </div>

   <div class="app-container">
       <!-- Header -->
       <header class="header">
           <div class="class-info">
               <h1 id="classTitle">Lecture Name</h1>
               <p id="classSubtitle">Lecture Topic</p>
           </div>
           <div class="lesson-info">
               <span id="teacherName">Teacher</span>
               <span>•</span>
               <span id="lessonNumber">Session 1</span>
               <span>•</span>
               <span id="currentDate"></span>
           </div>
           <div class="header-actions">
               <button class="btn btn-primary" id="joinBtn">
                   🚀 Join Class
               </button>
               <button class="btn btn-secondary" id="muteBtn" disabled>
                   🔇 Mute
               </button>
           </div>
       </header>

       <!-- Main Slide Area -->
       <main class="main-content">
           <div class="slide-container">
               <div class="slide-display" id="slideDisplay">
                   <div class="slide-counter" id="slideCounter">Slide 1</div>
                   <div class="slide-content" id="slideContent">
                       <h2 id="slideTitle">Upload Slides to Begin</h2>
                       <p id="slideText">Teacher: Upload PDF or PowerPoint to start the lesson</p>
                       <img id="slideImage" src="" alt="Slide" style="display: none; max-width: 100%%; max-height: 80%%; object-fit: contain;">
                       <canvas id="pdfCanvas" style="display: none; max-width: 100%%; max-height: 100%%;"></canvas>
                   </div>
                   <canvas id="annotationCanvas" style="position: absolute; top: 0; left: 0; display: none;"></canvas>
               </div>
           </div>
       </main>

       <!-- Chat Sidebar -->
       <aside class="chat-sidebar">
           <div class="chat-header">
               <h3>💬 Chat</h3>
               <span class="chat-status" id="chatStatus">Chat is disabled</span>
           </div>
           <div class="chat-messages" id="chatMessages">
               <div class="loading">
                   <div class="spinner"></div>
                   Chats will only be visible in a live class
               </div>
           </div>
           <div class="chat-input-area">
               <div class="chat-input-group">
                   <input type="text" class="chat-input" id="messageInput" placeholder="Type your message..." disabled>
                   <button class="btn-send" id="sendBtn" disabled>
                       ➤
                   </button>
               </div>
           </div>
       </aside>

       <!-- Player Controls -->
       <div class="player-controls">
           <div class="playback-controls">
               <button class="control-btn" id="prevBtn" title="Previous Slide">
                   ⏮
               </button>
               <button class="control-btn" id="playPauseBtn" title="Play/Pause">
                   ▶
               </button>
               <button class="control-btn" id="nextBtn" title="Next Slide">
                   ⏭
               </button>
           </div>

           <div class="progress-area">
               <span class="time-display" id="currentTime">00:00</span>
               <div class="progress-bar" id="progressBar">
                   <div class="progress-filled" id="progressFilled"></div>
               </div>
               <span class="time-display" id="totalTime">--:--</span>
           </div>

           <div class="volume-controls">
               <button class="control-btn" id="volumeBtn" title="Volume">
                   🔊
               </button>
               <input type="range" class="volume-slider" id="volumeSlider" min="0" max="100" value="50">
           </div>

           <div class="annotation-controls" id="annotationControls" style="display: none;">
               <button class="control-btn" id="penBtn" title="Pen">✏️</button>
               <button class="control-btn" id="highlighterBtn" title="Highlighter">🖍️</button>
               <button class="control-btn" id="eraserBtn" title="Eraser">🧹</button>
               <input type="color" id="colorPicker" value="#ff0000" title="Color">
               <input type="range" id="brushSize" min="1" max="20" value="3" title="Brush Size">
           </div>

           <div class="teacher-controls" id="teacherControls" style="display: none;">
               <input type="file" id="slideUpload" accept=".pdf,.ppt,.pptx" style="display: none;">
               <button class="btn-teacher" id="uploadBtn">📁 Upload Slides</button>
               <button class="btn-teacher" id="annotateBtn">✏️ Annotate</button>
               <button class="btn-teacher" id="recordBtn">⏺ Record</button>
               <button class="btn-teacher" id="pollBtn">📊 Poll</button>
               <button class="btn-teacher" id="settingsBtn">⚙ Settings</button>
           </div>
       </div>
   </div>

   <script src="/static/app.js?v=%s"></script>
</body>
</html>`, timestamp, timestamp)

	w.Header().Set("Content-Type", "text/html")
	w.Write([]byte(pwaHTML))
}

func handleLogin(w http.ResponseWriter, r *http.Request)        {}
func handleGetClasses(w http.ResponseWriter, r *http.Request)   {}
func serveManifest(w http.ResponseWriter, r *http.Request)      {}
func serveServiceWorker(w http.ResponseWriter, r *http.Request) {}
