import importlib.machinery
import importlib.util
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

SCRIPT = Path(__file__).resolve().parents[1] / "bin/agent-proxy"
loader = importlib.machinery.SourceFileLoader("agent_proxy", str(SCRIPT))
spec = importlib.util.spec_from_loader(loader.name, loader)
proxy = importlib.util.module_from_spec(spec)
loader.exec_module(proxy)


class ClientSettingsTest(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.home = Path(self.directory.name)
        proxy.STATE = self.home / ".cli-proxy-api"
        proxy.PROFILE = proxy.STATE / "client.json"
        proxy.CLAUDE = self.home / ".claude/settings.json"
        proxy.T3 = self.home / ".t3/userdata/settings.json"
        proxy.OPENCODE_URL = proxy.STATE / "opencode-url"
        proxy.OPENCODE_KEY = proxy.STATE / "opencode-key"
        self.template = self.home / "tracked.json"
        self.template.write_text(json.dumps({"env": {"EXISTING": "keep"}, "theme": "dark"}))
        proxy.CLAUDE.parent.mkdir()
        proxy.CLAUDE.symlink_to(self.template)
        proxy.save_json(proxy.T3, {"unrelated": True})
        proxy.save_json(proxy.PROFILE, {
            "role": "client", "url": "https://host.example:8317",
            "api_key": "private-client-key", "management_key": "private-management-key",
        })

    def test_credentials_never_enter_tracked_symlink_and_t3_reference_survives(self):
        proxy.apply()
        self.assertNotIn("private", self.template.read_text())
        self.assertFalse(proxy.CLAUDE.is_symlink())
        settings = proxy.read_json(proxy.CLAUDE)
        self.assertEqual(settings["env"]["EXISTING"], "keep")
        self.assertEqual(settings["env"]["ANTHROPIC_AUTH_TOKEN"], "private-client-key")
        self.assertTrue(proxy.read_json(proxy.T3)["autoResumeLimitedThreads"])
        self.assertEqual(proxy.read_json(proxy.T3)["providerInstances"]["claudeAgent"]["config"]["binaryPath"], str(proxy.REPO / "scripts/bin/claude-proxy"))
        self.assertEqual(proxy.CLAUDE.stat().st_mode & 0o777, 0o600)
        settings = proxy.read_json(proxy.T3)
        self.assertTrue(settings["unrelated"])
        settings["usageLimitSources"][proxy.SOURCE]["managementKey"] = "__secret_reference__"
        proxy.save_json(proxy.T3, settings)
        proxy.apply(self.template)
        self.assertEqual(proxy.read_json(proxy.T3)["usageLimitSources"][proxy.SOURCE]["managementKey"], "__secret_reference__")
        original = proxy.read_json(proxy.PROFILE)["claude_binary"]
        settings = proxy.read_json(proxy.T3)
        settings["providerInstances"]["claudeAgent"]["config"]["binaryPath"] = "/different/checkout/scripts/bin/claude-proxy"
        proxy.save_json(proxy.T3, settings)
        proxy.apply()
        self.assertEqual(proxy.read_json(proxy.PROFILE)["claude_binary"], original)

    def test_opencode_reads_private_connection_files_until_disabled(self):
        proxy.apply()
        self.assertEqual(proxy.OPENCODE_URL.read_text(), "https://host.example:8317/v1")
        self.assertEqual(proxy.OPENCODE_KEY.read_text(), "private-client-key")
        self.assertEqual(proxy.OPENCODE_KEY.stat().st_mode & 0o777, 0o600)
        proxy.disable()
        self.assertFalse(proxy.OPENCODE_URL.exists())
        self.assertFalse(proxy.OPENCODE_KEY.exists())

    def test_disabled_profile_stays_disabled_after_dotfiles_apply(self):
        proxy.apply()
        proxy.disable()
        template = proxy.read_json(self.template)
        template["theme"] = "light"
        proxy.save_json(self.template, template)
        proxy.apply(self.template)
        self.assertNotIn("ANTHROPIC_AUTH_TOKEN", proxy.read_json(proxy.CLAUDE)["env"])
        self.assertNotIn(proxy.SOURCE, proxy.read_json(proxy.T3)["usageLimitSources"])
        self.assertFalse(proxy.read_json(proxy.PROFILE)["enabled"])
        self.assertEqual(proxy.read_json(proxy.CLAUDE)["theme"], "light")

    def test_client_import_uses_private_copy_without_host_credentials(self):
        profile = proxy.read_json(proxy.PROFILE)
        profile.update(role="host", unrelated="do-not-import")
        transfer = self.home / "host-profile.json"
        proxy.save_json(transfer, profile)
        proxy.client(str(transfer))
        imported = proxy.read_json(proxy.PROFILE)
        self.assertEqual(imported["role"], "client")
        self.assertNotIn("unrelated", imported)
        self.assertEqual(proxy.PROFILE.stat().st_mode & 0o777, 0o600)

    def test_host_profile_cannot_be_overwritten_by_client_import(self):
        profile = proxy.read_json(proxy.PROFILE)
        profile["role"] = "host"
        proxy.save_json(proxy.PROFILE, profile)
        with self.assertRaises(SystemExit):
            proxy.client(str(proxy.PROFILE))
        self.assertEqual(proxy.read_json(proxy.PROFILE)["role"], "host")

    def test_empty_host_preserves_existing_claude_connection(self):
        profile = proxy.read_json(proxy.PROFILE)
        profile["role"] = "host"
        proxy.save_json(proxy.PROFILE, profile)
        proxy.apply()
        self.assertNotIn("ANTHROPIC_BASE_URL", proxy.read_json(proxy.CLAUDE)["env"])
        accounts = proxy.STATE / "accounts"
        accounts.mkdir()
        (accounts / "claude-account.json").write_text("{}")
        proxy.apply()
        self.assertEqual(proxy.read_json(proxy.CLAUDE)["env"]["ANTHROPIC_BASE_URL"], "http://127.0.0.1:8317")
        self.assertEqual(proxy.read_json(proxy.T3)["usageLimitSources"][proxy.SOURCE]["url"], "http://127.0.0.1:8317")
        self.assertEqual(proxy.read_json(proxy.PROFILE)["url"], profile["url"])


class WarmupTest(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        proxy.STATE = Path(self.directory.name)
        proxy.PROFILE = proxy.STATE / "client.json"
        proxy.WARMUP_STATE = proxy.STATE / "warmup.json"
        proxy.save_json(proxy.PROFILE, {"role": "host", "management_key": "key"})
        self.now = proxy.time.time()
        self.windows = {"busy": self.now + proxy.WINDOW_SECONDS - 300, "idle": None, "idle-too": None}
        self.weekly = {}
        self.started = []
        self.rate_limited = False
        accounts = [{"provider": "claude", "auth_index": key, "email": key, "quota": self.recorded(key)} for key in self.windows]
        accounts += [{"provider": "claude", "auth_index": "off", "disabled": True},
                     {"provider": "codex", "auth_index": "other"}]
        self.enterContext(patch.object(proxy, "management", return_value={"files": accounts}))
        self.enterContext(patch.object(proxy, "account_usage", side_effect=self.account_usage))
        self.enterContext(patch.object(proxy, "start_window", side_effect=self.start_window))
        self.next_run = self.enterContext(patch.object(proxy, "next_scheduled_warmup", return_value=None))

    def account_usage(self, key):
        if self.rate_limited:
            raise OSError("usage lookup failed with HTTP 429")
        reset = self.windows[key]
        five_hour = {"resets_at": proxy.datetime.fromtimestamp(reset).astimezone().isoformat()} if reset else None
        return {"five_hour": five_hour, "seven_day": self.weekly.get(key)}

    def recorded(self, key):
        """Headers CLIProxyAPI kept: busy's window is current, idle's expired an hour ago, idle-too has none."""
        if key == "idle-too":
            return None
        five_hour = self.windows["busy"] if key == "busy" else self.now - 3600
        return {"signals": {
            "Anthropic-Ratelimit-Unified-5h-Reset": str(int(five_hour)),
            "Anthropic-Ratelimit-Unified-5h-Utilization": "0.2",
            "Anthropic-Ratelimit-Unified-7d-Reset": str(int(self.now + 86400)),
            "Anthropic-Ratelimit-Unified-7d-Utilization": "0.3",
        }}

    def start_window(self, key):
        self.started.append(key)
        return self.now + proxy.WINDOW_SECONDS

    def test_follow_waits_until_some_account_is_in_use(self):
        self.windows["busy"] = None
        self.assertEqual(proxy.warmup(follow=True), 0)
        self.assertEqual(self.started, [])

    def test_starts_only_idle_claude_accounts_and_remembers_them(self):
        proxy.warmup(follow=True)
        self.assertEqual(self.started, ["idle", "idle-too"])
        # Usage can lag behind a ping, so the stored reset prevents repeats.
        proxy.warmup(follow=True)
        self.assertEqual(self.started, ["idle", "idle-too"])

    def test_scheduled_warmup_starts_all_idle_accounts(self):
        self.windows["busy"] = None
        proxy.warmup()
        self.assertEqual(self.started, ["busy", "idle", "idle-too"])

    def test_follow_does_not_restart_windows_near_an_existing_reset(self):
        self.windows["busy"] = self.now + 6 * 60
        self.assertEqual(proxy.warmup(follow=True), 0)
        self.assertEqual(self.started, [])

    def test_follow_does_not_overlap_a_scheduled_start(self):
        self.next_run.return_value = self.now + 3 * 3600
        self.assertEqual(proxy.warmup(follow=True), 0)
        self.assertEqual(self.started, [])

    def test_scheduled_warmup_skips_account_at_weekly_limit(self):
        self.weekly["idle"] = {
            "utilization": 100,
            "resets_at": proxy.datetime.fromtimestamp(self.now + 86400).astimezone().isoformat(),
        }
        self.assertEqual(proxy.warmup(), 0)
        self.assertEqual(self.started, ["idle-too"])

    def test_rate_limited_usage_falls_back_to_recorded_headers(self):
        self.rate_limited = True
        self.assertEqual(proxy.warmup(follow=True), 1)
        # idle-too has no recorded headers, so its state is unknown and it is left alone.
        self.assertEqual(self.started, ["idle"])

    def test_recorded_weekly_limit_blocks_warmup(self):
        self.rate_limited = True
        accounts = proxy.management.return_value["files"]
        signals = accounts[1]["quota"]["signals"]
        signals["Anthropic-Ratelimit-Unified-7d-Status"] = "rejected"
        proxy.warmup()
        self.assertNotIn("idle", self.started)


if __name__ == "__main__":
    unittest.main()
