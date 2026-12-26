package main

import (
	"context"
	"crypto/hmac"
	"crypto/sha1"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
)

var validInstallerName = regexp.MustCompile(`^poe2-realtime-filter-windows-x64-v(\d+\.\d+\.\d+(?:-(?:alpha|beta|rc)\.\d+)?)-setup\.exe$`)

type Config struct {
	Port                string
	MetricsPort         string
	MetricsMaxIPs       int
	MetricsStateFile    string
	RolloutConfigFile   string
	PublicBaseURL       string
	OSSBucket           string
	OSSEndpoint         string
	OSSPrefix           string
	AccessKeyID         string
	AccessSecret        string
	CacheTTL            time.Duration
	PresignTTL          time.Duration
	RateMax             int
	RateWindow          time.Duration
	RateBan             time.Duration
	AdminBasicUser      string
	AdminBasicPass      string
	OIDCIssuer          string
	OIDCClientID        string
	OIDCClientSecret    string
	OIDCRedirectURL     string
	OIDCAllowedUsers    string
	SessionSecret       string
	GrafanaDashboardURL string
}

func loadConfig() (Config, error) {
	metricsStateFile := strings.TrimSpace(os.Getenv("METRICS_STATE_FILE"))
	rolloutConfigFile := strings.TrimSpace(os.Getenv("ROLLOUT_CONFIG_FILE"))
	if rolloutConfigFile == "" && metricsStateFile != "" {
		rolloutConfigFile = filepath.Join(filepath.Dir(metricsStateFile), "rollout-config.json")
	}

	cfg := Config{
		Port:                envOr("PORT", "8080"),
		MetricsPort:         envWithDefault("METRICS_PORT", "9090"),
		MetricsMaxIPs:       intEnv("METRICS_MAX_IPS", defaultMetricsMaxIPs),
		MetricsStateFile:    metricsStateFile,
		RolloutConfigFile:   rolloutConfigFile,
		PublicBaseURL:       strings.TrimRight(envOr("PUBLIC_BASE_URL", "https://poe2-filter.qaer.io"), "/"),
		OSSBucket:           strings.TrimSpace(os.Getenv("OSS_BUCKET")),
		OSSEndpoint:         strings.TrimSpace(envOr("OSS_ENDPOINT", "oss-cn-beijing.aliyuncs.com")),
		OSSPrefix:           strings.Trim(envOr("OSS_PREFIX", "app/poe2-realtime-filter"), "/"),
		AccessKeyID:         strings.TrimSpace(os.Getenv("OSS_ACCESS_KEY_ID")),
		AccessSecret:        strings.TrimSpace(os.Getenv("OSS_ACCESS_KEY_SECRET")),
		CacheTTL:            durationEnv("CACHE_TTL", 60*time.Second),
		PresignTTL:          durationEnv("PRESIGN_TTL", 15*time.Minute),
		RateMax:             intEnv("RATE_LIMIT_MAX", 5),
		RateWindow:          durationEnv("RATE_LIMIT_WINDOW", 5*time.Minute),
		RateBan:             durationEnv("RATE_LIMIT_BAN", 15*time.Minute),
		AdminBasicUser:      strings.TrimSpace(os.Getenv("ADMIN_BASIC_USER")),
		AdminBasicPass:      os.Getenv("ADMIN_BASIC_PASS"),
		OIDCIssuer:          strings.TrimSpace(os.Getenv("OIDC_ISSUER")),
		OIDCClientID:        strings.TrimSpace(os.Getenv("OIDC_CLIENT_ID")),
		OIDCClientSecret:    strings.TrimSpace(os.Getenv("OIDC_CLIENT_SECRET")),
		OIDCRedirectURL:     strings.TrimSpace(os.Getenv("OIDC_REDIRECT_URL")),
		OIDCAllowedUsers:    strings.TrimSpace(os.Getenv("OIDC_ALLOWED_USERS")),
		SessionSecret:       strings.TrimSpace(os.Getenv("SESSION_SECRET")),
		GrafanaDashboardURL: strings.TrimSpace(os.Getenv("GRAFANA_DASHBOARD_URL")),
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

func envWithDefault(key, fallback string) string {
	v, ok := os.LookupEnv(key)
	if !ok {
		return fallback
	}
	return strings.TrimSpace(v)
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

func (l *ipLimiter) activeBanned(now time.Time) int {
	l.mu.Lock()
	defer l.mu.Unlock()
	count := 0
	for _, st := range l.entries {
		if now.Before(st.bannedTo) {
			count++
		}
	}
	return count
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

type cachedManifest struct {
	Channel   string
	Available bool
	Manifest  updateManifest
	Body      []byte
	FetchedAt time.Time
}

type server struct {
	cfg        Config
	httpClient *http.Client
	limiter    *ipLimiter
	metrics    *metricsStore
	rollout    *rolloutStore
	auth       *adminAuth
	now        func() time.Time

	cacheMu   sync.Mutex
	manifests map[string]*cachedManifest
}

func newServer(cfg Config) *server {
	nowFn := time.Now
	client := &http.Client{Timeout: 10 * time.Second}
	srv := &server{
		cfg:        cfg,
		httpClient: client,
		limiter:    newIPLimiter(cfg.RateMax, cfg.RateWindow, cfg.RateBan),
		metrics:    newMetricsStore(cfg.MetricsMaxIPs, cfg.MetricsStateFile, nowFn()),
		rollout:    newRolloutStore(cfg.RolloutConfigFile),
		now:        nowFn,
		manifests:  make(map[string]*cachedManifest),
	}
	srv.auth = newAdminAuth(cfg, client, func() time.Time { return srv.now() })
	return srv
}

func (s *server) objectKey(name string) string {
	if s.cfg.OSSPrefix == "" {
		return name
	}
	return s.cfg.OSSPrefix + "/" + name
}

func channelManifestObject(channel string) string {
	if channel == "stable" || channel == "" {
		return "latest.json"
	}
	return "channels/" + channel + ".json"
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

func cloneCachedManifest(src *cachedManifest) *cachedManifest {
	if src == nil {
		return nil
	}
	cp := *src
	cp.Body = append([]byte(nil), src.Body...)
	return &cp
}

func (s *server) fetchChannelManifest(channel string, force bool) (*cachedManifest, bool, error) {
	now := s.now()
	if !force {
		s.cacheMu.Lock()
		if cached, ok := s.manifests[channel]; ok && now.Sub(cached.FetchedAt) < s.cfg.CacheTTL {
			cp := cloneCachedManifest(cached)
			s.cacheMu.Unlock()
			return cp, true, nil
		}
		s.cacheMu.Unlock()
	}

	key := s.objectKey(channelManifestObject(channel))
	dateHeader := now.UTC().Format(http.TimeFormat)
	resource := fmt.Sprintf("/%s/%s", s.cfg.OSSBucket, key)
	stringToSign := fmt.Sprintf("GET\n\n\n%s\n%s", dateHeader, resource)
	sig := signOSSV1(s.cfg.AccessSecret, stringToSign)

	endpointURL := fmt.Sprintf("https://%s.%s/%s", s.cfg.OSSBucket, s.cfg.OSSEndpoint, key)
	req, err := http.NewRequest(http.MethodGet, endpointURL, nil)
	if err != nil {
		return nil, false, err
	}
	req.Header.Set("Date", dateHeader)
	req.Header.Set("Authorization", fmt.Sprintf("OSS %s:%s", s.cfg.AccessKeyID, sig))

	resp, err := s.httpClient.Do(req)
	if err != nil {
		return nil, false, err
	}
	defer resp.Body.Close()

	raw, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return nil, false, err
	}

	// 测试通道在 OSS 中尚无清单（404）属于正常状态，缓存为空标记避免频繁打 OSS。
	if resp.StatusCode == http.StatusNotFound && channel != "stable" {
		empty := &cachedManifest{
			Channel:   channel,
			Available: false,
			FetchedAt: now,
		}
		s.cacheMu.Lock()
		s.manifests[channel] = empty
		s.cacheMu.Unlock()
		return cloneCachedManifest(empty), false, nil
	}
	if resp.StatusCode != http.StatusOK {
		return nil, false, fmt.Errorf("oss returned HTTP %d for %s: %s", resp.StatusCode, key, strings.TrimSpace(string(raw)))
	}

	var manifest updateManifest
	if err := json.Unmarshal(raw, &manifest); err != nil {
		return nil, false, fmt.Errorf("invalid %s: %w", key, err)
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
		return nil, false, err
	}

	entry := &cachedManifest{
		Channel:   channel,
		Available: true,
		Manifest:  manifest,
		Body:      rewritten,
		FetchedAt: now,
	}
	s.cacheMu.Lock()
	s.manifests[channel] = entry
	s.cacheMu.Unlock()
	return cloneCachedManifest(entry), false, nil
}

func (s *server) loadAllChannelManifests(force bool) (*cachedManifest, map[string]*cachedManifest, bool, error) {
	stable, stableHit, err := s.fetchChannelManifest("stable", force)
	if err != nil {
		return nil, nil, false, err
	}
	prereleases := make(map[string]*cachedManifest, len(prereleaseChannels))
	cfg := s.rollout.get()
	for _, ch := range prereleaseChannels {
		// 非强制刷新时，只有已开启灰度的通道才会在 /latest.json 路径上按需拉取 OSS，减少无效 OSS 请求。
		if !force && !cfg.Channels[ch].Enabled {
			continue
		}
		m, _, chErr := s.fetchChannelManifest(ch, force)
		if chErr != nil {
			log.Printf("fetch %s channel manifest warning: %v", ch, chErr)
			continue
		}
		prereleases[ch] = m
	}
	return stable, prereleases, stableHit, nil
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
		ip := clientIP(r)
		clientID := strings.TrimSpace(r.Header.Get("X-Client-Id"))
		stable, prereleases, hit, err := s.loadAllChannelManifests(false)
		if err != nil {
			s.metrics.recordManifest(ip, clientID, "error", "miss", "", "")
			log.Printf("fetch latest.json error: %v", err)
			http.Error(w, "failed to load update manifest", http.StatusBadGateway)
			return
		}
		decision := s.rollout.selectManifest(clientID, stable, prereleases)
		selected := decision.Manifest
		if selected == nil || !selected.Available {
			selected = stable
			decision.Channel = "stable"
		}
		cacheLabel := "miss"
		if hit {
			cacheLabel = "hit"
		}
		s.metrics.recordManifest(ip, clientID, "ok", cacheLabel, decision.Channel, selected.Manifest.Version)
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("X-Update-Channel", decision.Channel)
		w.Header().Set("X-Update-Version", selected.Manifest.Version)
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write(selected.Body)
	})
	mux.HandleFunc("GET /download/", func(w http.ResponseWriter, r *http.Request) {
		ip := clientIP(r)
		name := strings.TrimPrefix(r.URL.Path, "/download/")
		matches := validInstallerName.FindStringSubmatch(name)
		if matches == nil {
			s.metrics.recordDownload(ip, "unknown", "invalid")
			http.NotFound(w, r)
			return
		}
		version := matches[1]
		allowed, retryAfter := s.limiter.allow(ip, s.now())
		if !allowed {
			s.metrics.recordDownload(ip, version, "rate_limited")
			log.Printf("download ip=%s version=%s status=rate_limited ua=%q", ip, version, r.UserAgent())
			secs := int(retryAfter.Seconds())
			if secs < 1 {
				secs = 1
			}
			w.Header().Set("Retry-After", strconv.Itoa(secs))
			w.Header().Set("Cache-Control", "no-store")
			http.Error(w, "too many downloads from this IP, please try again later", http.StatusTooManyRequests)
			return
		}
		s.metrics.recordDownload(ip, version, "ok")
		log.Printf("download ip=%s version=%s status=ok ua=%q", ip, version, r.UserAgent())
		signed := s.presignDownloadURL(s.objectKey(name), s.now().Add(s.cfg.PresignTTL))
		w.Header().Set("Cache-Control", "no-store")
		http.Redirect(w, r, signed, http.StatusFound)
	})

	s.registerAdminRoutes(mux)
	return mux
}

func (s *server) metricsRoutes() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("ok\n"))
	})
	mux.HandleFunc("GET /metrics", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/plain; version=0.0.4; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store")
		w.WriteHeader(http.StatusOK)
		s.metrics.writePrometheus(w, s.limiter.activeBanned(s.now()), s.rollout.effectivePercentages())
	})
	return mux
}

func main() {
	cfg, err := loadConfig()
	if err != nil {
		log.Fatal(err)
	}
	srv := newServer(cfg)
	if err := srv.metrics.load(); err != nil {
		log.Printf("load metrics state (%s) warning: %v", cfg.MetricsStateFile, err)
	} else if cfg.MetricsStateFile != "" {
		log.Printf("metrics persistence enabled (state=%s)", cfg.MetricsStateFile)
	}
	if err := srv.rollout.load(); err != nil {
		log.Printf("load rollout config (%s) warning: %v", cfg.RolloutConfigFile, err)
	} else if cfg.RolloutConfigFile != "" {
		log.Printf("rollout config persistence enabled (state=%s)", cfg.RolloutConfigFile)
	}
	log.Printf("admin auth configured: oidc=%v basic=%v", srv.auth.oidcEnabled(), srv.auth.basicEnabled())

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	srv.metrics.startAutoSave(ctx, metricsSaveFlushInterval)

	publicHTTP := &http.Server{
		Addr:    ":" + cfg.Port,
		Handler: srv.routes(),
	}
	var metricsHTTP *http.Server
	if cfg.MetricsPort != "" {
		metricsHTTP = &http.Server{
			Addr:    ":" + cfg.MetricsPort,
			Handler: srv.metricsRoutes(),
		}
		go func() {
			log.Printf("poe2-filter metrics server listening on :%s", cfg.MetricsPort)
			if err := metricsHTTP.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
				log.Printf("metrics server error: %v", err)
			}
		}()
	}

	go func() {
		log.Printf("poe2-filter download server listening on :%s (bucket=%s prefix=%s)", cfg.Port, cfg.OSSBucket, cfg.OSSPrefix)
		if err := publicHTTP.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			log.Fatalf("download server error: %v", err)
		}
	}()

	<-ctx.Done()
	log.Printf("shutting down download server...")
	shutdownCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	_ = publicHTTP.Shutdown(shutdownCtx)
	if metricsHTTP != nil {
		_ = metricsHTTP.Shutdown(shutdownCtx)
	}
	if err := srv.metrics.save(); err != nil {
		log.Printf("final metrics state flush error: %v", err)
	}
}
