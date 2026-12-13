package envcompat

import "testing"

func TestPrecedenceCurrentThenScopeWeaverThenArtex(t *testing.T) {
	t.Setenv("ARTEX_X", "artex")
	if got := Get("X"); got != "artex" {
		t.Fatalf("ARTEX_ only: got %q", got)
	}
	t.Setenv("SCOPEWEAVER_X", "scopeweaver")
	if name, got := NonEmpty("X"); name != "SCOPEWEAVER_X" || got != "scopeweaver" {
		t.Fatalf("SCOPEWEAVER_ must beat ARTEX_: got %s=%q", name, got)
	}
	t.Setenv("SCANTOOL_X", " scantool ")
	if name, got := NonEmpty("X"); name != "SCANTOOL_X" || got != "scantool" {
		t.Fatalf("SCANTOOL_ must win and be trimmed: got %s=%q", name, got)
	}
}

func TestBlankCurrentValueFallsThroughForNonEmptyButOverridesForLookup(t *testing.T) {
	t.Setenv("SCANTOOL_Y", "  ")
	t.Setenv("SCOPEWEAVER_Y", "old")
	if got := Get("Y"); got != "old" {
		t.Fatalf("blank current value should fall through, got %q", got)
	}
	if v, ok := Lookup("Y"); !ok || v != "  " {
		t.Fatalf("Lookup must treat an explicit current value as an override, got %q ok=%v", v, ok)
	}
}

func TestUnsetReturnsNothing(t *testing.T) {
	if v, ok := Lookup("DEFINITELY_UNSET_SUFFIX"); ok || v != "" {
		t.Fatalf("unset: got %q ok=%v", v, ok)
	}
	if name, v := NonEmpty("DEFINITELY_UNSET_SUFFIX"); name != "" || v != "" {
		t.Fatalf("unset: got %s=%q", name, v)
	}
}

func TestNamesOrder(t *testing.T) {
	got := Names("Z")
	want := []string{"SCANTOOL_Z", "SCOPEWEAVER_Z", "ARTEX_Z"}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("Names: got %v want %v", got, want)
		}
	}
}
