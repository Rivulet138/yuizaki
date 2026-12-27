package main

import "testing"

func TestSupportedNodeVersion(t *testing.T) {
	for _, tc := range []struct {
		version string
		want    bool
	}{
		{"v22.22.1", false},
		{"v22.22.2\n", true},
		{"v22.23.0", true},
		{"v23.0.0", false},
		{"v24.14.9", false},
		{"v24.15.0", true},
		{"v25.9.0", false},
		{"v26.0.0", true},
		{"v26.0.0-rc.1", false},
		{"v26.0.0-rc", false},
		{"invalid", false},
		{bundledNodeVersion, true},
	} {
		if got := supportedNodeVersion(tc.version); got != tc.want {
			t.Errorf("supportedNodeVersion(%q) = %t, want %t", tc.version, got, tc.want)
		}
	}
}
