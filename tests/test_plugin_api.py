from __future__ import annotations

import json
import sqlite3
import sys
import tempfile
import types
import unittest
from pathlib import Path


MODULE_PATH = Path(__file__).resolve().parents[1] / "dashboard" / "plugin_api.py"
ENRICH_PATH = MODULE_PATH.with_name("enrich.py")


class HTTPException(Exception):
    def __init__(self, status_code: int, detail: str):
        super().__init__(detail)
        self.status_code = status_code
        self.detail = detail


class APIRouter:
    """Router stub: record the declared routes, keep the handler callable."""

    routes: list[tuple[str, object]] = []

    def get(self, path):
        def decorate(function):
            APIRouter.routes.append((path, function))

            return function

        return decorate


def _query(default, **kwargs):
    return default


def load_module(aggregator=None):
    """Load plugin_api.py with stub fastapi/hermes_cli modules.

    The stubs stay installed: the aggregation import happens lazily inside the
    route, so it must resolve against these stubs at call time, not at load
    time. This is a dedicated test process, so nothing else imports them.
    """
    stub_fastapi = types.SimpleNamespace(APIRouter=APIRouter, HTTPException=HTTPException, Query=_query)
    stub_profiles = types.SimpleNamespace()

    if aggregator is not None:
        stub_profiles.get_profiles_sessions = aggregator

    sys.modules.update({
        "fastapi": stub_fastapi,
        "hermes_cli": types.ModuleType("hermes_cli"),
        "hermes_cli.web_routers": types.ModuleType("hermes_cli.web_routers"),
        "hermes_cli.web_routers.profiles": stub_profiles,
    })

    namespace = {"__name__": "all_sessions_plugin_api"}
    source = MODULE_PATH.read_text(encoding="utf-8")
    exec(compile(source, str(MODULE_PATH), "exec"), namespace)

    return namespace


def row(identifier, *, last_active, pinned=False, profile="lumi", source="desktop", **extra):
    payload = {
        "id": identifier,
        "title": f"Titel {identifier}",
        "preview": "förhandsvisning",
        "profile": profile,
        "source": source,
        "pinned": pinned,
        "archived": False,
        "unread": False,
        "is_active": False,
        "last_active": last_active,
        "started_at": last_active - 10,
        "message_count": 4,
        "_lineage_root_id": None,
        "system_prompt": "hemlig",
        "model_config": {"api_key": "hemlig"},
    }
    payload.update(extra)

    return payload


class PluginApiTests(unittest.TestCase):
    def test_health_contract_is_bounded(self):
        namespace = load_module()
        result = namespace["health"]()

        self.assertEqual(result, {"ok": True, "plugin": "session-view"})

    def test_project_row_keeps_render_fields_and_drops_the_rest(self):
        namespace = load_module()
        projected = namespace["project_row"](row("a", last_active=100.5, title="  Hej  ", preview=None))

        self.assertEqual(projected["id"], "a")
        self.assertEqual(projected["title"], "Hej")
        self.assertIsNone(projected["preview"])
        self.assertEqual(projected["last_active"], 100.5)
        self.assertNotIn("system_prompt", projected)
        self.assertNotIn("model_config", projected)

    def test_project_row_is_defensive_about_missing_and_wrong_types(self):
        namespace = load_module()
        projected = namespace["project_row"]({"id": 7, "last_active": "inte-ett-tal", "message_count": None})

        self.assertEqual(projected["id"], "7")
        self.assertEqual(projected["profile"], "default")
        self.assertEqual(projected["last_active"], 0.0)
        self.assertEqual(projected["message_count"], 0)
        self.assertFalse(projected["pinned"])

    def test_preview_is_capped(self):
        namespace = load_module()
        projected = namespace["project_row"]({"id": "a", "preview": "x" * 1000})

        self.assertEqual(len(projected["preview"]), 240)

    def test_split_rows_pins_first_then_newest_activity(self):
        namespace = load_module()
        rows = [
            row("gammal-pinnad", last_active=10, pinned=True),
            row("ny", last_active=900),
            row("ny-pinnad", last_active=50, pinned=True),
            row("gammal", last_active=5),
        ]

        grouped = namespace["split_rows"]([namespace["project_row"](item) for item in rows])

        self.assertEqual([item["id"] for item in grouped["pinned"]], ["ny-pinnad", "gammal-pinnad"])
        self.assertEqual([item["id"] for item in grouped["recents"]], ["ny", "gammal"])

    def test_sessions_route_uses_recency_order_and_excludes_cron(self):
        seen = {}

        def aggregator(**kwargs):
            seen.update(kwargs)

            return {
                "sessions": [row("a", last_active=1), row("b", last_active=2, pinned=True)],
                "total": 2,
                "profile_totals": {"lumi": 2},
                "errors": [],
            }

        namespace = load_module(aggregator)
        result = namespace["sessions"](limit=500, offset=0, include_cron=False, fresh=True)

        self.assertEqual(seen["order"], "recent")
        self.assertEqual(seen["profile"], "all")
        self.assertEqual(seen["exclude_sources"], "cron")
        self.assertEqual(seen["archived"], "exclude")
        self.assertEqual(seen["min_messages"], 1)
        self.assertEqual([item["id"] for item in result["pinned"]], ["b"])
        self.assertEqual([item["id"] for item in result["recents"]], ["a"])
        self.assertEqual(result["total"], 2)
        self.assertEqual(result["profile_totals"], {"lumi": 2})

    def test_sessions_route_can_include_cron(self):
        seen = {}

        def aggregator(**kwargs):
            seen.update(kwargs)

            return {"sessions": [], "total": 0}

        namespace = load_module(aggregator)
        namespace["sessions"](limit=10, offset=0, include_cron=True, fresh=True)

        self.assertIsNone(seen["exclude_sources"])

    def test_sessions_route_narrows_to_requested_sources(self):
        seen = {}

        def aggregator(**kwargs):
            seen.update(kwargs)

            return {"sessions": [row("cron-1", last_active=5, source="cron")], "total": 1}

        namespace = load_module(aggregator)
        result = namespace["sessions"](limit=200, offset=0, include_cron=False, fresh=True, sources="cron")

        self.assertEqual(seen["sources"], "cron")
        self.assertIsNone(seen["exclude_sources"], "ett uttryckligt källfilter ersätter cron-undantaget")
        self.assertEqual([item["id"] for item in result["recents"]], ["cron-1"])

    def test_parse_sources_sanitizes_and_dedupes(self):
        namespace = load_module()
        parse = namespace["parse_sources"]

        self.assertIsNone(parse(None))
        self.assertIsNone(parse(""))
        self.assertIsNone(parse("../evil,  ,"))
        self.assertEqual(parse("cron, Discord ,cron"), ["cron", "discord"])
        self.assertEqual(len(parse(",".join(f"src{i}" for i in range(40)))), 12)

    def test_cache_separates_source_filters(self):
        calls = []

        def aggregator(**kwargs):
            calls.append(kwargs.get("sources"))

            return {"sessions": [], "total": 0}

        namespace = load_module(aggregator)
        namespace["sessions"](limit=10, offset=0, include_cron=False, fresh=False)
        namespace["sessions"](limit=10, offset=0, include_cron=False, fresh=False, sources="cron")
        namespace["sessions"](limit=10, offset=0, include_cron=False, fresh=False)

        self.assertEqual(calls, [None, "cron"], "källfiltret får egen cache-rad")

    def test_sessions_route_can_include_empty_sessions(self):
        seen = {}

        def aggregator(**kwargs):
            seen.update(kwargs)

            return {"sessions": [row("tom", last_active=5, message_count=0)], "total": 1}

        namespace = load_module(aggregator)
        result = namespace["sessions"](
            limit=500, offset=0, include_cron=False, fresh=True, min_messages=0
        )

        self.assertEqual(seen["min_messages"], 0)
        self.assertEqual([item["id"] for item in result["recents"]], ["tom"])

    def test_sessions_route_defaults_to_one_message(self):
        seen = {}

        def aggregator(**kwargs):
            seen.update(kwargs)

            return {"sessions": [], "total": 0}

        namespace = load_module(aggregator)
        namespace["sessions"](limit=10, offset=0, include_cron=False, fresh=True)

        self.assertEqual(seen["min_messages"], 1, "standardvyn tar aldrig med tomma sessioner")

    def test_sessions_route_reports_a_failed_aggregation(self):
        def aggregator(**kwargs):
            raise RuntimeError("db trasig")

        namespace = load_module(aggregator)

        with self.assertRaises(HTTPException) as caught:
            namespace["sessions"](limit=10, offset=0, include_cron=False, fresh=True)

        self.assertEqual(caught.exception.status_code, 500)

    def test_sessions_route_reports_a_missing_aggregation_route(self):
        namespace = load_module()  # stub utan get_profiles_sessions

        with self.assertRaises(HTTPException) as caught:
            namespace["sessions"](limit=10, offset=0, include_cron=False, fresh=True)

        self.assertEqual(caught.exception.status_code, 503)

    def test_sessions_route_reads_the_request_first_core_shape(self):
        """Kärnan tar request först och svarar en serialiserad ETag-body."""
        seen = {}
        payload = json.dumps({
            "sessions": [row("a", last_active=1)],
            "total": 1,
            "profile_totals": {"lumi": 1},
            "errors": [],
        }).encode("utf-8")

        def aggregator(request, **kwargs):
            seen["request"] = request
            seen.update(kwargs)

            return types.SimpleNamespace(body=payload, status_code=200)

        namespace = load_module(aggregator)
        result = namespace["sessions"](limit=10, offset=0, include_cron=False, fresh=True)

        self.assertIsNone(seen["request"], "en anropslös väg har ingen request att matcha")
        self.assertEqual([item["id"] for item in result["recents"]], ["a"])
        self.assertEqual(result["total"], 1)

    def test_sessions_route_resolves_core_query_defaults(self):
        """Ett oupplöst Query()-default får aldrig nå kärnans jämförelser."""
        seen = {}

        class QueryDefault:
            __module__ = "fastapi.params"

            def __init__(self, default):
                self.default = default

        def aggregator(request, max_messages=QueryDefault(None), **kwargs):
            seen["request"] = request
            seen["max_messages"] = max_messages

            return {"sessions": [], "total": 0}

        namespace = load_module(aggregator)
        namespace["sessions"](limit=10, offset=0, include_cron=False, fresh=True)

        self.assertIsNone(seen["request"])
        self.assertIsNone(seen["max_messages"], "Query(None) ska skickas som None")


def load_enrich():
    """The sibling enrichment module, loaded the way it is under the dashboard."""
    import importlib.util

    spec = importlib.util.spec_from_file_location("all_sessions_enrich_test", ENRICH_PATH)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)

    return module


class EnrichTests(unittest.TestCase):
    """The disk context behind the row badges: leases, subagents, kanban cards.

    Each source is optional, so the shape a row gets when nothing answers is a
    contract too: the pane must never have to guess what a missing value means.
    """

    def setUp(self):
        self.stack = tempfile.TemporaryDirectory()
        self.addCleanup(self.stack.cleanup)
        self.root = Path(self.stack.name)
        self.enrich = load_enrich()

    def store(self, name="state", *, leases=(), subagents=()):
        path = self.root / f"{name}.db"
        conn = sqlite3.connect(path)
        conn.execute(
            "CREATE TABLE session_turn_leases (conversation_id TEXT, holder TEXT, acquired_at REAL, expires_at REAL)"
        )
        conn.execute(
            "CREATE TABLE sessions (id TEXT, source TEXT, parent_session_id TEXT,"
            " ended_at REAL, last_activity_at REAL, started_at REAL)"
        )
        for conversation, expires in leases:
            conn.execute(
                "INSERT INTO session_turn_leases VALUES (?, 'pid=1:turn=1', 0, ?)", (conversation, expires)
            )
        for session, parent, ended, activity in subagents:
            conn.execute(
                "INSERT INTO sessions VALUES (?, 'subagent', ?, ?, ?, 0)", (session, parent, ended, activity)
            )
        conn.commit()
        conn.close()

        return path

    def board(self, name, tasks):
        path = self.root / f"{name}.db"
        conn = sqlite3.connect(path)
        conn.execute("CREATE TABLE tasks (id TEXT, status TEXT, block_kind TEXT, session_id TEXT)")
        for task_id, status, kind, session in tasks:
            conn.execute("INSERT INTO tasks VALUES (?, ?, ?, ?)", (task_id, status, kind, session))
        conn.commit()
        conn.close()

        return path

    def test_a_live_lease_marks_the_turn_working(self):
        now = 1000.0
        store = self.store(leases=[("sess-a", now + 60)])

        rows = [{"id": "sess-a", "profile": "lumi", "last_active": now - 20}]
        self.enrich.apply_context(rows, db_paths={"lumi": store}, board_paths=[], now=now)

        self.assertEqual(rows[0]["turn"], "working")

    def test_a_quiet_lease_is_stalled_not_finished(self):
        now = 1000.0
        store = self.store(leases=[("sess-a", now + 60)])

        rows = [{"id": "sess-a", "profile": "lumi", "last_active": now - self.enrich.STALL_SECONDS - 1}]
        self.enrich.apply_context(rows, db_paths={"lumi": store}, board_paths=[], now=now)

        self.assertEqual(rows[0]["turn"], "stalled")

    def test_an_expired_lease_is_not_a_turn(self):
        now = 1000.0
        store = self.store(leases=[("sess-a", now - 1)])

        rows = [{"id": "sess-a", "profile": "lumi", "last_active": now - 10}]
        self.enrich.apply_context(rows, db_paths={"lumi": store}, board_paths=[], now=now)

        self.assertIsNone(rows[0]["turn"])

    def test_a_lease_is_matched_on_the_lineage_root(self):
        now = 1000.0
        store = self.store(leases=[("root-1", now + 60)])

        rows = [
            {"id": "tip-1", "profile": "lumi", "last_active": now - 5, "_lineage_root_id": "root-1"}
        ]
        self.enrich.apply_context(rows, db_paths={"lumi": store}, board_paths=[], now=now)

        self.assertEqual(rows[0]["turn"], "working")

    def test_working_subagents_are_counted_per_parent(self):
        now = 1000.0
        store = self.store(
            subagents=[
                ("kid-1", "parent-1", None, now - 30),
                ("kid-2", "parent-1", None, now - 10),
                ("kid-3", "parent-2", None, now - 5),
                ("gammal", "parent-2", None, now - 10_000),
                ("klar", "parent-1", now - 5, now - 5),
            ]
        )

        rows = [
            {"id": "parent-1", "profile": "lumi", "last_active": now - 5},
            {"id": "parent-2", "profile": "lumi", "last_active": now - 5},
            {"id": "utan", "profile": "lumi", "last_active": now - 5},
        ]
        self.enrich.apply_context(rows, db_paths={"lumi": store}, board_paths=[], now=now)

        self.assertEqual(rows[0]["subagents"], 2)
        self.assertEqual(rows[1]["subagents"], 1, "en gammal eller avslutad underagent räknas inte")
        self.assertEqual(rows[2]["subagents"], 0)

    def test_open_cards_are_counted_and_split_by_state(self):
        now = 1000.0
        board_a = self.board(
            "lumi",
            [
                ("t1", "running", None, "sess-a"),
                ("t2", "blocked", "needs_input", "sess-a"),
                ("t3", "done", None, "sess-a"),
                ("t4", "archived", None, "sess-a"),
                ("t5", "todo", None, "sess-b"),
            ],
        )
        board_b = self.board("kmros-chat", [("t6", "triage", "needs_input", "sess-a")])

        rows = [
            {"id": "sess-a", "profile": "lumi", "last_active": now},
            {"id": "sess-b", "profile": "lumi", "last_active": now},
            {"id": "sess-c", "profile": "lumi", "last_active": now},
        ]
        self.enrich.apply_context(rows, db_paths={}, board_paths=[board_a, board_b], now=now)

        self.assertEqual(rows[0]["kanban"], {"open": 3, "running": 1, "waiting": 2})
        self.assertEqual(rows[1]["kanban"], {"open": 1, "running": 0, "waiting": 0})
        self.assertEqual(rows[2]["kanban"], {"open": 0, "running": 0, "waiting": 0})

    def test_every_row_gets_the_same_shape_without_context(self):
        now = 1000.0
        rows = [{"id": "sess-a", "profile": "igor", "last_active": now}]

        self.enrich.apply_context(rows, db_paths={}, board_paths=[], now=now)

        self.assertIsNone(rows[0]["turn"])
        self.assertEqual(rows[0]["subagents"], 0)
        self.assertEqual(rows[0]["kanban"], {"open": 0, "running": 0, "waiting": 0})

    def test_a_missing_or_corrupt_store_is_skipped(self):
        now = 1000.0
        broken = self.root / "trasig.db"
        broken.write_text("inte en databas", encoding="utf-8")

        rows = [{"id": "sess-a", "profile": "lumi", "last_active": now}]
        self.enrich.apply_context(
            rows, db_paths={"lumi": broken, "igor": self.root / "saknas.db"}, board_paths=[broken], now=now
        )

        self.assertIsNone(rows[0]["turn"])
        self.assertEqual(rows[0]["kanban"]["open"], 0)

    def test_enrich_never_raises_when_discovery_fails(self):
        now = 1000.0
        rows = [{"id": "sess-a", "profile": "lumi", "last_active": now}]

        original = self.enrich.discover
        self.enrich.discover = lambda: (_ for _ in ()).throw(RuntimeError("ingen runtime"))
        self.addCleanup(setattr, self.enrich, "discover", original)

        self.enrich.enrich(rows, now=now)  # får inte kasta

        self.assertIn("kanban", rows[0])
        self.assertIsNone(rows[0]["turn"])

    def test_the_route_carries_the_context_fields(self):
        def aggregator(**kwargs):
            return {"sessions": [row("a", last_active=5)], "total": 1}

        namespace = load_module(aggregator)
        namespace["_enrichment"] = lambda: types.SimpleNamespace(
            enrich=lambda rows: [item.update({"turn": "working", "subagents": 0, "kanban": {"open": 1, "running": 0, "waiting": 0}}) for item in rows]
        )

        result = namespace["sessions"](limit=10, offset=0, include_cron=False, fresh=True)
        item = result["recents"][0]

        self.assertEqual(item["turn"], "working")
        self.assertEqual(item["kanban"]["open"], 1)


class WireV2Tests(unittest.TestCase):
    """Den kompakta formen: samma sessioner, färre byte.

    Panelens poll var 264 KB JSON, och plugin-värden läser sitt svar en byte i
    taget på en obuffrad pipe. Testerna pinnar att formen bär varje värde panelen
    renderar, att `preview` bara följer med när den är reservrubrik, och att
    fönstret aldrig kan tappa en pinnad rad.
    """

    def encoded(self, namespace, payload, rows=0):
        return namespace["encode_payload"](payload, rows)

    def payload(self, namespace, rows):
        return {
            "pinned": [namespace["project_row"](item) for item in rows if item["pinned"]],
            "recents": [namespace["project_row"](item) for item in rows if not item["pinned"]],
            "total": 3891,
            "profile_totals": {"lumi": 2},
            "errors": [],
            "count": len(rows),
            "generated_at": 1796000000.0,
        }

    def test_every_rendered_value_survives_the_encoding(self):
        namespace = load_module()
        source = namespace["project_row"](
            row(
                "a",
                last_active=1796000100.7,
                unread=True,
                is_active=True,
                handoff_platform="discord",
                _lineage_root_id="root-a",
            )
        )
        # Kanban, turn och subagents sätts av enrich EFTER project_row, precis
        # som i rutten; de är inte en del av fältlistan som projektionen äger.
        source.update(turn="working", subagents=2, kanban={"open": 3, "running": 1, "waiting": 1})

        encoded = self.encoded(
            namespace,
            {
                "pinned": [],
                "recents": [source],
                "total": 1,
                "profile_totals": {},
                "errors": [],
                "count": 1,
                "generated_at": 1796000000.0,
            },
        )
        positions = {key: index for index, key in enumerate(encoded["c"])}
        wire = encoded["recents"][0]

        self.assertEqual(encoded["v"], 2)
        self.assertEqual(wire[positions["i"]], "a")
        self.assertEqual(wire[positions["t"]], "Titel a")
        self.assertEqual(wire[positions["p"]], "lumi")
        self.assertEqual(wire[positions["s"]], "desktop")
        self.assertEqual(wire[positions["h"]], "discord")
        self.assertEqual(wire[positions["l"]], "root-a")
        self.assertEqual(wire[positions["a"]], 1796000100)
        self.assertEqual(wire[positions["m"]], 4)
        # flaggor: pinnad 1, oläst 2, aktiv 4
        self.assertEqual(wire[positions["f"]], 2 | 4)
        # kanban: 3 | 1 << 10 | 1 << 20
        self.assertEqual(wire[positions["k"]], 3 | (1 << 10) | (1 << 20))
        self.assertEqual(wire[positions["u"]], "working")
        self.assertEqual(wire[positions["g"]], 2)

    def test_pinned_flag_travels(self):
        namespace = load_module()
        pinned = namespace["project_row"](row("p", last_active=5, pinned=True))

        encoded = self.encoded(namespace, self.payload(namespace, [pinned]))

        positions = {key: index for index, key in enumerate(encoded["c"])}
        self.assertEqual(encoded["pinned"][0][positions["f"]], 1)
        self.assertEqual(encoded["recents"], [])

    def test_preview_only_travels_when_it_is_the_title(self):
        namespace = load_module()
        titled = namespace["project_row"](row("t", last_active=10, title="Rubrik", preview="lång preview"))
        untitled = namespace["project_row"](row("u", last_active=9, title="", preview="reservrubrik"))

        encoded = self.encoded(namespace, self.payload(namespace, [titled, untitled]))
        positions = {key: index for index, key in enumerate(encoded["c"])}
        first, second = encoded["recents"]

        self.assertEqual(first[positions["v"]], "", "en rubrik som redan visas bär ingen preview")
        self.assertEqual(second[positions["t"]], "")
        self.assertEqual(second[positions["v"]], "reservrubrik", "reservrubriken måste följa med")

    def test_window_caps_recents_but_never_pinned(self):
        namespace = load_module()
        rows = [row("p1", last_active=100, pinned=True), row("p2", last_active=90, pinned=True)]
        rows += [row(f"r{index}", last_active=80 - index) for index in range(10)]

        encoded = self.encoded(namespace, self.payload(namespace, rows), rows=4)

        self.assertEqual(len(encoded["pinned"]), 2, "pinnade rader följer alltid med hela")
        self.assertEqual(len(encoded["recents"]), 4)
        self.assertEqual(encoded["count"], 6)
        self.assertEqual(encoded["recents_total"], 10)
        self.assertIs(encoded["has_more"], True)

    def test_the_whole_window_is_answered_when_rows_is_zero(self):
        namespace = load_module()
        rows = [row(f"r{index}", last_active=80 - index) for index in range(10)]

        encoded = self.encoded(namespace, self.payload(namespace, rows))

        self.assertEqual(len(encoded["recents"]), 10, "städningen sveper hela sidor")
        self.assertIs(encoded["has_more"], False)

    def test_the_response_is_an_order_of_magnitude_smaller(self):
        """Samma 200 sessioner: den kompakta formen får inte vara nära den gamla."""
        namespace = load_module()
        rows = [
            row(
                f"local-{index:064x}",
                last_active=1796000000 + index,
                title=f"En ganska normal sessionsrubrik nummer {index}",
                preview="förhandsvisning av det senaste meddelandet i tråden",
            )
            for index in range(200)
        ]
        for item in rows:
            item.update(turn=None, subagents=0, kanban={"open": 0, "running": 0, "waiting": 0})
        payload = self.payload(namespace, rows)

        legacy = len(json.dumps(payload, separators=(",", ":")))
        compact = len(json.dumps(self.encoded(namespace, payload), separators=(",", ":")))

        # Mätt på det verkliga svaret: 264 237 B → 84 440 B (3,1×). Kravet här är
        # att formen är minst 2,5× mindre, så ett fält som smyger tillbaka syns.
        self.assertLess(compact * 5, legacy * 2, f"{compact} B är för nära {legacy} B")

    def test_the_route_answers_the_compact_form_only_when_asked(self):
        def aggregator(**kwargs):
            return {"sessions": [row("a", last_active=5)], "total": 1}

        namespace = load_module(aggregator)
        namespace["_enrichment"] = lambda: None

        legacy = namespace["sessions"](limit=10, offset=0, include_cron=False, fresh=True, wire=1)
        compact = namespace["sessions"](limit=10, offset=0, include_cron=False, fresh=True, wire=2, rows=50)

        self.assertIn("generated_at", legacy)
        self.assertNotIn("c", legacy, "wire=1 behåller det långa formatet")
        self.assertEqual(compact["v"], 2)
        self.assertEqual(compact["recents"][0][compact["c"].index("i")], "a")


    def test_branch_link_fields_travel_in_the_compact_wire(self):
        namespace = load_module()
        parent = namespace["project_row"](row("p", last_active=100, runtime_revision=41))
        child = namespace["project_row"](
            row("b", last_active=110, parent_session_id="p", _branched_from="p", runtime_revision=7)
        )
        self.assertIsNone(parent["parent_session_id"])
        self.assertEqual(child["parent_session_id"], "p")
        self.assertEqual(child["_branched_from"], "p")
        self.assertIsNone(child["_reset_from"])
        self.assertEqual(parent["runtime_revision"], 41, "revisionen är ett tal, inte text")

        encoded = self.encoded(namespace, self.payload(namespace, [parent, child]))
        positions = {key: index for index, key in enumerate(encoded["c"])}
        self.assertEqual(
            encoded["c"][-4:], ["n", "b", "r", "x"], "kolumnerna ligger sist, gamla index orörda"
        )

        rows = {wire[positions["i"]]: wire for wire in encoded["recents"]}
        self.assertEqual(rows["b"][positions["n"]], "p")
        self.assertEqual(rows["b"][positions["b"]], "p")
        self.assertEqual(rows["b"][positions["r"]], "")
        self.assertEqual(rows["b"][positions["x"]], 7, "revisionen följer med för namnbytets fence")
        self.assertEqual(rows["p"][positions["n"]], "", "roten har ingen förälder")


if __name__ == "__main__":
    unittest.main()
