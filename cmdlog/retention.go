package main

import (
	"context"
	"database/sql"
	"fmt"
)

const (
	maxExecutions  = 10000
	maxOutputBytes = 100 << 20 // Both stored versions, counted in bytes rather than characters.
)

// migrateRetention also brings an existing database within the new limits. Oversized legacy
// output expires rather than inventing a raw terminal stream from already cleaned text.
func migrateRetention(db *sql.DB) error {
	var version int
	if err := db.QueryRow("PRAGMA user_version").Scan(&version); err != nil || version >= 1 {
		return err
	}
	// A second recorder may start at the same time. Take the write lock before checking again.
	conn, err := db.Conn(context.Background())
	if err != nil {
		return err
	}
	defer conn.Close()
	if _, err = conn.ExecContext(context.Background(), "BEGIN IMMEDIATE"); err != nil {
		return err
	}
	defer conn.ExecContext(context.Background(), "ROLLBACK")
	if err = conn.QueryRowContext(context.Background(), "PRAGMA user_version").Scan(&version); err != nil {
		return err
	}
	if version < 1 {
		_, err = conn.ExecContext(context.Background(), fmt.Sprintf(`
			ALTER TABLE commands ADD COLUMN output_expired INTEGER NOT NULL DEFAULT 0;
			ALTER TABLE commands ADD COLUMN output_bytes INTEGER NOT NULL DEFAULT 0;
			UPDATE commands SET output_bytes = COALESCE(length(CAST(output AS BLOB)), 0) + COALESCE(length(CAST(output_plain AS BLOB)), 0);
			UPDATE commands SET output = NULL, output_plain = NULL, output_bytes = 0, output_expired = 1
			WHERE length(CAST(output AS BLOB)) > %d OR length(CAST(output_plain AS BLOB)) > %d;
			PRAGMA user_version = 1;`, maxCapture+len(reset), maxCapture))
		if err != nil {
			return err
		}
		if _, err = conn.ExecContext(context.Background(), retentionSQL); err != nil {
			return err
		}
	}
	_, err = conn.ExecContext(context.Background(), "COMMIT")
	return err
}

// Only the small byte-count column is scanned, never all the output blobs. Keeping the newest
// suffix means old output cannot displace output from more recent executions.
var retentionSQL = fmt.Sprintf(`
DELETE FROM commands WHERE id <= (SELECT id FROM commands ORDER BY id DESC LIMIT 1 OFFSET %d);
UPDATE commands SET output = NULL, output_plain = NULL, output_bytes = 0, output_expired = 1
WHERE id IN (
	SELECT id FROM (
		SELECT id, output_bytes, SUM(output_bytes) OVER (ORDER BY id DESC) AS total FROM commands
	) WHERE total > %d AND output_bytes > 0
);`, maxExecutions, maxOutputBytes)

func enforceRetention(db *sql.DB) error {
	tx, err := db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err = tx.Exec(retentionSQL); err != nil {
		return err
	}
	return tx.Commit()
}
