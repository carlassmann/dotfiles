import copy
from datetime import datetime, timezone
import importlib.machinery
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

loader = importlib.machinery.SourceFileLoader("routing_proxy", str(Path(__file__).resolve().parents[1] / "bin/agent-proxy"))
spec = importlib.util.spec_from_loader(loader.name, loader)
proxy = importlib.util.module_from_spec(spec)
loader.exec_module(proxy)


def usage(days, weekly=50, session=10, now=None):
    now = datetime.now(timezone.utc).timestamp() if now is None else now
    def window(seconds, percent):
        return {"utilization": percent, "resets_at": datetime.fromtimestamp(now + seconds, timezone.utc).isoformat()}
    return {"seven_day": window(days * 86400, weekly), "five_hour": window(3600, session)}


class RoutingOrderTest(unittest.TestCase):
    def test_prefers_reset_deadline_instead_of_usage_percent(self):
        snapshots = [({"name": "three-days"}, usage(3, weekly=71, now=0)), ({"name": "five-hours"}, usage(5 / 24, weekly=53, now=0))]
        ranked = proxy.reset_first_priorities(snapshots, 0)
        self.assertEqual([x["name"] for x in ranked], ["five-hours", "three-days"])
        self.assertGreater(ranked[0]["priority"], ranked[1]["priority"])

    def test_exhausted_session_or_week_is_below_usable_accounts(self):
        snapshots = [({"name": "session-full"}, usage(1, session=100, now=0)), ({"name": "week-full"}, usage(2, weekly=100, now=0)), ({"name": "available"}, usage(4, now=0))]
        ranked = proxy.reset_first_priorities(snapshots, 0)
        self.assertEqual([x["name"] for x in ranked], ["available", "session-full", "week-full"])
        self.assertTrue(all(x["priority"] < 0 for x in ranked[1:]))

    def test_after_week_rolls_over_next_account_becomes_preferred(self):
        ranked = proxy.reset_first_priorities([({"name": "just-reset"}, usage(7, now=0)), ({"name": "next"}, usage(2, now=0))], 0)
        self.assertEqual(ranked[0]["name"], "next")

    def test_rejects_missing_stale_or_invalid_quota_data(self):
        for window in [None, {}, {"utilization": 10, "resets_at": "1970-01-01T00:00:00Z"}, {"utilization": 10, "resets_at": "2030-01-01"}, {"utilization": float('nan'), "resets_at": "2030-01-01T00:00:00Z"}, {"utilization": True, "resets_at": "2030-01-01T00:00:00Z"}]:
            with self.subTest(window=window), self.assertRaises(ValueError):
                proxy.reset_first_priorities([({"name": "account"}, {"seven_day": window})], 1)


class ManagementIntegrationTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        proxy.STATE = Path(directory.name)
        proxy.PROFILE = proxy.STATE / 'client.json'
        proxy.save_json(proxy.PROFILE, {"role": "host", "management_key": "fixture"})
        self.accounts = [{"name": name, "provider": provider, "auth_index": name, "priority": priority} for name, provider, priority in [("late", "claude", 8), ("early", "claude", 0), ("other", "codex", 50)]]
        self.windows = {"late": usage(4), "early": usage(1)}
        self.writes = []
        self.fail = None
        self.rate_limited = None

    def management(self, path, body=None, method=None):
        if path == '/auth-files':
            return {"files": copy.deepcopy(self.accounts)}
        if path == '/api-call':
            if body['auth_index'] == self.fail:
                return {"status_code": 401, "body": '{}'}
            if body['auth_index'] == self.rate_limited:
                return {"status_code": 429, "body": '{}'}
            return {"status_code": 200, "body": json.dumps(self.windows[body['auth_index']])}
        self.assertEqual((path, method), ('/auth-files/fields', 'PATCH'))
        self.assertEqual(set(body), {'name', 'priority'})
        self.writes.append(body)
        next(account for account in self.accounts if account['name'] == body['name'])['priority'] = body['priority']
        return {"status": "ok"}

    def test_applies_once_then_restores_original_priorities_including_disabled(self):
        with patch.object(proxy, 'management', self.management), patch.object(proxy, 'run'):
            proxy.reset_first()
            self.assertEqual({x['name']: x['priority'] for x in self.accounts}, {"late": 1, "early": 2, "other": 50})
            self.assertEqual(len(self.writes), 2)
            proxy.reset_first()
            self.assertEqual(len(self.writes), 2)
            self.accounts[0]['disabled'] = True
            proxy.reset_first(disable=True)
            self.assertEqual({x['name']: x['priority'] for x in self.accounts}, {"late": 8, "early": 0, "other": 50})
            self.assertFalse((proxy.STATE / 'routing-priorities.json').exists())

    def test_dry_run_and_incomplete_snapshot_never_write_priorities(self):
        with patch.object(proxy, 'management', self.management):
            proxy.reset_first(dry_run=True)
            self.assertEqual(self.writes, [])
            self.assertFalse((proxy.STATE / 'routing-priorities.json').exists())
            self.fail = 'late'
            with self.assertRaises(OSError):
                proxy.reset_first()
            self.assertEqual(self.writes, [])

    def test_rate_limited_account_ranks_by_recorded_headers(self):
        now = datetime.now(timezone.utc).timestamp()
        self.accounts[0]["quota"] = {"signals": {
            "Anthropic-Ratelimit-Unified-7d-Reset": str(int(now + 4 * 86400)),
            "Anthropic-Ratelimit-Unified-7d-Utilization": "0.5",
        }}
        self.rate_limited = 'late'
        with patch.object(proxy, 'management', self.management), patch.object(proxy, 'run'):
            proxy.reset_first()
        self.assertEqual({x['name']: x['priority'] for x in self.accounts}, {"late": 1, "early": 2, "other": 50})

    def test_rate_limited_account_without_recorded_headers_changes_nothing(self):
        self.rate_limited = 'late'
        with patch.object(proxy, 'management', self.management), self.assertRaises(OSError):
            proxy.reset_first()
        self.assertEqual(self.writes, [])


if __name__ == '__main__':
    unittest.main()
