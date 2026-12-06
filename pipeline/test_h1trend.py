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
        self.assertGreater(info["adx"], 20)
        closed, pos, order, _cancels = H.replay(h, d)
        self.assertTrue(closed or pos or order)
        h2, d2, _ = self._pack(up=False)
        off = H.filter_at(d2, int(h2.close_ms.iloc[30]))
        self.assertFalse(off["on"])
        self.assertIsNotNone(off["adx"])
        c2, p2, o2, _ = H.replay(h2, d2)
        self.assertEqual(c2, [])
        self.assertIsNone(p2)
        self.assertIsNone(o2)
        self.assertTrue(H.risk_too_wide(60))
        self.assertFalse(H.risk_too_wide(10))

    def test_limit_fill_stop_anchor_and_no_lookahead(self):
        h, d, raw = self._pack()
        atr = float(h.atr.values[30])
        close = float(h.c.values[30])
        limit, sl, risk = H.limit_prices(close, atr)
        raw.loc[31, "o"] = close
        raw.loc[31, "h"] = close + 0.2
        raw.loc[31, "l"] = limit - 0.01
        raw.loc[31, "c"] = close
        h = H.prepare_h1(raw)
        closed, pos, order, cancels = H.replay(h, d)
        self.assertIsNone(order)
        self.assertEqual(cancels, [])
        self.assertIsNotNone(pos)
        self.assertEqual(pos["signal_i"], 30)
        self.assertEqual(pos["j"], 31)
        self.assertAlmostEqual(pos["entry"], limit)
        self.assertAlmostEqual(pos["sl"], close - H.SL_ATR * atr)
        self.assertAlmostEqual(pos["risk"], risk)
        self.assertLess(pos["risk"], 50)
        # A breakout that does not exist yet cannot be in a shorter prefix.
        early = H.replay(h.iloc[:30].reset_index(drop=True), d)
        self.assertFalse(any(tr["signal_i"] >= 30 for tr in early[0]))
        self.assertTrue(early[1] is None or early[1]["signal_i"] < 30)
        self.assertTrue(early[2] is None or early[2]["i"] < 30)

    def test_cancel_expire_channel_and_one_position(self):
        h, d, raw = self._pack()
        atr = float(h.atr.values[30])
        close = float(h.c.values[30])
        limit, sl, _risk = H.limit_prices(close, atr)
        # Gap through the stop before a fill: the limit is cancelled.
        raw_g = raw.copy()
        raw_g.loc[31, "o"] = sl - 1
        raw_g.loc[31, "l"] = sl - 1
        raw_g.loc[31, "h"] = sl
        raw_g.loc[31, "c"] = sl - 0.5
        _c, pos, order, cancels = H.replay(H.prepare_h1(raw_g), d)
        self.assertIsNone(pos)
        self.assertIsNone(order)
        self.assertEqual(cancels[0]["why"], "stop")
        # Unfilled for 12 hours: expired, and the evening hour is still allowed to signal.
        raw_e = raw.copy()
        for j in range(31, len(raw_e)):
            raw_e.loc[j, "l"] = close + 1
            raw_e.loc[j, "h"] = close + 1.4
            raw_e.loc[j, "o"] = close + 1.2
            raw_e.loc[j, "c"] = close + 1.2
        _c, pos, order, cancels = H.replay(H.prepare_h1(raw_e), d)
        self.assertIsNone(pos)
        self.assertTrue(any(c["why"] == "expired" for c in cancels))
        # Channel exit fills on the next bar's open.
        raw_c = raw.copy()
        raw_c.loc[31, "o"] = close
        raw_c.loc[31, "h"] = close + 0.2
        raw_c.loc[31, "l"] = limit - 0.01
        raw_c.loc[31, "c"] = close
        raw_c.loc[46, "c"] = 1000.0
        raw_c.loc[46, "l"] = limit + 0.05
        raw_c.loc[46, "h"] = close
        raw_c.loc[47, "o"] = 1050.0
        closed, pos, order, _ = H.replay(H.prepare_h1(raw_c), d)
        self.assertTrue(closed)
        self.assertEqual(closed[0]["why"], "channel")
        self.assertAlmostEqual(closed[0]["exit"], 1050.0)
        self.assertEqual(closed[0]["exit_i"], 47)
        # A second breakout while the limit/position is open does not stack.
        raw2 = with_breakout(raw, i=40, close=1102.0, nxt_open=1102.0)
        raw2.loc[31, "l"] = limit - 0.01
        _c, pos, order, _ = H.replay(H.prepare_h1(raw2), d)
        self.assertTrue(pos is None or pos["signal_i"] == 30)
        self.assertTrue(order is None or order["i"] == 30)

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
        self.assertIn("signal", kinds)
        self.assertIn("fill", kinds)
        self.assertIn("exit", kinds)
        sig = next(it for it in sent if it["kind"] == "signal")
        self.assertEqual(sig["priority"], "high")
        self.assertIn("SINJAL", sig["body"])
        self.assertIn("limit blerjeje", sig["body"])
        self.assertIn("0.01 lot", sig["body"])
        self.assertNotIn("SHITJE", sig["body"])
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
