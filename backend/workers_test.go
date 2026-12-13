package main

import (
	"testing"
	"time"
)

func TestConsumerScaling(t *testing.T) {
	w := consumerPool{limit: 6}
	base := time.Now()
	for _, step := range []struct {
		seconds, pending int
		reduced          bool
		want             int
	}{
		{0, 0, false, 3}, {1, 100, false, 5}, {2, 1, false, 5},
		{4, 5000, false, 6}, {5, 0, false, 6}, {9, 0, false, 6}, {10, 0, false, 3},
		{11, 200, true, 1}, {12, 200, false, 6},
	} {
		if got := w.size(base.Add(time.Duration(step.seconds)*time.Second), step.pending, step.reduced); got != step.want {
			t.Fatalf("after %ds: got %d consumers, want %d", step.seconds, got, step.want)
		}
	}
	w.limit = 2
	if got := w.size(base, 100, true); got != 1 {
		t.Fatal(got)
	}
	if got := w.size(base, 100, false); got != 2 {
		t.Fatal(got)
	}
	for _, raw := range []string{"0", "-1", "11", "none"} {
		if _, err := workerLimit(raw); err == nil {
			t.Fatal(raw)
		}
	}
}

func TestWorkerHeartbeats(t *testing.T) {
	db := sandboxDB(t)
	mustExec(t, db, `insert into worker_status values
        ('dead',5,5,6,now()-interval '1 minute'),('a',3,4,6,now()),('b',2,2,3,now())`)
	stats, err := workerSnapshot(t.Context(), db)
	if err != nil || stats == nil || stats.Connected != 5 || stats.Target != 6 || stats.Limit != 9 {
		t.Fatal(stats, err)
	}
	mustExec(t, db, "delete from worker_status where id<>'dead'")
	if stats, err := workerSnapshot(t.Context(), db); err != nil || stats != nil {
		t.Fatal(stats, err)
	}
}
func TestSettledDelivery(t *testing.T) {
	db := sandboxDB(t)
	ctx := t.Context()
	id := testRun(t, db, 2)
	mustExec(t, db, "insert into outbox(id,token,sent) values($1,'one',true)", id)
	for range 2 {
		if err := process(ctx, db, order{ID: id, Key: "one"}); err != nil {
			t.Fatal(err)
		}
	}
	counts, err := audit(ctx, db, id)
	if err != nil || counts.Confirmed != 1 || counts.Processed != 1 || counts.Remaining != 1 {
		t.Fatal(counts, err)
	}
	if err := process(ctx, db, order{ID: "expired", Key: "old"}); err != nil {
		t.Fatal(err)
	}
}
