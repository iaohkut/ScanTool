package server

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strconv"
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
	var gatedBody struct {
		Result struct {
			Results []struct {
				ID    int64 `json:"id"`
				Index int   `json:"index"`
			} `json:"results"`
			Errors []struct {
				Index int    `json:"index"`
				Error string `json:"error"`
			} `json:"errors"`
		} `json:"result"`
	}
	if err := json.Unmarshal(gated.Body.Bytes(), &gatedBody); gated.Code != http.StatusOK || err != nil {
		t.Fatalf("agent-assets: %d %s (%v)", gated.Code, gated.Body.String(), err)
	}
	// The in-scope asset (index 0) is stored; the out-of-scope one (index 1) is refused.
	if r := gatedBody.Result; len(r.Results) != 1 || r.Results[0].Index != 0 || r.Results[0].ID == 0 ||
		len(r.Errors) != 1 || r.Errors[0].Index != 1 ||
		!strings.Contains(r.Errors[0].Error, "evil.example.net") || !strings.Contains(r.Errors[0].Error, "insertion prohibited") {
		t.Fatalf("assets must pass the task's asset gate one by one: %s", gated.Body.String())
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
	var recordedBody struct {
		FindingID string `json:"finding_id"`
	}
	if err := json.Unmarshal(recorded.Body.Bytes(), &recordedBody); err != nil || recordedBody.FindingID == "" {
		t.Fatalf("record response: %s (%v)", recorded.Body.String(), err)
	}
	// The plugin's scantool_list_findings always sends page and limit, which
	// selects the paginated path where task_id filters by task.
	listed := do(http.MethodGet, "/api/exploration/findings?page=1&limit=20&task_id="+task.ID, "")
	var listedBody struct {
		Items []struct {
			FindingID string `json:"finding_id"`
			TaskID    string `json:"task_id"`
			Name      string `json:"name"`
		} `json:"items"`
	}
	if err := json.Unmarshal(listed.Body.Bytes(), &listedBody); err != nil || len(listedBody.Items) != 1 ||
		listedBody.Items[0].TaskID != task.ID || listedBody.Items[0].Name != "Login SQL injection" {
		t.Fatalf("recorded finding not listed for its task: %s (%v)", listed.Body.String(), err)
	}
	findingID, _ := strconv.ParseInt(recordedBody.FindingID, 10, 64)
	reported, err := m.pg.GetFinding(findingID)
	if err != nil || reported == nil || reported.Worker != externalFindingWorker {
		t.Fatalf("recorded finding must carry worker %q: %+v (%v)", externalFindingWorker, reported, err)
	}
	if !s.engine.IsPaused(task.ID) {
		t.Fatal("recording must not start the task")
	}
}
