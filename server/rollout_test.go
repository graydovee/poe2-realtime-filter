package main

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestSemverComparisonAndInstallerRegex(t *testing.T) {
	order := []string{
		"0.7.6",
		"0.7.7-alpha.1",
		"0.7.7-alpha.2",
		"0.7.7-beta.1",
		"0.7.7-rc.1",
		"0.7.7",
		"0.8.0-alpha.1",
	}
	for i := 0; i < len(order)-1; i++ {
		if !isNewerSemver(order[i+1], order[i]) {
			t.Fatalf("expected %s > %s", order[i+1], order[i])
		}
		if isNewerSemver(order[i], order[i+1]) {
			t.Fatalf("expected %s not > %s", order[i], order[i+1])
		}
	}

	validNames := []string{
		"poe2-realtime-filter-windows-x64-v0.7.6-setup.exe",
		"poe2-realtime-filter-windows-x64-v0.7.7-alpha.1-setup.exe",
		"poe2-realtime-filter-windows-x64-v0.7.7-beta.2-setup.exe",
		"poe2-realtime-filter-windows-x64-v0.7.7-rc.10-setup.exe",
	}
	for _, name := range validNames {
		if !validInstallerName.MatchString(name) {
			t.Fatalf("expected installer name to match: %s", name)
		}
	}
	invalidNames := []string{
		"poe2-realtime-filter-windows-x64-v0.7.7.beta.1-setup.exe",
		"poe2-realtime-filter-windows-x64-v0.7.7-nightly.1-setup.exe",
		"../poe2-realtime-filter-windows-x64-v0.7.7-setup.exe",
	}
	for _, name := range invalidNames {
		if validInstallerName.MatchString(name) {
			t.Fatalf("expected installer name to be rejected: %s", name)
		}
	}
}

func makeCached(channel, version string, now time.Time) *cachedManifest {
	m := updateManifest{
		Version: version,
		Platforms: map[string]manifestPlatform{
			"windows-x86_64": {
				URL:       fmt.Sprintf("https://poe2-filter.qaer.io/download/poe2-realtime-filter-windows-x64-v%s-setup.exe", version),
				Signature: "sig-" + version,
			},
		},
	}
	body, _ := json.Marshal(m)
	return &cachedManifest{
		Channel:   channel,
		Available: true,
		Manifest:  m,
		Body:      body,
		FetchedAt: now,
	}
}

func TestRolloutSelectionPersistenceAndHeaders(t *testing.T) {
	now := time.Unix(1700000000, 0).UTC()
	rolloutFile := filepath.Join(t.TempDir(), "rollout-config.json")
	cfg := testConfig()
	cfg.RolloutConfigFile = rolloutFile
	srv := newServer(cfg)
	srv.now = func() time.Time { return now }

	srv.manifests["stable"] = makeCached("stable", "0.7.6", now)
	srv.manifests["beta"] = makeCached("beta", "0.7.7-beta.1", now)
	srv.manifests["alpha"] = makeCached("alpha", "0.7.6-alpha.1", now) // 落后于正式版 0.7.6

	clientUUID := "550e8400-e29b-41d4-a716-446655440000"
	handler := srv.routes()

	// 1. 默认未开启灰度，带 UUID 也推正式版
	req := httptest.NewRequest(http.MethodGet, "/latest.json", nil)
	req.Header.Set("X-Client-Id", clientUUID)
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK || rec.Header().Get("X-Update-Channel") != "stable" || rec.Header().Get("X-Update-Version") != "0.7.6" {
		t.Fatalf("expected stable 0.7.6 by default, got code=%d ch=%s ver=%s", rec.Code, rec.Header().Get("X-Update-Channel"), rec.Header().Get("X-Update-Version"))
	}

	// 2. 开启 beta（0% + 白名单）和 alpha（100% 但落后正式版），白名单 UUID 命中 beta
	_, err := srv.rollout.update(RolloutConfig{
		Channels: map[string]ChannelRollout{
			"beta":  {Enabled: true, Percentage: 0, Whitelist: []string{strings.ToUpper(clientUUID)}},
			"alpha": {Enabled: true, Percentage: 100},
		},
	}, now)
	if err != nil {
		t.Fatalf("update rollout failed: %v", err)
	}

	req = httptest.NewRequest(http.MethodGet, "/latest.json", nil)
	req.Header.Set("X-Client-Id", clientUUID)
	rec = httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Header().Get("X-Update-Channel") != "beta" || rec.Header().Get("X-Update-Version") != "0.7.7-beta.1" {
		t.Fatalf("expected whitelisted UUID to get beta, got ch=%s ver=%s", rec.Header().Get("X-Update-Channel"), rec.Header().Get("X-Update-Version"))
	}

	// 3. 无 UUID 的老客户端依然只收正式版
	reqNoUUID := httptest.NewRequest(http.MethodGet, "/latest.json", nil)
	recNoUUID := httptest.NewRecorder()
	handler.ServeHTTP(recNoUUID, reqNoUUID)
	if recNoUUID.Header().Get("X-Update-Channel") != "stable" {
		t.Fatalf("expected client without UUID to stay on stable, got %s", recNoUUID.Header().Get("X-Update-Channel"))
	}

	// 4. 其它非白名单 UUID 在 beta=0% 且 alpha 落后于正式版时，依然走正式版
	otherUUID := "11111111-2222-4333-8444-555555555555"
	reqOther := httptest.NewRequest(http.MethodGet, "/latest.json", nil)
	reqOther.Header.Set("X-Client-Id", otherUUID)
	recOther := httptest.NewRecorder()
	handler.ServeHTTP(recOther, reqOther)
	if recOther.Header().Get("X-Update-Channel") != "stable" {
		t.Fatalf("expected non-whitelisted UUID to get stable, got %s", recOther.Header().Get("X-Update-Channel"))
	}

	// 5. 重启后从 rolloutFile 恢复配置
	restarted := newServer(cfg)
	if err := restarted.rollout.load(); err != nil {
		t.Fatalf("reload rollout config failed: %v", err)
	}
	got := restarted.rollout.get()
	if !got.Channels["beta"].Enabled || len(got.Channels["beta"].Whitelist) != 1 || got.Channels["beta"].Whitelist[0] != clientUUID {
		t.Fatalf("unexpected reloaded rollout config: %+v", got.Channels["beta"])
	}

	// 6. Prometheus 指标包含新指标
	mRec := httptest.NewRecorder()
	srv.metricsRoutes().ServeHTTP(mRec, httptest.NewRequest(http.MethodGet, "/metrics", nil))
	mBody := mRec.Body.String()
	for _, want := range []string{
		`poe2_filter_manifest_unique_clients 2`,
		`poe2_filter_manifest_served_total{channel="beta",version="0.7.7-beta.1"} 1`,
		`poe2_filter_manifest_served_total{channel="stable",version="0.7.6"} 3`,
		`poe2_filter_rollout_percentage{channel="alpha"} 100`,
		`poe2_filter_rollout_percentage{channel="beta"} 0`,
	} {
		if !strings.Contains(mBody, want) {
			t.Fatalf("metrics missing %q:\n%s", want, mBody)
		}
	}
}

func TestAdminAuthFailClosedAndBasicAuth(t *testing.T) {
	// 未配置任何认证方式时 Fail-Closed 返回 503
	srvClosed := newServer(testConfig())
	rec := httptest.NewRecorder()
	srvClosed.routes().ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/admin", nil))
	if rec.Code != http.StatusServiceUnavailable {
		t.Fatalf("expected 503 when no auth configured, got %d", rec.Code)
	}

	// 启用 Basic Auth
	cfg := testConfig()
	cfg.AdminBasicUser = "ops"
	cfg.AdminBasicPass = "s3cr3t"
	cfg.RolloutConfigFile = filepath.Join(t.TempDir(), "rollout.json")
	srv := newServer(cfg)
	now := time.Unix(1700000000, 0).UTC()
	srv.now = func() time.Time { return now }
	srv.manifests["stable"] = makeCached("stable", "0.7.6", now)
	srv.manifests["rc"] = makeCached("rc", "0.7.7-rc.1", now)
	srv.manifests["beta"] = &cachedManifest{Channel: "beta", Available: false, FetchedAt: now}
	srv.manifests["alpha"] = &cachedManifest{Channel: "alpha", Available: false, FetchedAt: now}

	handler := srv.routes()

	// 未认证返回 401
	rec = httptest.NewRecorder()
	handler.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/admin", nil))
	if rec.Code != http.StatusUnauthorized || !strings.Contains(rec.Header().Get("WWW-Authenticate"), "Basic") {
		t.Fatalf("expected 401 Basic challenge, got %d (%q)", rec.Code, rec.Header().Get("WWW-Authenticate"))
	}

	// 正确 Basic Auth 可读取页面与修改灰度配置
	req := httptest.NewRequest(http.MethodGet, "/admin", nil)
	req.SetBasicAuth("ops", "s3cr3t")
	rec = httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), "PoE2 Filter 分发与灰度控制台") {
		t.Fatalf("expected 200 admin page, got %d", rec.Code)
	}

	putBody := `{"channels":{"rc":{"enabled":true,"percentage":25,"whitelist":[]}}}`
	putReq := httptest.NewRequest(http.MethodPut, "/admin/api/rollout", bytes.NewBufferString(putBody))
	putReq.SetBasicAuth("ops", "s3cr3t")
	putRec := httptest.NewRecorder()
	handler.ServeHTTP(putRec, putReq)
	if putRec.Code != http.StatusOK {
		t.Fatalf("expected 200 on PUT rollout, got %d: %s", putRec.Code, putRec.Body.String())
	}
	if !srv.rollout.get().Channels["rc"].Enabled || srv.rollout.get().Channels["rc"].Percentage != 25 {
		t.Fatalf("rollout config not updated: %+v", srv.rollout.get().Channels["rc"])
	}
}

func TestAdminOIDCFlow(t *testing.T) {
	var idpURL string
	idp := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/.well-known/openid-configuration":
			_ = json.NewEncoder(w).Encode(oidcDiscovery{
				Issuer:                idpURL,
				AuthorizationEndpoint: idpURL + "/login/oauth/authorize",
				TokenEndpoint:         idpURL + "/api/login/oauth/access_token",
				UserinfoEndpoint:      idpURL + "/api/userinfo",
			})
		case "/api/login/oauth/access_token":
			if err := r.ParseForm(); err != nil {
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			if r.Form.Get("code") != "auth-code-123" || r.Form.Get("client_id") != "cid-test" || r.Form.Get("code_verifier") == "" {
				w.WriteHeader(http.StatusUnauthorized)
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]string{"access_token": "tok-xyz"})
		case "/api/userinfo":
			if r.Header.Get("Authorization") != "Bearer tok-xyz" {
				w.WriteHeader(http.StatusUnauthorized)
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]string{
				"sub":                "u-1",
				"preferred_username": "graydove",
				"name":               "Graydove",
				"email":              "dev@example.com",
			})
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer idp.Close()
	idpURL = idp.URL

	cfg := testConfig()
	cfg.OIDCIssuer = idpURL
	cfg.OIDCClientID = "cid-test"
	cfg.OIDCClientSecret = "csec-test"
	cfg.OIDCRedirectURL = "https://poe2-filter.qaer.io/api/auth/callback"
	srv := newServer(cfg)
	now := time.Unix(1700000000, 0).UTC()
	srv.now = func() time.Time { return now }
	srv.httpClient = idp.Client()
	srv.auth.httpClient = idp.Client()
	srv.manifests["stable"] = makeCached("stable", "0.7.6", now)
	srv.manifests["rc"] = &cachedManifest{Channel: "rc", Available: false, FetchedAt: now}
	srv.manifests["beta"] = &cachedManifest{Channel: "beta", Available: false, FetchedAt: now}
	srv.manifests["alpha"] = &cachedManifest{Channel: "alpha", Available: false, FetchedAt: now}

	handler := srv.routes()

	// 1. 访问 /admin 未登录时重定向到 /admin/login
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/admin", nil))
	if rec.Code != http.StatusFound || rec.Header().Get("Location") != "/admin/login" {
		t.Fatalf("expected 302 to /admin/login, got %d %q", rec.Code, rec.Header().Get("Location"))
	}

	// 2. 访问 /admin/login 跳转至 Casdoor authorize，并下发 state cookie
	loginRec := httptest.NewRecorder()
	handler.ServeHTTP(loginRec, httptest.NewRequest(http.MethodGet, "/admin/login", nil))
	if loginRec.Code != http.StatusFound {
		t.Fatalf("expected 302 from /admin/login, got %d", loginRec.Code)
	}
	loc, err := url.Parse(loginRec.Header().Get("Location"))
	if err != nil {
		t.Fatalf("invalid authorize redirect: %v", err)
	}
	state := loc.Query().Get("state")
	if state == "" || loc.Query().Get("code_challenge_method") != "S256" {
		t.Fatalf("missing state or PKCE challenge: %s", loc.String())
	}
	cookies := loginRec.Result().Cookies()
	if len(cookies) == 0 {
		t.Fatalf("expected state cookie")
	}

	// 3. 携带 state cookie 回调 /api/auth/callback，应签发 session cookie 并跳回 /admin
	cbReq := httptest.NewRequest(http.MethodGet, "/api/auth/callback?code=auth-code-123&state="+url.QueryEscape(state), nil)
	for _, c := range cookies {
		cbReq.AddCookie(c)
	}
	cbRec := httptest.NewRecorder()
	handler.ServeHTTP(cbRec, cbReq)
	if cbRec.Code != http.StatusFound || cbRec.Header().Get("Location") != "/admin" {
		t.Fatalf("expected 302 to /admin, got %d %q (%s)", cbRec.Code, cbRec.Header().Get("Location"), cbRec.Body.String())
	}

	var sessCookie *http.Cookie
	for _, c := range cbRec.Result().Cookies() {
		if c.Name == sessionCookieName && c.Value != "" {
			sessCookie = c
		}
	}
	if sessCookie == nil {
		t.Fatalf("expected session cookie after callback")
	}

	// 4. 携带 session cookie 访问 /admin/api/state 成功
	stateReq := httptest.NewRequest(http.MethodGet, "/admin/api/state", nil)
	stateReq.AddCookie(sessCookie)
	stateRec := httptest.NewRecorder()
	handler.ServeHTTP(stateRec, stateReq)
	if stateRec.Code != http.StatusOK {
		t.Fatalf("expected 200 on /admin/api/state, got %d: %s", stateRec.Code, stateRec.Body.String())
	}
	if !strings.Contains(stateRec.Body.String(), `"username":"graydove"`) {
		t.Fatalf("unexpected admin state body: %s", stateRec.Body.String())
	}
}

func TestAdminOIDCIDTokenWhenUserinfoUnavailable(t *testing.T) {
	var idpURL string
	now := time.Unix(1700000000, 0).UTC()
	idp := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/.well-known/openid-configuration":
			_ = json.NewEncoder(w).Encode(oidcDiscovery{
				Issuer:                idpURL,
				AuthorizationEndpoint: idpURL + "/login/oauth/authorize",
				TokenEndpoint:         idpURL + "/api/login/oauth/access_token",
				UserinfoEndpoint:      idpURL + "/api/userinfo",
			})
		case "/api/login/oauth/access_token":
			hdr := base64.RawURLEncoding.EncodeToString([]byte(`{"alg":"RS256","typ":"JWT"}`))
			payloadBytes, _ := json.Marshal(map[string]any{
				"iss":                idpURL,
				"sub":                "u-42",
				"aud":                []string{"cid-test"},
				"exp":                now.Add(time.Hour).Unix(),
				"preferred_username": "graydove",
				"displayName":        "Graydove",
				"email":              "dev@example.com",
			})
			payload := base64.RawURLEncoding.EncodeToString(payloadBytes)
			_ = json.NewEncoder(w).Encode(map[string]string{
				"access_token": "opaque-token",
				"id_token":     hdr + "." + payload + ".sig",
			})
		case "/api/userinfo":
			// 模拟 Casdoor userinfo 返回 401，验证应优先解析 id_token 不依赖 userinfo
			w.WriteHeader(http.StatusUnauthorized)
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer idp.Close()
	idpURL = idp.URL

	cfg := testConfig()
	cfg.OIDCIssuer = idpURL
	cfg.OIDCClientID = "cid-test"
	cfg.OIDCClientSecret = "csec-test"
	cfg.OIDCRedirectURL = "https://poe2-filter.qaer.io/api/auth/callback"
	srv := newServer(cfg)
	srv.now = func() time.Time { return now }
	srv.httpClient = idp.Client()
	srv.auth.httpClient = idp.Client()
	srv.manifests["stable"] = makeCached("stable", "0.7.6", now)
	srv.manifests["rc"] = &cachedManifest{Channel: "rc", Available: false, FetchedAt: now}
	srv.manifests["beta"] = &cachedManifest{Channel: "beta", Available: false, FetchedAt: now}
	srv.manifests["alpha"] = &cachedManifest{Channel: "alpha", Available: false, FetchedAt: now}

	handler := srv.routes()
	loginRec := httptest.NewRecorder()
	handler.ServeHTTP(loginRec, httptest.NewRequest(http.MethodGet, "/admin/login", nil))
	loc, _ := url.Parse(loginRec.Header().Get("Location"))
	state := loc.Query().Get("state")

	cbReq := httptest.NewRequest(http.MethodGet, "/api/auth/callback?code=ok&state="+url.QueryEscape(state), nil)
	for _, c := range loginRec.Result().Cookies() {
		cbReq.AddCookie(c)
	}
	cbRec := httptest.NewRecorder()
	handler.ServeHTTP(cbRec, cbReq)
	if cbRec.Code != http.StatusFound || cbRec.Header().Get("Location") != "/admin" {
		t.Fatalf("expected 302 to /admin using id_token, got %d (%s)", cbRec.Code, cbRec.Body.String())
	}
}
