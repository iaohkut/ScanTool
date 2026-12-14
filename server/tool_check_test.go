package server

import (
	"encoding/json"
	"reflect"
	"strings"
	"testing"

	"github.com/cskwork/scopeweaver/db"
	"github.com/cskwork/scopeweaver/intercept"
	"github.com/cskwork/scopeweaver/locale"
)

func labels(targets []toolTarget) []string {
	out := []string{}
	for _, t := range targets {
		out = append(out, t.Label)
	}
	return out
}

func TestExtractToolTargets(t *testing.T) {
	cases := []struct {
		name, tool, input string
		want              []string
		network           bool
	}{
		{"url and ip in one command", "Bash", `{"command":"curl -s 'https://app.example.com/login?x=1' && nmap -p 80 10.0.0.5"}`,
			[]string{"https://app.example.com/login?x=1", "10.0.0.5"}, true},
		{"files are not hosts", "Bash", `{"command":"cat config.yaml | jq .host > out.json; python3 exploit.py; echo hosts.allow README.md main.go"}`,
			[]string{}, false},
		{"cidr is tested at both ends", "Bash", `{"command":"nmap -sV 10.0.0.0/24"}`,
			[]string{"10.0.0.0/24 (10.0.0.0)", "10.0.0.0/24 (10.0.0.255)"}, true},
		{"variable target is unknown", "Bash", `{"command":"curl \"$TARGET\""}`, []string{}, true},
		{"lab suffix is a host", "Bash", `{"command":"ping -c1 juice-shop.internal"}`, []string{"juice-shop.internal"}, true},
		{"repository host", "Bash", `{"command":"git clone https://github.com/x/y && cd y"}`, []string{"https://github.com/x/y"}, false},
		{"bare public domain", "Bash", `{"command":"dig +short api.example.org"}`, []string{"api.example.org"}, true},
		{"duplicates collapse", "Bash", `{"command":"curl http://10.0.0.5/ ; curl http://10.0.0.5/"}`, []string{"http://10.0.0.5/"}, true},
		{"powershell", "PowerShell", `{"command":"Invoke-WebRequest -Uri http://lab.test/admin"}`, []string{"http://lab.test/admin"}, true},
		{"webfetch reads only the url", "WebFetch", `{"url":"https://docs.example.com/a","prompt":"compare with other.example.net"}`,
			[]string{"https://docs.example.com/a"}, true},
		{"mcp browser url", "mcp__plugin_playwright_playwright__browser_navigate", `{"url":"http://127.0.0.1:3000/#/login"}`,
			[]string{"http://127.0.0.1:3000/#/login"}, true},
		{"mcp field without scheme", "mcp__x__probe", `{"options":{"host":"db.corp"},"note":"ignore evil.example.com"}`,
			[]string{"db.corp"}, true},
		{"tool without target fields", "mcp__x__list", `{"limit":5}`, []string{}, false},
		{"file names that are also tlds are files", "Bash", `{"command":"terraform validate main.tf && g++ a.cc && perl x.pl && cat README.md"}`, []string{}, false},
		{"a tld-like name next to a network program is a host", "Bash", `{"command":"curl -s evil.sh && wget payload.zip"}`,
			[]string{"evil.sh", "payload.zip"}, true},
		{"monitor command", "Monitor", `{"command":"tail -f access.log | grep 10.0.0.9"}`, []string{"10.0.0.9"}, false},
		{"monitor url source", "Monitor", `{"url":"wss://feed.lab.internal/events"}`, []string{"wss://feed.lab.internal/events"}, true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			targets, network := extractToolTargets(tc.tool, json.RawMessage(tc.input))
			if got := labels(targets); !reflect.DeepEqual(got, tc.want) {
				t.Fatalf("targets = %q, want %q", got, tc.want)
			}
			if network != tc.network {
				t.Fatalf("network = %v, want %v", network, tc.network)
			}
		})
	}
}

func allow(kind, pattern string) db.AssetInterceptRule {
	return db.AssetInterceptRule{Enabled: true, Action: "allow", Kind: kind, Pattern: pattern}
}

func TestDecideToolCheck(t *testing.T) {
	appOnly := []db.AssetInterceptRule{allow("exact_domain", "app.example.com"), allow("cidr", "10.0.0.0/24")}
	govBlock := []db.AssetInterceptRule{{Enabled: true, Kind: "fuzzy_domain", Pattern: ".gov"}}
	cases := []struct {
		name, tool, input string
		rule              *intercept.Decision
		block, allowRules []db.AssetInterceptRule
		decision, reason  string
	}{
		{"deny rule wins without targets", "Bash", `{"command":"rm -rf /tmp/x"}`,
			&intercept.Decision{Action: "deny", RuleName: "rm", Message: "no rm"}, nil, appOnly, "deny", "no rm"},
		{"ask rule", "Bash", `{"command":"ls"}`, &intercept.Decision{Action: "ask", Message: "confirm"}, nil, appOnly, "ask", "confirm"},
		{"network tool without target asks", "Bash", `{"command":"curl $T"}`, nil, nil, appOnly, "ask", "no target could be identified"},
		{"local work is allowed", "Bash", `{"command":"go test ./..."}`, nil, nil, nil, "allow", ""},
		{"targets need an enabled allow rule", "Bash", `{"command":"curl https://app.example.com/"}`, nil, nil,
			[]db.AssetInterceptRule{{Enabled: false, Action: "allow", Kind: "exact_domain", Pattern: "app.example.com"}}, "deny", "no enabled allow rule"},
		{"every target must be allowed", "Bash", `{"command":"curl https://app.example.com/ https://evil.example.net/"}`, nil, nil, appOnly,
			"deny", "https://evil.example.net/"},
		{"allowed targets pass", "Bash", `{"command":"curl https://app.example.com/a && nmap 10.0.0.7"}`, nil, nil, appOnly, "allow", ""},
		{"block rule beats allow", "WebFetch", `{"url":"https://x.gov/"}`, nil, govBlock,
			[]db.AssetInterceptRule{allow("fuzzy_domain", ".gov")}, "deny", "https://x.gov/"},
		{"wide range is not allowed by a narrow rule", "Bash", `{"command":"nmap 10.0.0.0/16"}`, nil, nil, appOnly, "deny", "10.0.255.255"},
		{"range inside the rule", "Bash", `{"command":"nmap 10.0.0.0/25"}`, nil, nil, appOnly, "allow", ""},
		{"ask rule stays ask for allowed targets", "Bash", `{"command":"curl https://app.example.com/"}`,
			&intercept.Decision{Action: "ask", Message: "confirm"}, nil, appOnly, "ask", "confirm"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			targets, network := extractToolTargets(tc.tool, json.RawMessage(tc.input))
			got := decideToolCheck(targets, network, toolCheckPolicy{Lang: locale.En, Rule: tc.rule, BlockRules: tc.block, AllowRules: tc.allowRules})
			if got.Decision != tc.decision || !strings.Contains(got.Reason, tc.reason) {
				t.Fatalf("decision = %q (%q), want %q containing %q", got.Decision, got.Reason, tc.decision, tc.reason)
			}
			if got.Targets == nil {
				t.Fatal("targets must encode as an array")
			}
		})
	}
}

func TestToolCheckMessagesAreTranslated(t *testing.T) {
	for _, key := range []string{
		"The command runs a network tool, but no target could be identified; confirm that the target is authorized",
		"The task has no enabled allow rule; add the targets you are authorized to test as allow rules before testing from Claude Code",
		"vulnclass and summary are required",
	} {
		if err := locale.ValidateTranslations([]string{key}); err != nil {
			t.Fatal(err)
		}
	}
}

func TestRuleInputDropsShellDescriptionOnly(t *testing.T) {
	got := string(ruleInput("Bash", json.RawMessage(`{"command":"make","description":"halt on first error"}`)))
	if strings.Contains(got, "halt") || !strings.Contains(got, `"command":"make"`) {
		t.Fatalf("shell description must not reach rules: %s", got)
	}
	web := `{"url":"https://a.lab/","prompt":"x","description":"keep"}`
	if got := string(ruleInput("WebFetch", json.RawMessage(web))); got != web {
		t.Fatalf("other tools are matched unchanged: %s", got)
	}
}
