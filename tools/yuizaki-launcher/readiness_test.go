package main

import (
	"context"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"
)

func TestWaitHTTPRetriesPromptly(t *testing.T) {
	var requests atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		if requests.Add(1) == 1 {
			w.WriteHeader(http.StatusServiceUnavailable)
		}
	}))
	defer server.Close()

	runner := &commandRunner{}
	start := time.Now()
	if err := runner.waitHTTP(context.Background(), "test", server.URL, nil, 3*time.Second); err != nil {
		t.Fatal(err)
	}
	elapsed := time.Since(start)
	t.Logf("readiness retry took %s", elapsed)
	if elapsed > 900*time.Millisecond {
		t.Fatalf("readiness retry took too long: %s", elapsed)
	}
}
