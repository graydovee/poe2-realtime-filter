package main

import (
	"crypto/sha256"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

var (
	prereleaseChannels = []string{"rc", "beta", "alpha"}
	semverPattern      = regexp.MustCompile(`^(\d+)\.(\d+)\.(\d+)(?:-(alpha|beta|rc)\.(\d+))?$`)
	uuidPattern        = regexp.MustCompile(`^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$`)
)

// semver 表示支持的 SemVer 2.0 版本号（X.Y.Z 或 X.Y.Z-(alpha|beta|rc).N）。
type semver struct {
	Major     int
	Minor     int
	Patch     int
	Channel   string // "", "alpha", "beta", "rc"
	PreNumber int
}

func parseSemver(raw string) (semver, bool) {
	m := semverPattern.FindStringSubmatch(strings.TrimSpace(raw))
	if m == nil {
		return semver{}, false
	}
	major, err1 := strconv.Atoi(m[1])
	minor, err2 := strconv.Atoi(m[2])
	patch, err3 := strconv.Atoi(m[3])
	if err1 != nil || err2 != nil || err3 != nil {
		return semver{}, false
	}
	sv := semver{
		Major:   major,
		Minor:   minor,
		Patch:   patch,
		Channel: m[4],
	}
	if m[5] != "" {
		pre, err := strconv.Atoi(m[5])
		if err != nil {
			return semver{}, false
		}
		sv.PreNumber = pre
	}
	return sv, true
}

func channelRank(ch string) int {
	switch ch {
	case "alpha":
		return 1
	case "beta":
		return 2
	case "rc":
		return 3
	case "":
		return 4
	default:
		return 0
	}
}

// compareSemver 返回 1 (a > b)、-1 (a < b) 或 0 (a == b)。
func compareSemver(a, b semver) int {
	if a.Major != b.Major {
		if a.Major > b.Major {
			return 1
		}
		return -1
	}
	if a.Minor != b.Minor {
		if a.Minor > b.Minor {
			return 1
		}
		return -1
	}
	if a.Patch != b.Patch {
		if a.Patch > b.Patch {
			return 1
		}
		return -1
	}
	ra, rb := channelRank(a.Channel), channelRank(b.Channel)
	if ra != rb {
		if ra > rb {
			return 1
		}
		return -1
	}
	if a.PreNumber != b.PreNumber {
		if a.PreNumber > b.PreNumber {
			return 1
		}
		return -1
	}
	return 0
}

func isNewerSemver(candidate, baseline string) bool {
	c, ok1 := parseSemver(candidate)
	b, ok2 := parseSemver(baseline)
	if !ok1 || !ok2 {
		return false
	}
	return compareSemver(c, b) > 0
}

func normalizeClientID(raw string) (string, bool) {
	trimmed := strings.TrimSpace(raw)
	if !uuidPattern.MatchString(trimmed) {
		return "", false
	}
	return strings.ToLower(trimmed), true
}

// ChannelRollout 控制单个测试通道（alpha / beta / rc）的灰度策略。
type ChannelRollout struct {
	Enabled    bool     `json:"enabled"`
	Percentage int      `json:"percentage"`
	Whitelist  []string `json:"whitelist"`
}

// RolloutConfig 是持久化的全量灰度配置。
type RolloutConfig struct {
	SchemaVersion int                       `json:"schemaVersion"`
	UpdatedAt     time.Time                 `json:"updatedAt"`
	Channels      map[string]ChannelRollout `json:"channels"`
}

func defaultRolloutConfig() RolloutConfig {
	return RolloutConfig{
		SchemaVersion: 1,
		Channels: map[string]ChannelRollout{
			"rc":    {Enabled: false, Percentage: 0, Whitelist: []string{}},
			"beta":  {Enabled: false, Percentage: 0, Whitelist: []string{}},
			"alpha": {Enabled: false, Percentage: 0, Whitelist: []string{}},
		},
	}
}

func sanitizeRolloutConfig(in RolloutConfig, now time.Time) (RolloutConfig, error) {
	out := defaultRolloutConfig()
	out.UpdatedAt = now.UTC()
	for _, ch := range prereleaseChannels {
		src, ok := in.Channels[ch]
		if !ok {
			continue
		}
		if src.Percentage < 0 || src.Percentage > 100 {
			return out, fmt.Errorf("channel %s percentage must be between 0 and 100", ch)
		}
		seen := make(map[string]struct{}, len(src.Whitelist))
		cleanList := make([]string, 0, len(src.Whitelist))
		for _, item := range src.Whitelist {
			trimmed := strings.TrimSpace(item)
			if trimmed == "" {
				continue
			}
			id, valid := normalizeClientID(trimmed)
			if !valid {
				return out, fmt.Errorf("channel %s whitelist contains invalid UUID: %q", ch, trimmed)
			}
			if _, dup := seen[id]; dup {
				continue
			}
			seen[id] = struct{}{}
			cleanList = append(cleanList, id)
		}
		sort.Strings(cleanList)
		out.Channels[ch] = ChannelRollout{
			Enabled:    src.Enabled,
			Percentage: src.Percentage,
			Whitelist:  cleanList,
		}
	}
	return out, nil
}

type rolloutStore struct {
	mu        sync.RWMutex
	stateFile string
	cfg       RolloutConfig
}

func newRolloutStore(stateFile string) *rolloutStore {
	return &rolloutStore{
		stateFile: strings.TrimSpace(stateFile),
		cfg:       defaultRolloutConfig(),
	}
}

func (r *rolloutStore) load() error {
	if r.stateFile == "" {
		return nil
	}
	raw, err := os.ReadFile(r.stateFile)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil
		}
		return err
	}
	var parsed RolloutConfig
	if err := json.Unmarshal(raw, &parsed); err != nil {
		return err
	}
	clean, err := sanitizeRolloutConfig(parsed, parsed.UpdatedAt)
	if err != nil {
		return err
	}
	if parsed.UpdatedAt.IsZero() {
		clean.UpdatedAt = time.Time{}
	} else {
		clean.UpdatedAt = parsed.UpdatedAt
	}
	r.mu.Lock()
	r.cfg = clean
	r.mu.Unlock()
	return nil
}

func (r *rolloutStore) get() RolloutConfig {
	r.mu.RLock()
	defer r.mu.RUnlock()
	copyCfg := RolloutConfig{
		SchemaVersion: r.cfg.SchemaVersion,
		UpdatedAt:     r.cfg.UpdatedAt,
		Channels:      make(map[string]ChannelRollout, len(r.cfg.Channels)),
	}
	for k, v := range r.cfg.Channels {
		wl := append([]string(nil), v.Whitelist...)
		copyCfg.Channels[k] = ChannelRollout{
			Enabled:    v.Enabled,
			Percentage: v.Percentage,
			Whitelist:  wl,
		}
	}
	return copyCfg
}

func (r *rolloutStore) update(in RolloutConfig, now time.Time) (RolloutConfig, error) {
	clean, err := sanitizeRolloutConfig(in, now)
	if err != nil {
		return RolloutConfig{}, err
	}
	if r.stateFile != "" {
		data, err := json.MarshalIndent(clean, "", "  ")
		if err != nil {
			return RolloutConfig{}, err
		}
		dir := filepath.Dir(r.stateFile)
		if dir != "" && dir != "." {
			if err := os.MkdirAll(dir, 0o755); err != nil {
				return RolloutConfig{}, err
			}
		}
		tmp := r.stateFile + ".tmp"
		if err := os.WriteFile(tmp, data, 0o644); err != nil {
			return RolloutConfig{}, err
		}
		if err := os.Rename(tmp, r.stateFile); err != nil {
			_ = os.Remove(tmp)
			return RolloutConfig{}, err
		}
	}
	r.mu.Lock()
	r.cfg = clean
	r.mu.Unlock()
	return r.get(), nil
}

func (r *rolloutStore) effectivePercentages() map[string]int {
	cfg := r.get()
	out := make(map[string]int, len(prereleaseChannels))
	for _, ch := range prereleaseChannels {
		rule := cfg.Channels[ch]
		if rule.Enabled {
			out[ch] = rule.Percentage
		} else {
			out[ch] = 0
		}
	}
	return out
}

// rolloutBucket 根据 clientID + 目标版本号做确定性哈希分桶（0..99）。
func rolloutBucket(clientID, version string) int {
	sum := sha256.Sum256([]byte(clientID + ":" + version))
	return int(binary.BigEndian.Uint32(sum[:4]) % 100)
}

type rolloutDecision struct {
	Channel  string
	Manifest *cachedManifest
	Reason   string
	Bucket   int // -1 表示未做哈希分桶
}

// selectManifest 按灰度规则决定返回正式版还是某个测试通道版本。
// 正式版默认全量推送；测试通道仅在显式开启且版本号严格高于正式版时按白名单或 UUID 哈希比例推送。
func (r *rolloutStore) selectManifest(
	rawClientID string,
	stable *cachedManifest,
	prereleases map[string]*cachedManifest,
) rolloutDecision {
	cfg := r.get()
	clientID, hasUUID := normalizeClientID(rawClientID)
	if !hasUUID {
		return rolloutDecision{
			Channel:  "stable",
			Manifest: stable,
			Reason:   "no_client_uuid",
			Bucket:   -1,
		}
	}

	type candidate struct {
		channel  string
		manifest *cachedManifest
		ver      semver
		rule     ChannelRollout
	}
	candidates := make([]candidate, 0, len(prereleaseChannels))
	for _, ch := range prereleaseChannels {
		rule := cfg.Channels[ch]
		if !rule.Enabled {
			continue
		}
		m := prereleases[ch]
		if m == nil || !m.Available {
			continue
		}
		ver, ok := parseSemver(m.Manifest.Version)
		if !ok {
			continue
		}
		if stable != nil && stable.Available {
			if stableVer, ok := parseSemver(stable.Manifest.Version); ok {
				if compareSemver(ver, stableVer) <= 0 {
					continue
				}
			}
		}
		candidates = append(candidates, candidate{
			channel:  ch,
			manifest: m,
			ver:      ver,
			rule:     rule,
		})
	}

	// 按版本号从高到低排序（同版本号按 rc > beta > alpha）
	sort.Slice(candidates, func(i, j int) bool {
		if cmp := compareSemver(candidates[i].ver, candidates[j].ver); cmp != 0 {
			return cmp > 0
		}
		return channelRank(candidates[i].channel) > channelRank(candidates[j].channel)
	})

	for _, cand := range candidates {
		for _, wl := range cand.rule.Whitelist {
			if wl == clientID {
				return rolloutDecision{
					Channel:  cand.channel,
					Manifest: cand.manifest,
					Reason:   "whitelist",
					Bucket:   -1,
				}
			}
		}
		if cand.rule.Percentage <= 0 {
			continue
		}
		bucket := rolloutBucket(clientID, cand.manifest.Manifest.Version)
		if cand.rule.Percentage >= 100 || bucket < cand.rule.Percentage {
			return rolloutDecision{
				Channel:  cand.channel,
				Manifest: cand.manifest,
				Reason:   "percentage",
				Bucket:   bucket,
			}
		}
	}

	return rolloutDecision{
		Channel:  "stable",
		Manifest: stable,
		Reason:   "stable_default",
		Bucket:   -1,
	}
}
