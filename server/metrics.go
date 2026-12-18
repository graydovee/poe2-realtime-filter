package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
)

const (
	defaultMetricsMaxIPs     = 5000
	maxTrackedManifestIPs    = 100000
	metricsSaveFlushInterval = 10 * time.Second
)

type downloadKey struct {
	Version string `json:"version"`
	Status  string `json:"status"`
}

type ipDownloadKey struct {
	IP      string `json:"ip"`
	Version string `json:"version"`
	Status  string `json:"status"`
}

type manifestKey struct {
	Status string `json:"status"`
	Cache  string `json:"cache"`
}

type persistedDownload struct {
	Version string `json:"version"`
	Status  string `json:"status"`
	Count   uint64 `json:"count"`
}

type persistedIPDownload struct {
	IP      string `json:"ip"`
	Version string `json:"version"`
	Status  string `json:"status"`
	Count   uint64 `json:"count"`
}

type persistedManifest struct {
	Status string `json:"status"`
	Cache  string `json:"cache"`
	Count  uint64 `json:"count"`
}

type persistedMetricsState struct {
	SchemaVersion    int                   `json:"schemaVersion"`
	SavedAt          time.Time             `json:"savedAt"`
	Downloads        []persistedDownload   `json:"downloads"`
	DownloadsByIP    []persistedIPDownload `json:"downloadsByIP"`
	DownloadIPs      []string              `json:"downloadIPs"`
	ManifestRequests []persistedManifest   `json:"manifestRequests"`
	ManifestIPs      []string              `json:"manifestIPs"`
}

type metricsStore struct {
	mu        sync.Mutex
	maxIPs    int
	stateFile string
	startTime time.Time
	dirty     bool

	downloads        map[downloadKey]uint64
	downloadsByIP    map[ipDownloadKey]uint64
	trackedIPs       map[string]struct{}
	downloadIPs      map[string]struct{}
	manifestRequests map[manifestKey]uint64
	manifestIPs      map[string]struct{}
}

func newMetricsStore(maxIPs int, stateFile string, now time.Time) *metricsStore {
	if maxIPs <= 0 {
		maxIPs = defaultMetricsMaxIPs
	}
	return &metricsStore{
		maxIPs:           maxIPs,
		stateFile:        strings.TrimSpace(stateFile),
		startTime:        now,
		downloads:        make(map[downloadKey]uint64),
		downloadsByIP:    make(map[ipDownloadKey]uint64),
		trackedIPs:       make(map[string]struct{}),
		downloadIPs:      make(map[string]struct{}),
		manifestRequests: make(map[manifestKey]uint64),
		manifestIPs:      make(map[string]struct{}),
	}
}

func (m *metricsStore) load() error {
	if m.stateFile == "" {
		return nil
	}
	raw, err := os.ReadFile(m.stateFile)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil
		}
		return err
	}
	var snap persistedMetricsState
	if err := json.Unmarshal(raw, &snap); err != nil {
		return err
	}

	m.mu.Lock()
	defer m.mu.Unlock()
	for _, entry := range snap.Downloads {
		m.downloads[downloadKey{Version: entry.Version, Status: entry.Status}] = entry.Count
	}
	for _, entry := range snap.DownloadsByIP {
		m.downloadsByIP[ipDownloadKey{IP: entry.IP, Version: entry.Version, Status: entry.Status}] = entry.Count
		if entry.IP != "" && entry.IP != "other" {
			m.trackedIPs[entry.IP] = struct{}{}
		}
	}
	for _, ip := range snap.DownloadIPs {
		if ip != "" {
			m.downloadIPs[ip] = struct{}{}
		}
	}
	for _, entry := range snap.ManifestRequests {
		m.manifestRequests[manifestKey{Status: entry.Status, Cache: entry.Cache}] = entry.Count
	}
	for _, ip := range snap.ManifestIPs {
		if ip != "" && len(m.manifestIPs) < maxTrackedManifestIPs {
			m.manifestIPs[ip] = struct{}{}
		}
	}
	m.dirty = false
	return nil
}

func (m *metricsStore) save() error {
	if m.stateFile == "" {
		return nil
	}
	m.mu.Lock()
	if !m.dirty {
		m.mu.Unlock()
		return nil
	}
	snap := persistedMetricsState{
		SchemaVersion:    1,
		SavedAt:          time.Now().UTC(),
		Downloads:        make([]persistedDownload, 0, len(m.downloads)),
		DownloadsByIP:    make([]persistedIPDownload, 0, len(m.downloadsByIP)),
		DownloadIPs:      make([]string, 0, len(m.downloadIPs)),
		ManifestRequests: make([]persistedManifest, 0, len(m.manifestRequests)),
		ManifestIPs:      make([]string, 0, len(m.manifestIPs)),
	}
	for k, v := range m.downloads {
		snap.Downloads = append(snap.Downloads, persistedDownload{Version: k.Version, Status: k.Status, Count: v})
	}
	for k, v := range m.downloadsByIP {
		snap.DownloadsByIP = append(snap.DownloadsByIP, persistedIPDownload{IP: k.IP, Version: k.Version, Status: k.Status, Count: v})
	}
	for ip := range m.downloadIPs {
		snap.DownloadIPs = append(snap.DownloadIPs, ip)
	}
	for k, v := range m.manifestRequests {
		snap.ManifestRequests = append(snap.ManifestRequests, persistedManifest{Status: k.Status, Cache: k.Cache, Count: v})
	}
	for ip := range m.manifestIPs {
		snap.ManifestIPs = append(snap.ManifestIPs, ip)
	}
	m.dirty = false
	m.mu.Unlock()

	data, err := json.Marshal(snap)
	if err != nil {
		m.markDirty()
		return err
	}
	dir := filepath.Dir(m.stateFile)
	if dir != "" && dir != "." {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			m.markDirty()
			return err
		}
	}
	tmp := m.stateFile + ".tmp"
	if err := os.WriteFile(tmp, data, 0o644); err != nil {
		m.markDirty()
		return err
	}
	if err := os.Rename(tmp, m.stateFile); err != nil {
		_ = os.Remove(tmp)
		m.markDirty()
		return err
	}
	return nil
}

func (m *metricsStore) markDirty() {
	m.mu.Lock()
	m.dirty = true
	m.mu.Unlock()
}

func (m *metricsStore) startAutoSave(ctx context.Context, interval time.Duration) {
	if m.stateFile == "" || interval <= 0 {
		return
	}
	ticker := time.NewTicker(interval)
	go func() {
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				if err := m.save(); err != nil {
					log.Printf("persist metrics state error: %v", err)
				}
			}
		}
	}()
}

func (m *metricsStore) recordDownload(ip, version, status string) {
	if version == "" {
		version = "unknown"
	}
	m.mu.Lock()
	defer m.mu.Unlock()

	m.downloads[downloadKey{Version: version, Status: status}]++
	if status != "invalid" && ip != "" {
		labelIP := ip
		if _, ok := m.trackedIPs[ip]; !ok {
			if len(m.trackedIPs) >= m.maxIPs {
				labelIP = "other"
			} else {
				m.trackedIPs[ip] = struct{}{}
			}
		}
		m.downloadsByIP[ipDownloadKey{IP: labelIP, Version: version, Status: status}]++
		if status == "ok" && len(m.downloadIPs) < maxTrackedManifestIPs {
			m.downloadIPs[ip] = struct{}{}
		}
	}
	m.dirty = true
}

func (m *metricsStore) recordManifest(ip, status, cache string) {
	m.mu.Lock()
	defer m.mu.Unlock()

	m.manifestRequests[manifestKey{Status: status, Cache: cache}]++
	if ip != "" && len(m.manifestIPs) < maxTrackedManifestIPs {
		m.manifestIPs[ip] = struct{}{}
	}
	m.dirty = true
}

func escapePromLabel(v string) string {
	v = strings.ReplaceAll(v, `\`, `\\`)
	v = strings.ReplaceAll(v, "\n", `\n`)
	v = strings.ReplaceAll(v, `"`, `\"`)
	return v
}

func (m *metricsStore) writePrometheus(w io.Writer, activeBanned int) {
	m.mu.Lock()
	downloads := make([]persistedDownload, 0, len(m.downloads))
	for k, v := range m.downloads {
		downloads = append(downloads, persistedDownload{Version: k.Version, Status: k.Status, Count: v})
	}
	downloadsByIP := make([]persistedIPDownload, 0, len(m.downloadsByIP))
	for k, v := range m.downloadsByIP {
		downloadsByIP = append(downloadsByIP, persistedIPDownload{IP: k.IP, Version: k.Version, Status: k.Status, Count: v})
	}
	manifestReqs := make([]persistedManifest, 0, len(m.manifestRequests))
	for k, v := range m.manifestRequests {
		manifestReqs = append(manifestReqs, persistedManifest{Status: k.Status, Cache: k.Cache, Count: v})
	}
	uniqueDownloadIPs := len(m.downloadIPs)
	uniqueManifestIPs := len(m.manifestIPs)
	startUnix := m.startTime.Unix()
	m.mu.Unlock()

	sort.Slice(downloads, func(i, j int) bool {
		if downloads[i].Version != downloads[j].Version {
			return downloads[i].Version < downloads[j].Version
		}
		return downloads[i].Status < downloads[j].Status
	})
	sort.Slice(downloadsByIP, func(i, j int) bool {
		if downloadsByIP[i].IP != downloadsByIP[j].IP {
			return downloadsByIP[i].IP < downloadsByIP[j].IP
		}
		if downloadsByIP[i].Version != downloadsByIP[j].Version {
			return downloadsByIP[i].Version < downloadsByIP[j].Version
		}
		return downloadsByIP[i].Status < downloadsByIP[j].Status
	})
	sort.Slice(manifestReqs, func(i, j int) bool {
		if manifestReqs[i].Status != manifestReqs[j].Status {
			return manifestReqs[i].Status < manifestReqs[j].Status
		}
		return manifestReqs[i].Cache < manifestReqs[j].Cache
	})

	fmt.Fprintln(w, "# HELP poe2_filter_downloads_total Total installer download requests by version and status.")
	fmt.Fprintln(w, "# TYPE poe2_filter_downloads_total counter")
	for _, entry := range downloads {
		fmt.Fprintf(w, "poe2_filter_downloads_total{version=\"%s\",status=\"%s\"} %d\n",
			escapePromLabel(entry.Version), escapePromLabel(entry.Status), entry.Count)
	}

	fmt.Fprintln(w, "# HELP poe2_filter_downloads_by_ip_total Total installer download requests by client IP, version, and status.")
	fmt.Fprintln(w, "# TYPE poe2_filter_downloads_by_ip_total counter")
	for _, entry := range downloadsByIP {
		fmt.Fprintf(w, "poe2_filter_downloads_by_ip_total{ip=\"%s\",version=\"%s\",status=\"%s\"} %d\n",
			escapePromLabel(entry.IP), escapePromLabel(entry.Version), escapePromLabel(entry.Status), entry.Count)
	}

	fmt.Fprintln(w, "# HELP poe2_filter_download_unique_ips Total distinct client IPs with successful installer downloads.")
	fmt.Fprintln(w, "# TYPE poe2_filter_download_unique_ips gauge")
	fmt.Fprintf(w, "poe2_filter_download_unique_ips %d\n", uniqueDownloadIPs)

	fmt.Fprintln(w, "# HELP poe2_filter_rate_limited_ips Current number of IPs temporarily banned by rate limiting.")
	fmt.Fprintln(w, "# TYPE poe2_filter_rate_limited_ips gauge")
	fmt.Fprintf(w, "poe2_filter_rate_limited_ips %d\n", activeBanned)

	fmt.Fprintln(w, "# HELP poe2_filter_manifest_requests_total Total /latest.json update check requests by status and cache outcome.")
	fmt.Fprintln(w, "# TYPE poe2_filter_manifest_requests_total counter")
	for _, entry := range manifestReqs {
		fmt.Fprintf(w, "poe2_filter_manifest_requests_total{status=\"%s\",cache=\"%s\"} %d\n",
			escapePromLabel(entry.Status), escapePromLabel(entry.Cache), entry.Count)
	}

	fmt.Fprintln(w, "# HELP poe2_filter_manifest_unique_ips Total distinct client IPs requesting /latest.json.")
	fmt.Fprintln(w, "# TYPE poe2_filter_manifest_unique_ips gauge")
	fmt.Fprintf(w, "poe2_filter_manifest_unique_ips %d\n", uniqueManifestIPs)

	fmt.Fprintln(w, "# HELP poe2_filter_process_start_time_seconds Start time of the download server process since unix epoch in seconds.")
	fmt.Fprintln(w, "# TYPE poe2_filter_process_start_time_seconds gauge")
	fmt.Fprintf(w, "poe2_filter_process_start_time_seconds %d\n", startUnix)
}
