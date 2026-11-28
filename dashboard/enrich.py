"""Read-only context for the session rows behind SessionView.

The ``/sessions`` route answers with the same cross-profile rows the Desktop
sidebar reads. This module adds the three things that only exist on disk, and
that the pane needs to answer "what is actually happening right now?":

- ``turn``      — a live turn in ANY profile (``session_turn_leases``). The
                  gateway's own lease is the only persisted proof that a turn is
                  still running; ``is_active`` is a 300-second guess.
- ``subagents`` — how many subagent children are still working for the session.
- ``kanban``    — open cards created from the session, and how many of them wait
                  on a human (``block_kind = needs_input``).

Everything here is best-effort and never writes. A source that is missing,
locked or unreadable drops ITS field and leaves the rest of the route intact: a
status dot must never be able to take the whole list down. The only coupling to
the runtime is the profile enumeration and the kanban path resolution, both
imported lazily inside :func:`discover` so a renamed function fails this module
alone.

The database is opened read-only. These paths are polled by every Desktop
window, and a read that needs a write lock would fight the gateway that owns the
profile.
"""

from __future__ import annotations

import sqlite3
import threading
import time
from pathlib import Path
from typing import Any, Iterable

# The Desktop's own watchdog (SESSION_WATCHDOG_TIMEOUT_MS): a turn that has been
# running this long without new activity is called stalled, not finished. Same
# number here so the pane and the app's status dot never disagree about the word.
STALL_SECONDS = 300.0

# A subagent row without ``ended_at`` is only counted as working while it has
# moved recently; a crashed child leaves the flag behind for good.
SUBAGENT_FRESH_SECONDS = 900.0

# Card states that mean "still on the board". ``done`` and ``archived`` are the
# two the kernel closes with.
CLOSED_TASK_STATUSES = ("done", "archived")

# The card aggregate is board-wide, not per profile, and the boards change on a
# human timescale. A short TTL keeps the /sessions cache miss (8 s) from opening
# a dozen board databases on every poll of every window.
_KANBAN_TTL_SECONDS = 10.0
_kanban_lock = threading.Lock()
_kanban_cache: tuple[float, tuple[str, ...], dict[str, dict[str, int]]] | None = None


def _open(path: Path) -> sqlite3.Connection | None:
    """Read-only connection, short lock wait. None when the file is unusable."""
    try:
        if not Path(path).exists():
            return None
        conn = sqlite3.connect(f"file:{Path(path)}?mode=ro", uri=True, timeout=1.0)
        conn.execute("PRAGMA query_only = ON")
        return conn
    except sqlite3.Error:
        return None


def _close(conn: sqlite3.Connection | None) -> None:
    if conn is not None:
        try:
            conn.close()
        except sqlite3.Error:
            pass


def durable_key(row: dict[str, Any]) -> str:
    """The id a lease and a pin are keyed by: the lineage root when there is one."""
    root = str(row.get("_lineage_root_id") or "").strip()
    return root or str(row.get("id") or "").strip()


def discover() -> tuple[dict[str, Path], list[Path]]:
    """Current profile stores and kanban board databases.

    Raises nothing it cannot survive: the caller treats an exception as "no
    context" and answers the plain session list.
    """
    from hermes_cli import kanban_db
    from hermes_cli.web_routers import profiles as profiles_router

    db_paths: dict[str, Path] = {}
    for name, home in profiles_router._profile_targets("all-sessions enrichment"):
        path = profiles_router._profile_state_db(home)
        if path is not None:
            db_paths[str(name)] = Path(path)

    boards: list[Path] = []
    default_db = Path(kanban_db.kanban_db_path("default"))
    if default_db.exists():
        boards.append(default_db)

    read_meta = getattr(kanban_db, "read_board_metadata", None)
    root = kanban_db.boards_root()
    try:
        children = sorted(root.iterdir()) if root.is_dir() else []
    except OSError:
        children = []

    for child in children:
        if not child.is_dir() or child.name.startswith("_"):
            continue
        try:
            meta = read_meta(child.name) if callable(read_meta) else None
            if isinstance(meta, dict) and meta.get("archived"):
                continue
        except Exception:
            # An unreadable board.json is not a reason to skip a live board.
            pass
        db = Path(kanban_db.kanban_db_path(child.name))
        if db.exists():
            boards.append(db)

    return db_paths, boards


def _profile_context(conn: sqlite3.Connection, now: float) -> tuple[set[str], dict[str, int]]:
    """Live turn keys and working-subagent counts for one profile store."""
    leases: set[str] = set()
    subagents: dict[str, int] = {}

    try:
        rows = conn.execute(
            "SELECT conversation_id FROM session_turn_leases WHERE expires_at > ?",
            (now,),
        ).fetchall()
        leases = {str(row[0]).strip() for row in rows if row and str(row[0] or "").strip()}
    except sqlite3.Error:
        leases = set()

    try:
        rows = conn.execute(
            "SELECT parent_session_id, COUNT(*) FROM sessions"
            " WHERE source = 'subagent' AND ended_at IS NULL"
            "   AND COALESCE(last_activity_at, started_at, 0) >= ?"
            "   AND parent_session_id IS NOT NULL"
            " GROUP BY parent_session_id",
            (now - SUBAGENT_FRESH_SECONDS,),
        ).fetchall()
        subagents = {
            str(row[0]).strip(): int(row[1] or 0)
            for row in rows
            if row and str(row[0] or "").strip()
        }
    except sqlite3.Error:
        subagents = {}

    return leases, subagents


def _board_counts(conn: sqlite3.Connection) -> dict[str, dict[str, int]]:
    """Open-card counts per creating session on one board."""
    placeholders = ",".join("?" for _ in CLOSED_TASK_STATUSES)
    found: dict[str, dict[str, int]] = {}

    try:
        rows = conn.execute(
            "SELECT session_id,"
            "       COUNT(*),"
            "       SUM(CASE WHEN status = 'running' THEN 1 ELSE 0 END),"
            "       SUM(CASE WHEN block_kind = 'needs_input' THEN 1 ELSE 0 END)"
            f" FROM tasks WHERE status NOT IN ({placeholders})"
            "   AND session_id IS NOT NULL AND session_id != ''"
            " GROUP BY session_id",
            CLOSED_TASK_STATUSES,
        ).fetchall()
    except sqlite3.Error:
        return found

    for row in rows:
        key = str(row[0] or "").strip()
        if not key:
            continue
        entry = found.setdefault(key, {"open": 0, "running": 0, "waiting": 0})
        entry["open"] += int(row[1] or 0)
        entry["running"] += int(row[2] or 0)
        entry["waiting"] += int(row[3] or 0)

    return found


def kanban_context(boards: Iterable[Path], now: float | None = None) -> dict[str, dict[str, int]]:
    """Aggregated open-card counts across every board, cached for a few seconds."""
    global _kanban_cache

    paths = tuple(str(Path(board)) for board in boards)
    clock = time.monotonic() if now is None else float(now)

    with _kanban_lock:
        cached = _kanban_cache
        if cached and cached[1] == paths and clock - cached[0] < _KANBAN_TTL_SECONDS:
            return cached[2]

    merged: dict[str, dict[str, int]] = {}
    for board in paths:
        conn = _open(Path(board))
        if conn is None:
            continue
        try:
            for key, counts in _board_counts(conn).items():
                entry = merged.setdefault(key, {"open": 0, "running": 0, "waiting": 0})
                for field in ("open", "running", "waiting"):
                    entry[field] += counts[field]
        finally:
            _close(conn)

    with _kanban_lock:
        _kanban_cache = (clock, paths, merged)

    return merged


def defaults(rows: list[dict[str, Any]]) -> dict[str, list[dict[str, Any]]]:
    """Give every row the three fields and group the rows by profile."""
    by_profile: dict[str, list[dict[str, Any]]] = {}

    for row in rows:
        row["turn"] = None
        row["subagents"] = 0
        row["kanban"] = {"open": 0, "running": 0, "waiting": 0}
        by_profile.setdefault(str(row.get("profile") or "default"), []).append(row)

    return by_profile


def apply_context(
    rows: list[dict[str, Any]],
    *,
    db_paths: dict[str, Path],
    board_paths: Iterable[Path],
    now: float | None = None,
) -> None:
    """Fill ``turn``, ``subagents`` and ``kanban`` on the projected rows.

    Every row gets the three fields, always with a defined shape, so the pane
    never has to guess whether a missing value means "nothing running" or "this
    build does not know".
    """
    stamp = time.time() if now is None else float(now)

    by_profile = defaults(rows)

    for profile, entries in by_profile.items():
        path = db_paths.get(profile)
        if path is None:
            continue

        conn = _open(Path(path))
        if conn is None:
            continue

        try:
            leases, subagents = _profile_context(conn, stamp)
        finally:
            _close(conn)

        if not leases and not subagents:
            continue

        for row in entries:
            keys = {durable_key(row), str(row.get("id") or "").strip()}
            keys.discard("")

            if leases & keys:
                last_active = float(row.get("last_active") or 0)
                quiet = last_active > 0 and stamp - last_active >= STALL_SECONDS
                row["turn"] = "stalled" if quiet else "working"

            for key in keys:
                count = subagents.get(key, 0)
                if count:
                    row["subagents"] = count
                    break

    cards = kanban_context(board_paths)
    if cards:
        for row in rows:
            keys = {durable_key(row), str(row.get("id") or "").strip()}
            keys.discard("")
            for key in keys:
                counts = cards.get(key)
                if counts:
                    row["kanban"] = {field: int(counts[field]) for field in ("open", "running", "waiting")}
                    break


def enrich(rows: list[dict[str, Any]], *, now: float | None = None) -> None:
    """Best-effort entry point used by the route.

    The shape is written first, so a failure below leaves every row with a
    defined (empty) answer instead of a half-filled one.
    """
    if not rows:
        return

    defaults(rows)

    try:
        db_paths, board_paths = discover()
    except Exception:
        return

    try:
        apply_context(rows, db_paths=db_paths, board_paths=board_paths, now=now)
    except Exception:
        # apply_context owns its own failure handling; this is the last line.
        pass
