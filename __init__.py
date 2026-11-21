"""Hermes package entry for the Alla sessioner plugin.

Dashboard routes are discovered from ``dashboard/plugin_api.py``. This package
adds no agent tools or hooks: the plugin's only surface is the Desktop pane and
its read-only ``/sessions`` route.
"""


def register(ctx):
    """The agent loader needs an entry point; the dashboard owns registration."""
