"""Tuya API quota: door logs are read with as few calls as possible."""
import re
from unittest import mock

from django.core.cache import cache
from django.test import TestCase

from locks import events

SIZE = 20
SINCE = 1_700_000_000_000  # ms


class FakeHistory:
    """A lock with `total` records, listed oldest first or newest first. Records 0.. are
    old (before SINCE) except the last `recent` ones."""

    def __init__(self, total, newest_first=False, recent=1):
        self.total, self.newest_first, self.recent, self.calls = total, newest_first, recent, []

    def record(self, n):
        return {"update_time": SINCE + n if n >= self.total - self.recent else SINCE - 1_000_000 + n}

    def __call__(self, method, path, token=None, body=None):
        page = int(re.search(r"page_no=(\d+)", path).group(1))
        self.calls.append(page)
        order = list(range(self.total))[::-1] if self.newest_first else list(range(self.total))
        rows = order[(page - 1) * SIZE: page * SIZE]
        return {"result": {"total": self.total, "logs": [self.record(n) for n in rows]}}


def read(fake):
    with mock.patch.object(events.tuya, "request", fake):
        path = "/v1.0/devices/x/door-lock/open-logs?page_no=1&page_size=20"
        return events._read_log_pages(path, SIZE, "t", [], "open-logs", lock_id="L1", since=SINCE)


class LogPageTests(TestCase):
    def setUp(self):
        cache.clear()

    def newest(self, items):
        return max(i["update_time"] for i in items)

    def test_oldest_first_lock_needs_one_call_after_learning(self):
        fake = FakeHistory(45)
        first = read(fake)
        self.assertEqual(fake.calls, [1, 2, 3])                 # learns the order once
        self.assertEqual(self.newest(first), SINCE + 44)
        fake.calls.clear()
        again = read(fake)
        self.assertEqual(fake.calls, [3])                       # then only the last page
        self.assertEqual(self.newest(again), SINCE + 44)

    def test_history_growing_onto_a_new_page(self):
        fake = FakeHistory(40)
        read(fake)
        fake.total = 41                                         # the 41st record starts page 3
        fake.calls.clear()
        items = read(fake)
        self.assertEqual(fake.calls, [2, 3])
        self.assertEqual(self.newest(items), SINCE + 40)

    def test_window_spanning_two_pages(self):
        fake = FakeHistory(45, recent=10)                       # 10 new records: pages 2 and 3
        read(fake)
        fake.calls.clear()
        items = read(fake)
        self.assertEqual(fake.calls, [3, 2])
        self.assertEqual(len([i for i in items if i["update_time"] >= SINCE]), 10)

    def test_newest_first_lock_needs_one_call(self):
        fake = FakeHistory(45, newest_first=True)
        read(fake)
        fake.calls.clear()
        items = read(fake)
        self.assertEqual(fake.calls, [1])
        self.assertEqual(self.newest(items), SINCE + 44)

    def test_short_history_is_one_call(self):
        fake = FakeHistory(12)
        read(fake)
        read(fake)
        self.assertEqual(fake.calls, [1, 1])
