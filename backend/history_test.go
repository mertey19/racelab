package main

import "testing"

func TestHistoryLimit(t *testing.T) {
	for _, raw := range []string{"-1", "all", "1.5"} {
		if _, err := historyLimit(raw); err == nil {
			t.Fatalf("accepted %q", raw)
		}
	}
	for raw, want := range map[string]int{"": 0, "0": 0, "10": 10} {
		if got, err := historyLimit(raw); err != nil || got != want {
			t.Fatal(raw, got, err)
		}
	}
}
func TestHistoryKeepsWholeBatches(t *testing.T) {
	db := sandboxDB(t)
	ctx := t.Context()
	ids := []string{"old", "in-flight", "sent-later", "ready", "active", "warmup", "first", "second", "recent"}
	for i, id := range ids {
		cfg := defaults()
		if i >= 5 && i <= 7 {
			cfg.Group = "together"
		}
		if err := create(ctx, db, id, cfg, 10); err != nil {
			t.Fatal(err)
		}
		mustExec(t, db, "update experiments set created=to_timestamp($2),state='finished',result='{}' where id=$1", id, i+1)
		mustExec(t, db, "insert into snapshots values($1,1,'{}')", id)
	}
	mustExec(t, db, "update experiments set state='ready',result=null where id='ready'")
	mustExec(t, db, "update experiments set state='running',result=null where id='active'")
	mustExec(t, db, "insert into reservations(id,token) values ('old','booking')")
	mustExec(t, db, `insert into outbox(id,token,sent,outcome) values
       ('old','booking',true,'confirmed'),('in-flight','a',true,null),('sent-later','b',false,'confirmed')`)
	check := func(keep int, want []string) {
		t.Helper()
		if err := pruneHistory(ctx, db, keep); err != nil {
			t.Fatal(err)
		}
		var left []string
		if err := db.QueryRow(ctx, "select array_agg(id order by created) from experiments").Scan(&left); err != nil {
			t.Fatal(err)
		}
		if len(left) != len(want) {
			t.Fatal(keep, left)
		}
		for i, v := range left {
			if v != want[i] {
				t.Fatal(keep, left)
			}
		}
	}
	check(0, ids)
	check(2, ids[1:])
	check(1, []string{"in-flight", "sent-later", "ready", "active", "recent"})
	mustExec(t, db, "update outbox set outcome='confirmed',sent=true")
	check(1, []string{"ready", "active", "recent"})
}
