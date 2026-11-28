from __future__ import annotations

import sys
import types
import unittest
from pathlib import Path


MODULE_PATH = Path(__file__).resolve().parents[1] / "dashboard" / "plugin_api.py"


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

        self.assertEqual(result, {"ok": True, "plugin": "all-sessions"})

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


if __name__ == "__main__":
    unittest.main()
