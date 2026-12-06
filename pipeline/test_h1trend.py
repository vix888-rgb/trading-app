"""1H gold trend: regime filter, breakout entry, stop, channel exit, session, one position, alert seed."""
import os, sys, json, tempfile, unittest
import numpy as np, pandas as pd
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import h1trend as H

def daily(n=240, up=True, start="2025-01-01"):
    t0 = int(pd.Timestamp(start, tz="UTC").timestamp() * 1000)
    step = 86_400_000
    c = 1000 + np.arange(n) * (1.0 if up else -1.0)
    return pd.DataFrame({"t": t0 + np.arange(n) * step, "o": c, "h": c + 1, "l": c - 1, "c": c})

def hours(day_t, n=48, base=1100.0, start_hour=8):
    """n hourly bars on the UTC day that begins at day_t, Belgrade close hour = UTC+1 in winter."""
    rows = []
    for i in range(n):
        open_bel = pd.Timestamp(day_t, unit="ms", tz="UTC").tz_convert("Europe/Belgrade").normalize() + pd.Timedelta(hours=start_hour + i)
        open_ms = int(open_bel.timestamp() * 1000)
        c = base
        rows.append({"t": open_ms, "o": c, "h": c + 0.2, "l": c - 0.2, "c": c})
    return pd.DataFrame(rows)

def with_breakout(df, i=30, close=1100.6, nxt_open=1100.6):
    df = df.copy()
    df.loc[i, "c"] = close
    df.loc[i, "h"] = max(float(df.h.iloc[i]), close)
    df.loc[i, "l"] = min(float(df.l.iloc[i]), close - 0.2)
    if i + 1 < len(df):
        df.loc[i + 1:, "o"] = nxt_open
        df.loc[i + 1:, "c"] = nxt_open
        df.loc[i + 1:, "h"] = nxt_open + 0.2
        df.loc[i + 1:, "l"] = nxt_open - 0.2
    return df

class H1(unittest.TestCase):
    def _pack(self, up=True, i=30, close=1100.6, n_hours=48, start_hour=8):
        d = daily(up=up)
        # Hourly bars on the last day, so the filter sees the previous completed day.
        h = hours(int(d.t.iloc[-1]), n=n_hours, start_hour=start_hour)
        h = with_breakout(h, i=i, close=close, nxt_open=close)
        return H.prepare_h1(h), H.prepare_daily(d), h

    def test_filter_blocks_and_allows(self):
        h, d, _ = self._pack(up=True)
        info = H.filter_at(d, int(h.close_ms.iloc[30]))
        self.assertTrue(info["on"])
        self.assertGreater(info["dist50"], 0)
        self.assertGreater(info["dist200"], 0)
        closed, pos, pending = H.replay(h, d)
        self.assertTrue(closed or pos or pending)
        h2, d2, _ = self._pack(up=False)
        self.assertFalse(H.filter_at(d2, int(h2.close_ms.iloc[30]))["on"])
        c2, p2, pend2 = H.replay(h2, d2)
        self.assertEqual(c2, [])
        self.assertIsNone(p2)
        self.assertIsNone(pend2)

    def test_entry_stop_and_no_lookahead(self):
        h, d, raw = self._pack()
        closed, pos, pending = H.replay(h, d)
        self.assertIsNone(pending)
        self.assertIsNotNone(pos)
        self.assertEqual(pos["signal_i"], 30)
        self.assertEqual(pos["j"], 31)
        self.assertAlmostEqual(pos["entry"], 1100.6)
        self.assertAlmostEqual(pos["sl"], pos["entry"] - H.SL_ATR * pos["atr"])
        self.assertAlmostEqual(pos["risk"] / H.PIP, pos["risk"] / 0.10)
        self.assertAlmostEqual(H.money(pos["risk"])["riskUsd"], pos["risk"])
        # A later breakout must not appear in a prefix that ends before it.
        raw2 = raw.copy()
        if len(raw2) > 40:
            raw2 = with_breakout(raw2, i=40, close=1102.0, nxt_open=1102.0)
        full_h = H.prepare_h1(raw2)
        early = H.replay(full_h.iloc[:36].reset_index(drop=True), d)
        self.assertTrue(early[1] is None or early[1]["signal_i"] < 36)
        self.assertFalse(any(tr["signal_i"] >= 36 for tr in early[0]))
        again = H.replay(H.prepare_h1(raw.iloc[:len(raw)].reset_index(drop=True)), d)
        self.assertEqual(again[1]["signal_i"], pos["signal_i"])
        self.assertEqual(again[1]["entry"], pos["entry"])

    def test_stop_channel_session_and_one_position(self):
        h, d, raw = self._pack()
        # Stop on the entry bar: low through the stop, no channel exit.
        raw_s = raw.copy()
        raw_s.loc[31, "l"] = 1000.0
        closed, pos, _ = H.replay(H.prepare_h1(raw_s), d)
        self.assertEqual(len(closed), 1)
        self.assertIsNone(pos)
        self.assertEqual(closed[0]["why"], "stop")
        self.assertAlmostEqual(closed[0]["R"], -1.0)
        self.assertAlmostEqual(closed[0]["exit"], closed[0]["sl"])
        # Channel exit: close under the prior 15 lows, low stays above the stop.
        raw_c = raw.copy()
        raw_c.loc[46, "c"] = 1000.0
        raw_c.loc[46, "l"] = 1100.5
        raw_c.loc[46, "h"] = 1100.8
        closed, pos, _ = H.replay(H.prepare_h1(raw_c), d)
        self.assertTrue(closed)
        self.assertEqual(closed[0]["why"], "channel")
        self.assertAlmostEqual(closed[0]["exit"], 1000.0)
        self.assertAlmostEqual(closed[0]["R"], (1000.0 - closed[0]["entry"]) / closed[0]["risk"])
        # 19:00 close is skipped. 12:00 close is not.
        raw_e = raw.copy()
        late = hours_at(raw_e, 30, "2026-06-02 19:00")
        c_late, p_late, pend_late = H.replay(H.prepare_h1(late), d)
        self.assertEqual(c_late, [])
        self.assertIsNone(p_late)
        self.assertIsNone(pend_late)
        self.assertTrue(H.session_blocked(19))
        self.assertTrue(H.session_blocked(0))
        self.assertFalse(H.session_blocked(18))
        # Second breakout while the first trade is open does not add a position.
        raw2 = with_breakout(raw, i=40, close=1102.0, nxt_open=1102.0)
        closed, pos, pending = H.replay(H.prepare_h1(raw2), d)
        self.assertEqual(closed, [])
        self.assertEqual(pos["signal_i"], 30)

    def test_gati_and_alert_seed(self):
        dly = daily()
        raw = hours(int(dly.t.iloc[-1]))
        d = H.prepare_daily(dly)
        lv_h = H.prepare_h1(raw)
        hh = float(lv_h.h.values[-10:].max())
        atr = float(lv_h.atr.values[-1])
        raw2 = raw.copy()
        raw2.loc[len(raw2) - 1, "c"] = hh - 0.2 * atr
        raw2.loc[len(raw2) - 1, "h"] = max(float(raw2.h.iloc[-1]), hh)
        h2 = H.prepare_h1(raw2)
        g = H.gati_setup(h2, d, None, None)
        self.assertIsNotNone(g)
        self.assertLessEqual(g["distAtr"], 0.5)
        raw3 = raw2.copy()
        raw3.loc[len(raw3) - 1, "c"] = hh - 2 * atr
        self.assertIsNone(H.gati_setup(H.prepare_h1(raw3), d, None, None))
        panel = H.analyze(raw, dly, now_ms=int(raw.t.iloc[-1]))
        self.assertNotIn("_replay", H.panel_public(panel))
        state = tempfile.mkdtemp()
        box = []
        first = H.dispatch(panel, state, send_fn=box.append)
        self.assertEqual(first, [])
        self.assertEqual(box, [])
        self.assertTrue(os.path.exists(os.path.join(state, "h1_alerts_sent.json")))
        self.assertEqual(H.dispatch(panel, state, send_fn=box.append), [])
        # An empty book sends each historical entry once, at high priority, in Albanian.
        traded, _, _ = self._pack()
        # force a stop so there is a closed trade
        raw_s = with_breakout(hours(int(daily().t.iloc[-1])), i=30)
        raw_s.loc[31, "l"] = 1000.0
        raw_s.loc[31, "l"] = 1000.0
        panel2 = H.analyze(raw_s, daily(), now_ms=int(raw_s.t.iloc[-1]))
        self.assertGreaterEqual(panel2["n"], 1)
        state2 = tempfile.mkdtemp()
        json.dump({"v": 1, "ids": []}, open(os.path.join(state2, "h1_alerts_sent.json"), "w"))
        sent = H.dispatch(panel2, state2, send_fn=box.append)
        kinds = {it["kind"] for it in sent}
        self.assertIn("entry", kinds)
        self.assertIn("exit", kinds)
        entry = next(it for it in sent if it["kind"] == "entry")
        self.assertEqual(entry["priority"], "high")
        self.assertIn("HYRJE", entry["body"])
        self.assertIn("0.01 lot", entry["body"])
        self.assertIn("XAUUSD", entry["body"])
        exit_ = next(it for it in sent if it["kind"] == "exit")
        self.assertIn("DALJE", exit_["body"])
        self.assertIn("R", exit_["body"])
        self.assertEqual(H.dispatch(panel2, state2, send_fn=box.append), [])
        src = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "h1trend.py")).read()
        self.assertNotIn("weights.json", src)
        self.assertNotIn("journal", src)
        import alerts
        doc = {"scan": [["XAUUSD", "1h", 10, 1, 0, 0, 0, 0, [], "x", 2, "BUY", True, ""]], "h1trend": {"open": {"side": "BUY"}}}
        self.assertEqual(alerts.gated_map(doc), {("XAUUSD", "1h"): "BUY"})

def hours_at(df, i, close_belgrade):
    df = df.copy()
    close = pd.Timestamp(close_belgrade, tz="Europe/Belgrade")
    opened = close - pd.Timedelta(hours=1)
    df.loc[i, "t"] = int(opened.timestamp() * 1000)
    return df

if __name__ == "__main__":
    unittest.main()
