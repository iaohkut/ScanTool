package server

import (
	"encoding/json"
	"io"
	"net"
	"net/http"
	"net/url"
	"regexp"
	"sort"
	"strings"

	"github.com/cskwork/scopeweaver/db"
	"github.com/cskwork/scopeweaver/intercept"
	"github.com/cskwork/scopeweaver/locale"
	"golang.org/x/net/publicsuffix"
)

// POST /api/tasks/{id}/tool-check decides whether an external agent (the Claude
// Code plugin's PreToolUse hook) may run one tool call during an engagement on
// this task. It never waits for a UI approval and never calls an LLM judge: the
// caller turns "ask" into its own confirmation prompt.
//
// The decision combines the deterministic interception rules (tool name/input
// patterns, such as the built-in destructive-command rules) with the asset
// gate, applied to every network target found in the input on its own. Target
// extraction is best effort; it is a guardrail, not a network boundary.

const maxToolCheckBody = 1 << 20

type toolTarget struct {
	Domains []string `json:"domains,omitempty"`
	IPs     []string `json:"ips,omitempty"`
	URLs    []string `json:"urls,omitempty"`
	Label   string   `json:"label"`
}

type toolCheckResult struct {
	Decision string       `json:"decision"` // allow | ask | deny
	Reason   string       `json:"reason,omitempty"`
	Rule     string       `json:"rule,omitempty"`
	Targets  []toolTarget `json:"targets"`
}

var (
	urlPattern    = regexp.MustCompile(`(?i)\b[a-z][a-z0-9+.-]{1,15}://[^\s'"<>()\x60\\|;]+`)
	ipv4Pattern   = regexp.MustCompile(`\b(?:\d{1,3}\.){3}\d{1,3}(?:/\d{1,2})?\b`)
	domainPattern = regexp.MustCompile(`(?i)\b(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]\b`)
	// Programs whose purpose is to reach a remote host. A call to one of them
	// with no recognizable target is asked about rather than allowed.
	networkCommandPattern = regexp.MustCompile(`(?i)(?:^|[\s;&|()$\x60"'])(?:curl|wget|nc|ncat|netcat|nmap|masscan|rustscan|ping|traceroute|tracert|dig|nslookup|host|whois|ssh|scp|sftp|ftp|telnet|sqlmap|ffuf|gobuster|dirb|dirsearch|feroxbuster|nikto|nuclei|hydra|medusa|httpx|subfinder|amass|wfuzz|whatweb|wpscan|smbclient|rpcclient|enum4linux|crackmapexec|netexec|msfconsole|invoke-webrequest|iwr|invoke-restmethod|irm|test-netconnection)(?:\.exe)?(?:$|[\s;&|()"'])`)
	// Lab names without a public suffix that still name hosts.
	internalSuffixes = map[string]bool{"internal": true, "local": true, "lan": true, "test": true, "localhost": true,
		"lab": true, "corp": true, "home": true, "intranet": true, "example": true, "invalid": true, "arpa": true}
	// Last labels that are far more often file extensions than hosts in a shell command.
	fileExtensions = map[string]bool{"sh": true, "py": true, "go": true, "js": true, "mjs": true, "ts": true, "tsx": true,
		"json": true, "yaml": true, "yml": true, "toml": true, "md": true, "txt": true, "log": true, "csv": true, "xml": true,
		"html": true, "htm": true, "css": true, "conf": true, "cfg": true, "ini": true, "env": true, "lock": true, "sum": true,
		"mod": true, "zip": true, "tar": true, "gz": true, "tgz": true, "exe": true, "dll": true, "so": true, "bin": true,
		"png": true, "jpg": true, "jpeg": true, "gif": true, "svg": true, "pdf": true, "ps1": true, "bat": true, "cmd": true,
		"rb": true, "java": true, "rs": true, "c": true, "h": true, "cpp": true, "sql": true, "db": true, "pem": true,
		"key": true, "crt": true, "pcap": true, "out": true, "tmp": true, "bak": true, "old": true, "new": true,
		"tf": true, "cc": true, "in": true, "pl": true, "pm": true, "ai": true, "ml": true, "mo": true, "ps": true,
		"mov": true}
)

// hostLike reports whether a dotted token names a host rather than a file:
// an ICANN or private public suffix, or a common lab-only last label. With
// network set (the command runs a network program), a file-like last label that
// is also a real top-level domain ("evil.sh", "x.zip") still counts as a host,
// so a target cannot hide behind a file-like name; the cost is that a local
// file named next to a network program is checked as a host too.
func hostLike(token string, network bool) bool {
	token = strings.ToLower(strings.TrimSuffix(token, "."))
	last := token[strings.LastIndex(token, ".")+1:]
	if fileExtensions[last] && !network {
		return false
	}
	if internalSuffixes[last] {
		return true
	}
	suffix, icann := publicsuffix.PublicSuffix(token)
	return icann || strings.Contains(suffix, ".")
}

// addTarget appends t unless an equal label is already present.
func addTarget(targets []toolTarget, seen map[string]bool, t toolTarget) []toolTarget {
	if t.Label == "" || seen[t.Label] {
		return targets
	}
	seen[t.Label] = true
	return append(targets, t)
}

func hostTarget(host string, network bool) (toolTarget, bool) {
	host = strings.Trim(strings.ToLower(host), "[]")
	if host == "" {
		return toolTarget{}, false
	}
	if ip := net.ParseIP(host); ip != nil {
		return toolTarget{IPs: []string{ip.String()}, Label: ip.String()}, true
	}
	if !hostLike(host, network) {
		return toolTarget{}, false
	}
	return toolTarget{Domains: []string{host}, Label: host}, true
}

// scanText extracts URL, IPv4/CIDR and domain targets from free text, such as a
// shell command. URL spans are consumed first so their hosts are not repeated.
func scanText(text string, network bool, targets []toolTarget, seen map[string]bool) []toolTarget {
	rest := text
	for _, raw := range urlPattern.FindAllString(text, -1) {
		rest = strings.Replace(rest, raw, " ", 1)
		u, err := url.Parse(strings.TrimRight(raw, ".,"))
		if err != nil || u.Hostname() == "" {
			continue
		}
		t, ok := hostTarget(u.Hostname(), true)
		if !ok {
			// An unrecognized host in a URL is still a network target; keep it so the
			// allowlist decides instead of silently dropping it.
			t = toolTarget{Domains: []string{strings.ToLower(u.Hostname())}}
		}
		t.URLs = []string{u.String()}
		t.Label = u.String()
		targets = addTarget(targets, seen, t)
	}
	for _, raw := range ipv4Pattern.FindAllString(rest, -1) {
		ipPart, bits, hasMask := strings.Cut(raw, "/")
		if net.ParseIP(ipPart) == nil {
			continue
		}
		if !hasMask {
			targets = addTarget(targets, seen, toolTarget{IPs: []string{ipPart}, Label: ipPart})
			continue
		}
		_, network, err := net.ParseCIDR(ipPart + "/" + bits)
		if err != nil {
			continue
		}
		// A range is allowed only when both of its ends are: test them as two targets.
		first := network.IP.To4()
		last := make(net.IP, len(first))
		for i := range first {
			last[i] = first[i] | ^network.Mask[i]
		}
		targets = addTarget(targets, seen, toolTarget{IPs: []string{first.String()}, Label: raw + " (" + first.String() + ")"})
		targets = addTarget(targets, seen, toolTarget{IPs: []string{last.String()}, Label: raw + " (" + last.String() + ")"})
	}
	for _, raw := range domainPattern.FindAllString(rest, -1) {
		if net.ParseIP(raw) != nil {
			continue
		}
		if t, ok := hostTarget(raw, network); ok {
			targets = addTarget(targets, seen, t)
		}
	}
	return targets
}

// Fields of other tools (MCP browser and HTTP tools) that name a destination.
var targetFields = map[string]bool{"url": true, "uri": true, "href": true, "host": true, "hostname": true,
	"target": true, "address": true, "endpoint": true, "domain": true, "ip": true}

func collectTargetFields(v any, out *[]string) {
	switch x := v.(type) {
	case map[string]any:
		keys := make([]string, 0, len(x))
		for k := range x {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		for _, k := range keys {
			if s, ok := x[k].(string); ok && targetFields[strings.ToLower(k)] {
				*out = append(*out, s)
				continue
			}
			collectTargetFields(x[k], out)
		}
	case []any:
		for _, item := range x {
			collectTargetFields(item, out)
		}
	}
}

// extractToolTargets returns the network targets of one tool call and whether
// the call runs a program whose purpose is network access.
func extractToolTargets(toolName string, input json.RawMessage) ([]toolTarget, bool) {
	var decoded any
	_ = json.Unmarshal(input, &decoded)
	fields, _ := decoded.(map[string]any)
	seen := map[string]bool{}
	var targets []toolTarget
	switch toolName {
	case "Bash", "PowerShell", "Monitor":
		command, _ := fields["command"].(string)
		network := networkCommandPattern.MatchString(command)
		targets = scanText(command, network, targets, seen)
		// Monitor can also watch a URL source instead of a command.
		var values []string
		collectTargetFields(decoded, &values)
		for _, value := range values {
			targets = scanText(value, true, targets, seen)
		}
		return targets, network || (toolName == "Monitor" && len(values) > 0)
	case "WebFetch":
		raw, _ := fields["url"].(string)
		return scanText(raw, true, targets, seen), true
	default:
		var values []string
		collectTargetFields(decoded, &values)
		for _, value := range values {
			before := len(targets)
			targets = scanText(value, true, targets, seen)
			if len(targets) == before {
				// A bare host in a dedicated field ("example.internal") without a scheme.
				if t, ok := hostTarget(value, true); ok {
					targets = addTarget(targets, seen, t)
				}
			}
		}
		return targets, len(values) > 0
	}
}

// toolCheckPolicy holds the rules one decision is made against.
type toolCheckPolicy struct {
	Lang       locale.Lang
	Rule       *intercept.Decision // matched interception rule, if any
	BlockRules []db.AssetInterceptRule
	AllowRules []db.AssetInterceptRule
}

func anyEnabled(rules []db.AssetInterceptRule) bool {
	for _, r := range rules {
		if r.Enabled {
			return true
		}
	}
	return false
}

// decideToolCheck is the pure decision: deny beats ask beats allow.
func decideToolCheck(targets []toolTarget, networkTool bool, p toolCheckPolicy) toolCheckResult {
	result := toolCheckResult{Decision: "allow", Targets: targets}
	if result.Targets == nil {
		result.Targets = []toolTarget{}
	}
	if p.Rule != nil {
		switch p.Rule.Action {
		case "deny":
			return toolCheckResult{Decision: "deny", Reason: p.Rule.Message, Rule: p.Rule.RuleName, Targets: result.Targets}
		case "ask":
			result.Decision, result.Reason, result.Rule = "ask", p.Rule.Message, p.Rule.RuleName
		}
	}
	if len(targets) == 0 {
		if networkTool && result.Decision == "allow" {
			result.Decision = "ask"
			result.Reason = locale.Text(p.Lang, "The command runs a network tool, but no target could be identified; confirm that the target is authorized")
		}
		return result
	}
	if !anyEnabled(p.AllowRules) {
		return toolCheckResult{Decision: "deny", Targets: result.Targets,
			Reason: locale.Text(p.Lang, "The task has no enabled allow rule; add the targets you are authorized to test as allow rules before testing from Claude Code")}
	}
	for _, t := range targets {
		gate := db.EvaluateAssetGateForLanguage(p.Lang, p.BlockRules, p.AllowRules, t.Domains, t.IPs, t.URLs)
		if !gate.Allowed {
			return toolCheckResult{Decision: "deny", Reason: t.Label + ": " + gate.Reason, Targets: result.Targets}
		}
	}
	return result
}

func (s *Server) taskToolCheck(w http.ResponseWriter, r *http.Request) {
	pg := s.pg(w)
	if pg == nil {
		return
	}
	lang := responseLanguage(w)
	taskID, ok := pathInt(r, "id")
	if !ok || taskID <= 0 {
		writeErr(w, 400, locale.Text(lang, "bad task id"))
		return
	}
	if _, ok := s.m.Task(r.PathValue("id")); !ok {
		writeErr(w, 404, locale.Text(lang, "task not found"))
		return
	}
	var req struct {
		ToolName  string          `json:"tool_name"`
		ToolInput json.RawMessage `json:"tool_input"`
	}
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxToolCheckBody))
	if err != nil || json.Unmarshal(body, &req) != nil || strings.TrimSpace(req.ToolName) == "" {
		writeErr(w, 400, locale.Text(lang, "Invalid request format"))
		return
	}
	if len(req.ToolInput) == 0 {
		req.ToolInput = json.RawMessage("{}")
	}
	policy := toolCheckPolicy{Lang: lang}
	if s.m.interceptor != nil {
		if dec, matched := s.m.interceptor.Match(req.ToolName, ruleInput(req.ToolName, req.ToolInput), lang); matched {
			policy.Rule = &dec
		}
	}
	assets := s.assetStore()
	if assets == nil {
		writeErr(w, 503, errDataSourceUnavailable)
		return
	}
	if policy.BlockRules, err = assets.ListAssetInterceptRules(); err != nil {
		writeErr(w, 503, errDataSourceUnavailable)
		return
	}
	taskBlock, taskAllow, err := assets.TaskInterceptRulesSplit(taskID)
	if err != nil {
		writeErr(w, 503, errDataSourceUnavailable)
		return
	}
	policy.BlockRules = append(policy.BlockRules, taskBlock...)
	policy.AllowRules = taskAllow
	targets, networkTool := extractToolTargets(req.ToolName, req.ToolInput)
	writeJSON(w, 200, decideToolCheck(targets, networkTool, policy))
}

// ruleInput is the tool input the interception rules match against. A shell
// call's "description" is Claude's prose about the command, not something that
// runs, so it is left out: otherwise a description such as "halt on error"
// would trip the built-in shutdown rule.
func ruleInput(toolName string, input json.RawMessage) json.RawMessage {
	switch toolName {
	case "Bash", "PowerShell", "Monitor":
	default:
		return input
	}
	var fields map[string]json.RawMessage
	if json.Unmarshal(input, &fields) != nil {
		return input
	}
	delete(fields, "description")
	out, err := json.Marshal(fields)
	if err != nil {
		return input
	}
	return out
}
