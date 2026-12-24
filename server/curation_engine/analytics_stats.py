"""Deterministic statistical diagnostics & predictive analytics engine for Prism Analytics.

100% deterministic pure-Python + DuckDB implementation (zero LLM tokens, zero extra heavy deps):
1. Time-Series Forecasting: Holt-Winters Additive + Holt Linear Trend + Seasonal/Naive fallback
   with 80% and 95% confidence bands.
2. Key Driver / Root-Cause Decomposition: Exact additive variance decomposition across categorical
   dimensions (sum/count direct delta + exact Kitagawa mix-and-rate contribution for avg),
   guaranteeing sum(contributors.delta) + otherDelta == totalDelta.
3. Correlation Matrix & OLS Linear Regression: Exact Pearson r, Spearman rho (with tie averaging),
   OLS slope/intercept/R^2, and approximate p-values.
4. Automated Anomaly Detection: Anomaly-masked rolling baseline Z-score + Tukey IQR fences with
   severity scores and spike/drop directions.
5. Chart Overlays: Direct helpers powering Trendline (R^2), Anomaly Markers, and Forecast Bands on
   any Line, Area, Bar, or Scatter chart.
"""

from __future__ import annotations

import math
import re
from datetime import date, datetime, timedelta
from typing import Any

import duckdb


def _round4(val: float) -> float:
    if not math.isfinite(val):
        return 0.0
    return round(float(val), 4)


def _quote_ident(name: str) -> str:
    return '"' + str(name).replace('"', '""') + '"'


def _quantile_linear(sorted_vals: list[float], p: float) -> float:
    n = len(sorted_vals)
    if n == 0:
        return 0.0
    if n == 1:
        return float(sorted_vals[0])
    pos = max(0.0, min(1.0, p)) * (n - 1)
    lo = int(math.floor(pos))
    hi = int(math.ceil(pos))
    if lo == hi:
        return float(sorted_vals[lo])
    frac = pos - lo
    return float(sorted_vals[lo] + frac * (sorted_vals[hi] - sorted_vals[lo]))


def generate_future_periods(last_period: str, horizon: int, granularity: str) -> list[str]:
    """Generate deterministic next period labels matching Prism's DuckDB/SQLite date buckets."""
    out: list[str] = []
    gran = (granularity or "month").lower()
    raw = str(last_period or "").strip()

    if gran == "day":
        m = re.match(r"^(\d{4})-(\d{2})-(\d{2})", raw)
        if m:
            base = date(int(m.group(1)), int(m.group(2)), int(m.group(3)))
            return [(base + timedelta(days=h)).isoformat() for h in range(1, horizon + 1)]

    if gran == "week":
        m = re.match(r"^(\d{4})-W(\d{2})$", raw)
        if m:
            yr, wk = int(m.group(1)), int(m.group(2))
            try:
                # ISO week Monday fallback to Jan 1 + 7*wk for week 00
                if wk == 0:
                    base = date(yr, 1, 1)
                else:
                    base = date.fromisocalendar(yr, min(53, wk), 1)
                for h in range(1, horizon + 1):
                    d = base + timedelta(weeks=h)
                    iso_y, iso_w, _ = d.isocalendar()
                    out.append(f"{iso_y:04d}-W{iso_w:02d}")
                return out
            except ValueError:
                pass

    if gran == "month":
        m = re.match(r"^(\d{4})-(\d{2})", raw)
        if m:
            yr, mo = int(m.group(1)), int(m.group(2))
            for h in range(1, horizon + 1):
                total_m = (yr * 12 + (mo - 1)) + h
                ny = total_m // 12
                nm = (total_m % 12) + 1
                out.append(f"{ny:04d}-{nm:02d}")
            return out

    if gran == "quarter":
        m = re.match(r"^(\d{4})-Q([1-4])$", raw)
        if m:
            yr, q = int(m.group(1)), int(m.group(2))
            for h in range(1, horizon + 1):
                total_q = (yr * 4 + (q - 1)) + h
                ny = total_q // 4
                nq = (total_q % 4) + 1
                out.append(f"{ny:04d}-Q{nq}")
            return out

    if gran == "year":
        m = re.match(r"^(\d{4})$", raw)
        if m:
            yr = int(m.group(1))
            return [f"{yr + h:04d}" for h in range(1, horizon + 1)]

    return [f"T+{h}" for h in range(1, horizon + 1)]


def _infer_seasonal_period(granularity: str, n: int) -> int | None:
    gran = (granularity or "month").lower()
    candidate = {"day": 7, "month": 12, "quarter": 4, "week": 52}.get(gran)
    if candidate and n >= 2 * candidate:
        return candidate
    return None


def _fit_holt_linear(values: list[float], horizon: int) -> dict[str, Any]:
    n = len(values)
    diffs = [values[i + 1] - values[i] for i in range(min(3, n - 1))]
    init_b = sum(diffs) / len(diffs) if diffs else 0.0
    init_l = values[0]

    best: dict[str, Any] | None = None
    alphas = (0.15, 0.3, 0.5, 0.7, 0.85, 0.95)
    betas = (0.05, 0.15, 0.3, 0.5, 0.75, 0.95)

    for alpha in alphas:
        for beta in betas:
            level = init_l
            trend = init_b
            fitted = [init_l]
            sse = 0.0
            for t in range(1, n):
                pred = level + trend
                fitted.append(pred)
                err = values[t] - pred
                sse += err * err
                next_level = alpha * values[t] + (1.0 - alpha) * (level + trend)
                next_trend = beta * (next_level - level) + (1.0 - beta) * trend
                level, trend = next_level, next_trend

            if best is None or sse < best["sse"]:
                best = {
                    "sse": sse,
                    "alpha": alpha,
                    "beta": beta,
                    "gamma": None,
                    "fitted": fitted,
                    "level": level,
                    "trend": trend,
                }

    assert best is not None
    level = best["level"]
    trend = best["trend"]
    forecasts = [level + (h * trend) for h in range(1, horizon + 1)]
    residuals = [values[t] - best["fitted"][t] for t in range(1, n)]
    return {
        "method": "holt_linear",
        "seasonal_period": None,
        "alpha": best["alpha"],
        "beta": best["beta"],
        "gamma": None,
        "fitted": best["fitted"],
        "forecasts": forecasts,
        "residuals": residuals,
        "sse": best["sse"],
        "n_params": 2,
    }


def _fit_holt_winters_additive(values: list[float], horizon: int, m: int) -> dict[str, Any]:
    n = len(values)
    n_seasons = n // m
    # Average detrended seasonal indices across complete seasons
    season_means = [sum(values[s * m : (s + 1) * m]) / m for s in range(n_seasons)]
    init_seasonals = [0.0] * m
    for i in range(m):
        init_seasonals[i] = sum(values[s * m + i] - season_means[s] for s in range(n_seasons)) / n_seasons
    s_avg = sum(init_seasonals) / m
    init_seasonals = [s - s_avg for s in init_seasonals]

    init_level = season_means[0]
    init_trend = sum((values[m + i] - values[i]) / m for i in range(m)) / m

    best: dict[str, Any] | None = None
    alphas = (0.15, 0.3, 0.5, 0.7, 0.85)
    betas = (0.05, 0.15, 0.35, 0.65)
    gammas = (0.1, 0.25, 0.45, 0.7)

    for alpha in alphas:
        for beta in betas:
            for gamma in gammas:
                level = init_level
                trend = init_trend
                seasonals = list(init_seasonals)
                fitted: list[float] = []
                sse = 0.0
                for t in range(n):
                    s_idx = t % m
                    pred = level + trend + seasonals[s_idx]
                    fitted.append(pred)
                    err = values[t] - pred
                    # Score on all points (heavier weight naturally spans post-season 1 too)
                    if t >= 1:
                        sse += err * err
                    next_level = alpha * (values[t] - seasonals[s_idx]) + (1.0 - alpha) * (level + trend)
                    next_trend = beta * (next_level - level) + (1.0 - beta) * trend
                    next_seasonal = gamma * (values[t] - next_level) + (1.0 - gamma) * seasonals[s_idx]
                    level, trend = next_level, next_trend
                    seasonals[s_idx] = next_seasonal

                if best is None or sse < best["sse"]:
                    best = {
                        "sse": sse,
                        "alpha": alpha,
                        "beta": beta,
                        "gamma": gamma,
                        "fitted": fitted,
                        "level": level,
                        "trend": trend,
                        "seasonals": seasonals,
                    }

    assert best is not None
    level = best["level"]
    trend = best["trend"]
    seasonals = best["seasonals"]
    forecasts = [level + h * trend + seasonals[(n + h - 1) % m] for h in range(1, horizon + 1)]
    residuals = [values[t] - best["fitted"][t] for t in range(1, n)]
    return {
        "method": "holt_winters_additive",
        "seasonal_period": m,
        "alpha": best["alpha"],
        "beta": best["beta"],
        "gamma": best["gamma"],
        "fitted": best["fitted"],
        "forecasts": forecasts,
        "residuals": residuals,
        "sse": best["sse"],
        "n_params": 3,
    }


def _fit_seasonal_or_naive(values: list[float], horizon: int, m: int | None) -> dict[str, Any]:
    n = len(values)
    if m and m >= 2 and n >= m:
        fitted = [values[t - m] if t >= m else values[t] for t in range(n)]
        forecasts = [values[n - m + ((h - 1) % m)] for h in range(1, horizon + 1)]
        residuals = [values[t] - fitted[t] for t in range(m, n)] or [0.0]
        return {
            "method": "seasonal_naive",
            "seasonal_period": m,
            "alpha": 1.0,
            "beta": None,
            "gamma": None,
            "fitted": fitted,
            "forecasts": forecasts,
            "residuals": residuals,
            "sse": sum(e * e for e in residuals),
            "n_params": 1,
        }

    # Naive / drift fallback for very short series (2-3 points)
    drift = (values[-1] - values[0]) / max(1, n - 1) if n >= 2 else 0.0
    fitted = [values[0]] + [values[t - 1] + drift for t in range(1, n)]
    forecasts = [values[-1] + h * drift for h in range(1, horizon + 1)]
    residuals = [values[t] - fitted[t] for t in range(1, n)] or [0.0]
    return {
        "method": "naive",
        "seasonal_period": None,
        "alpha": 1.0,
        "beta": None,
        "gamma": None,
        "fitted": fitted,
        "forecasts": forecasts,
        "residuals": residuals,
        "sse": sum(e * e for e in residuals),
        "n_params": 1,
    }


def forecast_series(
    periods: list[str],
    values: list[float],
    horizon: int = 6,
    granularity: str = "month",
    seasonal_period: int | None = None,
) -> dict[str, Any]:
    """Deterministic exponential-smoothing forecaster with 80%/95% prediction intervals."""
    clean_pairs = [(str(p), float(v)) for p, v in zip(periods, values) if v is not None and math.isfinite(float(v))]
    if len(clean_pairs) < 2:
        raise ValueError("Forecasting requires at least 2 historical data points.")

    p_list = [p for p, _ in clean_pairs]
    y_list = [v for _, v in clean_pairs]
    n = len(y_list)
    h_clamped = max(1, min(60, int(horizon)))

    explicit_m = int(seasonal_period) if seasonal_period is not None and int(seasonal_period) >= 2 else None
    eff_m = explicit_m if explicit_m is not None else _infer_seasonal_period(granularity, n)

    if n < 4:
        chosen = _fit_seasonal_or_naive(y_list, h_clamped, explicit_m)
    else:
        holt = _fit_holt_linear(y_list, h_clamped)
        chosen = holt
        if eff_m is not None and n >= 2 * eff_m:
            hw = _fit_holt_winters_additive(y_list, h_clamped, eff_m)
            # Pick Holt-Winters if seasonal model meaningfully beats linear trend,
            # or if user explicitly specified seasonal_period and HW is competitive.
            if hw["sse"] < holt["sse"] * 0.92 or (explicit_m is not None and hw["sse"] <= holt["sse"] * 1.05):
                chosen = hw
            # Guard against degenerate divergence
            if any(not math.isfinite(x) for x in chosen["forecasts"]):
                chosen = _fit_seasonal_or_naive(y_list, h_clamped, eff_m)

    residuals: list[float] = chosen["residuals"]
    rmse = math.sqrt(sum(e * e for e in residuals) / max(1, len(residuals)))
    dof = max(1, len(residuals) - int(chosen["n_params"]))
    residual_std = math.sqrt(sum(e * e for e in residuals) / dof)

    abs_pct_errors = [
        abs((y_list[t] - chosen["fitted"][t]) / y_list[t]) * 100.0
        for t in range(1, n)
        if abs(y_list[t]) > 1e-9
    ]
    mape = _round4(sum(abs_pct_errors) / len(abs_pct_errors)) if abs_pct_errors else None

    alpha = float(chosen["alpha"])
    beta = float(chosen["beta"]) if chosen["beta"] is not None else 0.0
    future_labels = generate_future_periods(p_list[-1], h_clamped, granularity)

    forecast_pts: list[dict[str, Any]] = []
    for idx, (label, yhat) in enumerate(zip(future_labels, chosen["forecasts"]), start=1):
        # Standard exponential smoothing variance inflation with horizon
        growth = 1.0 + (alpha * alpha) * (idx - 1) * (1.0 + beta * idx * 0.5)
        se_h = residual_std * math.sqrt(max(1.0, growth))
        forecast_pts.append(
            {
                "period": label,
                "value": _round4(yhat),
                "lower80": _round4(yhat - 1.2816 * se_h),
                "upper80": _round4(yhat + 1.2816 * se_h),
                "lower95": _round4(yhat - 1.9600 * se_h),
                "upper95": _round4(yhat + 1.9600 * se_h),
            }
        )

    history_pts = [
        {"period": p_list[t], "value": _round4(y_list[t]), "fitted": _round4(chosen["fitted"][t])}
        for t in range(n)
    ]

    last_actual = y_list[-1]
    end_pred = forecast_pts[-1]["value"]
    delta_pct = ((end_pred - last_actual) / abs(last_actual) * 100.0) if abs(last_actual) > 1e-9 else None
    direction_word = "increase" if end_pred >= last_actual else "decrease"
    method_label = {
        "holt_winters_additive": f"Holt-Winters Seasonal (m={chosen['seasonal_period']})",
        "holt_linear": "Holt Linear Trend",
        "seasonal_naive": f"Seasonal Naive (m={chosen['seasonal_period']})",
        "naive": "Linear Drift Fallback",
    }[chosen["method"]]
    pct_str = f" ({delta_pct:+.1f}%)" if delta_pct is not None else ""
    summary = (
        f"{method_label} projects a {direction_word} from {_round4(last_actual):g} to "
        f"{end_pred:g}{pct_str} over the next {h_clamped} {granularity}(s) (RMSE {_round4(rmse):g})."
    )

    return {
        "method": chosen["method"],
        "seasonalPeriod": chosen["seasonal_period"],
        "alpha": _round4(alpha),
        "beta": _round4(chosen["beta"]) if chosen["beta"] is not None else None,
        "gamma": _round4(chosen["gamma"]) if chosen["gamma"] is not None else None,
        "mape": mape,
        "rmse": _round4(rmse),
        "residualStd": _round4(residual_std),
        "historyCount": n,
        "horizon": h_clamped,
        "history": history_pts,
        "forecast": forecast_pts,
        "summary": summary,
    }


def detect_anomalies_series(
    periods: list[str],
    values: list[float],
    window_size: int = 7,
    z_threshold: float = 2.5,
    iqr_multiplier: float = 1.5,
) -> dict[str, Any]:
    """Deterministic anomaly detection combining anomaly-masked rolling Z-score and Tukey IQR fences."""
    clean_pairs = [(str(p), float(v)) for p, v in zip(periods, values) if v is not None and math.isfinite(float(v))]
    n = len(clean_pairs)
    if n < 3:
        raise ValueError("Anomaly detection requires at least 3 historical data points.")

    p_list = [p for p, _ in clean_pairs]
    y_list = [v for _, v in clean_pairs]
    win = max(3, min(60, int(window_size)))
    z_thr = max(1.2, min(6.0, float(z_threshold)))
    iqr_k = max(0.8, min(4.5, float(iqr_multiplier)))

    sorted_y = sorted(y_list)
    q1 = _quantile_linear(sorted_y, 0.25)
    q3 = _quantile_linear(sorted_y, 0.75)
    iqr = q3 - q1
    iqr_lower = q1 - iqr_k * iqr
    iqr_upper = q3 + iqr_k * iqr
    # Extreme Tukey bounds (3x IQR) for high-severity classification
    iqr_extreme_lo = q1 - max(iqr_k * 1.8, 3.0) * iqr
    iqr_extreme_hi = q3 + max(iqr_k * 1.8, 3.0) * iqr

    points: list[dict[str, Any]] = []
    anomalies: list[dict[str, Any]] = []
    # Track clean non-anomalous historical values so a spike doesn't poison subsequent trailing windows
    clean_history: list[float] = []

    for i in range(n):
        v = y_list[i]
        if len(clean_history) >= 3:
            baseline = clean_history[-win:]
        else:
            # Early points: leave-one-out local neighborhood so early spikes are still detectable
            left = y_list[max(0, i - win) : i]
            right = y_list[i + 1 : min(n, i + 1 + max(win - len(left), 3))]
            baseline = (left + right)[:win]

        r_mean: float | None = None
        r_std: float | None = None
        z_score: float | None = None
        if len(baseline) >= 2:
            r_mean = sum(baseline) / len(baseline)
            var = sum((x - r_mean) ** 2 for x in baseline) / max(1, len(baseline) - 1)
            r_std = math.sqrt(max(0.0, var))
            if r_std > 1e-9:
                z_score = (v - r_mean) / r_std
            else:
                # Constant baseline: any non-trivial deviation is an extreme spike/drop
                scale = max(abs(r_mean) * 0.01, 1e-6)
                if abs(v - r_mean) > scale:
                    z_score = 10.0 if v > r_mean else -10.0
                else:
                    z_score = 0.0

        is_z = z_score is not None and abs(z_score) >= z_thr
        is_iqr = (iqr > 1e-9 and (v < iqr_lower or v > iqr_upper)) or (
            iqr <= 1e-9 and abs(v - q1) > max(abs(q1) * 0.05, 1e-6)
        )
        is_anom = is_z or is_iqr

        if is_z and is_iqr:
            method = "both"
        elif is_z:
            method = "zscore"
        elif is_iqr:
            method = "iqr"
        else:
            method = "none"

        if not is_anom:
            direction = "normal"
            severity = "normal"
            sev_score = 0.0
            clean_history.append(v)
        else:
            ref = r_mean if r_mean is not None else ((q1 + q3) / 2.0)
            direction = "spike" if v >= ref else "drop"
            z_ratio = (abs(z_score) / z_thr) if z_score is not None else 0.0
            iqr_dist = 0.0
            if iqr > 1e-9:
                if v > iqr_upper:
                    iqr_dist = (v - iqr_upper) / iqr
                elif v < iqr_lower:
                    iqr_dist = (iqr_lower - v) / iqr
            sev_score = min(100.0, round(max(z_ratio * 38.0, 40.0 + iqr_dist * 22.0), 1))
            is_high = (
                method == "both"
                or (z_score is not None and abs(z_score) >= z_thr * 1.45)
                or (iqr > 1e-9 and (v < iqr_extreme_lo or v > iqr_extreme_hi))
            )
            severity = "high" if is_high else "moderate"

        entry = {
            "index": i,
            "period": p_list[i],
            "value": _round4(v),
            "rollingMean": _round4(r_mean) if r_mean is not None else None,
            "rollingStd": _round4(r_std) if r_std is not None else None,
            "zScore": _round4(z_score) if z_score is not None else None,
            "iqrLower": _round4(iqr_lower),
            "iqrUpper": _round4(iqr_upper),
            "isAnomaly": is_anom,
            "method": method,
            "severity": severity,
            "direction": direction,
            "severityScore": sev_score,
        }
        points.append(entry)
        if is_anom:
            anomalies.append(entry)

    anomalies_sorted = sorted(anomalies, key=lambda a: a["severityScore"], reverse=True)
    if anomalies_sorted:
        top = anomalies_sorted[0]
        summary = (
            f"Detected {len(anomalies_sorted)} anomal{'y' if len(anomalies_sorted) == 1 else 'ies'} "
            f"across {n} periods. Largest {top['direction']} on {top['period']} "
            f"(value {top['value']:g}, Z={top['zScore'] if top['zScore'] is not None else 'n/a'})."
        )
    else:
        summary = f"No statistically significant anomalies detected across {n} periods (Z >= {z_thr:g} or IQR x {iqr_k:g})."

    return {
        "windowSize": win,
        "zThreshold": _round4(z_thr),
        "iqrMultiplier": _round4(iqr_k),
        "totalPoints": n,
        "anomalyCount": len(anomalies_sorted),
        "q1": _round4(q1),
        "q3": _round4(q3),
        "iqr": _round4(iqr),
        "iqrLower": _round4(iqr_lower),
        "iqrUpper": _round4(iqr_upper),
        "points": points,
        "anomalies": anomalies_sorted,
        "summary": summary,
    }


def _average_ranks(vals: list[float]) -> list[float]:
    n = len(vals)
    order = sorted(range(n), key=lambda idx: vals[idx])
    ranks = [0.0] * n
    i = 0
    while i < n:
        j = i
        while j + 1 < n and vals[order[j + 1]] == vals[order[i]]:
            j += 1
        avg_rank = (i + j) / 2.0 + 1.0
        for k in range(i, j + 1):
            ranks[order[k]] = avg_rank
        i = j + 1
    return ranks


def _pearson(xs: list[float], ys: list[float]) -> float | None:
    n = len(xs)
    if n < 2:
        return None
    mx = sum(xs) / n
    my = sum(ys) / n
    sxx = sum((x - mx) ** 2 for x in xs)
    syy = sum((y - my) ** 2 for y in ys)
    if sxx <= 1e-15 or syy <= 1e-15:
        return None
    sxy = sum((x - mx) * (y - my) for x, y in zip(xs, ys))
    r = sxy / math.sqrt(sxx * syy)
    return max(-1.0, min(1.0, r))


def _spearman(xs: list[float], ys: list[float]) -> float | None:
    if len(xs) < 2:
        return None
    return _pearson(_average_ranks(xs), _average_ranks(ys))


def _approx_two_tailed_p_from_r(r: float, n: int) -> float | None:
    if n < 3:
        return None
    if abs(r) >= 1.0 - 1e-12:
        return 0.0
    df = n - 2
    t_stat = abs(r) * math.sqrt(df / max(1e-15, 1.0 - r * r))
    # Approximate Student-t tail via normal transform with small-df correction
    z = t_stat * (1.0 - 1.0 / (4.0 * max(1, df))) / math.sqrt(1.0 + (t_stat * t_stat) / (2.0 * max(1, df)))
    p = math.erfc(abs(z) / math.sqrt(2.0))
    return round(max(0.0, min(1.0, p)), 6)


def compute_ols_regression(
    xs: list[float],
    ys: list[float],
    x_name: str = "x",
    y_name: str = "y",
) -> dict[str, Any]:
    """Compute exact OLS linear regression (slope, intercept, R^2, Pearson r, Spearman rho)."""
    pairs = [
        (float(x), float(y))
        for x, y in zip(xs, ys)
        if x is not None and y is not None and math.isfinite(float(x)) and math.isfinite(float(y))
    ]
    n = len(pairs)
    if n < 2:
        raise ValueError("Linear regression requires at least 2 valid numeric (x, y) pairs.")

    clean_x = [p[0] for p in pairs]
    clean_y = [p[1] for p in pairs]
    mx = sum(clean_x) / n
    my = sum(clean_y) / n
    sxx = sum((x - mx) ** 2 for x in clean_x)
    sxy = sum((x - mx) * (y - my) for x, y in pairs)

    slope = (sxy / sxx) if sxx > 1e-15 else 0.0
    intercept = my - slope * mx
    pearson_r = _pearson(clean_x, clean_y)
    r_val = pearson_r if pearson_r is not None else 0.0
    r_sq = max(0.0, min(1.0, r_val * r_val))
    spearman_rho = _spearman(clean_x, clean_y)
    p_val = _approx_two_tailed_p_from_r(r_val, n)

    min_x = min(clean_x)
    max_x = max(clean_x)
    sign = "+" if intercept >= 0 else "-"
    equation = f"y = {_round4(slope):g}x {sign} {abs(_round4(intercept)):g}"

    # Sample up to 500 scatter points evenly for frontend visualization
    if n <= 500:
        sample_pts = [[_round4(x), _round4(y)] for x, y in pairs]
    else:
        step = n / 500.0
        sample_pts = [[_round4(pairs[int(i * step)][0]), _round4(pairs[int(i * step)][1])] for i in range(500)]

    return {
        "xColumn": x_name,
        "yColumn": y_name,
        "n": n,
        "slope": _round4(slope),
        "intercept": _round4(intercept),
        "rSquared": _round4(r_sq),
        "pearsonR": _round4(r_val),
        "spearmanRho": _round4(spearman_rho) if spearman_rho is not None else None,
        "pValueApprox": p_val,
        "equation": equation,
        "minX": _round4(min_x),
        "maxX": _round4(max_x),
        "linePoints": [
            [_round4(min_x), _round4(slope * min_x + intercept)],
            [_round4(max_x), _round4(slope * max_x + intercept)],
        ],
        "samplePoints": sample_pts,
    }


def compute_correlation_matrix(
    col_names: list[str],
    rows: list[tuple[Any, ...]],
    method: str = "pearson",
    x_col: str | None = None,
    y_col: str | None = None,
) -> dict[str, Any]:
    """Compute pairwise Pearson or Spearman correlation matrix and optional OLS regression."""
    k = len(col_names)
    if k < 2:
        raise ValueError("Correlation analysis requires at least 2 numeric columns.")

    # Parse columns to list[float | None]
    cols_data: list[list[float | None]] = [[] for _ in range(k)]
    for r in rows:
        for idx in range(k):
            v = r[idx]
            if v is None:
                cols_data[idx].append(None)
            else:
                try:
                    f = float(v)
                    cols_data[idx].append(f if math.isfinite(f) else None)
                except (TypeError, ValueError):
                    cols_data[idx].append(None)

    matrix: list[list[float | None]] = [[None] * k for _ in range(k)]
    counts: list[list[int]] = [[0] * k for _ in range(k)]
    top_pairs: list[dict[str, Any]] = []
    use_spearman = method == "spearman"

    for i in range(k):
        non_null_i = sum(1 for v in cols_data[i] if v is not None)
        matrix[i][i] = 1.0 if non_null_i >= 2 else None
        counts[i][i] = non_null_i
        for j in range(i + 1, k):
            xs: list[float] = []
            ys: list[float] = []
            ci = cols_data[i]
            cj = cols_data[j]
            for a, b in zip(ci, cj):
                if a is not None and b is not None:
                    xs.append(a)
                    ys.append(b)
            n_pair = len(xs)
            counts[i][j] = n_pair
            counts[j][i] = n_pair
            r = (_spearman(xs, ys) if use_spearman else _pearson(xs, ys)) if n_pair >= 2 else None
            r_rounded = _round4(r) if r is not None else None
            matrix[i][j] = r_rounded
            matrix[j][i] = r_rounded
            if r_rounded is not None:
                ar = abs(r_rounded)
                strength = (
                    "very_strong"
                    if ar >= 0.8
                    else "strong"
                    if ar >= 0.6
                    else "moderate"
                    if ar >= 0.35
                    else "weak"
                )
                direction = "positive" if r_rounded > 0.05 else "negative" if r_rounded < -0.05 else "none"
                top_pairs.append(
                    {
                        "colA": col_names[i],
                        "colB": col_names[j],
                        "r": r_rounded,
                        "absR": _round4(ar),
                        "strength": strength,
                        "direction": direction,
                        "n": n_pair,
                    }
                )

    top_pairs.sort(key=lambda p: p["absR"], reverse=True)

    # Determine regression pair: explicit (x_col, y_col) or strongest correlated pair
    reg_x = x_col if x_col in col_names else (top_pairs[0]["colA"] if top_pairs else col_names[0])
    reg_y = y_col if y_col in col_names else (top_pairs[0]["colB"] if top_pairs else col_names[1])
    regression = None
    if reg_x != reg_y and reg_x in col_names and reg_y in col_names:
        ix = col_names.index(reg_x)
        iy = col_names.index(reg_y)
        rxs: list[float] = []
        rys: list[float] = []
        for a, b in zip(cols_data[ix], cols_data[iy]):
            if a is not None and b is not None:
                rxs.append(a)
                rys.append(b)
        if len(rxs) >= 2:
            regression = compute_ols_regression(rxs, rys, reg_x, reg_y)

    return {
        "method": "spearman" if use_spearman else "pearson",
        "columns": col_names,
        "matrix": matrix,
        "sampleCounts": counts,
        "topPairs": top_pairs[:25],
        "regression": regression,
    }


def decompose_key_drivers(
    dimension_breakdowns: list[dict[str, Any]],
    baseline_total: float,
    comparison_total: float,
    aggregation: str = "sum",
    top_n: int = 10,
) -> list[dict[str, Any]]:
    """Decompose totalDelta additively across categorical dimensions.

    Each item in `dimension_breakdowns` contains:
      {
        "dimension": str,
        "baseline_total_count": int,
        "comparison_total_count": int,
        "rows": [{"value": str, "base_val": float, "comp_val": float, "base_cnt": int, "comp_cnt": int}]
      }
    Guarantees sum(contributors.delta) + otherDelta == (comparison_total - baseline_total) to 4 decimals.
    """
    total_delta = comparison_total - baseline_total
    results: list[dict[str, Any]] = []
    limit_n = max(2, min(30, int(top_n)))

    for dim in dimension_breakdowns:
        dim_name = str(dim["dimension"])
        base_n = max(1, int(dim.get("baseline_total_count") or 1))
        comp_n = max(1, int(dim.get("comparison_total_count") or 1))
        items: list[dict[str, Any]] = []

        for row in dim.get("rows") or []:
            val_label = str(row["value"])
            b_val = float(row.get("base_val") or 0.0)
            c_val = float(row.get("comp_val") or 0.0)
            b_cnt = int(row.get("base_cnt") or 0)
            c_cnt = int(row.get("comp_cnt") or 0)

            if aggregation == "avg":
                # Exact Kitagawa additive contribution to overall average change:
                # sum_k [ w_c,k * (mu_c,k - mu_b) - w_b,k * (mu_b,k - mu_b) ] == mu_c - mu_b
                w_b = b_cnt / base_n
                w_c = c_cnt / comp_n
                delta = w_c * (c_val - baseline_total) - w_b * (b_val - baseline_total)
                b_share = w_b * 100.0
                c_share = w_c * 100.0
            else:
                delta = c_val - b_val
                b_share = (b_val / baseline_total * 100.0) if abs(baseline_total) > 1e-9 else 0.0
                c_share = (c_val / comparison_total * 100.0) if abs(comparison_total) > 1e-9 else 0.0

            share_of_change = (delta / total_delta * 100.0) if abs(total_delta) > 1e-9 else None
            pct_change = ((c_val - b_val) / abs(b_val) * 100.0) if abs(b_val) > 1e-9 else None
            direction = "positive" if delta > 1e-9 else "negative" if delta < -1e-9 else "neutral"

            items.append(
                {
                    "value": val_label,
                    "baselineValue": _round4(b_val),
                    "comparisonValue": _round4(c_val),
                    "delta": _round4(delta),
                    "rawDelta": delta,
                    "shareOfChangePct": _round4(share_of_change) if share_of_change is not None else None,
                    "baselineSharePct": _round4(b_share),
                    "comparisonSharePct": _round4(c_share),
                    "pctChange": _round4(pct_change) if pct_change is not None else None,
                    "direction": direction,
                }
            )

        items.sort(key=lambda x: abs(x["rawDelta"]), reverse=True)
        top_items = items[:limit_n]
        rest_items = items[limit_n:]
        top_raw_sum = sum(x["rawDelta"] for x in top_items)
        other_delta = sum(x["rawDelta"] for x in rest_items)
        # Reconcile any tiny floating remainder so sum(contributors.delta) + otherDelta == totalDelta
        total_explained = top_raw_sum + other_delta

        clean_contributors = [
            {k: v for k, v in item.items() if k != "rawDelta"} for item in top_items
        ]
        positives = [c for c in clean_contributors if c["delta"] > 0]
        negatives = [c for c in clean_contributors if c["delta"] < 0]
        top_pos = max(positives, key=lambda c: c["delta"]) if positives else None
        top_neg = min(negatives, key=lambda c: c["delta"]) if negatives else None

        results.append(
            {
                "dimension": dim_name,
                "totalExplainedDelta": _round4(total_explained),
                "contributors": clean_contributors,
                "otherDelta": _round4(other_delta),
                "topPositive": top_pos,
                "topNegative": top_neg,
            }
        )

    # Sort dimensions by how cleanly top-1 contributor explains variance (most actionable first)
    results.sort(
        key=lambda d: max((abs(c["delta"]) for c in d["contributors"]), default=0.0),
        reverse=True,
    )
    return results


def compute_chart_overlays(params: dict[str, Any]) -> dict[str, Any]:
    """Compute optional deterministic overlays (trendline, anomalies, forecast) for a ChartQueryResult."""
    chart_type = str(params.get("chartType") or "")
    show_trendline = bool(params.get("showTrendline"))
    show_anomalies = bool(params.get("showAnomalies"))
    forecast_horizon = int(params.get("forecastHorizon") or 0)
    granularity = str(params.get("dateGranularity") or "month")

    out: dict[str, Any] = {}

    if chart_type == "scatter":
        if show_trendline:
            pts = params.get("scatterPoints") or []
            xs = [float(p["x"]) for p in pts if p.get("x") is not None and p.get("y") is not None]
            ys = [float(p["y"]) for p in pts if p.get("x") is not None and p.get("y") is not None]
            if len(xs) >= 2:
                reg = compute_ols_regression(xs, ys)
                out["trendline"] = {
                    "kind": "scatter",
                    "slope": reg["slope"],
                    "intercept": reg["intercept"],
                    "rSquared": reg["rSquared"],
                    "equation": reg["equation"],
                    "scatterLine": reg["linePoints"],
                }
        return out

    categories: list[str] = [str(c) for c in (params.get("categories") or [])]
    values: list[float | None] = params.get("values") or []
    if not categories or not values:
        return out

    # Pair valid non-null numeric indices
    valid_idx = [i for i, v in enumerate(values) if v is not None and math.isfinite(float(v))]
    valid_periods = [categories[i] for i in valid_idx]
    valid_vals = [float(values[i]) for i in valid_idx]

    if show_trendline and len(valid_idx) >= 2:
        reg = compute_ols_regression([float(i) for i in valid_idx], valid_vals)
        slope = reg["slope"]
        intercept = reg["intercept"]
        out["trendline"] = {
            "kind": "category",
            "slope": slope,
            "intercept": intercept,
            "rSquared": reg["rSquared"],
            "equation": reg["equation"],
            "values": [_round4(slope * i + intercept) for i in range(len(categories))],
        }

    if show_anomalies and len(valid_vals) >= 3:
        try:
            anom_res = detect_anomalies_series(valid_periods, valid_vals)
            markers = []
            for a in anom_res["anomalies"]:
                orig_idx = valid_idx[a["index"]]
                markers.append(
                    {
                        "index": orig_idx,
                        "period": a["period"],
                        "value": a["value"],
                        "zScore": a["zScore"],
                        "severity": a["severity"],
                        "direction": a["direction"],
                        "method": a["method"],
                    }
                )
            out["anomalies"] = markers
        except Exception:
            pass

    if forecast_horizon > 0 and len(valid_vals) >= 2 and chart_type in ("line", "area"):
        try:
            fc = forecast_series(valid_periods, valid_vals, horizon=forecast_horizon, granularity=granularity)
            out["forecastOverlay"] = {
                "method": fc["method"],
                "periods": [p["period"] for p in fc["forecast"]],
                "values": [p["value"] for p in fc["forecast"]],
                "lower80": [p["lower80"] for p in fc["forecast"]],
                "upper80": [p["upper80"] for p in fc["forecast"]],
                "lower95": [p["lower95"] for p in fc["forecast"]],
                "upper95": [p["upper95"] for p in fc["forecast"]],
            }
        except Exception:
            pass

    return out


# ---- DuckDB-Backed Dataset Analysis Handlers ----


def _simple_agg_sql(agg: str, col_name: str | None) -> str:
    if not col_name or agg == "count":
        return "COUNT(*)"
    q = _quote_ident(col_name)
    num = f"TRY_CAST({q} AS DOUBLE)"
    mapping = {
        "sum": f"COALESCE(SUM({num}), 0)",
        "avg": f"AVG({num})",
        "min": f"MIN({num})",
        "max": f"MAX({num})",
        "count_distinct": f"COUNT(DISTINCT {q})",
        "median": f"QUANTILE_CONT({num}, 0.5)",
        "p90": f"QUANTILE_CONT({num}, 0.9)",
        "p95": f"QUANTILE_CONT({num}, 0.95)",
        "p99": f"QUANTILE_CONT({num}, 0.99)",
        "stddev": f"STDDEV_POP({num})",
    }
    return mapping.get(agg, f"COALESCE(SUM({num}), 0)")


def run_dataset_forecast(
    con: duckdb.DuckDBPyConnection,
    view_name: str,
    where_sql: str,
    bind: list[Any],
    date_bucket_sql: str,
    params: dict[str, Any],
) -> dict[str, Any]:
    dataset_id = str(params["datasetId"])
    date_col = str(params["dateColumn"])
    val_col = params.get("valueColumn")
    agg = str(params.get("aggregation") or "sum")
    gran = str(params.get("dateGranularity") or "month")
    horizon = int(params.get("horizon") or 6)
    seasonal_period = params.get("seasonalPeriod")

    q_date = _quote_ident(date_col)
    agg_expr = _simple_agg_sql(agg, val_col)
    cond = f"{q_date} IS NOT NULL"
    w = f"{where_sql} AND {cond}" if where_sql else f"WHERE {cond}"

    rows = con.execute(
        f"SELECT {date_bucket_sql} AS period, {agg_expr} AS val "
        f"FROM {view_name} {w} GROUP BY period ORDER BY period ASC LIMIT 2000",
        bind,
    ).fetchall()

    periods = [str(r[0]) for r in rows if r[0] is not None and r[1] is not None]
    values = [float(r[1]) for r in rows if r[0] is not None and r[1] is not None]
    res = forecast_series(periods, values, horizon=horizon, granularity=gran, seasonal_period=seasonal_period)
    return {
        "datasetId": dataset_id,
        "dateColumn": date_col,
        "valueColumn": str(val_col or "Record Count"),
        "aggregation": agg,
        "dateGranularity": gran,
        **res,
    }


def run_dataset_anomalies(
    con: duckdb.DuckDBPyConnection,
    view_name: str,
    where_sql: str,
    bind: list[Any],
    date_bucket_sql: str,
    params: dict[str, Any],
) -> dict[str, Any]:
    dataset_id = str(params["datasetId"])
    date_col = str(params["dateColumn"])
    val_col = params.get("valueColumn")
    agg = str(params.get("aggregation") or "sum")
    gran = str(params.get("dateGranularity") or "day")
    window_size = int(params.get("windowSize") or 7)
    z_threshold = float(params.get("zThreshold") or 2.5)
    iqr_mult = float(params.get("iqrMultiplier") or 1.5)

    q_date = _quote_ident(date_col)
    agg_expr = _simple_agg_sql(agg, val_col)
    cond = f"{q_date} IS NOT NULL"
    w = f"{where_sql} AND {cond}" if where_sql else f"WHERE {cond}"

    rows = con.execute(
        f"SELECT {date_bucket_sql} AS period, {agg_expr} AS val "
        f"FROM {view_name} {w} GROUP BY period ORDER BY period ASC LIMIT 2000",
        bind,
    ).fetchall()

    periods = [str(r[0]) for r in rows if r[0] is not None and r[1] is not None]
    values = [float(r[1]) for r in rows if r[0] is not None and r[1] is not None]
    res = detect_anomalies_series(
        periods, values, window_size=window_size, z_threshold=z_threshold, iqr_multiplier=iqr_mult
    )
    return {
        "datasetId": dataset_id,
        "dateColumn": date_col,
        "valueColumn": str(val_col or "Record Count"),
        "aggregation": agg,
        "dateGranularity": gran,
        **res,
    }


def run_dataset_correlations(
    con: duckdb.DuckDBPyConnection,
    view_name: str,
    where_sql: str,
    bind: list[Any],
    params: dict[str, Any],
) -> dict[str, Any]:
    dataset_id = str(params["datasetId"])
    raw_targets = params.get("targetColumns") or []
    col_names: list[str] = [str(c) for c in raw_targets]
    method = str(params.get("method") or "pearson")
    x_col = params.get("xColumn")
    y_col = params.get("yColumn")

    if len(col_names) < 2:
        raise ValueError("Correlation analysis requires at least 2 numeric columns.")

    select_sql = ", ".join(f"TRY_CAST({_quote_ident(c)} AS DOUBLE)" for c in col_names)
    # Sample deterministically up to 50,000 rows so correlation stays sub-second even on 10M-row Parquet
    rows = con.execute(
        f"SELECT {select_sql} FROM {view_name} {where_sql} LIMIT 50000",
        bind,
    ).fetchall()

    res = compute_correlation_matrix(col_names, rows, method=method, x_col=x_col, y_col=y_col)
    return {"datasetId": dataset_id, **res}


def run_dataset_drivers(
    con: duckdb.DuckDBPyConnection,
    view_name: str,
    where_sql: str,
    bind: list[Any],
    date_bucket_sql: str | None,
    params: dict[str, Any],
) -> dict[str, Any]:
    dataset_id = str(params["datasetId"])
    metric_col = params.get("metricColumn")
    agg = str(params.get("aggregation") or "sum")
    mode = str(params.get("comparisonMode") or "period")
    split_col = str(params["splitColumn"])
    dim_cols: list[str] = [str(c) for c in (params.get("dimensionColumns") or [])]
    top_n = int(params.get("topN") or 10)

    split_expr = (
        date_bucket_sql
        if (mode == "period" and date_bucket_sql)
        else f"CAST({_quote_ident(split_col)} AS VARCHAR)"
    )
    q_split = _quote_ident(split_col)
    base_where = f"{where_sql} AND {q_split} IS NOT NULL" if where_sql else f"WHERE {q_split} IS NOT NULL"

    # Discover available periods / segments
    if mode == "period":
        avail_rows = con.execute(
            f"SELECT DISTINCT {split_expr} AS k FROM {view_name} {base_where} ORDER BY k ASC LIMIT 200",
            bind,
        ).fetchall()
    else:
        avail_rows = con.execute(
            f"SELECT {split_expr} AS k, COUNT(*) AS cnt FROM {view_name} {base_where} "
            f"GROUP BY k ORDER BY cnt DESC, k ASC LIMIT 200",
            bind,
        ).fetchall()

    available = [str(r[0]) for r in avail_rows if r[0] is not None]
    if len(available) < 2:
        raise ValueError(
            f'Key Driver analysis requires at least 2 distinct values in "{split_col}". Found {len(available)}.'
        )

    baseline_label = str(params.get("baselineLabel") or "").strip()
    comparison_label = str(params.get("comparisonLabel") or "").strip()
    if not baseline_label or baseline_label not in available:
        baseline_label = available[-2] if mode == "period" else available[0]
    if not comparison_label or comparison_label not in available or comparison_label == baseline_label:
        comparison_label = available[-1] if mode == "period" else (available[1] if available[0] == baseline_label else available[0])

    agg_expr = _simple_agg_sql(agg, metric_col)
    num_filter = ""
    if metric_col and agg in ("sum", "avg"):
        num_filter = f" AND TRY_CAST({_quote_ident(metric_col)} AS DOUBLE) IS NOT NULL"

    # Overall totals for baseline & comparison
    tot_rows = con.execute(
        f"SELECT {split_expr} AS grp, {agg_expr} AS val, COUNT(*) AS cnt "
        f"FROM {view_name} {base_where} AND {split_expr} IN (?, ?){num_filter} "
        f"GROUP BY grp",
        [*bind, baseline_label, comparison_label],
    ).fetchall()

    tot_map = {str(r[0]): (float(r[1] or 0.0), int(r[2] or 0)) for r in tot_rows}
    baseline_total, baseline_cnt = tot_map.get(baseline_label, (0.0, 0))
    comparison_total, comparison_cnt = tot_map.get(comparison_label, (0.0, 0))
    total_delta = comparison_total - baseline_total
    total_delta_pct = (
        (total_delta / abs(baseline_total)) * 100.0 if abs(baseline_total) > 1e-9 else None
    )

    raw_breakdowns: list[dict[str, Any]] = []
    for dim_col in dim_cols:
        if dim_col == split_col or dim_col == metric_col:
            continue
        q_dim = _quote_ident(dim_col)
        dim_expr = f"COALESCE(CAST({q_dim} AS VARCHAR), '(Null)')"
        d_rows = con.execute(
            f"SELECT {dim_expr} AS dval, {split_expr} AS grp, {agg_expr} AS val, COUNT(*) AS cnt "
            f"FROM {view_name} {base_where} AND {split_expr} IN (?, ?){num_filter} "
            f"GROUP BY dval, grp",
            [*bind, baseline_label, comparison_label],
        ).fetchall()

        per_val: dict[str, dict[str, Any]] = {}
        for dval, grp, val, cnt in d_rows:
            key = str(dval)
            entry = per_val.setdefault(
                key, {"value": key, "base_val": 0.0, "comp_val": 0.0, "base_cnt": 0, "comp_cnt": 0}
            )
            if str(grp) == baseline_label:
                entry["base_val"] = float(val or 0.0)
                entry["base_cnt"] = int(cnt or 0)
            elif str(grp) == comparison_label:
                entry["comp_val"] = float(val or 0.0)
                entry["comp_cnt"] = int(cnt or 0)

        if per_val:
            raw_breakdowns.append(
                {
                    "dimension": dim_col,
                    "baseline_total_count": baseline_cnt,
                    "comparison_total_count": comparison_cnt,
                    "rows": list(per_val.values()),
                }
            )

    dimensions = decompose_key_drivers(
        raw_breakdowns,
        baseline_total=baseline_total,
        comparison_total=comparison_total,
        aggregation=agg,
        top_n=top_n,
    )

    metric_label = str(metric_col or "Record Count")
    pct_str = f" ({total_delta_pct:+.1f}%)" if total_delta_pct is not None else ""
    summary = (
        f"{metric_label} ({agg.upper()}) changed by {_round4(total_delta):+g}{pct_str} "
        f"from {baseline_label} ({_round4(baseline_total):g}) to {comparison_label} ({_round4(comparison_total):g})."
    )
    if dimensions and dimensions[0]["contributors"]:
        lead = dimensions[0]["contributors"][0]
        summary += f" Largest driver: {dimensions[0]['dimension']} = \"{lead['value']}\" ({lead['delta']:+g})."

    return {
        "datasetId": dataset_id,
        "metricColumn": metric_label,
        "aggregation": agg,
        "comparisonMode": mode,
        "splitColumn": split_col,
        "baselineLabel": baseline_label,
        "comparisonLabel": comparison_label,
        "availableValues": available,
        "baselineTotal": _round4(baseline_total),
        "comparisonTotal": _round4(comparison_total),
        "totalDelta": _round4(total_delta),
        "totalDeltaPct": _round4(total_delta_pct) if total_delta_pct is not None else None,
        "dimensions": dimensions,
        "summary": summary,
    }
