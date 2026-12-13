package config

import (
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// The distributed example should work with PostgreSQL's standard port after the
// user supplies a real database and credentials. Explicit custom ports remain valid.
func TestExamplePostgresDSN(t *testing.T) {
	path, err := filepath.Abs("../config.example.json")
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv("SCANTOOL_CONFIG", "")
	t.Setenv("ARTEX_CONFIG", path)
	t.Setenv("SCANTOOL_PG_DSN", "")
	t.Setenv("ARTEX_PG_DSN", "")
	dsn, _, err := PostgresDSN()
	if err != nil {
		t.Fatal(err)
	}
	u, err := url.Parse(dsn)
	if err != nil {
		t.Fatal(err)
	}
	if got := u.Port(); got != "5432" {
		t.Fatalf("example PostgreSQL port = %q, want standard port 5432", got)
	}
}

func TestPostgresDSNPrecedence(t *testing.T) {
	dir := t.TempDir()
	cfgPath := filepath.Join(dir, "config.json")
	os.WriteFile(cfgPath, []byte(`{"database":{"host":"10.1.2.3","port":6000,"user":"u","password":"p","dbname":"d","sslmode":"require"}}`), 0o644)
	t.Setenv("SCANTOOL_CONFIG", cfgPath)
	t.Setenv("ARTEX_CONFIG", "")

	// no env DSN → built from config file fields
	t.Setenv("SCANTOOL_PG_DSN", "")
	t.Setenv("ARTEX_PG_DSN", "")
	got, _, err := PostgresDSN()
	want := "postgres://u:p@10.1.2.3:6000/d?sslmode=require"
	if err != nil || got != want {
		t.Fatalf("from file: got %q err %v want %q", got, err, want)
	}

	// legacy env wins over config file
	t.Setenv("ARTEX_PG_DSN", "postgres://legacywins/x")
	if got, _, err := PostgresDSN(); err != nil || got != "postgres://legacywins/x" {
		t.Fatalf("legacy env should win over file, got %q err %v", got, err)
	}

	// primary SCANTOOL_PG_DSN wins over legacy ARTEX_PG_DSN
	t.Setenv("SCANTOOL_PG_DSN", "postgres://envwins/x")
	if got, _, err := PostgresDSN(); err != nil || got != "postgres://envwins/x" {
		t.Fatalf("SCANTOOL_PG_DSN should win, got %q err %v", got, err)
	}

	// no env, no file → error (no built-in default)
	t.Setenv("SCANTOOL_PG_DSN", "")
	t.Setenv("ARTEX_PG_DSN", "")
	t.Setenv("SCANTOOL_CONFIG", filepath.Join(dir, "nope.json"))
	if got, _, err := PostgresDSN(); err == nil {
		t.Fatalf("missing config should error, got %q", got)
	}

	// full dsn in config file is used verbatim
	os.WriteFile(cfgPath, []byte(`{"database":{"dsn":"postgres://full/dsn"}}`), 0o644)
	t.Setenv("SCANTOOL_CONFIG", cfgPath)
	if got, _, err := PostgresDSN(); err != nil || got != "postgres://full/dsn" {
		t.Fatalf("file dsn verbatim, got %q err %v", got, err)
	}
}

// Installs configured before the ScanTool rename use SCOPEWEAVER_*; those names must keep working
// and rank between the new SCANTOOL_* names and the upstream ARTEX_* names.
func TestPostgresDSNHonorsPreRenameScopeWeaverNames(t *testing.T) {
	dir := t.TempDir()
	cfgPath := filepath.Join(dir, "config.json")
	os.WriteFile(cfgPath, []byte(`{"database":{"dsn":"postgres://file/x"}}`), 0o644)
	t.Setenv("SCANTOOL_CONFIG", "")
	t.Setenv("SCOPEWEAVER_CONFIG", cfgPath)
	t.Setenv("ARTEX_CONFIG", filepath.Join(dir, "ignored.json"))
	if got := Path(); got != cfgPath {
		t.Fatalf("SCOPEWEAVER_CONFIG should select the file, got %q", got)
	}

	t.Setenv("SCANTOOL_PG_DSN", "")
	t.Setenv("SCOPEWEAVER_PG_DSN", "postgres://prerename/x")
	t.Setenv("ARTEX_PG_DSN", "postgres://upstream/x")
	got, source, err := PostgresDSN()
	if err != nil || got != "postgres://prerename/x" {
		t.Fatalf("SCOPEWEAVER_PG_DSN should beat ARTEX_PG_DSN, got %q err %v", got, err)
	}
	if !strings.Contains(source, "SCOPEWEAVER_PG_DSN") {
		t.Fatalf("source should name the variable actually used, got %q", source)
	}

	t.Setenv("SCANTOOL_PG_DSN", "postgres://current/x")
	if got, _, err := PostgresDSN(); err != nil || got != "postgres://current/x" {
		t.Fatalf("SCANTOOL_PG_DSN should win, got %q err %v", got, err)
	}
}
