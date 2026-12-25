package main

import (
	_ "embed"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"time"
)

//go:embed admin_ui.html
var adminUIHTML []byte

type adminChannelInfo struct {
	Channel         string    `json:"channel"`
	Available       bool      `json:"available"`
	Version         string    `json:"version,omitempty"`
	PubDate         string    `json:"pubDate,omitempty"`
	Notes           string    `json:"notes,omitempty"`
	FetchedAt       time.Time `json:"fetchedAt,omitempty"`
	NewerThanStable bool      `json:"newerThanStable"`
	Error           string    `json:"error,omitempty"`
}

type adminStateResponse struct {
	User                *adminUser                  `json:"user"`
	AuthModes           map[string]bool             `json:"authModes"`
	GrafanaDashboardURL string                      `json:"grafanaDashboardUrl"`
	Rollout             RolloutConfig               `json:"rollout"`
	Channels            map[string]adminChannelInfo `json:"channels"`
	Stats               adminStats                  `json:"stats"`
}

func (s *server) registerAdminRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /admin/login", s.auth.handleLogin)
	mux.HandleFunc("GET /api/auth/callback", s.auth.handleCallback)
	mux.HandleFunc("POST /admin/logout", s.auth.handleLogout)

	mux.HandleFunc("GET /admin", s.auth.requireAuth(false, func(w http.ResponseWriter, _ *http.Request, _ *adminUser) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write(adminUIHTML)
	}))
	mux.HandleFunc("GET /admin/", s.auth.requireAuth(false, func(w http.ResponseWriter, r *http.Request, _ *adminUser) {
		http.Redirect(w, r, "/admin", http.StatusFound)
	}))

	mux.HandleFunc("GET /admin/api/state", s.auth.requireAuth(true, func(w http.ResponseWriter, _ *http.Request, user *adminUser) {
		resp := s.buildAdminState(user, false)
		writeJSON(w, http.StatusOK, resp)
	}))

	mux.HandleFunc("POST /admin/api/cache/refresh", s.auth.requireAuth(true, func(w http.ResponseWriter, _ *http.Request, user *adminUser) {
		resp := s.buildAdminState(user, true)
		writeJSON(w, http.StatusOK, resp)
	}))

	mux.HandleFunc("GET /admin/api/stats", s.auth.requireAuth(true, func(w http.ResponseWriter, _ *http.Request, _ *adminUser) {
		writeJSON(w, http.StatusOK, s.metrics.statsSnapshot(s.limiter.activeBanned(s.now())))
	}))

	mux.HandleFunc("PUT /admin/api/rollout", s.auth.requireAuth(true, func(w http.ResponseWriter, r *http.Request, user *adminUser) {
		body, err := io.ReadAll(io.LimitReader(r.Body, 1<<20))
		if err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "failed to read request body"})
			return
		}
		var payload RolloutConfig
		if err := json.Unmarshal(body, &payload); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid JSON payload: " + err.Error()})
			return
		}
		if _, err := s.rollout.update(payload, s.now()); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
			return
		}
		resp := s.buildAdminState(user, false)
		writeJSON(w, http.StatusOK, resp)
	}))

	mux.HandleFunc("GET /admin/api/simulate", s.auth.requireAuth(true, func(w http.ResponseWriter, r *http.Request, _ *adminUser) {
		clientID := strings.TrimSpace(r.URL.Query().Get("clientId"))
		stable, prereleases := s.loadAdminManifests(false)
		decision := s.rollout.selectManifest(clientID, stable, prereleases)
		version := ""
		if decision.Manifest != nil && decision.Manifest.Available {
			version = decision.Manifest.Manifest.Version
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"clientId": clientID,
			"channel":  decision.Channel,
			"version":  version,
			"reason":   decision.Reason,
			"bucket":   decision.Bucket,
		})
	}))
}

func (s *server) loadAdminManifests(force bool) (*cachedManifest, map[string]*cachedManifest) {
	stable, _, _ := s.fetchChannelManifest("stable", force)
	prereleases := make(map[string]*cachedManifest, len(prereleaseChannels))
	for _, ch := range prereleaseChannels {
		m, _, err := s.fetchChannelManifest(ch, force)
		if err == nil {
			prereleases[ch] = m
		}
	}
	return stable, prereleases
}

func (s *server) buildAdminState(user *adminUser, forceRefresh bool) adminStateResponse {
	channels := make(map[string]adminChannelInfo, len(prereleaseChannels)+1)

	stable, _, stableErr := s.fetchChannelManifest("stable", forceRefresh)
	stableInfo := adminChannelInfo{Channel: "stable"}
	stableVersion := ""
	if stableErr != nil {
		stableInfo.Error = stableErr.Error()
	} else if stable != nil && stable.Available {
		stableInfo.Available = true
		stableInfo.Version = stable.Manifest.Version
		stableInfo.PubDate = stable.Manifest.PubDate
		stableInfo.Notes = stable.Manifest.Notes
		stableInfo.FetchedAt = stable.FetchedAt
		stableInfo.NewerThanStable = true
		stableVersion = stable.Manifest.Version
	}
	channels["stable"] = stableInfo

	for _, ch := range prereleaseChannels {
		m, _, err := s.fetchChannelManifest(ch, forceRefresh)
		info := adminChannelInfo{Channel: ch}
		if err != nil {
			info.Error = err.Error()
		} else if m != nil && m.Available {
			info.Available = true
			info.Version = m.Manifest.Version
			info.PubDate = m.Manifest.PubDate
			info.Notes = m.Manifest.Notes
			info.FetchedAt = m.FetchedAt
			if stableVersion == "" || isNewerSemver(m.Manifest.Version, stableVersion) {
				info.NewerThanStable = true
			}
		}
		channels[ch] = info
	}

	return adminStateResponse{
		User: user,
		AuthModes: map[string]bool{
			"oidc":  s.auth.oidcEnabled(),
			"basic": s.auth.basicEnabled(),
		},
		GrafanaDashboardURL: s.cfg.GrafanaDashboardURL,
		Rollout:             s.rollout.get(),
		Channels:            channels,
		Stats:               s.metrics.statsSnapshot(s.limiter.activeBanned(s.now())),
	}
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}
