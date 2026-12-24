from __future__ import annotations

import math
import sys
from pathlib import Path

import pytest

ENGINE_DIR = Path(__file__).resolve().parents[1]
if str(ENGINE_DIR) not in sys.path:
    sys.path.insert(0, str(ENGINE_DIR))

from analytics_stats import (  # noqa: E402
    compute_chart_overlays,
    compute_correlation_matrix,
    compute_ols_regression,
    decompose_key_drivers,
    detect_anomalies_series,
    forecast_series,
)


def test_forecast_linear_trend_accuracy() -> None:
    periods = [f"2025-{m:02d}" for m in range(1, 13)]
    values = [10.0 + 5.0 * t for t in range(12)]  # 10, 15, ..., 65

    res = forecast_series(periods, values, horizon=4, granularity="month")
    assert res["method"] == "holt_linear"
    assert res["historyCount"] == 12
    assert len(res["forecast"]) == 4
    assert [p["period"] for p in res["forecast"]] == ["2026-01", "2026-02", "2026-03", "2026-04"]

    expected = [70.0, 75.0, 80.0, 85.0]
    for pt, exp in zip(res["forecast"], expected):
        assert abs(pt["value"] - exp) / exp < 0.005
        assert pt["lower95"] <= pt["lower80"] <= pt["value"] <= pt["upper80"] <= pt["upper95"]


def test_forecast_seasonal_holt_winters_accuracy() -> None:
    # 4 years of quarterly data with linear growth + crisp 4-quarter seasonal wave
    seasonal_offsets = [30.0, -10.0, -25.0, 5.0]
    periods: list[str] = []
    values: list[float] = []
    idx = 0
    for yr in range(2022, 2026):
        for q in range(1, 5):
            periods.append(f"{yr}-Q{q}")
            values.append(100.0 + 3.0 * idx + seasonal_offsets[idx % 4])
            idx += 1

    res = forecast_series(periods, values, horizon=4, granularity="quarter")
    assert res["method"] == "holt_winters_additive"
    assert res["seasonalPeriod"] == 4
    assert [p["period"] for p in res["forecast"]] == ["2026-Q1", "2026-Q2", "2026-Q3", "2026-Q4"]

    for h in range(4):
        exp = 100.0 + 3.0 * (16 + h) + seasonal_offsets[(16 + h) % 4]
        pred = res["forecast"][h]["value"]
        assert abs(pred - exp) / exp < 0.02


def test_forecast_short_series_fallback() -> None:
    res = forecast_series(["2026-01", "2026-02", "2026-03"], [100.0, 110.0, 120.0], horizon=2, granularity="month")
    assert res["method"] == "naive"
    assert len(res["forecast"]) == 2
    assert res["forecast"][0]["value"] == pytest.approx(130.0, abs=0.01)


def test_anomaly_detection_injected_spike_and_drop() -> None:
    periods = [f"2026-01-{d:02d}" for d in range(1, 21)]
    # Smooth baseline oscillating slightly around 100, with injected spike at idx 11 and drop at idx 16
    values = [100.0 + ((i % 3) - 1) * 1.5 for i in range(20)]
    values[11] = 280.0
    values[16] = 15.0

    res = detect_anomalies_series(periods, values, window_size=7, z_threshold=2.5, iqr_multiplier=1.5)
    assert res["anomalyCount"] == 2
    flagged_indices = {a["index"] for a in res["anomalies"]}
    assert flagged_indices == {11, 16}

    by_idx = {a["index"]: a for a in res["anomalies"]}
    assert by_idx[11]["direction"] == "spike"
    assert by_idx[11]["severity"] == "high"
    assert by_idx[11]["method"] == "both"
    assert by_idx[16]["direction"] == "drop"
    assert by_idx[16]["severity"] == "high"
    assert by_idx[16]["method"] == "both"
    # Verify point immediately after spike (idx 12) is NOT falsely flagged
    assert res["points"][12]["isAnomaly"] is False


def test_correlation_matrix_and_ols_regression() -> None:
    xs = [float(i) for i in range(1, 21)]
    ys = [3.0 * x + 7.0 for x in xs]
    neg = [-2.0 * x + 50.0 for x in xs]
    cubic = [x**3 for x in xs]
    rows = list(zip(xs, ys, neg, cubic))

    pearson = compute_correlation_matrix(["x", "y", "neg", "cubic"], rows, method="pearson", x_col="x", y_col="y")
    assert pearson["matrix"][0][1] == pytest.approx(1.0, abs=1e-4)
    assert pearson["matrix"][0][2] == pytest.approx(-1.0, abs=1e-4)
    assert pearson["regression"] is not None
    assert pearson["regression"]["slope"] == pytest.approx(3.0, abs=1e-4)
    assert pearson["regression"]["intercept"] == pytest.approx(7.0, abs=1e-4)
    assert pearson["regression"]["rSquared"] == pytest.approx(1.0, abs=1e-4)

    spearman = compute_correlation_matrix(["x", "y", "neg", "cubic"], rows, method="spearman")
    # Monotonic cubic has perfect Spearman rank correlation rho = 1.0 even though Pearson < 1.0
    assert spearman["matrix"][0][3] == pytest.approx(1.0, abs=1e-4)
    assert pearson["matrix"][0][3] < 0.96

    reg = compute_ols_regression(xs, neg, "x", "neg")
    assert reg["slope"] == pytest.approx(-2.0, abs=1e-4)
    assert reg["intercept"] == pytest.approx(50.0, abs=1e-4)


def test_key_drivers_exact_additive_identity_sum_and_avg() -> None:
    # 1. SUM decomposition with topN=2 forcing non-zero otherDelta
    sum_dims = [
        {
            "dimension": "region",
            "baseline_total_count": 100,
            "comparison_total_count": 120,
            "rows": [
                {"value": "North", "base_val": 400.0, "comp_val": 620.0, "base_cnt": 40, "comp_cnt": 55},
                {"value": "South", "base_val": 300.0, "comp_val": 240.0, "base_cnt": 30, "comp_cnt": 25},
                {"value": "East", "base_val": 200.0, "comp_val": 235.0, "base_cnt": 20, "comp_cnt": 25},
                {"value": "West", "base_val": 100.0, "comp_val": 115.0, "base_cnt": 10, "comp_cnt": 15},
            ],
        }
    ]
    baseline_total = 1000.0
    comparison_total = 1210.0
    total_delta = comparison_total - baseline_total  # +210.0

    sum_res = decompose_key_drivers(sum_dims, baseline_total, comparison_total, aggregation="sum", top_n=2)
    assert len(sum_res) == 1
    d = sum_res[0]
    assert len(d["contributors"]) == 2
    assert d["contributors"][0]["value"] == "North"
    assert d["contributors"][0]["delta"] == pytest.approx(220.0, abs=1e-4)
    assert d["contributors"][1]["value"] == "South"
    assert d["contributors"][1]["delta"] == pytest.approx(-60.0, abs=1e-4)
    assert d["otherDelta"] == pytest.approx(50.0, abs=1e-4)
    # Exact additive sum-to-delta identity
    reconstructed = sum(c["delta"] for c in d["contributors"]) + d["otherDelta"]
    assert reconstructed == pytest.approx(total_delta, abs=1e-3)

    # 2. AVG Kitagawa exact additive decomposition under changing weights & means
    # Baseline: A (n=10, mean=100), B (n=10, mean=200) => overall mean = 150
    # Comparison: A (n=5, mean=120), B (n=15, mean=220) => overall mean = (600 + 3300)/20 = 195 (+45)
    avg_dims = [
        {
            "dimension": "tier",
            "baseline_total_count": 20,
            "comparison_total_count": 20,
            "rows": [
                {"value": "A", "base_val": 100.0, "comp_val": 120.0, "base_cnt": 10, "comp_cnt": 5},
                {"value": "B", "base_val": 200.0, "comp_val": 220.0, "base_cnt": 10, "comp_cnt": 15},
            ],
        }
    ]
    avg_res = decompose_key_drivers(avg_dims, 150.0, 195.0, aggregation="avg", top_n=10)
    reconstructed_avg = sum(c["delta"] for c in avg_res[0]["contributors"]) + avg_res[0]["otherDelta"]
    assert reconstructed_avg == pytest.approx(45.0, abs=1e-3)


def test_compute_chart_overlays_helper() -> None:
    cats = [f"2026-01-{d:02d}" for d in range(1, 13)]
    vals = [100.0 + 10.0 * i for i in range(12)]
    vals[6] = 600.0  # spike
    ov = compute_chart_overlays(
        {
            "chartType": "line",
            "showTrendline": True,
            "showAnomalies": True,
            "forecastHorizon": 3,
            "dateGranularity": "day",
            "categories": cats,
            "values": vals,
        }
    )
    assert ov["trendline"]["kind"] == "category"
    assert len(ov["trendline"]["values"]) == 12
    assert any(a["index"] == 6 for a in ov["anomalies"])
    assert len(ov["forecastOverlay"]["periods"]) == 3
    assert math.isfinite(ov["forecastOverlay"]["values"][0])
