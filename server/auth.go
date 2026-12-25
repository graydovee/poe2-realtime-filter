package main

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"
)

const (
	sessionCookieName   = "poe2_admin_session"
	oidcStateCookieName = "poe2_oidc_state"
	sessionTTL          = 24 * time.Hour
	oidcStateTTL        = 10 * time.Minute
)

type adminUser struct {
	Username string `json:"username"`
	Name     string `json:"name,omitempty"`
	Email    string `json:"email,omitempty"`
	Method   string `json:"method"` // "oidc" 或 "basic"
}

type oidcDiscovery struct {
	Issuer                string `json:"issuer"`
	AuthorizationEndpoint string `json:"authorization_endpoint"`
	TokenEndpoint         string `json:"token_endpoint"`
	UserinfoEndpoint      string `json:"userinfo_endpoint"`
}

type oidcStatePayload struct {
	State        string `json:"s"`
	CodeVerifier string `json:"v"`
	ReturnTo     string `json:"r"`
	Exp          int64  `json:"e"`
}

type sessionPayload struct {
	User adminUser `json:"u"`
	Exp  int64     `json:"e"`
}

type adminAuth struct {
	basicUser string
	basicPass string

	oidcIssuer       string
	oidcClientID     string
	oidcClientSecret string
	oidcRedirectURL  string
	oidcAllowedUsers map[string]struct{}

	sessionKey []byte
	secure     bool
	httpClient *http.Client
	now        func() time.Time

	discoveryMu sync.Mutex
	discovery   *oidcDiscovery
}

func newAdminAuth(cfg Config, httpClient *http.Client, now func() time.Time) *adminAuth {
	allowed := make(map[string]struct{})
	for _, item := range strings.Split(cfg.OIDCAllowedUsers, ",") {
		if u := strings.ToLower(strings.TrimSpace(item)); u != "" {
			allowed[u] = struct{}{}
		}
	}

	var key []byte
	switch {
	case cfg.SessionSecret != "":
		sum := sha256.Sum256([]byte("session:" + cfg.SessionSecret))
		key = sum[:]
	case cfg.OIDCClientSecret != "":
		sum := sha256.Sum256([]byte("oidc-session:" + cfg.OIDCClientSecret))
		key = sum[:]
	case cfg.AdminBasicPass != "":
		sum := sha256.Sum256([]byte("basic-session:" + cfg.AdminBasicPass))
		key = sum[:]
	default:
		key = make([]byte, 32)
		_, _ = rand.Read(key)
	}

	redirectURL := strings.TrimSpace(cfg.OIDCRedirectURL)
	if redirectURL == "" && cfg.PublicBaseURL != "" {
		redirectURL = strings.TrimRight(cfg.PublicBaseURL, "/") + "/api/auth/callback"
	}

	return &adminAuth{
		basicUser:        cfg.AdminBasicUser,
		basicPass:        cfg.AdminBasicPass,
		oidcIssuer:       strings.TrimRight(cfg.OIDCIssuer, "/"),
		oidcClientID:     cfg.OIDCClientID,
		oidcClientSecret: cfg.OIDCClientSecret,
		oidcRedirectURL:  redirectURL,
		oidcAllowedUsers: allowed,
		sessionKey:       key,
		secure:           strings.HasPrefix(strings.ToLower(cfg.PublicBaseURL), "https://"),
		httpClient:       httpClient,
		now:              now,
	}
}

func (a *adminAuth) basicEnabled() bool {
	return a.basicUser != "" && a.basicPass != ""
}

func (a *adminAuth) oidcEnabled() bool {
	return a.oidcIssuer != "" && a.oidcClientID != "" && a.oidcClientSecret != ""
}

func (a *adminAuth) anyEnabled() bool {
	return a.basicEnabled() || a.oidcEnabled()
}

func (a *adminAuth) signJSON(v any) (string, error) {
	raw, err := json.Marshal(v)
	if err != nil {
		return "", err
	}
	payload := base64.RawURLEncoding.EncodeToString(raw)
	mac := hmac.New(sha256.New, a.sessionKey)
	_, _ = mac.Write([]byte(payload))
	sig := base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
	return payload + "." + sig, nil
}

func (a *adminAuth) verifyJSON(token string, out any) error {
	parts := strings.Split(token, ".")
	if len(parts) != 2 {
		return errors.New("invalid token format")
	}
	mac := hmac.New(sha256.New, a.sessionKey)
	_, _ = mac.Write([]byte(parts[0]))
	expected := base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
	if subtle.ConstantTimeCompare([]byte(parts[1]), []byte(expected)) != 1 {
		return errors.New("invalid token signature")
	}
	raw, err := base64.RawURLEncoding.DecodeString(parts[0])
	if err != nil {
		return err
	}
	return json.Unmarshal(raw, out)
}

func randomURLSafe(n int) (string, error) {
	buf := make([]byte, n)
	if _, err := rand.Read(buf); err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(buf), nil
}

func pkceChallengeS256(verifier string) string {
	sum := sha256.Sum256([]byte(verifier))
	return base64.RawURLEncoding.EncodeToString(sum[:])
}

func (a *adminAuth) getDiscovery() (*oidcDiscovery, error) {
	a.discoveryMu.Lock()
	if a.discovery != nil {
		d := *a.discovery
		a.discoveryMu.Unlock()
		return &d, nil
	}
	a.discoveryMu.Unlock()

	wellKnown := a.oidcIssuer + "/.well-known/openid-configuration"
	req, err := http.NewRequest(http.MethodGet, wellKnown, nil)
	if err != nil {
		return nil, err
	}
	resp, err := a.httpClient.Do(req)
	if err != nil {
		return nil, fmt.Errorf("oidc discovery request failed: %w", err)
	}
	defer resp.Body.Close()

	body, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return nil, err
	}
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("oidc discovery returned HTTP %d", resp.StatusCode)
	}
	var doc oidcDiscovery
	if err := json.Unmarshal(body, &doc); err != nil {
		return nil, fmt.Errorf("invalid oidc discovery document: %w", err)
	}
	if doc.AuthorizationEndpoint == "" || doc.TokenEndpoint == "" || doc.UserinfoEndpoint == "" {
		return nil, errors.New("oidc discovery missing required endpoints")
	}

	a.discoveryMu.Lock()
	a.discovery = &doc
	a.discoveryMu.Unlock()
	return &doc, nil
}

func (a *adminAuth) authenticate(r *http.Request) (*adminUser, bool) {
	// 1. 优先检查 HTTP Basic Auth（支持脚本/自动化调用或纯 Basic Auth 环境）
	if a.basicEnabled() {
		if user, pass, ok := r.BasicAuth(); ok {
			userMatch := subtle.ConstantTimeCompare([]byte(user), []byte(a.basicUser)) == 1
			passMatch := subtle.ConstantTimeCompare([]byte(pass), []byte(a.basicPass)) == 1
			if userMatch && passMatch {
				return &adminUser{Username: user, Name: user, Method: "basic"}, true
			}
		}
	}

	// 2. 检查 OIDC Session Cookie
	if a.oidcEnabled() {
		if cookie, err := r.Cookie(sessionCookieName); err == nil && cookie.Value != "" {
			var sess sessionPayload
			if err := a.verifyJSON(cookie.Value, &sess); err == nil {
				if a.now().Unix() < sess.Exp && sess.User.Username != "" {
					u := sess.User
					return &u, true
				}
			}
		}
	}
	return nil, false
}

func (a *adminAuth) requireAuth(isAPI bool, next func(http.ResponseWriter, *http.Request, *adminUser)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !a.anyEnabled() {
			http.Error(w, "admin authentication is not configured", http.StatusServiceUnavailable)
			return
		}
		if user, ok := a.authenticate(r); ok {
			next(w, r, user)
			return
		}
		if isAPI {
			if a.basicEnabled() && !a.oidcEnabled() {
				w.Header().Set("WWW-Authenticate", `Basic realm="PoE2 Filter Admin"`)
			}
			w.Header().Set("Content-Type", "application/json; charset=utf-8")
			w.Header().Set("Cache-Control", "no-store")
			w.WriteHeader(http.StatusUnauthorized)
			_, _ = w.Write([]byte(`{"error":"unauthorized"}`))
			return
		}
		if a.oidcEnabled() {
			http.Redirect(w, r, "/admin/login", http.StatusFound)
			return
		}
		w.Header().Set("WWW-Authenticate", `Basic realm="PoE2 Filter Admin"`)
		http.Error(w, "unauthorized", http.StatusUnauthorized)
	}
}

func (a *adminAuth) isSecureRequest(r *http.Request) bool {
	if a.secure || r.TLS != nil {
		return true
	}
	return strings.EqualFold(strings.TrimSpace(r.Header.Get("X-Forwarded-Proto")), "https")
}

func (a *adminAuth) handleLogin(w http.ResponseWriter, r *http.Request) {
	if !a.oidcEnabled() {
		if a.basicEnabled() {
			http.Redirect(w, r, "/admin", http.StatusFound)
			return
		}
		http.Error(w, "OIDC is not configured", http.StatusServiceUnavailable)
		return
	}

	disc, err := a.getDiscovery()
	if err != nil {
		log.Printf("oidc discovery error: %v", err)
		http.Error(w, "OIDC provider unavailable", http.StatusBadGateway)
		return
	}

	state, err := randomURLSafe(24)
	if err != nil {
		http.Error(w, "failed to generate state", http.StatusInternalServerError)
		return
	}
	verifier, err := randomURLSafe(32)
	if err != nil {
		http.Error(w, "failed to generate PKCE verifier", http.StatusInternalServerError)
		return
	}

	cookieVal, err := a.signJSON(oidcStatePayload{
		State:        state,
		CodeVerifier: verifier,
		ReturnTo:     "/admin",
		Exp:          a.now().Add(oidcStateTTL).Unix(),
	})
	if err != nil {
		http.Error(w, "failed to sign state", http.StatusInternalServerError)
		return
	}
	http.SetCookie(w, &http.Cookie{
		Name:     oidcStateCookieName,
		Value:    cookieVal,
		Path:     "/",
		HttpOnly: true,
		Secure:   a.isSecureRequest(r),
		SameSite: http.SameSiteLaxMode,
		MaxAge:   int(oidcStateTTL.Seconds()),
	})

	authURL, err := url.Parse(disc.AuthorizationEndpoint)
	if err != nil {
		http.Error(w, "invalid authorization endpoint", http.StatusBadGateway)
		return
	}
	q := authURL.Query()
	q.Set("response_type", "code")
	q.Set("client_id", a.oidcClientID)
	q.Set("redirect_uri", a.oidcRedirectURL)
	q.Set("scope", "openid profile email")
	q.Set("state", state)
	q.Set("code_challenge", pkceChallengeS256(verifier))
	q.Set("code_challenge_method", "S256")
	authURL.RawQuery = q.Encode()

	w.Header().Set("Cache-Control", "no-store")
	http.Redirect(w, r, authURL.String(), http.StatusFound)
}

func (a *adminAuth) handleCallback(w http.ResponseWriter, r *http.Request) {
	if !a.oidcEnabled() {
		http.Error(w, "OIDC is not configured", http.StatusServiceUnavailable)
		return
	}
	if errParam := strings.TrimSpace(r.URL.Query().Get("error")); errParam != "" {
		desc := strings.TrimSpace(r.URL.Query().Get("error_description"))
		http.Error(w, fmt.Sprintf("OIDC login failed: %s %s", errParam, desc), http.StatusUnauthorized)
		return
	}
	code := strings.TrimSpace(r.URL.Query().Get("code"))
	state := strings.TrimSpace(r.URL.Query().Get("state"))
	if code == "" || state == "" {
		http.Error(w, "missing code or state", http.StatusBadRequest)
		return
	}

	stateCookie, err := r.Cookie(oidcStateCookieName)
	if err != nil || stateCookie.Value == "" {
		http.Error(w, "missing OIDC state cookie", http.StatusBadRequest)
		return
	}
	var st oidcStatePayload
	if err := a.verifyJSON(stateCookie.Value, &st); err != nil || a.now().Unix() > st.Exp {
		http.Error(w, "invalid or expired OIDC state", http.StatusBadRequest)
		return
	}
	if subtle.ConstantTimeCompare([]byte(st.State), []byte(state)) != 1 {
		http.Error(w, "OIDC state mismatch", http.StatusBadRequest)
		return
	}

	// 清除一次性 state cookie
	http.SetCookie(w, &http.Cookie{
		Name:     oidcStateCookieName,
		Value:    "",
		Path:     "/",
		HttpOnly: true,
		Secure:   a.isSecureRequest(r),
		SameSite: http.SameSiteLaxMode,
		MaxAge:   -1,
	})

	disc, err := a.getDiscovery()
	if err != nil {
		log.Printf("oidc discovery error on callback: %v", err)
		http.Error(w, "OIDC provider unavailable", http.StatusBadGateway)
		return
	}

	form := url.Values{}
	form.Set("grant_type", "authorization_code")
	form.Set("code", code)
	form.Set("redirect_uri", a.oidcRedirectURL)
	form.Set("client_id", a.oidcClientID)
	form.Set("client_secret", a.oidcClientSecret)
	form.Set("code_verifier", st.CodeVerifier)

	tokenReq, err := http.NewRequest(http.MethodPost, disc.TokenEndpoint, strings.NewReader(form.Encode()))
	if err != nil {
		http.Error(w, "failed to create token request", http.StatusInternalServerError)
		return
	}
	tokenReq.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	tokenReq.Header.Set("Accept", "application/json")

	tokenResp, err := a.httpClient.Do(tokenReq)
	if err != nil {
		log.Printf("oidc token exchange error: %v", err)
		http.Error(w, "OIDC token exchange failed", http.StatusBadGateway)
		return
	}
	defer tokenResp.Body.Close()

	tokenRaw, err := io.ReadAll(io.LimitReader(tokenResp.Body, 1<<20))
	if err != nil || tokenResp.StatusCode != http.StatusOK {
		log.Printf("oidc token exchange HTTP %d: %s", tokenResp.StatusCode, strings.TrimSpace(string(tokenRaw)))
		http.Error(w, "OIDC token exchange failed", http.StatusUnauthorized)
		return
	}
	var tokenData struct {
		AccessToken string `json:"access_token"`
		IDToken     string `json:"id_token"`
		Error       string `json:"error"`
	}
	if err := json.Unmarshal(tokenRaw, &tokenData); err != nil || (tokenData.IDToken == "" && tokenData.AccessToken == "") {
		http.Error(w, "OIDC response missing token", http.StatusUnauthorized)
		return
	}

	claims, err := a.extractUserClaims(disc, tokenData.IDToken, tokenData.AccessToken)
	if err != nil {
		log.Printf("oidc claims error: %v", err)
		http.Error(w, "OIDC userinfo failed", http.StatusUnauthorized)
		return
	}
	username := strings.TrimSpace(claims.PreferredUsername)
	if username == "" {
		username = strings.TrimSpace(claims.Name)
	}
	if username == "" {
		username = strings.TrimSpace(claims.DisplayName)
	}
	if username == "" {
		username = strings.TrimSpace(claims.Sub)
	}
	if username == "" {
		http.Error(w, "OIDC userinfo missing username", http.StatusUnauthorized)
		return
	}

	if len(a.oidcAllowedUsers) > 0 {
		_, okUser := a.oidcAllowedUsers[strings.ToLower(username)]
		_, okEmail := a.oidcAllowedUsers[strings.ToLower(strings.TrimSpace(claims.Email))]
		if !okUser && !okEmail {
			http.Error(w, "user is not allowed to access admin panel", http.StatusForbidden)
			return
		}
	}

	sessToken, err := a.signJSON(sessionPayload{
		User: adminUser{
			Username: username,
			Name:     claims.Name,
			Email:    claims.Email,
			Method:   "oidc",
		},
		Exp: a.now().Add(sessionTTL).Unix(),
	})
	if err != nil {
		http.Error(w, "failed to create session", http.StatusInternalServerError)
		return
	}
	http.SetCookie(w, &http.Cookie{
		Name:     sessionCookieName,
		Value:    sessToken,
		Path:     "/",
		HttpOnly: true,
		Secure:   a.isSecureRequest(r),
		SameSite: http.SameSiteLaxMode,
		MaxAge:   int(sessionTTL.Seconds()),
	})
	w.Header().Set("Cache-Control", "no-store")
	http.Redirect(w, r, "/admin", http.StatusFound)
}

type oidcUserClaims struct {
	Iss               string `json:"iss"`
	Sub               string `json:"sub"`
	Aud               any    `json:"aud"`
	Exp               int64  `json:"exp"`
	PreferredUsername string `json:"preferred_username"`
	Name              string `json:"name"`
	DisplayName       string `json:"displayName"`
	Email             string `json:"email"`
}

func audMatches(aud any, clientID string) bool {
	if aud == nil || clientID == "" {
		return false
	}
	switch v := aud.(type) {
	case string:
		return v == clientID
	case []any:
		for _, item := range v {
			if s, ok := item.(string); ok && s == clientID {
				return true
			}
		}
	}
	return false
}

func (a *adminAuth) parseIDTokenClaims(idToken string) (oidcUserClaims, error) {
	parts := strings.Split(idToken, ".")
	if len(parts) < 2 {
		return oidcUserClaims{}, errors.New("malformed id_token")
	}
	raw, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil {
		return oidcUserClaims{}, fmt.Errorf("decode id_token payload: %w", err)
	}
	var claims oidcUserClaims
	if err := json.Unmarshal(raw, &claims); err != nil {
		return oidcUserClaims{}, fmt.Errorf("unmarshal id_token payload: %w", err)
	}
	if strings.TrimRight(claims.Iss, "/") != a.oidcIssuer {
		return oidcUserClaims{}, fmt.Errorf("id_token issuer mismatch: %q", claims.Iss)
	}
	if claims.Aud != nil && !audMatches(claims.Aud, a.oidcClientID) {
		return oidcUserClaims{}, errors.New("id_token audience mismatch")
	}
	if claims.Exp > 0 && a.now().Unix() > claims.Exp+60 {
		return oidcUserClaims{}, errors.New("id_token expired")
	}
	if strings.TrimSpace(claims.Sub) == "" {
		return oidcUserClaims{}, errors.New("id_token missing sub")
	}
	return claims, nil
}

func (a *adminAuth) extractUserClaims(disc *oidcDiscovery, idToken, accessToken string) (oidcUserClaims, error) {
	// 1. 优先使用经服务端直连 token endpoint 换回的 id_token（与 Casdoor 标准 OIDC 行为一致）
	if strings.TrimSpace(idToken) != "" {
		claims, err := a.parseIDTokenClaims(idToken)
		if err == nil {
			return claims, nil
		}
		log.Printf("parse id_token warning (falling back to userinfo): %v", err)
	}

	// 2. 回退到 userinfo_endpoint
	if accessToken == "" || disc.UserinfoEndpoint == "" {
		return oidcUserClaims{}, errors.New("missing id_token and userinfo fallback unavailable")
	}
	userReq, err := http.NewRequest(http.MethodGet, disc.UserinfoEndpoint, nil)
	if err != nil {
		return oidcUserClaims{}, err
	}
	userReq.Header.Set("Authorization", "Bearer "+accessToken)
	userReq.Header.Set("Accept", "application/json")

	userResp, err := a.httpClient.Do(userReq)
	if err != nil {
		return oidcUserClaims{}, fmt.Errorf("userinfo request failed: %w", err)
	}
	defer userResp.Body.Close()

	userRaw, err := io.ReadAll(io.LimitReader(userResp.Body, 1<<20))
	if err != nil {
		return oidcUserClaims{}, err
	}
	if userResp.StatusCode != http.StatusOK {
		return oidcUserClaims{}, fmt.Errorf("userinfo HTTP %d: %s", userResp.StatusCode, strings.TrimSpace(string(userRaw)))
	}
	var claims oidcUserClaims
	if err := json.Unmarshal(userRaw, &claims); err != nil {
		return oidcUserClaims{}, fmt.Errorf("invalid userinfo payload: %w", err)
	}
	return claims, nil
}

func (a *adminAuth) handleLogout(w http.ResponseWriter, r *http.Request) {
	http.SetCookie(w, &http.Cookie{
		Name:     sessionCookieName,
		Value:    "",
		Path:     "/",
		HttpOnly: true,
		Secure:   a.isSecureRequest(r),
		SameSite: http.SameSiteLaxMode,
		MaxAge:   -1,
	})
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write([]byte(`{"ok":true}`))
}
