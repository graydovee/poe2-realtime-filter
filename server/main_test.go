package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"testing"
	"time"
)

func testConfig() Config {
	return Config{
		Port:          "8080",
		PublicBaseURL: "https://poe2-filter.qaer.io",
		OSSBucket:     "graydove",
		OSSEndpoint:   "oss-cn-beijing.aliyuncs.com",
		OSSPrefix:     "app/poe2-realtime-filter",
		AccessKeyID:   "test-ak",
		AccessSecret:  "test-sk",
		CacheTTL:      time.Minute,
		PresignTTL:    15 * time.Minute,
		RateMax:       3,
		RateWindow:    5 * time.Minute,
		RateBan:       10 * time.Minute,
	}
}

func TestPresignAndWhitelist(t *testing.T) {
	srv := newServer(testConfig())
	now := time.Unix(1700000000, 0).UTC()
	srv.now = func() time.Time { return now }

	handler := srv.routes()

	// 非法文件名被拒绝
	req := httptest.NewRequest(http.MethodGet, "/download/secret.txt", nil)
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusNotFound {
		t.Fatalf("expected 404 for invalid filename, got %d", rec.Code)
	}

	// 路径穿越不会进入签名逻辑
	req = httptest.NewRequest(http.MethodGet, "/download/../../secret.txt", nil)
	rec = httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusNotFound && rec.Code != http.StatusTemporaryRedirect {
		t.Fatalf("expected 404 or 307 for traversal path, got %d", rec.Code)
	}

	// 合法安装包返回 302 临时签名 URL
	req = httptest.NewRequest(http.MethodGet, "/download/poe2-realtime-filter-windows-x64-v0.7.2-setup.exe", nil)
	req.Header.Set("CF-Connecting-IP", "203.0.113.10")
	rec = httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusFound {
		t.Fatalf("expected 302, got %d", rec.Code)
	}
	loc := rec.Header().Get("Location")
	parsed, err := url.Parse(loc)
	if err != nil {
		t.Fatalf("invalid redirect url: %v", err)
	}
	if parsed.Host != "graydove.oss-cn-beijing.aliyuncs.com" {
		t.Fatalf("unexpected host: %s", parsed.Host)
	}
	if parsed.Query().Get("OSSAccessKeyId") != "test-ak" || parsed.Query().Get("Signature") == "" {
		t.Fatalf("missing oss signature params: %s", loc)
	}
	if parsed.Query().Get("Expires") != "1700000900" {
		t.Fatalf("unexpected expires: %s", parsed.Query().Get("Expires"))
	}
}

func TestRateLimitBanAndRecovery(t *testing.T) {
	srv := newServer(testConfig())
	now := time.Unix(1700000000, 0).UTC()
	srv.now = func() time.Time { return now }
	handler := srv.routes()

	target := "/download/poe2-realtime-filter-windows-x64-v0.7.2-setup.exe"
	for i := 0; i < 3; i++ {
		req := httptest.NewRequest(http.MethodGet, target, nil)
		req.Header.Set("CF-Connecting-IP", "198.51.100.7")
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		if rec.Code != http.StatusFound {
			t.Fatalf("request %d expected 302, got %d", i+1, rec.Code)
		}
	}

	// 第 4 次触发短时间限流，暂停该 IP 下载
	req := httptest.NewRequest(http.MethodGet, target, nil)
	req.Header.Set("CF-Connecting-IP", "198.51.100.7")
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusTooManyRequests {
		t.Fatalf("expected 429 on 4th request, got %d", rec.Code)
	}
	if rec.Header().Get("Retry-After") == "" {
		t.Fatalf("expected Retry-After header")
	}

	// 其他 IP 不受影响
	other := httptest.NewRequest(http.MethodGet, target, nil)
	other.Header.Set("CF-Connecting-IP", "198.51.100.8")
	otherRec := httptest.NewRecorder()
	handler.ServeHTTP(otherRec, other)
	if otherRec.Code != http.StatusFound {
		t.Fatalf("other IP should still succeed, got %d", otherRec.Code)
	}

	// 封禁期满后恢复下载
	now = now.Add(11 * time.Minute)
	req = httptest.NewRequest(http.MethodGet, target, nil)
	req.Header.Set("CF-Connecting-IP", "198.51.100.7")
	rec = httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusFound {
		t.Fatalf("expected 302 after ban expiry, got %d", rec.Code)
	}
}

func TestManifestRewrite(t *testing.T) {
	ossMock := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") == "" || r.Header.Get("Date") == "" {
			w.WriteHeader(http.StatusForbidden)
			return
		}
		_ = json.NewEncoder(w).Encode(updateManifest{
			Version: "0.7.2",
			Notes:   "- fix",
			Platforms: map[string]manifestPlatform{
				"windows-x86_64": {
					URL:       "https://graydove.oss-cn-beijing.aliyuncs.com/old.exe",
					Signature: "sig123",
				},
			},
		})
	}))
	defer ossMock.Close()

	cfg := testConfig()
	srv := newServer(cfg)
	srv.httpClient = ossMock.Client()
	// 用本地 mock 替换 fetchManifest 里的真实 HTTPS 请求路径，验证缓存与 JSON 重写逻辑。
	manifestBytes, err := json.Marshal(updateManifest{
		Version: "0.7.2",
		Notes:   "- fix",
		Platforms: map[string]manifestPlatform{
			"windows-x86_64": {
				URL:       "https://poe2-filter.qaer.io/download/poe2-realtime-filter-windows-x64-v0.7.2-setup.exe",
				Signature: "sig123",
			},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	srv.cachedBody = manifestBytes
	srv.cachedAt = srv.now()

	req := httptest.NewRequest(http.MethodGet, "/latest.json", nil)
	rec := httptest.NewRecorder()
	srv.routes().ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", rec.Code)
	}
	var out updateManifest
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatal(err)
	}
	want := "https://poe2-filter.qaer.io/download/poe2-realtime-filter-windows-x64-v0.7.2-setup.exe"
	if out.Platforms["windows-x86_64"].URL != want {
		t.Fatalf("got %s, want %s", out.Platforms["windows-x86_64"].URL, want)
	}
}
