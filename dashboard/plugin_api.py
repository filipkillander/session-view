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

import importlib.util
import inspect
import json
import re
import sys
import time
from pathlib import Path
from types import ModuleType

from fastapi import APIRouter, HTTPException, Query

router = APIRouter()

PLUGIN_ID = "session-view"

# The dashboard loads this file as a standalone module (not a package), so a
# sibling module is loaded by path. One name per module keeps a reload from
# stacking copies in sys.modules.
_ENRICH_MODULE = "hermes_dashboard_plugin_all_sessions_enrich"


def _enrichment() -> ModuleType | None:
    """The sibling ``enrich`` module, or None when this build has no such file."""
    module = sys.modules.get(_ENRICH_MODULE)
    if module is not None:
        return module

    path = Path(__file__).resolve().with_name("enrich.py")
    if not path.exists():
        return None

    spec = importlib.util.spec_from_file_location(_ENRICH_MODULE, path)
    if spec is None or spec.loader is None:
        return None

    loaded = importlib.util.module_from_spec(spec)
    sys.modules[_ENRICH_MODULE] = loaded
    try:
        spec.loader.exec_module(loaded)
    except Exception:
        sys.modules.pop(_ENRICH_MODULE, None)
        raise

    return loaded

# A source filter arrives as one query-string value so the pane can ask for a
# single family in its own, smaller window (cron runs must not compete with
# conversations for the 500-row page). The pattern is the sanitizer: an id is
# what Hermes itself writes as `sessions.source`, nothing else.
_SOURCE_PATTERN = re.compile(r"^[a-z0-9][a-z0-9_.-]{0,39}$")
_SOURCE_LIMIT = 12

# The route is cheap per profile but not free (one DB open per profile), and
# several Desktop windows can poll at once. A short TTL keeps a poll storm from
# multiplying the same scan while staying inside "recent activity" truth.
_CACHE_TTL_SECONDS = 8.0
_cache: dict[tuple[int, int, bool, int, tuple[str, ...]], tuple[float, dict[str, object]]] = {}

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
    # Gren-relationen: panelen ritar en gren under sin förälder och skiljer en
    # riktig gren från /new och rotationsrader (som bär `_reset_from`).
    "parent_session_id",
    "_branched_from",
    "_reset_from",
    # Revisionsräknaren som appens fencade mutationer kräver: namnbytet från
    # radmenyn skickar den som `expected_revision` och får ett rent avslag om
    # raden hunnit ändras i stället för att skriva över någon annans ändring.
    "runtime_revision",
)

_PREVIEW_LIMIT = 240

# --- wire v2 -----------------------------------------------------------------
#
# Det som gör svaret dyrt är inte datan utan dess form: 503 rader × 18 fältnamn
# är 113 KB rena fältnamn, och `preview` (33 KB) renderas bara som rubrik när
# `title` saknas. Panelen får därför raderna som positionella arrayer med en
# kolumnrad som huvud, och bara de värden den faktiskt visar.
#
# Formen är versionsmärkt (`v`), så en pane som inte känner den kan fortsätta
# be om den gamla formen: rutten svarar långt format om klienten inte ber om
# `wire=2`. Ingenting här ändrar vilka sessioner som svaras — bara hur de skrivs.
_WIRE_VERSION = 2
_WIRE_COLUMNS = (
    "i",  # id
    "t",  # title
    "v",  # preview — bara när title är tom, annars ""
    "p",  # profile
    "s",  # source
    "h",  # handoff_platform
    "l",  # _lineage_root_id
    "a",  # last_active (heltal sekunder)
    "m",  # message_count
    "f",  # flaggor: 1 pinnad, 2 oläst, 4 is_active
    "k",  # kanban packat: open | running << 10 | waiting << 20
    "u",  # turn ("working" / "stalled" / "")
    "g",  # subagents
    "n",  # parent_session_id — föräldern en gren hör under
    "b",  # _branched_from — grenmarkören (/branch)
    "r",  # _reset_from — /new eller rotation, ingen gren
    "x",  # runtime_revision — fencen för ett namnbyte från radmenyn
)

_FLAG_PINNED = 1
_FLAG_UNREAD = 2
_FLAG_ACTIVE = 4

# Tio bitar per kanban-räknare: ett tak långt över vad en session kan bära, och
# ett värde som ryms i ett litet heltal i stället för ett objekt per rad.
_KANBAN_BITS = 10
_KANBAN_MASK = (1 << _KANBAN_BITS) - 1


def _kanban_packed(kanban: object) -> int:
    if not isinstance(kanban, dict):
        return 0

    def count(name: str) -> int:
        try:
            return max(0, min(int(kanban.get(name) or 0), _KANBAN_MASK))
        except (TypeError, ValueError):
            return 0

    return count("open") | (count("running") << _KANBAN_BITS) | (count("waiting") << (_KANBAN_BITS * 2))


def _wire_row(row: dict[str, object]) -> list[object]:
    """En rad som positionell array; ordningen är ``_WIRE_COLUMNS``.

    ``preview`` är panelens reservrubrik när ``title`` är tom (``titleOf``) och
    visas aldrig annars, så den följer bara med när den kan komma att synas.
    """
    title = row.get("title") or ""
    flags = (_FLAG_PINNED if row.get("pinned") else 0) | (_FLAG_UNREAD if row.get("unread") else 0)
    flags |= _FLAG_ACTIVE if row.get("is_active") else 0

    return [
        row.get("id") or "",
        title,
        "" if title else (row.get("preview") or ""),
        row.get("profile") or "default",
        row.get("source") or "",
        row.get("handoff_platform") or "",
        row.get("_lineage_root_id") or "",
        int(_number(row.get("last_active"))),
        int(_number(row.get("message_count"))),
        flags,
        _kanban_packed(row.get("kanban")),
        row.get("turn") or "",
        int(_number(row.get("subagents"))),
        row.get("parent_session_id") or "",
        row.get("_branched_from") or "",
        row.get("_reset_from") or "",
        int(_number(row.get("runtime_revision"))),
    ]


def encode_payload(payload: dict[str, object], rows: int = 0) -> dict[str, object]:
    """Visa svaret i wire v2, med ``recents`` skuret till ``rows`` rader.

    ``rows=0`` betyder "hela fönstret" (städningen sveper sidor och behöver
    varje rad). Pinnade rader skickas alltid hela: en pinnad session får aldrig
    falla ur listan bara för att panelens fönster är mindre än kärnans.
    """
    pinned = payload.get("pinned")
    recents = payload.get("recents")
    pinned_rows = pinned if isinstance(pinned, list) else []
    recent_rows = recents if isinstance(recents, list) else []
    window = recent_rows[:rows] if rows else recent_rows

    return {
        "v": _WIRE_VERSION,
        "c": list(_WIRE_COLUMNS),
        "pinned": [_wire_row(row) for row in pinned_rows],
        "recents": [_wire_row(row) for row in window],
        "total": payload.get("total", 0),
        "profile_totals": payload.get("profile_totals") or {},
        "errors": payload.get("errors") or [],
        "count": len(pinned_rows) + len(window),
        "recents_total": len(recent_rows),
        "has_more": len(window) < len(recent_rows),
        "generated_at": payload.get("generated_at"),
    }


def _text(value: object) -> str:
    return value.strip() if isinstance(value, str) else ""


def _number(value: object) -> float:
    try:
        return float(value)  # type: ignore[arg-type]
    except (TypeError, ValueError):
        return 0.0


def _resolved_default(value: object) -> object:
    """A FastAPI parameter default (``Query(...)`` & co) as the value it wraps.

    FastAPI only resolves those wrappers for a registered route. A caller that
    invokes the handler in-process gets the object itself, and the aggregation
    body compares against it — ``int <= Query`` is a ``TypeError`` per profile,
    which reads as "every profile failed" rather than as a broken route.
    """
    if type(value).__module__.split(".")[0] == "fastapi" and hasattr(value, "default"):
        return getattr(value, "default")
    return value


def aggregation_payload(route, **kwargs) -> dict[str, object]:
    """Call the core aggregation route and return its payload as a dict.

    Hermes ships this route in two shapes and both must stay readable here: the
    original handler (keyword arguments only, a plain dict back) and, since the
    ETag work of 2026-12-07, a handler that takes the Starlette request first
    and answers a serialized response with a content ETag. An in-process call
    has no request and no conditional header to match, so it passes ``None``
    and decodes the body again; asking for a dict keeps the route working on
    either runtime instead of pinning it to one core revision.
    """
    try:
        parameters = inspect.signature(route).parameters
    except (TypeError, ValueError):  # pragma: no cover - exotic callables
        parameters = {}

    required_request = parameters.get("request")
    if required_request is not None and required_request.default is inspect.Parameter.empty:
        kwargs = {"request": None, **kwargs}

    for name, parameter in parameters.items():
        if name in kwargs or parameter.default is inspect.Parameter.empty:
            continue
        resolved = _resolved_default(parameter.default)
        if resolved is not parameter.default:
            kwargs[name] = resolved

    answer = route(**kwargs)
    body = getattr(answer, "body", answer)
    if isinstance(body, (bytes, bytearray)):
        body = json.loads(bytes(body).decode("utf-8"))

    if not isinstance(body, dict):
        raise TypeError(
            f"aggregation route answered {type(answer).__name__}, not a session payload"
        )

    return body


def project_row(row: dict[str, object]) -> dict[str, object]:
    """Trim one aggregated session row to what the pane renders, safely typed."""
    projected: dict[str, object] = {}
    for field in _FIELDS:
        value = row.get(field)
        if field in ("last_active", "started_at"):
            projected[field] = _number(value)
        elif field in ("message_count", "runtime_revision"):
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


def parse_sources(value: object) -> list[str] | None:
    """Split and sanitize the comma-separated source filter.

    Unknown shapes are dropped rather than rejected: the pane only forwards ids
    it read from this same route, and a stale id must narrow the list, never
    break it. ``None`` when nothing survives, which means "no source filter".
    """
    if not value:
        return None

    sources: list[str] = []
    for part in str(value).split(","):
        item = part.strip().lower()
        if item and _SOURCE_PATTERN.fullmatch(item) and item not in sources:
            sources.append(item)
        if len(sources) >= _SOURCE_LIMIT:
            break

    return sources or None


def _collect(
    limit: int,
    offset: int,
    include_cron: bool,
    sources: list[str] | None = None,
    min_messages: int = 1,
    fresh: bool = False,
) -> dict[str, object]:
    key = (limit, offset, include_cron, min_messages, tuple(sources or ()))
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
        payload = aggregation_payload(
            get_profiles_sessions,
            limit=limit,
            offset=offset,
            min_messages=min_messages,
            archived="exclude",
            order="recent",
            profile="all",
            source=None,
            sources=",".join(sources) if sources else None,
            exclude_sources=None if (sources or include_cron) else "cron",
            full=False,
        )
    except HTTPException:
        raise
    except Exception as error:  # pragma: no cover - defensive, runtime coupling
        raise HTTPException(
            status_code=500,
            detail=f"Session aggregation failed: {type(error).__name__}",
        ) from error

    session_rows = payload.get("sessions")
    rows = [
        project_row(row)
        for row in (session_rows if isinstance(session_rows, list) else [])
        if isinstance(row, dict)
    ]

    # Live context (turn lease, subagents, open kanban cards) is read from disk,
    # best-effort: nothing here may take the session list down with it.
    try:
        enrichment = _enrichment()
        if enrichment is not None:
            enrichment.enrich(rows)
    except Exception:
        pass

    grouped = split_rows(rows)
    result: dict[str, object] = {
        "pinned": grouped["pinned"],
        "recents": grouped["recents"],
        "total": int(_number(payload.get("total"))),
        "profile_totals": payload.get("profile_totals") or {},
        "errors": _public_errors(payload.get("errors")),
        "count": len(rows),
        "generated_at": time.time(),
    }

    _cache[key] = (now + _CACHE_TTL_SECONDS, result)
    if len(_cache) > 16:
        _cache.clear()
    return result


def _public_errors(errors: object) -> list[str]:
    """Kärnans felmeddelanden kan bära absoluta state.db-sökvägar. Panelen visar
    bara antalet, så ytan behöver aldrig mer än en generisk orsak per post."""
    if not isinstance(errors, list):
        return []

    out = []
    for item in errors[:20]:
        text = str(item)
        # Klipp bort allt som ser ut som en sökväg eller ett hem.
        for marker in ('/Users/', '/home/', '/var/folders/', '\\Users\\'):
            index = text.find(marker)
            if index != -1:
                text = text[:index].rstrip(' :,-') + ' <path>'
                break
        out.append(text[:200])

    return out


@router.get("/health")
def health() -> dict[str, object]:
    """Bounded identity, no profile paths or secrets."""
    return {"ok": True, "plugin": PLUGIN_ID}


@router.get("/sessions")
def sessions(
    limit: int = Query(500, ge=1, le=500),
    offset: int = Query(0, ge=0, le=10_000),
    include_cron: bool = False,
    fresh: bool = False,
    sources: str | None = None,
    min_messages: int = Query(1, ge=0, le=100),
    wire: int = Query(1, ge=1, le=2),
    rows: int = Query(0, ge=0, le=500),
) -> dict[str, object]:
    """Cross-profile session rows: pinned group first, then recent activity.

    ``sources`` is a comma-separated source filter (``sources=cron``). The pane
    uses it for its own, smaller cron window so cron runs never compete with
    conversations for the page. ``min_messages=0`` also returns sessions that
    were started but never got a message, which is how the pane finds its empty
    threads for cleanup. ``include_cron`` is off by default for the same reason
    as ``sources``: cron runs are their own surface in the sidebar. ``fresh``
    skips the short cache — a user action (pin, refresh) may not wait out the
    TTL.

    ``wire=2`` answers the compact form (:func:`encode_payload`) instead of one
    object per row; ``rows`` then caps how many unpinned rows travel, which is
    what keeps the pane's poll inside one cheap read on the plugin-host pipe.
    Neither one narrows the window the rows are taken from: ``limit``/``offset``
    still decide that, and every pinned row in it is always answered.
    """
    payload = _collect(
        limit,
        offset,
        include_cron,
        parse_sources(sources),
        min_messages,
        fresh,
    )

    return encode_payload(payload, rows) if wire >= 2 else payload
