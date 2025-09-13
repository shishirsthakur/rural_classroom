// main.go
package main

import (
	"crypto/rand"
	"encoding/hex"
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
	"golang.org/x/crypto/bcrypt"
	"gorm.io/gorm"
)

// Database Models
type User struct {
	ID           uint   `json:"id" gorm:"primarykey"`
	Username     string `json:"username" gorm:"unique"`
	Role         string `json:"role"`
	Email        string `json:"email"`
	PasswordHash string `json:"-"`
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

// WebSocket types (unchanged)
type Peer struct {
	ID                  string
	Conn                *websocket.Conn
	IsTeacher           bool
	UserID              uint
	TeacherBroadcasting bool
	StudentMicEnabled   bool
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
	LastFileURL    string
	LastFileType   string
	Started        bool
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

// Globals
var (
	db       *gorm.DB
	rooms    = make(map[string]*Room)
	roomsMu  sync.RWMutex
	upgrader = websocket.Upgrader{CheckOrigin: func(r *http.Request) bool { return true }}

	// demo session storage (in-memory)
	sessions   = make(map[string]*Session)
	sessionsMu sync.RWMutex
)

// sessions
type Session struct {
	ID        string
	UserID    uint
	ExpiresAt time.Time
}

const sessionCookie = "session_id"

// helpers
func genSessionID() string {
	b := make([]byte, 32)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

func createSession(w http.ResponseWriter, userID uint) {
	id := genSessionID()
	sessionsMu.Lock()
	sessions[id] = &Session{ID: id, UserID: userID, ExpiresAt: time.Now().Add(24 * time.Hour)}
	sessionsMu.Unlock()
	http.SetCookie(w, &http.Cookie{
		Name:     sessionCookie,
		Value:    id,
		Path:     "/",
		HttpOnly: true,
		SameSite: http.SameSiteLaxMode,
		// Secure: true, // enable under HTTPS
	})
}

func destroySession(w http.ResponseWriter, r *http.Request) {
	if c, err := r.Cookie(sessionCookie); err == nil && c != nil {
		sessionsMu.Lock()
		delete(sessions, c.Value)
		sessionsMu.Unlock()
	}
	http.SetCookie(w, &http.Cookie{
		Name:     sessionCookie,
		Value:    "",
		Path:     "/",
		HttpOnly: true,
		MaxAge:   -1,
	})
}

func currentUser(r *http.Request) (*User, error) {
	c, err := r.Cookie(sessionCookie)
	if err != nil || c.Value == "" {
		return nil, fmt.Errorf("no session")
	}
	sessionsMu.RLock()
	s, ok := sessions[c.Value]
	sessionsMu.RUnlock()
	if !ok || time.Now().After(s.ExpiresAt) {
		return nil, fmt.Errorf("invalid session")
	}
	var u User
	if err := db.First(&u, s.UserID).Error; err != nil {
		return nil, err
	}
	return &u, nil
}

func authRequired(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if _, err := currentUser(r); err != nil {
			http.Redirect(w, r, "/login", http.StatusFound)
			return
		}
		next.ServeHTTP(w, r)
	})
}

// seed users
func seedUsers() {
	ensureUser("teacher", "teacher@example.com", "teacher", "teach123")
	for i := 1; i <= 5; i++ {
		username := fmt.Sprintf("student%d", i)
		ensureUser(username, fmt.Sprintf("%s@example.com", username), "student", "123456")
	}
}

func ensureUser(username, email, role, rawPassword string) {
	hash, _ := bcrypt.GenerateFromPassword([]byte(rawPassword), bcrypt.DefaultCost)

	var u User
	// Search by Username; if not found, create with the Attrs
	if err := db.
		Where(&User{Username: username}).                                  // search condition
		Attrs(User{Email: email, Role: role, PasswordHash: string(hash)}). // values if create
		FirstOrCreate(&u).Error; err != nil {
		log.Printf("seed user error for %s: %v", username, err)
	}
}

// auth API
func handleLogin(w http.ResponseWriter, r *http.Request) {
	if r.Method == http.MethodOptions {
		w.WriteHeader(http.StatusOK)
		return
	}
	var body struct {
		Username string `json:"username"`
		Password string `json:"password"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		http.Error(w, "bad payload", http.StatusBadRequest)
		return
	}
	var u User
	if err := db.Where("username = ?", body.Username).First(&u).Error; err != nil {
		http.Error(w, "invalid credentials", http.StatusUnauthorized)
		return
	}
	if err := bcrypt.CompareHashAndPassword([]byte(u.PasswordHash), []byte(body.Password)); err != nil {
		http.Error(w, "invalid credentials", http.StatusUnauthorized)
		return
	}
	createSession(w, u.ID)
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]any{
		"ok":    true,
		"user":  map[string]any{"id": u.ID, "username": u.Username, "role": u.Role, "email": u.Email},
		"route": "/dashboard",
	})
}

func handleLogout(w http.ResponseWriter, r *http.Request) {
	destroySession(w, r)
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]any{"ok": true})
}

func handleMe(w http.ResponseWriter, r *http.Request) {
	u, err := currentUser(r)
	if err != nil {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]any{
		"id": u.ID, "username": u.Username, "role": u.Role, "email": u.Email,
	})
}

// existing classroom broadcast helpers
func broadcastToRoom(room *Room, msg Message) {
	room.mu.RLock()
	defer room.mu.RUnlock()
	for _, peer := range room.Peers {
		if err := peer.Conn.WriteJSON(msg); err != nil {
			log.Printf("Broadcast error: %v", err)
		}
	}
}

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
		Type: "peer-list", Role: "system",
		Data:      map[string]interface{}{"peers": peerList},
		Timestamp: time.Now(),
	}
	broadcastToRoom(room, broadcastMessage)
	log.Printf("📋 Broadcasting peer list with %d peers", len(peerList))
}

func handleTeacherAudioToggle(room *Room, peer *Peer, data interface{}) {
	if !peer.IsTeacher {
		log.Printf("❌ Non-teacher tried to toggle broadcasting: %s", peer.ID)
		return
	}
	audioData := data.(map[string]interface{})
	peer.TeacherBroadcasting = audioData["enabled"].(bool)
	broadcastMessage := Message{
		Type: "teacher-broadcast-status", Role: "system",
		Data: map[string]interface{}{
			"teacherPeerId": peer.ID,
			"isEnabled":     peer.TeacherBroadcasting,
		},
		Timestamp: time.Now(),
	}
	room.mu.RLock()
	for _, otherPeer := range room.Peers {
		if !otherPeer.IsTeacher {
			if err := otherPeer.Conn.WriteJSON(broadcastMessage); err != nil {
				log.Printf("Error sending teacher broadcast status: %v", err)
			}
		}
	}
	room.mu.RUnlock()
	broadcastPeerList(room)
}

func handleStudentMicToggle(room *Room, peer *Peer, data interface{}) {
	if peer.IsTeacher {
		log.Printf("❌ Teacher tried to use student mic toggle: %s", peer.ID)
		return
	}
	audioData := data.(map[string]interface{})
	peer.StudentMicEnabled = audioData["enabled"].(bool)
	broadcastPeerList(room)
}

func handleWebRTCOffer(room *Room, fromPeer *Peer, data interface{}) {
	offerData := data.(map[string]interface{})
	targetPeerID := offerData["targetPeer"].(string)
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
	} else {
		log.Printf("❌ Target peer %s not found", targetPeerID)
	}
	room.mu.RUnlock()
}

func handleWebRTCAnswer(room *Room, fromPeer *Peer, data interface{}) {
	answerData := data.(map[string]interface{})
	targetPeerID := answerData["targetPeer"].(string)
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
	} else {
		log.Printf("❌ Target peer %s not found", targetPeerID)
	}
	room.mu.RUnlock()
}

func handleWebRTCIceCandidate(room *Room, fromPeer *Peer, data interface{}) {
	candidateData := data.(map[string]interface{})
	targetPeerID := candidateData["targetPeer"].(string)
	candidateData["fromPeer"] = fromPeer.ID
	room.mu.RLock()
	if targetPeer, exists := room.Peers[targetPeerID]; exists {
		broadcastMessage := Message{
			Type:      "webrtc-ice-candidate",
			Role:      map[bool]string{true: "teacher", false: "student"}[fromPeer.IsTeacher],
			Data:      candidateData,
			Timestamp: time.Now(),
		}
		targetPeer.Conn.WriteJSON(broadcastMessage)
	} else {
		log.Printf("❌ Target peer %s not found for ICE candidate", targetPeerID)
	}
	room.mu.RUnlock()
}

// Slide upload (unchanged)
func handleSlideUpload(w http.ResponseWriter, r *http.Request) {
	err := r.ParseMultipartForm(50 << 20)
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
	_ = os.MkdirAll(uploadDir, 0755)
	filename := fmt.Sprintf("%d_%s", time.Now().Unix(), handler.Filename)
	filePath := filepath.Join(uploadDir, filename)

	dst, err := os.Create(filePath)
	if err != nil {
		http.Error(w, "Cannot save file", http.StatusInternalServerError)
		return
	}
	defer dst.Close()
	_, _ = io.Copy(dst, file)

	fileURL := fmt.Sprintf("/static/uploads/%s/%s", classID, filename)
	roomID := "main-classroom"

	roomsMu.RLock()
	if room, exists := rooms[roomID]; exists {
		broadcastMessage := Message{
			Type: "slides-loaded", Role: "system",
			Data: map[string]interface{}{
				"fileName": handler.Filename,
				"fileURL":  fileURL,
				"fileType": fileExt,
			},
			Timestamp: time.Now(),
		}
		room.mu.Lock()
		room.LastFileURL = fileURL
		room.LastFileType = fileExt
		if room.AnnotationData == nil {
			room.AnnotationData = make(map[int]string)
		}
		for _, peer := range room.Peers {
			_ = peer.Conn.WriteJSON(broadcastMessage)
		}
		room.mu.Unlock()
	}
	roomsMu.RUnlock()

	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]any{
		"success":  true,
		"fileName": handler.Filename,
		"fileURL":  fileURL,
		"fileType": fileExt,
	})
}

// WebSocket handler with auth enforcement
func handleWebSocket(w http.ResponseWriter, r *http.Request) {
	u, err := currentUser(r)
	if err != nil {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}
	vars := mux.Vars(r)
	roomID := vars["roomId"]

	conn, err := upgrader.Upgrade(w, r, nil)
	if err != nil {
		log.Printf("WebSocket upgrade error: %v", err)
		return
	}
	defer conn.Close()

	remoteAddr := conn.RemoteAddr().String()
	if strings.Contains(remoteAddr, "[::1]") {
		remoteAddr = strings.Replace(remoteAddr, "[::1]", "127.0.0.1", 1)
	}
	peerID := remoteAddr
	peer := &Peer{
		ID:                  peerID,
		Conn:                conn,
		IsTeacher:           u.Role == "teacher",
		UserID:              u.ID,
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
			SlideImages:    []string{},
			AnnotationData: make(map[int]string),
		}
		rooms[roomID] = room
	}
	room.Peers[peerID] = peer
	roomsMu.Unlock()

	log.Printf("👤 Peer %s connected to room %s as %s", peerID, roomID, u.Role)

	for {
		var msg Message
		if err := conn.ReadJSON(&msg); err != nil {
			log.Printf("Read error: %v", err)
			break
		}
		msg.Timestamp = time.Now()

		switch msg.Type {
		case "join":
			if peer.IsTeacher {
				room.mu.Lock()
				room.TeacherPeer = peer
				room.mu.Unlock()
			} else {
				room.mu.RLock()
				if room.TeacherPeer != nil && room.TeacherPeer.TeacherBroadcasting {
					teacherBroadcastMsg := Message{
						Type: "teacher-broadcast-status", Role: "system",
						Data:      map[string]any{"teacherPeerId": room.TeacherPeer.ID, "isEnabled": true},
						Timestamp: time.Now(),
					}
					_ = peer.Conn.WriteJSON(teacherBroadcastMsg)
				}
				// Send room state snapshot to late joiner
				state := map[string]any{
					"currentSlide":   room.CurrentSlide,
					"annotationData": room.AnnotationData,
					"fileURL":        room.LastFileURL,
					"fileType":       room.LastFileType,
				}
				_ = peer.Conn.WriteJSON(Message{Type: "room-state", Role: "system", Data: state, Timestamp: time.Now()})
				room.mu.RUnlock()
			}
			broadcastPeerList(room)

		case "chat":
			broadcastMessage := Message{
				Type: "chat", Role: msg.Role,
				Data: map[string]interface{}{
					"text": msg.Data.(map[string]interface{})["text"],
					"role": msg.Role,
				},
				Timestamp: time.Now(),
			}
			room.mu.RLock()
			for _, otherPeer := range room.Peers {
				_ = otherPeer.Conn.WriteJSON(broadcastMessage)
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
				broadcastMessage := Message{
					Type: "annotation", Role: "teacher",
					Data:      map[string]interface{}{"slideNum": slideNum, "annotation": annotationData},
					Timestamp: time.Now(),
				}
				room.mu.RLock()
				for _, otherPeer := range room.Peers {
					_ = otherPeer.Conn.WriteJSON(broadcastMessage)
				}
				room.mu.RUnlock()
			}

		case "teacher-audio-toggle":
			handleTeacherAudioToggle(room, peer, msg.Data)
		case "student-mic-toggle":
			handleStudentMicToggle(room, peer, msg.Data)
		case "webrtc-offer":
			handleWebRTCOffer(room, peer, msg.Data)
		case "webrtc-answer":
			handleWebRTCAnswer(room, peer, msg.Data)
		case "webrtc-ice-candidate":
			handleWebRTCIceCandidate(room, peer, msg.Data)
		case "request-peer-list":
			broadcastPeerList(room)
		default:
			broadcastToRoom(room, msg)
		}
	}

	// cleanup
	roomsMu.Lock()
	delete(room.Peers, peerID)
	if room.TeacherPeer != nil && room.TeacherPeer.ID == peerID {
		room.TeacherPeer = nil
		teacherLeftMsg := Message{
			Type: "teacher-broadcast-status", Role: "system",
			Data:      map[string]interface{}{"teacherPeerId": peerID, "isEnabled": false},
			Timestamp: time.Now(),
		}
		for _, otherPeer := range room.Peers {
			if !otherPeer.IsTeacher {
				_ = otherPeer.Conn.WriteJSON(teacherLeftMsg)
			}
		}
	}
	roomsMu.Unlock()
	log.Printf("👤 Peer %s disconnected from room %s", peerID, roomID)
	broadcastPeerList(room)
}

// CORS middleware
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
	fmt.Println("Classroom - Starting Server with Auth & Teacher Broadcasting...")

	port := os.Getenv("PORT")
	if port == "" {
		port = "8080"
	}

	var err error
	db, err = gorm.Open(sqlite.Open("classroom.db"), &gorm.Config{})
	if err != nil {
		log.Fatal("Failed to connect to database:", err)
	}
	_ = db.AutoMigrate(&User{}, &Class{}, &Recording{})
	seedUsers()

	_ = os.MkdirAll("recordings", 0755)
	_ = os.MkdirAll("static/uploads", 0755)
	_ = os.MkdirAll("static", 0755)

	r := mux.NewRouter()
	r.Use(corsMiddleware)

	// Root: redirect to login or dashboard
	r.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		if _, err := currentUser(r); err != nil {
			http.Redirect(w, r, "/login", http.StatusFound)
			return
		}
		http.Redirect(w, r, "/dashboard", http.StatusFound)
	}).Methods("GET")

	// Pages
	r.HandleFunc("/login", serveLogin).Methods("GET")
	r.Handle("/dashboard", authRequired(http.HandlerFunc(serveDashboard))).Methods("GET")
	r.Handle("/classroom", authRequired(http.HandlerFunc(servePWA))).Methods("GET")
	r.HandleFunc("/test-pdf", serveTestPDF).Methods("GET")

	// Service worker/manifest if you use them
	r.HandleFunc("/manifest.json", serveManifest).Methods("GET")
	r.HandleFunc("/sw.js", serveServiceWorker).Methods("GET")

	// API
	api := r.PathPrefix("/api").Subrouter()
	api.HandleFunc("/auth/login", handleLogin).Methods("POST", "OPTIONS")
	api.HandleFunc("/auth/logout", handleLogout).Methods("POST", "OPTIONS")
	api.HandleFunc("/me", handleMe).Methods("GET", "OPTIONS")
	api.HandleFunc("/class/start", handleStartClass).Methods("POST", "OPTIONS")
	api.Handle("/classes", authRequired(http.HandlerFunc(handleGetClasses))).Methods("GET", "OPTIONS")
	api.Handle("/slides/upload", authRequired(http.HandlerFunc(handleSlideUpload))).Methods("POST", "OPTIONS")

	// WebSocket
	r.HandleFunc("/ws/{roomId}", handleWebSocket)

	// Static files
	r.PathPrefix("/static/uploads/").Handler(http.StripPrefix("/static/uploads/", http.FileServer(http.Dir("static/uploads/"))))
	r.PathPrefix("/static/").Handler(http.StripPrefix("/static/", http.FileServer(http.Dir("static/"))))

	fmt.Printf("Server on :%s (login -> dashboard -> classroom)\n", port)
	log.Fatal(http.ListenAndServe(":"+port, r))
}

// Pages: login & dashboard
func serveLogin(w http.ResponseWriter, r *http.Request) {
	// If already logged in, go to dashboard
	if _, err := currentUser(r); err == nil {
		http.Redirect(w, r, "/dashboard", http.StatusFound)
		return
	}
	http.ServeFile(w, r, "static/login.html")
}

func serveDashboard(w http.ResponseWriter, r *http.Request) {
	if _, err := currentUser(r); err != nil {
		http.Redirect(w, r, "/login", http.StatusFound)
		return
	}
	http.ServeFile(w, r, "static/dashboard.html")
}

// Classroom UI page (keep your existing HTML by placing it into static/index.html)
func servePWA(w http.ResponseWriter, r *http.Request) {
	http.ServeFile(w, r, "static/index.html")
}

// --- Stubs to keep build working (replace with your existing implementations) ---
func serveManifest(w http.ResponseWriter, r *http.Request) {
	http.ServeFile(w, r, "static/manifest.json")
}
func serveServiceWorker(w http.ResponseWriter, r *http.Request) { http.ServeFile(w, r, "static/sw.js") }
func serveTestPDF(w http.ResponseWriter, r *http.Request) {
	http.ServeFile(w, r, "static/test-pdf.html")
}
func handleGetClasses(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode([]any{})
}

func handleStartClass(w http.ResponseWriter, r *http.Request) {
	u, err := currentUser(r)
	if err != nil || u.Role != "teacher" {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}
	roomID := "main-classroom"
	roomsMu.Lock()
	room, exists := rooms[roomID]
	if !exists {
		room = &Room{
			ID:             roomID,
			Peers:          make(map[string]*Peer),
			CurrentSlide:   1,
			SlideImages:    []string{},
			AnnotationData: make(map[int]string),
		}
		rooms[roomID] = room
	}
	room.mu.Lock()
	room.Started = true
	room.mu.Unlock()
	roomsMu.Unlock()

	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]any{"ok": true})
}
