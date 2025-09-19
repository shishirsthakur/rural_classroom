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

	"github.com/gorilla/mux"
	"github.com/gorilla/websocket"
	"golang.org/x/crypto/bcrypt"
	"gorm.io/driver/sqlite"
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

// Persistent storage models
type SlideData struct {
	ID          uint      `json:"id" gorm:"primarykey"`
	RoomID      string    `json:"room_id" gorm:"index"`
	ClassID     uint      `json:"class_id" gorm:"index"`
	Class       Class     `json:"class" gorm:"foreignKey:ClassID"`
	FileName    string    `json:"file_name"`
	FileURL     string    `json:"file_url"`
	FileType    string    `json:"file_type"`
	SlideNumber int       `json:"slide_number"`
	UploadedBy  uint      `json:"uploaded_by"`
	Uploader    User      `json:"uploader" gorm:"foreignKey:UploadedBy"`
	CreatedAt   time.Time `json:"created_at"`
}

type Annotation struct {
	ID          uint      `json:"id" gorm:"primarykey"`
	RoomID      string    `json:"room_id" gorm:"index"`
	SlideNumber int       `json:"slide_number"`
	Data        string    `json:"data" gorm:"type:text"`
	CreatedBy   uint      `json:"created_by"`
	Creator     User      `json:"creator" gorm:"foreignKey:CreatedBy"`
	CreatedAt   time.Time `json:"created_at"`
	UpdatedAt   time.Time `json:"updated_at"`
}

type ChatMessage struct {
	ID        uint      `json:"id" gorm:"primarykey"`
	RoomID    string    `json:"room_id" gorm:"index"`
	UserID    uint      `json:"user_id"`
	User      User      `json:"user" gorm:"foreignKey:UserID"`
	Message   string    `json:"message" gorm:"type:text"`
	Role      string    `json:"role"`
	Type      string    `json:"type" gorm:"default:'user'"`
	CreatedAt time.Time `json:"created_at"`
}

type ClassAttendance struct {
	ID           uint      `json:"id" gorm:"primarykey"`
	StudentID    uint      `json:"student_id"`
	Student      User      `json:"student" gorm:"foreignKey:StudentID"`
	ClassID      uint      `json:"class_id"`
	Class        Class     `json:"class" gorm:"foreignKey:ClassID"`
	RoomID       string    `json:"room_id"`
	JoinTime     time.Time `json:"join_time"`
	AttendedTime int       `json:"attended_time"` // in seconds
	CreatedAt    time.Time `json:"created_at"`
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
	ActivePoll     *Poll
	mu             sync.RWMutex
}

type Poll struct {
	ID            string
	Question      string
	Options       []string
	CorrectAnswer string
	Duration      int
	StartTime     time.Time
	EndTime       time.Time
	Responses     map[string]string // peerID -> answer
	IsActive      bool
	mu            sync.RWMutex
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

// Clear temporary data for a room, preserving slides and attendance
func clearRoomData(roomID string) {
	// Only clear temporary data like annotations and chat messages
	db.Where("room_id = ?", roomID).Delete(&Annotation{})
	db.Where("room_id = ?", roomID).Delete(&ChatMessage{})

	log.Printf("🧹 Cleared temporary data for room %s (preserved slides and attendance)", roomID)
}

func handleEndClass(room *Room, peer *Peer, data interface{}) {
	if !peer.IsTeacher {
		log.Printf("❌ Non-teacher tried to end class: %s", peer.ID)
		return
	}

	log.Printf("🛑 Teacher %s ending class", peer.ID)

	// Get class ID before doing anything else
	room.mu.RLock()
	classID := room.ClassID
	roomID := room.ID
	room.mu.RUnlock()

	// Broadcast end class message to all students
	endClassMessage := Message{
		Type: "class-ended", Role: "system",
		Data: map[string]interface{}{
			"reason":  "Teacher ended the class",
			"message": "Class has been ended by the teacher",
		},
		Timestamp: time.Now(),
	}

	room.mu.RLock()
	// Send end class message to all students
	for _, otherPeer := range room.Peers {
		if !otherPeer.IsTeacher {
			if err := otherPeer.Conn.WriteJSON(endClassMessage); err != nil {
				log.Printf("Error sending end class message: %v", err)
			}
		}
	}
	room.mu.RUnlock()

	// Update attendance records with end time
	if classID > 0 {
		// Mark the class as not live
		db.Model(&Class{}).Where("id = ?", classID).Update("is_live", false)
		
		// Update attendance records with end time
		db.Model(&ClassAttendance{}).
			Where("class_id = ? AND attended_time = 0", classID).
			Update("attended_time", time.Now().Unix())

		log.Printf("✅ Marked class %d as ended and updated attendance records", classID)

		// Ensure all slides for this room are properly associated with the class
		db.Model(&SlideData{}).
			Where("room_id = ? AND class_id = 0", roomID).
			Update("class_id", classID)
	}

	// Close all student connections
	room.mu.Lock()
	for peerID, otherPeer := range room.Peers {
		if !otherPeer.IsTeacher {
			otherPeer.Conn.Close()
			delete(room.Peers, peerID)
		}
	}

	// Reset room state but keep the ClassID for future reference
	room.CurrentSlide = 1
	room.SlideImages = []string{}
	room.AnnotationData = make(map[int]string)
	room.mu.Unlock()

	log.Printf("✅ Class ended, all students disconnected, room state reset")
}

func handleLeaveClass(room *Room, peer *Peer, data interface{}) {
	if peer.IsTeacher {
		log.Printf("❌ Teacher tried to use leave class: %s", peer.ID)
		return
	}

	log.Printf("🚪 Student %s leaving class", peer.ID)

	// Broadcast leave message to other peers
	leaveMessage := Message{
		Type: "student-left", Role: "system",
		Data: map[string]interface{}{
			"studentId": peer.ID,
			"message":   "A student has left the class",
		},
		Timestamp: time.Now(),
	}

	room.mu.RLock()
	for _, otherPeer := range room.Peers {
		if otherPeer.ID != peer.ID {
			if err := otherPeer.Conn.WriteJSON(leaveMessage); err != nil {
				log.Printf("Error sending leave message: %v", err)
			}
		}
	}
	room.mu.RUnlock()

	// Close the student's connection
	peer.Conn.Close()
}

func handleStartPoll(room *Room, peer *Peer, data interface{}) {
	if !peer.IsTeacher {
		log.Printf("❌ Non-teacher tried to start poll: %s", peer.ID)
		return
	}

	pollData := data.(map[string]interface{})
	duration := int(pollData["duration"].(float64))
	correctAnswer := pollData["correctAnswer"].(string)

	// Generate poll ID
	pollID := fmt.Sprintf("poll_%d", time.Now().Unix())

	// Create new poll
	poll := &Poll{
		ID:            pollID,
		Question:      "Poll Question", // Generic for now
		Options:       []string{"A", "B", "C", "D"},
		CorrectAnswer: correctAnswer,
		Duration:      duration,
		StartTime:     time.Now(),
		EndTime:       time.Now().Add(time.Duration(duration) * time.Second),
		Responses:     make(map[string]string),
		IsActive:      true,
	}

	room.mu.Lock()
	room.ActivePoll = poll
	room.mu.Unlock()

	log.Printf("📊 Teacher %s started poll with duration %ds, correct answer: %s", peer.ID, duration, correctAnswer)

	// Broadcast poll start to all students
	pollMessage := Message{
		Type: "poll-started", Role: "system",
		Data: map[string]interface{}{
			"pollId":    pollID,
			"duration":  duration,
			"options":   []string{"A", "B", "C", "D"},
			"startTime": poll.StartTime.Unix(),
			"endTime":   poll.EndTime.Unix(),
		},
		Timestamp: time.Now(),
	}

	room.mu.RLock()
	for _, otherPeer := range room.Peers {
		if !otherPeer.IsTeacher {
			if err := otherPeer.Conn.WriteJSON(pollMessage); err != nil {
				log.Printf("Error sending poll start message: %v", err)
			}
		}
	}
	room.mu.RUnlock()

	// Schedule poll end
	go func() {
		time.Sleep(time.Duration(duration) * time.Second)
		endPoll(room, poll)
	}()
}

func handlePollAnswer(room *Room, peer *Peer, data interface{}) {
	if peer.IsTeacher {
		log.Printf("❌ Teacher tried to answer poll: %s", peer.ID)
		return
	}

	room.mu.RLock()
	poll := room.ActivePoll
	room.mu.RUnlock()

	if poll == nil || !poll.IsActive {
		log.Printf("❌ No active poll for answer from %s", peer.ID)
		return
	}

	answerData := data.(map[string]interface{})
	answer := answerData["answer"].(string)

	poll.mu.Lock()
	poll.Responses[peer.ID] = answer
	poll.mu.Unlock()

	log.Printf("📝 Student %s answered poll with: '%s' (correct answer: '%s')", peer.ID, answer, poll.CorrectAnswer)

	// Send confirmation to student
	confirmMessage := Message{
		Type: "poll-answer-received", Role: "system",
		Data: map[string]interface{}{
			"answer": answer,
		},
		Timestamp: time.Now(),
	}

	if err := peer.Conn.WriteJSON(confirmMessage); err != nil {
		log.Printf("Error sending poll answer confirmation: %v", err)
	}
}

func endPoll(room *Room, poll *Poll) {
	poll.mu.Lock()
	poll.IsActive = false
	poll.mu.Unlock()

	room.mu.Lock()
	room.ActivePoll = nil
	room.mu.Unlock()

	log.Printf("📊 Poll %s ended. Correct answer: %s", poll.ID, poll.CorrectAnswer)

	// Calculate results
	totalResponses := len(poll.Responses)
	correctCount := 0

	poll.mu.RLock()
	for _, answer := range poll.Responses {
		if answer == poll.CorrectAnswer {
			correctCount++
		}
	}
	poll.mu.RUnlock()

	// Broadcast results to all peers
	resultsMessage := Message{
		Type: "poll-ended", Role: "system",
		Data: map[string]interface{}{
			"pollId":         poll.ID,
			"correctAnswer":  poll.CorrectAnswer,
			"totalResponses": totalResponses,
			"correctCount":   correctCount,
		},
		Timestamp: time.Now(),
	}

	room.mu.RLock()
	for _, peer := range room.Peers {
		// Send individual result to each student
		if !peer.IsTeacher {
			poll.mu.RLock()
			userAnswer := poll.Responses[peer.ID]
			poll.mu.RUnlock()

			isCorrect := userAnswer == poll.CorrectAnswer
			log.Printf("🔍 Debug - Student %s: answer='%s', correct='%s', isCorrect=%t", peer.ID, userAnswer, poll.CorrectAnswer, isCorrect)

			individualMessage := Message{
				Type: "poll-result", Role: "system",
				Data: map[string]interface{}{
					"pollId":         poll.ID,
					"correctAnswer":  poll.CorrectAnswer,
					"userAnswer":     userAnswer,
					"isCorrect":      isCorrect,
					"totalResponses": totalResponses,
					"correctCount":   correctCount,
				},
				Timestamp: time.Now(),
			}

			if err := peer.Conn.WriteJSON(individualMessage); err != nil {
				log.Printf("Error sending poll result: %v", err)
			}
		} else {
			// Send summary to teacher
			if err := peer.Conn.WriteJSON(resultsMessage); err != nil {
				log.Printf("Error sending poll results to teacher: %v", err)
			}
		}
	}
	room.mu.RUnlock()
}

// Slide upload with persistence
func handleSlideUpload(w http.ResponseWriter, r *http.Request) {
	log.Printf("📤 Slide upload request received")
	
	u, err := currentUser(r)
	if err != nil {
		log.Printf("❌ Unauthorized slide upload attempt")
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}
	
	log.Printf("📤 User %d (%s) uploading slides", u.ID, u.Role)

	err = r.ParseMultipartForm(50 << 20)
	if err != nil {
		log.Printf("❌ File too large: %v", err)
		http.Error(w, "File too large", http.StatusBadRequest)
		return
	}
	file, handler, err := r.FormFile("slides")
	if err != nil {
		log.Printf("❌ No file uploaded: %v", err)
		http.Error(w, "No file uploaded", http.StatusBadRequest)
		return
	}
	defer file.Close()

	classID := r.FormValue("classId")
	log.Printf("📤 Received classId: %s", classID)
	if classID == "" {
		classID = "default"
	}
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
	
	// Find the room where this teacher is currently active and get the class ID
	var targetRoomID string = "main-classroom" // Default fallback
	var currentClassID uint = 0
	
	roomsMu.RLock()
	for roomID, room := range rooms {
		room.mu.RLock()
		if room.TeacherPeer != nil && room.TeacherPeer.UserID == u.ID {
			targetRoomID = roomID
			currentClassID = room.ClassID
			room.mu.RUnlock()
			break
		}
		room.mu.RUnlock()
	}
	roomsMu.RUnlock()

	log.Printf("📤 Uploading slide to room: %s, class: %d", targetRoomID, currentClassID)

	// If no active class found, create a new one for this teacher
	if currentClassID == 0 {
		log.Printf("📤 No active class found, creating new class for teacher %d", u.ID)
		class := Class{
			Title:     fmt.Sprintf("Class Session - %s", time.Now().Format("Jan 2, 2006 3:04 PM")),
			TeacherID: u.ID,
			CreatedAt: time.Now(),
		}
		if err := db.Create(&class).Error; err != nil {
			log.Printf("❌ Failed to create class: %v", err)
			http.Error(w, "Failed to create class", http.StatusInternalServerError)
			return
		}
		currentClassID = class.ID
		log.Printf("✅ Created new class %d for teacher %d", currentClassID, u.ID)
		
		// Update the room with the new class ID
		roomsMu.Lock()
		if room, exists := rooms[targetRoomID]; exists {
			room.mu.Lock()
			room.ClassID = currentClassID
			room.mu.Unlock()
		}
		roomsMu.Unlock()
	}

	// Save slide data to database with class association
	slideData := SlideData{
		RoomID:      targetRoomID,
		ClassID:     currentClassID,
		FileName:    handler.Filename,
		FileURL:     fileURL,
		FileType:    fileExt,
		SlideNumber: 1, // Will be updated when slides are processed
		UploadedBy:  u.ID,
		CreatedAt:   time.Now(),
	}

	// Ensure the class exists and is valid
	var class Class
	if err := db.First(&class, currentClassID).Error; err != nil {
		log.Printf("❌ Invalid class ID %d: %v", currentClassID, err)
		http.Error(w, "invalid class", http.StatusBadRequest)
		return
	}

	// Save the slide data
	if err := db.Create(&slideData).Error; err != nil {
		log.Printf("❌ Failed to save slide data: %v", err)
		http.Error(w, "Failed to save slide data", http.StatusInternalServerError)
		return
	}

	// Verify the slide was saved with the correct class ID
	var savedSlide SlideData
	if err := db.Preload("Class").First(&savedSlide, slideData.ID).Error; err != nil {
		log.Printf("❌ Failed to verify saved slide: %v", err)
	} else {
		log.Printf("✅ Verified saved slide - ID: %d, ClassID: %d, RoomID: %s, URL: %s", 
			savedSlide.ID, savedSlide.ClassID, savedSlide.RoomID, savedSlide.FileURL)
	}
	
	log.Printf("✅ Successfully saved slide: %s (Class: %d, Room: %s)", slideData.FileName, slideData.ClassID, slideData.RoomID)

	// Broadcast to connected peers
	roomsMu.RLock()
	if room, exists := rooms[targetRoomID]; exists {
		broadcastMessage := Message{
			Type: "slides-loaded", Role: "system",
			Data: map[string]interface{}{
				"fileName": handler.Filename,
				"fileURL":  fileURL,
				"fileType": fileExt,
			},
			Timestamp: time.Now(),
		}
		room.mu.RLock()
		for _, peer := range room.Peers {
			peer.Conn.WriteJSON(broadcastMessage)
		}
		room.mu.RUnlock()
	}
	roomsMu.RUnlock()

	w.Header().Set("Content-Type", "application/json")
	response := map[string]interface{}{
		"success":  true,
		"fileName": handler.Filename,
		"fileURL":  fileURL,
	}
	log.Printf("📤 Sending upload response: %+v", response)
	_ = json.NewEncoder(w).Encode(response)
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
	remoteAddr = strings.Replace(remoteAddr, "[::1]", "127.0.0.1", 1)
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
			ActivePoll:     nil,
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
				// Create a new class when teacher starts session (only if no active class)
				if room.ClassID == 0 {
					class := Class{
						Title:       fmt.Sprintf("Class Session - %s", time.Now().Format("Jan 2, 2006 15:04")),
						Description: "Live classroom session",
						TeacherID:   peer.UserID,
						CreatedAt:   time.Now(),
						IsLive:      true,
					}
					if err := db.Create(&class).Error; err == nil {
						room.ClassID = class.ID
						log.Printf("📚 Created new class with ID: %d", class.ID)
					}
				}
				room.mu.Unlock()
			} else {
				// Record student attendance
				room.mu.RLock()
				classID := room.ClassID
				room.mu.RUnlock()

				if classID > 0 {
					// Check if attendance already recorded to avoid duplicates
					var existingAttendance ClassAttendance
					result := db.Where("student_id = ? AND class_id = ?", peer.UserID, classID).First(&existingAttendance)
					if result.Error != nil {
						// Create new attendance record
						attendance := ClassAttendance{
							StudentID:    peer.UserID,
							ClassID:      classID,
							RoomID:       roomID,
							JoinTime:     time.Now(),
							AttendedTime: 0,
							CreatedAt:    time.Now(),
						}
						if err := db.Create(&attendance).Error; err != nil {
							log.Printf("Failed to record attendance: %v", err)
						} else {
							log.Printf("📝 Recorded attendance for student %d in class %d, room: %s", peer.UserID, classID, roomID)
						}
					}
				}

				room.mu.RLock()
				if room.TeacherPeer != nil && room.TeacherPeer.TeacherBroadcasting {
					teacherBroadcastMsg := Message{
						Type: "teacher-broadcast-status", Role: "system",
						Data:      map[string]any{"teacherPeerId": room.TeacherPeer.ID, "isEnabled": true},
						Timestamp: time.Now(),
					}
					_ = peer.Conn.WriteJSON(teacherBroadcastMsg)
				}
				// Send current slide position to joining student
				if room.CurrentSlide > 1 {
					slideChangeMsg := Message{
						Type: "slide-change", Role: "system",
						Data:      map[string]interface{}{"slide": room.CurrentSlide},
						Timestamp: time.Now(),
					}
					_ = peer.Conn.WriteJSON(slideChangeMsg)
				}
				room.mu.RUnlock()
			}
			broadcastPeerList(room)

		case "chat":
			messageText := msg.Data.(map[string]interface{})["text"].(string)

			// Save chat message to database
			chatMessage := ChatMessage{
				RoomID:    roomID,
				UserID:    peer.UserID,
				Message:   messageText,
				Role:      msg.Role,
				Type:      "user",
				CreatedAt: time.Now(),
			}
			if err := db.Create(&chatMessage).Error; err != nil {
				log.Printf("Failed to save chat message: %v", err)
			}

			// Broadcast to all peers
			broadcastMessage := Message{
				Type: "chat", Role: msg.Role,
				Data: map[string]interface{}{
					"text": messageText,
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

				// Save annotation to database
				annotation := Annotation{
					RoomID:      roomID,
					SlideNumber: slideNum,
					Data:        annotationData,
					CreatedBy:   peer.UserID,
					CreatedAt:   time.Now(),
					UpdatedAt:   time.Now(),
				}

				// Update existing annotation or create new one
				var existingAnnotation Annotation
				result := db.Where("room_id = ? AND slide_number = ?", roomID, slideNum).First(&existingAnnotation)
				if result.Error == nil {
					// Update existing
					existingAnnotation.Data = annotationData
					existingAnnotation.UpdatedAt = time.Now()
					db.Save(&existingAnnotation)
				} else {
					// Create new
					db.Create(&annotation)
				}

				// Update in-memory storage
				room.mu.Lock()
				if room.AnnotationData == nil {
					room.AnnotationData = make(map[int]string)
				}
				room.AnnotationData[slideNum] = annotationData
				room.mu.Unlock()

				// Broadcast to all peers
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
		case "end-class":
			handleEndClass(room, peer, msg.Data)
		case "leave-class":
			handleLeaveClass(room, peer, msg.Data)
		case "start-poll":
			handleStartPoll(room, peer, msg.Data)
		case "poll-answer":
			handlePollAnswer(room, peer, msg.Data)
		default:
			broadcastToRoom(room, msg)
		}
	}

	// cleanup
	roomsMu.Lock()
	delete(room.Peers, peerID)
	if room.TeacherPeer != nil && room.TeacherPeer.ID == peerID {
		room.TeacherPeer = nil
		room.ClassID = 0 // Reset class ID when teacher leaves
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
	// Auto-migrate database tables
	db.AutoMigrate(&User{}, &Class{}, &SlideData{}, &Annotation{}, &ChatMessage{}, &ClassAttendance{})
	
	// Debug database state
	var slideCount int64
	db.Model(&SlideData{}).Count(&slideCount)
	log.Printf("🔍 Current slide count in database: %d", slideCount)
	
	var classCount int64
	db.Model(&Class{}).Count(&classCount)
	log.Printf("🔍 Current class count in database: %d", classCount)
	
	// Create sample slide data for testing if none exists
	if slideCount == 0 {
		log.Printf("📤 Creating sample slide data for testing...")
		
		// Get existing classes to associate slides with
		var classes []Class
		result := db.Find(&classes)
		if result.Error != nil {
			log.Printf("❌ Failed to fetch classes: %v", result.Error)
		} else {
			log.Printf("📚 Found %d classes in database", len(classes))
		}
		
		for i, class := range classes {
			if i >= 3 { // Only create slides for first 3 classes
				break
			}
			
			log.Printf("📤 Creating slide for class %d (Teacher: %d)", class.ID, class.TeacherID)
			
			sampleSlide := SlideData{
				RoomID:      "main-classroom",
				ClassID:     class.ID,
				FileName:    fmt.Sprintf("sample-slides-class-%d.pdf", class.ID),
				FileURL:     fmt.Sprintf("/static/uploads/%d/sample-slides-class-%d.pdf", class.ID, class.ID),
				FileType:    ".pdf",
				SlideNumber: 1,
				UploadedBy:  class.TeacherID,
				CreatedAt:   class.CreatedAt.Add(5 * time.Minute), // 5 minutes after class started
			}
			
			if err := db.Create(&sampleSlide).Error; err != nil {
				log.Printf("❌ Failed to create sample slide for class %d: %v", class.ID, err)
			} else {
				log.Printf("✅ Created sample slide for class %d", class.ID)
				
				// Verify it was actually saved
				var count int64
				db.Model(&SlideData{}).Where("class_id = ?", class.ID).Count(&count)
				log.Printf("🔍 Verification: %d slides now exist for class %d", count, class.ID)
			}
		}
		
		// Final count check
		db.Model(&SlideData{}).Count(&slideCount)
		log.Printf("🔍 Final slide count after creation: %d", slideCount)
	}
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
	api.Handle("/classes", authRequired(http.HandlerFunc(handleGetClasses))).Methods("GET", "OPTIONS")
	api.Handle("/slides/upload", authRequired(http.HandlerFunc(handleSlideUpload))).Methods("POST", "OPTIONS")
	api.Handle("/room/{roomId}/data", authRequired(http.HandlerFunc(handleGetRoomData))).Methods("GET", "OPTIONS")
	api.Handle("/student/previous-classes", authRequired(http.HandlerFunc(handleGetPreviousClasses))).Methods("GET", "OPTIONS")
	api.Handle("/student/download-slides/{classId}", authRequired(http.HandlerFunc(handleDownloadSlides))).Methods("GET", "OPTIONS")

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

// API endpoint to get previous classes for a student
func handleGetPreviousClasses(w http.ResponseWriter, r *http.Request) {
	u, err := currentUser(r)
	if err != nil {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}

	// Only allow students to access this endpoint
	if u.Role != "student" {
		http.Error(w, "forbidden", http.StatusForbidden)
		return
	}

	var attendances []ClassAttendance
	err = db.Where("student_id = ?", u.ID).
		Preload("Class").
		Preload("Class.Teacher").
		Order("created_at DESC").
		Find(&attendances).Error

	if err != nil {
		http.Error(w, "failed to fetch classes", http.StatusInternalServerError)
		return
	}

	// Format response
	var classes []map[string]interface{}
	for _, attendance := range attendances {
		classes = append(classes, map[string]interface{}{
			"id":          attendance.Class.ID,
			"title":       attendance.Class.Title,
			"description": attendance.Class.Description,
			"teacher":     attendance.Class.Teacher.Username,
			"joinTime":    attendance.JoinTime,
			"createdAt":   attendance.Class.CreatedAt,
		})
	}

	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]interface{}{
		"classes": classes,
	})
}

// API endpoint to download slides for a specific class
func handleDownloadSlides(w http.ResponseWriter, r *http.Request) {
	u, err := currentUser(r)
	if err != nil {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}

	// Only allow students to access this endpoint
	if u.Role != "student" {
		http.Error(w, "forbidden", http.StatusForbidden)
		return
	}

	vars := mux.Vars(r)
	classID := vars["classId"]

	log.Printf("📥 Download request from student %d for class %s", u.ID, classID)

	// Verify student attended this class
	var attendance ClassAttendance
	err = db.Preload("Class").Where("student_id = ? AND class_id = ?", u.ID, classID).First(&attendance).Error
	if err != nil {
		log.Printf("❌ Student %d attendance not found for class %s: %v", u.ID, classID, err)
		http.Error(w, "class not found or not attended", http.StatusNotFound)
		return
	}

	log.Printf("📝 Found attendance for student %d in class %d (%s), room: %s", 
		u.ID, attendance.ClassID, attendance.Class.Title, attendance.RoomID)

	// Get slides by class ID with proper preloading
	var slides []SlideData
	err = db.Preload("Class").
		Where("class_id = ?", attendance.ClassID).
		Order("slide_number ASC, created_at ASC").
		Find(&slides).Error

	if err != nil {
		log.Printf("❌ Failed to fetch slides for class %d: %v", attendance.ClassID, err)
		http.Error(w, "failed to fetch slides", http.StatusInternalServerError)
		return
	}

	log.Printf("📄 Found %d slides for class %d", len(slides), attendance.ClassID)

	// If no slides found by class ID, try room ID (for backward compatibility with older classes)
	if len(slides) == 0 && attendance.RoomID != "" {
		log.Printf("🔍 No slides found for class %d, trying room %s as fallback", 
			attendance.ClassID, attendance.RoomID)
		
		err = db.Where("room_id = ?", attendance.RoomID).
			Order("slide_number ASC, created_at ASC").
			Find(&slides).Error
		
		if err != nil {
			log.Printf("⚠️ Error fetching slides by room ID: %v", err)
		} else if len(slides) > 0 {
			// Update these slides with the correct class ID for future reference
			for i := range slides {
				if slides[i].ClassID == 0 {
					db.Model(&slides[i]).Update("class_id", attendance.ClassID)
				}
			}
			log.Printf("📄 Found %d slides for room %s (fallback)", len(slides), attendance.RoomID)
		}
	}

	// Verify file URLs are accessible
	var validSlides []SlideData
	for _, slide := range slides {
		if _, err := os.Stat("." + slide.FileURL); err == nil {
			validSlides = append(validSlides, slide)
		} else {
			log.Printf("⚠️ Slide file not found: %s", slide.FileURL)
		}
	}

	if len(validSlides) == 0 {
		log.Printf("❌ No valid slides found for class %d", attendance.ClassID)
		http.Error(w, "no valid slides available for this class", http.StatusNotFound)
		return
	}

	log.Printf("📋 Returning %d valid slides for class %d", len(validSlides), attendance.ClassID)

	// Return all valid slides data
	w.Header().Set("Content-Type", "application/json")
	err = json.NewEncoder(w).Encode(map[string]interface{}{
		"success":  true,
		"classId":  attendance.ClassID,
		"class":    attendance.Class,
		"fileURL":  validSlides[0].FileURL, // For backward compatibility
		"fileName": validSlides[0].FileName, // For backward compatibility
		"slides":   validSlides,
	})

	if err != nil {
		log.Printf("❌ Error encoding response: %v", err)
	}
}

// API endpoints for persistent data
func handleGetRoomData(w http.ResponseWriter, r *http.Request) {
	vars := mux.Vars(r)
	roomID := vars["roomId"]

	// Get slides
	var slides []SlideData
	db.Where("room_id = ?", roomID).Order("created_at ASC").Find(&slides)

	// Get annotations
	var annotations []Annotation
	db.Where("room_id = ?", roomID).Order("slide_number ASC").Find(&annotations)

	// Get chat messages
	var chatMessages []ChatMessage
	db.Where("room_id = ?", roomID).Preload("User").Order("created_at ASC").Find(&chatMessages)

	// Get current slide position from room state
	currentSlide := 1
	roomsMu.RLock()
	if room, exists := rooms[roomID]; exists {
		room.mu.RLock()
		currentSlide = room.CurrentSlide
		room.mu.RUnlock()
	}
	roomsMu.RUnlock()

	// Convert to response format
	response := map[string]interface{}{
		"slides":       slides,
		"annotations":  annotations,
		"chat":         chatMessages,
		"currentSlide": currentSlide,
	}

	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(response)
}
