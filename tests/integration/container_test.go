package integration

import (
	"os"
	"os/exec"
	"testing"

	"github.com/testcontainers/testcontainers-go"
	"github.com/testcontainers/testcontainers-go/modules/postgres"
)

func TestIsolatedPostgres(t *testing.T) {
	ctx := t.Context()
	p, e := postgres.Run(ctx, "postgres:17.7-alpine", postgres.WithDatabase("lab"), postgres.WithUsername("lab"), postgres.WithPassword("integration-only"), postgres.BasicWaitStrategies())
	if e != nil {
		t.Fatal(e)
	}
	testcontainers.CleanupContainer(t, p)
	dsn, e := p.ConnectionString(ctx, "sslmode=disable")
	if e != nil {
		t.Fatal(e)
	}
	cmd := exec.CommandContext(ctx, "go", "test", "-v", "-count=1", "./...")
	cmd.Dir = "../../backend"
	cmd.Env = append(os.Environ(), "TEST_DATABASE_URL="+dsn)
	output, e := cmd.CombinedOutput()
	t.Logf("Backend checks against isolated PostgreSQL\n%s", output)
	if e != nil {
		t.Fatal(e)
	}
}
