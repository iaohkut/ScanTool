package server

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/cskwork/scopeweaver/internal/dbtest"
)

// The Claude Code plugin's engagement path end to end: an external task that
// ScanTool never runs, the guard decision endpoint and external finding reports.
func TestClaudeCodeEngagementAPI(t *testing.T) {
	dbtest.DSN(t) // skip unless SCANTOOL_TEST_DSN points at a throwaway DB
	m, err := NewManager(t.TempDir(), "")
	if err != nil {
		t.Skipf("postgres unavailable (%v) - skipping", err)
	}
	defer m.Close()
	td := t.TempDir()
	s := New(context.Background(), m, td, td, td)
	h := s.Handler()
	token, err := signJWT(s.jwtKey)
	if err != nil {
		t.Fatalf("sign jwt: %v", err)
	}
	do := func(method, path, body string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, path, strings.NewReader(body))
		req.Header.Set("Authorization", "Bearer "+token)
		req.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		return rec
	}

	created := do(http.MethodPost, "/api/tasks", `{"description":"lab https://app.lab.internal","goal":"find issues","start":false,
		"intercept_rules":[{"enabled":true,"action":"allow","kind":"exact_domain","pattern":"app.lab.internal"}]}`)
	if created.Code != http.StatusCreated {
		t.Fatalf("create: %d %s", created.Code, created.Body.String())
	}
	var task TaskDTO
	if err := json.Unmarshal(created.Body.Bytes(), &task); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { do(http.MethodDelete, "/api/tasks/"+task.ID, "") })
	if !task.Paused {
		t.Fatalf("start=false must create a paused task: %+v", task)
	}
	stored, ok := m.Task(task.ID)
	if !ok || !stored.lifecycleSnapshot().Paused || !s.engine.IsPaused(task.ID) {
		t.Fatal("the pause must be persisted and known to the engine before any admission")
	}

	check := func(tool, input string) toolCheckResult {
		t.Helper()
		rec := do(http.MethodPost, "/api/tasks/"+task.ID+"/tool-check", `{"tool_name":"`+tool+`","tool_input":`+input+`}`)
		if rec.Code != http.StatusOK {
			t.Fatalf("tool-check: %d %s", rec.Code, rec.Body.String())
		}
		var out toolCheckResult
		if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
			t.Fatal(err)
		}
		return out
	}
	if got := check("Bash", `{"command":"curl -s https://app.lab.internal/login"}`); got.Decision != "allow" {
		t.Fatalf("allowed target: %+v", got)
	}
	if got := check("Bash", `{"command":"curl https://app.lab.internal/ https://evil.example.net/"}`); got.Decision != "deny" ||
		!strings.Contains(got.Reason, "evil.example.net") {
		t.Fatalf("one disallowed target must deny the call: %+v", got)
	}
	if got := check("WebFetch", `{"url":"https://x.gov/","prompt":"read"}`); got.Decision != "deny" {
		t.Fatalf("global block rule: %+v", got)
	}
	if got := check("Bash", `{"command":"go test ./..."}`); got.Decision != "allow" {
		t.Fatalf("local command: %+v", got)
	}
	if rec := do(http.MethodPost, "/api/tasks/999999999/tool-check", `{"tool_name":"Bash","tool_input":{}}`); rec.Code != http.StatusNotFound {
		t.Fatalf("missing task: %d", rec.Code)
	}
	if rec := do(http.MethodPost, "/api/tasks/"+task.ID+"/tool-check", `{"tool_input":{}}`); rec.Code != http.StatusBadRequest {
		t.Fatalf("missing tool name: %d", rec.Code)
	}

	gated := do(http.MethodPost, "/api/tasks/"+task.ID+"/agent-assets",
		`{"assets":[{"type":"subdomain","domain":"app.lab.internal"},{"type":"subdomain","domain":"evil.example.net"}]}`)
	if gated.Code != http.StatusOK || !strings.Contains(gated.Body.String(), "evil.example.net") ||
		!strings.Contains(gated.Body.String(), "insertion prohibited") || strings.Count(gated.Body.String(), "app.lab.internal") == 0 {
		t.Fatalf("assets must pass the task's asset gate one by one: %d %s", gated.Code, gated.Body.String())
	}
	if rec := do(http.MethodPost, "/api/tasks/"+task.ID+"/findings", `{"vulnclass":"sqli","severity":"info","summary":"x"}`); rec.Code != http.StatusBadRequest {
		t.Fatalf("invalid severity: %d", rec.Code)
	}
	if rec := do(http.MethodPost, "/api/tasks/"+task.ID+"/findings", `{"vulnclass":"sqli","severity":"high","summary":"x","shell":"y"}`); rec.Code != http.StatusBadRequest {
		t.Fatalf("unknown field: %d", rec.Code)
	}
	recorded := do(http.MethodPost, "/api/tasks/"+task.ID+"/findings",
		`{"vulnclass":"sqli","name":"Login SQL injection","severity":"high","summary":"Boolean-based","evidence":"' OR 1=1 returned every row"}`)
	if recorded.Code != http.StatusCreated || !strings.Contains(recorded.Body.String(), `"finding_id"`) {
		t.Fatalf("record: %d %s", recorded.Code, recorded.Body.String())
	}
	listed := do(http.MethodGet, "/api/exploration/findings?task_id="+task.ID, "")
	if !strings.Contains(listed.Body.String(), "Login SQL injection") || !strings.Contains(listed.Body.String(), externalFindingWorker) {
		t.Fatalf("recorded finding not listed with its worker: %s", listed.Body.String())
	}
	if !s.engine.IsPaused(task.ID) {
		t.Fatal("recording must not start the task")
	}
}
