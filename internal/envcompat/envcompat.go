// Package envcompat resolves product environment variables across the product's
// historical names. The current prefix is SCANTOOL_; SCOPEWEAVER_ (the name before
// the ScanTool rename) and ARTEX_ (the upstream name) are still honoured so an
// existing .env, service unit or CI configuration keeps working after an upgrade.
package envcompat

import (
	"os"
	"strings"
)

// Prefixes lists the accepted environment prefixes, highest priority first.
var Prefixes = [...]string{"SCANTOOL_", "SCOPEWEAVER_", "ARTEX_"}

// Names returns every accepted variable name for suffix, highest priority first.
func Names(suffix string) []string {
	names := make([]string, 0, len(Prefixes))
	for _, p := range Prefixes {
		names = append(names, p+suffix)
	}
	return names
}

// Lookup returns the value of the first variable that is set, even to an empty
// string, so an explicit empty current-name value still overrides older names.
func Lookup(suffix string) (value string, ok bool) {
	for _, p := range Prefixes {
		if v, set := os.LookupEnv(p + suffix); set {
			return v, true
		}
	}
	return "", false
}

// NonEmpty returns the name and trimmed value of the first variable whose value
// is not blank. name is empty when none is set.
func NonEmpty(suffix string) (name, value string) {
	for _, p := range Prefixes {
		if v := strings.TrimSpace(os.Getenv(p + suffix)); v != "" {
			return p + suffix, v
		}
	}
	return "", ""
}

// Get is NonEmpty without the name.
func Get(suffix string) string {
	_, v := NonEmpty(suffix)
	return v
}
