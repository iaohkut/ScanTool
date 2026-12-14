package server

import (
	"encoding/json"
	"io"
	"net/http"
	"strconv"
	"strings"

	"github.com/cskwork/scopeweaver/agent"
	"github.com/cskwork/scopeweaver/db"
	"github.com/cskwork/scopeweaver/locale"
)

// externalFindingWorker marks findings reported through the HTTP API by an
// external agent such as the Claude Code plugin, so they stay distinguishable
// from findings of ScanTool's own planner and workers.
const externalFindingWorker = "claude-code"

const maxTaskFindingBody = 2 << 20

// POST /api/tasks/{id}/findings records one confirmed finding on a task. It
// uses the same atomic evidence path as the internal report_finding tool, without
// traffic bindings.
func (s *Server) createTaskFinding(w http.ResponseWriter, r *http.Request) {
	if s.pg(w) == nil {
		return
	}
	lang := responseLanguage(w)
	taskID, ok := pathInt(r, "id")
	if !ok || taskID <= 0 {
		writeErr(w, 400, locale.Text(lang, "bad task id"))
		return
	}
	t, ok := s.m.Task(strconv.FormatInt(taskID, 10))
	if !ok || t.Store == nil {
		writeErr(w, 404, locale.Text(lang, "task not found"))
		return
	}
	var req struct {
		VulnClass string  `json:"vulnclass"`
		Name      string  `json:"name"`
		Severity  string  `json:"severity"`
		Summary   string  `json:"summary"`
		Evidence  string  `json:"evidence"`
		AssetIDs  []int64 `json:"asset_ids"`
	}
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxTaskFindingBody))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&req); err != nil {
		writeErr(w, 400, locale.Text(lang, "Invalid request format"))
		return
	}
	req.VulnClass, req.Summary = strings.TrimSpace(req.VulnClass), strings.TrimSpace(req.Summary)
	req.Severity = strings.ToLower(strings.TrimSpace(req.Severity))
	if req.VulnClass == "" || req.Summary == "" {
		writeErr(w, 400, locale.Text(lang, "vulnclass and summary are required"))
		return
	}
	if !db.ValidSeverity(req.Severity) {
		writeErr(w, 400, locale.Text(lang, "bad severity: ")+req.Severity)
		return
	}
	for _, id := range req.AssetIDs {
		if id <= 0 {
			writeErr(w, 400, locale.Text(lang, "Invalid request format"))
			return
		}
	}
	recorded, err := s.evidenceStore().Record(r.Context(), db.RecordFindingInput{
		TaskID: taskID, ExplorationID: t.Store.ID(),
		VulnClass: req.VulnClass, Name: strings.TrimSpace(req.Name), Severity: req.Severity,
		Summary: req.Summary, Evidence: req.Evidence, Worker: externalFindingWorker, AssetIDs: req.AssetIDs,
	}, nil)
	if err != nil {
		writeError(w, 500, err)
		return
	}
	writeJSON(w, 201, recorded)
}

// POST /api/tasks/{id}/agent-assets records assets reported by an external agent
// through the same insert_assets tool ScanTool's workers use. Unlike the plain
// asset API, the asset gate (global and task block rules, task allow rules)
// rejects out-of-scope assets before anything is written; rejected items are
// listed in the tool's result with their reason.
func (s *Server) createTaskAgentAssets(w http.ResponseWriter, r *http.Request) {
	if s.pg(w) == nil {
		return
	}
	lang := responseLanguage(w)
	taskID, ok := pathInt(r, "id")
	if !ok || taskID <= 0 {
		writeErr(w, 400, locale.Text(lang, "bad task id"))
		return
	}
	t, ok := s.m.Task(strconv.FormatInt(taskID, 10))
	if !ok || t.Store == nil {
		writeErr(w, 404, locale.Text(lang, "task not found"))
		return
	}
	assets := s.m.Assets()
	if assets == nil {
		writeErr(w, 503, errDataSourceUnavailable)
		return
	}
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxTaskFindingBody))
	if err != nil || !json.Valid(body) {
		writeErr(w, 400, locale.Text(lang, "Invalid request format"))
		return
	}
	tools := agent.NewToolSet(t.Store, externalFindingWorker, lang)
	tools.SetTaskID(taskID)
	tools.SetAssetStore(assets, assets.Companies())
	res, err := tools.InsertAssetsTool().Call(locale.WithLang(r.Context(), lang), body, nil)
	if err != nil {
		writeError(w, 500, err)
		return
	}
	var text strings.Builder
	for _, block := range res.Content {
		text.WriteString(block.Text)
	}
	if res.IsError {
		writeJSON(w, 400, map[string]any{"error": text.String()})
		return
	}
	var structured any
	if json.Unmarshal([]byte(text.String()), &structured) == nil {
		writeJSON(w, 200, map[string]any{"result": structured})
		return
	}
	writeJSON(w, 200, map[string]any{"result": text.String()})
}
