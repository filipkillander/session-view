"""Profile-scoped backend API for the Alla sessioner Desktop plugin.

The plugin's one job is to answer with the same cross-profile session rows the
Desktop sidebar already reads: every profile's ``state.db`` opened once, rows
tagged with their owning profile and sorted by last activity. Hermes already
ships that projection as the ``GET /api/profiles/sessions`` route, so this
backend calls the route function directly instead of re-implementing the
per-profile merge, the pinned back-fill, the subagent scope or the SQL
projection. Nothing here writes: it is a read-only view.

The import is deliberately lazy. A runtime that moved or renamed that function
must fail this ONE route with a readable message, never prevent the plugin from
loading (the Desktop half still registers its pane and surfaces the error).
"""

from __future__ import annotations

import time

from fastapi import APIRouter, HTTPException, Query

router = APIRouter()

PLUGIN_ID = "all-sessions"

# The route is cheap per profile but not free (one DB open per profile), and
# several Desktop windows can poll at once. A short TTL keeps a poll storm from
# multiplying the same scan while staying inside "recent activity" truth.
_CACHE_TTL_SECONDS = 8.0
_cache: dict[tuple[int, int, bool], tuple[float, dict[str, object]]] = {}

# Field allow-list for the wire. The full row carries system prompts, model
# config and usage the pane never renders; sending it over the plugin IPC on
# every poll is waste, and a narrower payload keeps the list responsive at the
# 500-row ceiling.
_FIELDS = (
    "id",
    "title",
    "preview",
    "profile",
    "source",
    "handoff_platform",
    "handoff_state",
    "pinned",
    "archived",
    "unread",
    "is_active",
    "last_active",
    "started_at",
    "message_count",
    "_lineage_root_id",
)

_PREVIEW_LIMIT = 240


def _text(value: object) -> str:
    return value.strip() if isinstance(value, str) else ""


def _number(value: object) -> float:
    try:
        return float(value)  # type: ignore[arg-type]
    except (TypeError, ValueError):
        return 0.0


def project_row(row: dict[str, object]) -> dict[str, object]:
    """Trim one aggregated session row to what the pane renders, safely typed."""
    projected: dict[str, object] = {}
    for field in _FIELDS:
        value = row.get(field)
        if field in ("last_active", "started_at"):
            projected[field] = _number(value)
        elif field == "message_count":
            try:
                projected[field] = int(value)  # type: ignore[arg-type]
            except (TypeError, ValueError):
                projected[field] = 0
        elif field in ("pinned", "archived", "unread", "is_active"):
            projected[field] = bool(value)
        elif field == "preview":
            projected[field] = _text(value)[:_PREVIEW_LIMIT] or None
        else:
            projected[field] = _text(value) or None

    projected["id"] = "" if row.get("id") is None else str(row.get("id")).strip()
    projected["profile"] = _text(row.get("profile")) or "default"
    return projected


def split_rows(rows: list[dict[str, object]]) -> dict[str, list[dict[str, object]]]:
    """Pinned first, then everything else — both newest activity first."""
    ordered = sorted(rows, key=lambda item: _number(item.get("last_active")), reverse=True)
    pinned = [row for row in ordered if row.get("pinned")]
    recents = [row for row in ordered if not row.get("pinned")]
    return {"pinned": pinned, "recents": recents}


def _collect(limit: int, offset: int, include_cron: bool, fresh: bool = False) -> dict[str, object]:
    key = (limit, offset, include_cron)
    cached = _cache.get(key)
    now = time.monotonic()
    if cached and cached[0] > now and not fresh:
        return cached[1]

    try:
        from hermes_cli.web_routers.profiles import get_profiles_sessions
    except Exception as error:  # pragma: no cover - depends on the runtime build
        raise HTTPException(
            status_code=503,
            detail=f"Session aggregation route unavailable: {type(error).__name__}",
        ) from error

    try:
        payload = get_profiles_sessions(
            limit=limit,
            offset=offset,
            min_messages=1,
            archived="exclude",
            order="recent",
            profile="all",
            source=None,
            sources=None,
            exclude_sources=None if include_cron else "cron",
            full=False,
        )
    except HTTPException:
        raise
    except Exception as error:  # pragma: no cover - defensive, runtime coupling
        raise HTTPException(
            status_code=500,
            detail=f"Session aggregation failed: {type(error).__name__}",
        ) from error

    rows = [project_row(row) for row in (payload.get("sessions") or []) if isinstance(row, dict)]
    grouped = split_rows(rows)
    result: dict[str, object] = {
        "pinned": grouped["pinned"],
        "recents": grouped["recents"],
        "total": int(_number(payload.get("total"))),
        "profile_totals": payload.get("profile_totals") or {},
        "errors": payload.get("errors") or [],
        "count": len(rows),
        "generated_at": time.time(),
    }

    _cache[key] = (now + _CACHE_TTL_SECONDS, result)
    if len(_cache) > 16:
        _cache.clear()
    return result


@router.get("/health")
def health() -> dict[str, object]:
    """Bounded identity, no profile paths or secrets."""
    return {"ok": True, "plugin": PLUGIN_ID}


@router.get("/sessions")
def sessions(
    limit: int = Query(500, ge=1, le=500),
    offset: int = Query(0, ge=0),
    include_cron: bool = False,
    fresh: bool = False,
) -> dict[str, object]:
    """Cross-profile session rows: pinned group first, then recent activity.

    ``include_cron`` is off by default: cron runs are their own surface in the
    sidebar and would otherwise push real conversations past the page window.
    ``fresh`` skips the short cache — a user action (pin, refresh) may not wait
    out the TTL.
    """
    return _collect(limit, offset, include_cron, fresh)
