package main

import (
	"crypto/hmac"
	"crypto/sha1"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

var validInstallerName = regexp.MustCompile(`^poe2-realtime-filter-windows-x64-v\d+\.\d+\.\d+-setup\.exe$`)

type Config struct {
	Port          string
	PublicBaseURL string
	OSSBucket     string
	OSSEndpoint   string
	OSSPrefix     string
	AccessKeyID   string
	AccessSecret  string
	CacheTTL      time.Duration
	PresignTTL    time.Duration
	RateMax       int
	RateWindow    time.Duration
	RateBan       time.Duration
}

func loadConfig() (Config, error) {
	cfg := Config{
		Port:          envOr("PORT", "8080"),
		PublicBaseURL: strings.TrimRight(envOr("PUBLIC_BASE_URL", "https://poe2-filter.qaer.io"), "/"),
		OSSBucket:     strings.TrimSpace(os.Getenv("OSS_BUCKET")),
		OSSEndpoint:   strings.TrimSpace(envOr("OSS_ENDPOINT", "oss-cn-beijing.aliyuncs.com")),
		OSSPrefix:     strings.Trim(envOr("OSS_PREFIX", "app/poe2-realtime-filter"), "/"),
		AccessKeyID:   strings.TrimSpace(os.Getenv("OSS_ACCESS_KEY_ID")),
		AccessSecret:  strings.TrimSpace(os.Getenv("OSS_ACCESS_KEY_SECRET")),
		CacheTTL:      durationEnv("CACHE_TTL", 60*time.Second),
		PresignTTL:    durationEnv("PRESIGN_TTL", 15*time.Minute),
		RateMax:       intEnv("RATE_LIMIT_MAX", 5),
		RateWindow:    durationEnv("RATE_LIMIT_WINDOW", 5*time.Minute),
		RateBan:       durationEnv("RATE_LIMIT_BAN", 15*time.Minute),
	}
	if cfg.OSSBucket == "" || cfg.AccessKeyID == "" || cfg.AccessSecret == "" {
		return cfg, fmt.Errorf("missing required OSS configuration (OSS_BUCKET, OSS_ACCESS_KEY_ID, OSS_ACCESS_KEY_SECRET)")
	}
	return cfg, nil
}

func envOr(key, fallback string) string {
	if v := strings.TrimSpace(os.Getenv(key)); v != "" {
		return v
	}
	return fallback
}

func durationEnv(key string, fallback time.Duration) time.Duration {
	if v := strings.TrimSpace(os.Getenv(key)); v != "" {
		if d, err := time.ParseDuration(v); err == nil && d > 0 {
			return d
		}
	}
	return fallback
}

func intEnv(key string, fallback int) int {
	if v := strings.TrimSpace(os.Getenv(key)); v != "" {
		if n, err := strconv.Atoi(v); err == nil && n > 0 {
			return n
		}
	}
	return fallback
}

// ipLimiter 针对单个 IP 限制短时间内的下载次数，超限后暂停该 IP 下载一段时间。
type ipLimiter struct {
	mu      sync.Mutex
	max     int
	window  time.Duration
	ban     time.Duration
	entries map[string]*ipState
	lastGC  time.Time
}

type ipState struct {
	hits     []time.Time
	bannedTo time.Time
}

func newIPLimiter(max int, window, ban time.Duration) *ipLimiter {
	return &ipLimiter{
		max:     max,
		window:  window,
		ban:     ban,
		entries: make(map[string]*ipState),
	}
}

func (l *ipLimiter) allow(ip string, now time.Time) (bool, time.Duration) {
	l.mu.Lock()
	defer l.mu.Unlock()

	if l.lastGC.IsZero() || now.Sub(l.lastGC) >= l.window {
		for k, st := range l.entries {
			if st.bannedTo.IsZero() && len(st.hits) == 0 {
				delete(l.entries, k)
				continue
			}
			if !st.bannedTo.IsZero() && now.After(st.bannedTo) && (len(st.hits) == 0 || now.Sub(st.hits[len(st.hits)-1]) >= l.window) {
				delete(l.entries, k)
			}
		}
		l.lastGC = now
	}

	st := l.entries[ip]
	if st == nil {
		st = &ipState{}
		l.entries[ip] = st
	}

	if now.Before(st.bannedTo) {
		return false, st.bannedTo.Sub(now)
	}
	if !st.bannedTo.IsZero() {
		st.bannedTo = time.Time{}
		st.hits = nil
	}

	cutoff := now.Add(-l.window)
	kept := st.hits[:0]
	for _, ts := range st.hits {
		if ts.After(cutoff) {
			kept = append(kept, ts)
		}
	}
	st.hits = append(kept, now)

	if len(st.hits) > l.max {
		st.bannedTo = now.Add(l.ban)
		st.hits = nil
		return false, l.ban
	}
	return true, 0
}

type manifestPlatform struct {
	URL       string `json:"url"`
	Signature string `json:"signature"`
}

type updateManifest struct {
	Version   string                      `json:"version"`
	PubDate   string                      `json:"pub_date,omitempty"`
	Notes     string                      `json:"notes,omitempty"`
	Platforms map[string]manifestPlatform `json:"platforms"`
}

type server struct {
	cfg        Config
	httpClient *http.Client
	limiter    *ipLimiter
	now        func() time.Time

	cacheMu    sync.Mutex
	cachedBody []byte
	cachedAt   time.Time
}

func newServer(cfg Config) *server {
	return &server{
		cfg:        cfg,
		httpClient: &http.Client{Timeout: 10 * time.Second},
		limiter:    newIPLimiter(cfg.RateMax, cfg.RateWindow, cfg.RateBan),
		now:        time.Now,
	}
}

func (s *server) objectKey(name string) string {
	if s.cfg.OSSPrefix == "" {
		return name
	}
	return s.cfg.OSSPrefix + "/" + name
}

func signOSSV1(secret, stringToSign string) string {
	mac := hmac.New(sha1.New, []byte(secret))
	_, _ = mac.Write([]byte(stringToSign))
	return base64.StdEncoding.EncodeToString(mac.Sum(nil))
}

func (s *server) presignDownloadURL(objectKey string, expires time.Time) string {
	exp := strconv.FormatInt(expires.Unix(), 10)
	resource := fmt.Sprintf("/%s/%s", s.cfg.OSSBucket, objectKey)
	stringToSign := fmt.Sprintf("GET\n\n\n%s\n%s", exp, resource)
	sig := signOSSV1(s.cfg.AccessSecret, stringToSign)

	q := url.Values{}
	q.Set("OSSAccessKeyId", s.cfg.AccessKeyID)
	q.Set("Expires", exp)
	q.Set("Signature", sig)
	return fmt.Sprintf("https://%s.%s/%s?%s", s.cfg.OSSBucket, s.cfg.OSSEndpoint, objectKey, q.Encode())
}

func (s *server) fetchManifest() ([]byte, error) {
	now := s.now()
	s.cacheMu.Lock()
	if len(s.cachedBody) > 0 && now.Sub(s.cachedAt) < s.cfg.CacheTTL {
		body := append([]byte(nil), s.cachedBody...)
		s.cacheMu.Unlock()
		return body, nil
	}
	s.cacheMu.Unlock()

	key := s.objectKey("latest.json")
	dateHeader := now.UTC().Format(http.TimeFormat)
	resource := fmt.Sprintf("/%s/%s", s.cfg.OSSBucket, key)
	stringToSign := fmt.Sprintf("GET\n\n\n%s\n%s", dateHeader, resource)
	sig := signOSSV1(s.cfg.AccessSecret, stringToSign)

	endpointURL := fmt.Sprintf("https://%s.%s/%s", s.cfg.OSSBucket, s.cfg.OSSEndpoint, key)
	req, err := http.NewRequest(http.MethodGet, endpointURL, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Date", dateHeader)
	req.Header.Set("Authorization", fmt.Sprintf("OSS %s:%s", s.cfg.AccessKeyID, sig))

	resp, err := s.httpClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()

	raw, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return nil, err
	}
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("oss returned HTTP %d: %s", resp.StatusCode, strings.TrimSpace(string(raw)))
	}

	var manifest updateManifest
	if err := json.Unmarshal(raw, &manifest); err != nil {
		return nil, fmt.Errorf("invalid latest.json: %w", err)
	}
	if plat, ok := manifest.Platforms["windows-x86_64"]; ok {
		expectedName := fmt.Sprintf("poe2-realtime-filter-windows-x64-v%s-setup.exe", manifest.Version)
		if validInstallerName.MatchString(expectedName) {
			plat.URL = fmt.Sprintf("%s/download/%s", s.cfg.PublicBaseURL, expectedName)
			manifest.Platforms["windows-x86_64"] = plat
		}
	}
	rewritten, err := json.Marshal(manifest)
	if err != nil {
		return nil, err
	}

	s.cacheMu.Lock()
	s.cachedBody = rewritten
	s.cachedAt = now
	s.cacheMu.Unlock()
	return rewritten, nil
}

func clientIP(r *http.Request) string {
	if cf := strings.TrimSpace(r.Header.Get("CF-Connecting-IP")); cf != "" {
		if ip := net.ParseIP(cf); ip != nil {
			return ip.String()
		}
	}
	if xff := strings.TrimSpace(r.Header.Get("X-Forwarded-For")); xff != "" {
		for _, part := range strings.Split(xff, ",") {
			if ip := net.ParseIP(strings.TrimSpace(part)); ip != nil {
				return ip.String()
			}
		}
	}
	if xri := strings.TrimSpace(r.Header.Get("X-Real-IP")); xri != "" {
		if ip := net.ParseIP(xri); ip != nil {
			return ip.String()
		}
	}
	host, _, err := net.SplitHostPort(strings.TrimSpace(r.RemoteAddr))
	if err == nil && host != "" {
		return host
	}
	return r.RemoteAddr
}

func (s *server) routes() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("ok\n"))
	})
	mux.HandleFunc("GET /latest.json", func(w http.ResponseWriter, r *http.Request) {
		body, err := s.fetchManifest()
		if err != nil {
			log.Printf("fetch latest.json error: %v", err)
			http.Error(w, "failed to load update manifest", http.StatusBadGateway)
			return
		}
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write(body)
	})
	mux.HandleFunc("GET /download/", func(w http.ResponseWriter, r *http.Request) {
		name := strings.TrimPrefix(r.URL.Path, "/download/")
		if !validInstallerName.MatchString(name) {
			http.NotFound(w, r)
			return
		}
		ip := clientIP(r)
		allowed, retryAfter := s.limiter.allow(ip, s.now())
		if !allowed {
			secs := int(retryAfter.Seconds())
			if secs < 1 {
				secs = 1
			}
			w.Header().Set("Retry-After", strconv.Itoa(secs))
			w.Header().Set("Cache-Control", "no-store")
			http.Error(w, "too many downloads from this IP, please try again later", http.StatusTooManyRequests)
			return
		}
		signed := s.presignDownloadURL(s.objectKey(name), s.now().Add(s.cfg.PresignTTL))
		w.Header().Set("Cache-Control", "no-store")
		http.Redirect(w, r, signed, http.StatusFound)
	})
	return mux
}

func main() {
	cfg, err := loadConfig()
	if err != nil {
		log.Fatal(err)
	}
	srv := newServer(cfg)
	log.Printf("poe2-filter download server listening on :%s (bucket=%s prefix=%s)", cfg.Port, cfg.OSSBucket, cfg.OSSPrefix)
	if err := http.ListenAndServe(":"+cfg.Port, srv.routes()); err != nil {
		log.Fatal(err)
	}
}
