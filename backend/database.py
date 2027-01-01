"""SQLite persistence layer for ConsentGuard AI."""

from __future__ import annotations

import json
import os
import sqlite3
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

PROJECT_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_DB_PATH = PROJECT_ROOT / "data" / "consentguard.db"


def get_db_path(db_path: str | Path | None = None) -> Path:
    """Resolve the SQLite database path."""
    if db_path is not None:
        return Path(db_path)
    env_path = os.getenv("CONSENTGUARD_DB_PATH")
    if env_path:
        return Path(env_path)
    return DEFAULT_DB_PATH


def get_connection(db_path: str | Path | None = None) -> sqlite3.Connection:
    """Open a SQLite connection with row factory enabled."""
    resolved = get_db_path(db_path)
    resolved.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(resolved))
    conn.row_factory = sqlite3.Row
    return conn


_SCANS_EXTRA_COLUMNS: tuple[tuple[str, str], ...] = (
    ("assessed_risk_score", "INTEGER"),
    ("coverage_percent", "REAL"),
    ("confidence_level", "TEXT"),
    ("score_source", "TEXT"),
    ("scorecard_level", "TEXT"),
    ("scorecard_color", "TEXT"),
    ("result_json", "TEXT"),
)


def init_db(db_path: str | Path | None = None) -> None:
    """Initialize database schema and safely migrate new nullable history columns."""
    with get_connection(db_path) as conn:
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS scans (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                url TEXT NOT NULL,
                domain TEXT NOT NULL,
                page_title TEXT DEFAULT '',
                risk_score INTEGER NOT NULL,
                risk_level TEXT NOT NULL,
                findings_json TEXT NOT NULL,
                signals_json TEXT NOT NULL,
                summary TEXT NOT NULL,
                created_at TEXT NOT NULL
            )
            """
        )
        existing_cols = {
            row["name"]
            for row in conn.execute("PRAGMA table_info(scans)").fetchall()
        }
        for col_name, col_type in _SCANS_EXTRA_COLUMNS:
            if col_name not in existing_cols:
                conn.execute(f"ALTER TABLE scans ADD COLUMN {col_name} {col_type}")
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_scans_domain ON scans(domain)"
        )
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_scans_created_at ON scans(created_at DESC)"
        )
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS preferences (
                id INTEGER PRIMARY KEY CHECK (id = 1),
                risk_tolerance TEXT NOT NULL DEFAULT 'balanced',
                reject_non_essential_by_default INTEGER NOT NULL DEFAULT 1,
                block_third_party_sharing INTEGER NOT NULL DEFAULT 1,
                block_location_tracking INTEGER NOT NULL DEFAULT 1,
                updated_at TEXT NOT NULL
            )
            """
        )
        conn.commit()


def save_scan(
    *,
    url: str,
    domain: str,
    page_title: str,
    risk_score: int,
    risk_level: str,
    findings: list[dict[str, Any]],
    signals: dict[str, Any],
    summary: str,
    assessed_risk_score: int | None = None,
    coverage_percent: float | None = None,
    confidence_level: str | None = None,
    score_source: str | None = None,
    scorecard_level: str | None = None,
    scorecard_color: str | None = None,
    result_payload: dict[str, Any] | None = None,
    db_path: str | Path | None = None,
) -> int:
    """Persist a completed scan result and return its row ID."""
    created_at = datetime.now(timezone.utc).isoformat()
    with get_connection(db_path) as conn:
        cursor = conn.execute(
            """
            INSERT INTO scans (
                url, domain, page_title, risk_score, risk_level,
                findings_json, signals_json, summary, created_at,
                assessed_risk_score, coverage_percent, confidence_level,
                score_source, scorecard_level, scorecard_color, result_json
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                url,
                domain,
                page_title,
                risk_score,
                risk_level,
                json.dumps(findings),
                json.dumps(signals),
                summary,
                created_at,
                assessed_risk_score,
                coverage_percent,
                confidence_level,
                score_source,
                scorecard_level,
                scorecard_color,
                json.dumps(result_payload) if result_payload is not None else None,
            ),
        )
        conn.commit()
        return int(cursor.lastrowid)


def _row_to_dict(row: sqlite3.Row) -> dict[str, Any]:
    keys = set(row.keys())
    raw_result = row["result_json"] if "result_json" in keys else None
    parsed_result = json.loads(raw_result) if raw_result else None
    return {
        "id": row["id"],
        "url": row["url"],
        "domain": row["domain"],
        "page_title": row["page_title"],
        "risk_score": row["risk_score"],
        "risk_level": row["risk_level"],
        "findings": json.loads(row["findings_json"]),
        "signals": json.loads(row["signals_json"]),
        "summary": row["summary"],
        "created_at": row["created_at"],
        "assessed_risk_score": row["assessed_risk_score"] if "assessed_risk_score" in keys else None,
        "coverage_percent": row["coverage_percent"] if "coverage_percent" in keys else None,
        "confidence_level": row["confidence_level"] if "confidence_level" in keys else None,
        "score_source": row["score_source"] if "score_source" in keys else None,
        "scorecard_level": row["scorecard_level"] if "scorecard_level" in keys else None,
        "scorecard_color": row["scorecard_color"] if "scorecard_color" in keys else None,
        "result_json": parsed_result,
    }


def count_history(
    domain: str | None = None,
    db_path: str | Path | None = None,
) -> int:
    """Count total stored scans, optionally filtered by domain."""
    with get_connection(db_path) as conn:
        if domain:
            row = conn.execute(
                "SELECT COUNT(*) AS cnt FROM scans WHERE domain = ?",
                (domain,),
            ).fetchone()
        else:
            row = conn.execute("SELECT COUNT(*) AS cnt FROM scans").fetchone()
        return int(row["cnt"] or 0)


def get_history(
    limit: int = 50,
    offset: int = 0,
    domain: str | None = None,
    db_path: str | Path | None = None,
) -> list[dict[str, Any]]:
    """Return recent scans sorted newest first, supporting pagination and domain filter."""
    with get_connection(db_path) as conn:
        if domain:
            rows = conn.execute(
                """
                SELECT * FROM scans
                WHERE domain = ?
                ORDER BY id DESC
                LIMIT ? OFFSET ?
                """,
                (domain, limit, offset),
            ).fetchall()
        else:
            rows = conn.execute(
                """
                SELECT * FROM scans
                ORDER BY id DESC
                LIMIT ? OFFSET ?
                """,
                (limit, offset),
            ).fetchall()
        return [_row_to_dict(row) for row in rows]


def get_scan_by_id(
    scan_id: int,
    db_path: str | Path | None = None,
) -> dict[str, Any] | None:
    """Fetch a single scan record by ID, or None if not found."""
    with get_connection(db_path) as conn:
        row = conn.execute(
            "SELECT * FROM scans WHERE id = ?",
            (scan_id,),
        ).fetchone()
        return _row_to_dict(row) if row is not None else None


def delete_scan(scan_id: int, db_path: str | Path | None = None) -> bool:
    """Delete a single scan by ID. Returns True if deleted."""
    with get_connection(db_path) as conn:
        cursor = conn.execute("DELETE FROM scans WHERE id = ?", (scan_id,))
        conn.commit()
        return cursor.rowcount > 0


def clear_history(db_path: str | Path | None = None) -> int:
    """Delete all scan records and return the number of deleted rows."""
    with get_connection(db_path) as conn:
        cursor = conn.execute("DELETE FROM scans")
        conn.commit()
        return cursor.rowcount


def get_stats(db_path: str | Path | None = None) -> dict[str, Any]:
    """Compute aggregate statistics from stored scans."""
    with get_connection(db_path) as conn:
        agg = conn.execute(
            """
            SELECT
                COUNT(*) AS total_scans,
                COALESCE(AVG(risk_score), 0) AS avg_score,
                SUM(CASE WHEN risk_level IN ('High', 'Critical') THEN 1 ELSE 0 END) AS high_risk_count
            FROM scans
            """
        ).fetchone()

        level_rows = conn.execute(
            """
            SELECT risk_level, COUNT(*) AS cnt
            FROM scans
            GROUP BY risk_level
            """
        ).fetchall()

        top_domains = conn.execute(
            """
            SELECT domain, MAX(risk_score) AS max_score, COUNT(*) AS scan_count
            FROM scans
            GROUP BY domain
            ORDER BY max_score DESC, scan_count DESC
            LIMIT 5
            """
        ).fetchall()

        return {
            "total_scans": int(agg["total_scans"] or 0),
            "average_risk_score": round(float(agg["avg_score"] or 0.0), 1),
            "high_risk_count": int(agg["high_risk_count"] or 0),
            "risk_level_counts": {row["risk_level"]: row["cnt"] for row in level_rows},
            "top_risky_domains": [
                {
                    "domain": row["domain"],
                    "max_score": row["max_score"],
                    "scan_count": row["scan_count"],
                }
                for row in top_domains
            ],
        }


def get_preferences(db_path: str | Path | None = None) -> dict[str, Any]:
    """Load user privacy preferences from SQLite, returning defaults if unset."""
    with get_connection(db_path) as conn:
        row = conn.execute("SELECT * FROM preferences WHERE id = 1").fetchone()
        if row is None:
            return {
                "risk_tolerance": "balanced",
                "reject_non_essential_by_default": True,
                "block_third_party_sharing": True,
                "block_location_tracking": True,
                "require_explicit_approval": True,
            }
        return {
            "risk_tolerance": row["risk_tolerance"],
            "reject_non_essential_by_default": bool(row["reject_non_essential_by_default"]),
            "block_third_party_sharing": bool(row["block_third_party_sharing"]),
            "block_location_tracking": bool(row["block_location_tracking"]),
            "require_explicit_approval": True,
        }


def save_preferences(
    *,
    risk_tolerance: str,
    reject_non_essential_by_default: bool,
    block_third_party_sharing: bool,
    block_location_tracking: bool,
    db_path: str | Path | None = None,
) -> dict[str, Any]:
    """Persist user privacy preferences in SQLite."""
    updated_at = datetime.now(timezone.utc).isoformat()
    with get_connection(db_path) as conn:
        conn.execute(
            """
            INSERT INTO preferences (
                id, risk_tolerance, reject_non_essential_by_default,
                block_third_party_sharing, block_location_tracking, updated_at
            )
            VALUES (1, ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET
                risk_tolerance = excluded.risk_tolerance,
                reject_non_essential_by_default = excluded.reject_non_essential_by_default,
                block_third_party_sharing = excluded.block_third_party_sharing,
                block_location_tracking = excluded.block_location_tracking,
                updated_at = excluded.updated_at
            """,
            (
                risk_tolerance,
                int(reject_non_essential_by_default),
                int(block_third_party_sharing),
                int(block_location_tracking),
                updated_at,
            ),
        )
        conn.commit()
    return get_preferences(db_path=db_path)
