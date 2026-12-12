package integration

import (
	"github.com/testcontainers/testcontainers-go"
	"github.com/testcontainers/testcontainers-go/modules/postgres"
	"os"
	"os/exec"
	"testing"
)

func TestIsolatedPostgres(t *testing.T) {
	ctx := t.Context()
	p, e := postgres.Run(ctx, "postgres:17.7-alpine", postgres.WithDatabase("lab"), postgres.WithUsername("lab"), postgres.WithPassword("integration-only"), postgres.BasicWaitStrategies())
	testcontainers.CleanupContainer(t, p)
	if e != nil {
		t.Fatal(e)
	}
	dsn, e := p.ConnectionString(ctx, "sslmode=disable")
	if e != nil {
		t.Fatal(e)
	}
	cmd := exec.CommandContext(ctx, "go", "test", "-count=1", "./...")
	cmd.Dir = "../../backend"
	cmd.Env = append(os.Environ(), "TEST_DATABASE_URL="+dsn)
	if output, e := cmd.CombinedOutput(); e != nil {
		t.Fatalf("%v\n%s", e, output)
	}
}
