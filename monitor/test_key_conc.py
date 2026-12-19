import argparse
import os
import sqlite3
import tempfile
import unittest
from pathlib import Path

import key_conc


def _make_db(path: str, rows):
    con = sqlite3.connect(path)
    try:
        con.execute(
            "CREATE TABLE requests ("
            "row_id INTEGER PRIMARY KEY AUTOINCREMENT,"
            "ts INTEGER NOT NULL,"
            "duration_ms INTEGER,"
            "status INTEGER NOT NULL,"
            "api_key_name TEXT,"
            "is_test INTEGER NOT NULL DEFAULT 0)"
        )
        con.executemany(
            "INSERT INTO requests (ts, duration_ms, status, api_key_name, is_test) VALUES (?, ?, ?, ?, ?)",
            rows,
        )
        con.commit()
    finally:
        con.close()


class KeyConcTests(unittest.TestCase):
    def test_parse_ss_established_handles_4_columns_and_no_loopback_double_count(self):
        sample = (
            "0 0 10.0.0.2:443 198.51.100.10:51234\n"
            "0 0 [::ffff:10.0.0.2]:443 [::ffff:198.51.100.11]:51235\n"
            "0 0 127.0.0.1:3065 127.0.0.1:41000\n"
            "0 0 127.0.0.1:41000 127.0.0.1:3065\n"
            "ESTAB 0 0 172.20.0.2:3065 172.20.0.1:52000\n"
        )
        res = key_conc.parse_ss_established(sample)
        self.assertEqual(res["c443"], 2)
        self.assertEqual(res["gw"], 2)

    def test_sparkline_values_measures_true_overlap_not_serial_count(self):
        now_ms = 100_000
        # 50 sequential 20ms requests inside a single 1s bucket => true max overlap is 1, not 50
        serial = [(now_ms - 1000 + i * 20, now_ms - 1000 + (i + 1) * 20) for i in range(50)]
        vals = key_conc.sparkline_values(serial, now_ms, width=10, span_s=10)
        self.assertEqual(max(vals), 1)

        # 3 truly overlapping requests in the last bucket => max overlap is 3
        parallel = [(now_ms - 500, now_ms - 100), (now_ms - 450, now_ms - 200), (now_ms - 400, now_ms - 150)]
        vals_p = key_conc.sparkline_values(parallel, now_ms, width=10, span_s=10)
        self.assertEqual(vals_p[-1], 3)

    def test_collect_db_counts_long_requests_by_completion_and_excludes_running_tests(self):
        with tempfile.TemporaryDirectory() as td:
            db_path = os.path.join(td, "agent2api.db")
            now_ms = 1_000_000
            _make_db(
                db_path,
                [
                    # Started 90s ago, lasted 85s -> finished 5s ago (MUST count in 60s recent!)
                    (now_ms - 90_000, 85_000, 200, "long-key", 0),
                    # Live running request (non-test)
                    (now_ms - 5_000, None, 0, "live-key", 0),
                    # Live running test probe (MUST be excluded!)
                    (now_ms - 2_000, None, 0, None, 1),
                    # Completed test probe (MUST be excluded!)
                    (now_ms - 3_000, 500, 200, "test-key", 1),
                    # Malicious terminal escape in key name
                    (now_ms - 1_000, 100, 200, "bad\x1b]0;pwn\x07\r\nkey", 0),
                ],
            )
            args = argparse.Namespace(db=db_path, window=300, recent=60, stale=600, watch=None)
            snap = key_conc.collect_db(args, now_ms=now_ms)
            self.assertIn("long-key", snap["keys"])
            self.assertEqual(snap["keys"]["long-key"]["done_r"], 1)
            self.assertEqual(snap["keys"]["long-key"]["dur_sum"], 85_000)
            self.assertIn("live-key", snap["keys"])
            self.assertEqual(snap["keys"]["live-key"]["inflight"], 1)
            self.assertNotIn("test-key", snap["keys"])
            self.assertNotIn("(未知)", snap["keys"])
            self.assertIn("badkey", snap["keys"])

    def test_sqlite_ro_uri_escapes_query_injection(self):
        uri = key_conc._sqlite_ro_uri("foo?mode=rwc#bar.db")
        self.assertTrue(uri.endswith("?mode=ro"))
        self.assertIn("%3Fmode%3Drwc%23bar.db", uri)

    def test_v1_path_matcher(self):
        self.assertTrue(key_conc._is_v1_path("/v1/chat/completions"))
        self.assertTrue(key_conc._is_v1_path("/v1?foo=1"))
        self.assertFalse(key_conc._is_v1_path("/v10/models"))
        self.assertFalse(key_conc._is_v1_path("/v1beta/models"))

    def test_sanitize_and_clip_cjk_and_escapes(self):
        self.assertEqual(key_conc.sanitize_label("\x1b[31mhi\x1b[0m\x1b]2;x\x07\n"), "hi")
        self.assertEqual(key_conc.clip("一二三四五六", 7), "一二三…")


if __name__ == "__main__":
    unittest.main()
