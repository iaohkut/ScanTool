package server

import (
	"encoding/json"
	"net/http"
	"strconv"
	"strings"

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
