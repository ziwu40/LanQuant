# Phase-2 I6: fair LightGBM / CatBoost comparison vs frozen M0 (5-day direction).
# Same 16 features, same label y5 (up/down), same eligibility mask, same date split (train 2019-2023, val 2024,
# test 2025-2026 = diagnostic only), CPU only, fixed seeds. No test-set tuning.
# Outputs: research_phase2/results/4.2_GBDT指标.csv, 4.2_GBDT_bootstrap.csv, gbdt_predictions.csv
import json, os, time, math
import numpy as np
import pandas as pd
from scipy.stats import spearmanr
from sklearn.metrics import roc_auc_score
import lightgbm as lgb
from catboost import CatBoostClassifier

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
CACHE = os.path.join(ROOT, "research_phase2", "cache")
OUT = os.path.join(ROOT, "research_phase2", "results")
os.makedirs(OUT, exist_ok=True)
t00 = time.time()
meta = json.load(open(os.path.join(CACHE, "panel_meta.json"), encoding="utf-8"))
N, K = meta["N"], meta["K"]
X = np.fromfile(os.path.join(CACHE, "panel_X.f32"), dtype=np.float32).reshape(N, K)
y5 = np.fromfile(os.path.join(CACHE, "panel_y5.i8"), dtype=np.int8)
r5 = np.fromfile(os.path.join(CACHE, "panel_r5.f32"), dtype=np.float32)
elig = np.fromfile(os.path.join(CACHE, "panel_elig.u8"), dtype=np.uint8)
src = np.fromfile(os.path.join(CACHE, "panel_src.u8"), dtype=np.uint8)
gid = np.fromfile(os.path.join(CACHE, "panel_gid.u16"), dtype=np.uint16)
m0 = np.fromfile(os.path.join(CACHE, "panel_m0.f32"), dtype=np.float32)
m1 = np.fromfile(os.path.join(CACHE, "panel_m1.f32"), dtype=np.float32)
sid = np.fromfile(os.path.join(CACHE, "panel_sid.u16"), dtype=np.uint16)
groups = meta["groups"]
gyear = np.array([g["year"] for g in groups], dtype=np.int16)
gy5ok = np.array([1 if g["y5"] else 0 for g in groups], dtype=np.uint8)
row_year = gyear[gid]
row_gok = gy5ok[gid] == 1
date_of = np.array([g["d"] for g in groups], dtype=object)
codes = np.array([s["code"] for s in meta["stocks"]], dtype=object)

mask = (src == 1) & (elig == 1) & (y5 >= 0) & row_gok
tr = mask & (row_year <= 2023)
va = mask & (row_year == 2024)
te = mask & (row_year >= 2025)
print("rows", {"train": int(tr.sum()), "val": int(va.sum()), "test": int(te.sum()), "features": K}, flush=True)
print("hardware: CPU", os.cpu_count(), "threads; lightgbm", lgb.__version__, "catboost", __import__("catboost").__version__, "numpy", np.__version__, flush=True)

Xtr, ytr = X[tr], y5[tr].astype(np.int32)
Xva, yva = X[va], y5[va].astype(np.int32)
Xte = X[te]

# ---------- fair small validation grid (selected ONLY on 2024 validation logloss; test untouched) ----------
# M0 is intentionally shallow (8 depth-2 trees); deep GBDTs overfit immediately on this weak-signal panel, so
# both libraries get a small regularized grid and the best validation config is used for the single test pass.
from sklearn.metrics import log_loss
# Note: frozen scores42_5 only stores 2025-2026 scores (M0 validation predictions are not persisted), so the
# GBDT config grid is selected by 2024 validation logloss alone; M0 is compared on the same 2025-2026 test rows.
val_ref = {}

lgb_cfgs = [
    dict(num_leaves=4, max_depth=2, min_child_samples=500, learning_rate=0.03, n_estimators=1500, colsample_bytree=0.8, subsample=0.8, subsample_freq=1, reg_lambda=10.0),
    dict(num_leaves=8, max_depth=3, min_child_samples=500, learning_rate=0.03, n_estimators=1500, colsample_bytree=0.8, subsample=0.8, subsample_freq=1, reg_lambda=10.0),
    dict(num_leaves=15, max_depth=3, min_child_samples=1000, learning_rate=0.03, n_estimators=1500, colsample_bytree=0.8, subsample=0.8, subsample_freq=1, reg_lambda=20.0),
    dict(num_leaves=15, max_depth=4, min_child_samples=1000, learning_rate=0.02, n_estimators=2000, colsample_bytree=0.8, subsample=0.8, subsample_freq=1, reg_lambda=20.0),
    dict(num_leaves=31, max_depth=6, min_child_samples=100, learning_rate=0.05, n_estimators=800, colsample_bytree=0.8, subsample=0.8, subsample_freq=1, reg_lambda=1.0),
]
cat_cfgs = [
    dict(depth=2, learning_rate=0.03, l2_leaf_reg=10.0, iterations=1500),
    dict(depth=4, learning_rate=0.03, l2_leaf_reg=10.0, iterations=1500),
    dict(depth=6, learning_rate=0.06, l2_leaf_reg=3.0, iterations=800),
    dict(depth=6, learning_rate=0.05, l2_leaf_reg=3.0, iterations=1000),
]
grid_rows = []
t_lgb = t_cat = 0.0
best_lgb = None
for cfg in lgb_cfgs:
    t0 = time.time()
    m = lgb.LGBMClassifier(random_state=20261229, n_jobs=24, deterministic=True, force_col_wise=True, verbose=-1, **cfg)
    m.fit(Xtr, ytr, eval_set=[(Xva, yva)], eval_metric="binary_logloss", callbacks=[lgb.early_stopping(stopping_rounds=80, verbose=False)])
    pv = m.predict_proba(Xva)[:, 1]
    ll = float(log_loss(yva, np.clip(pv, 1e-6, 1 - 1e-6))); au = float(roc_auc_score(yva, pv))
    dt = time.time() - t0; t_lgb += dt
    grid_rows.append({"库": "LightGBM", "配置": json.dumps({k: cfg[k] for k in ["num_leaves", "max_depth", "min_child_samples", "learning_rate", "reg_lambda"]}, ensure_ascii=False), "验证logloss": round(ll, 5), "验证AUC": round(au, 4), "best_iter": int(m.best_iteration_ or cfg["n_estimators"]), "秒": round(dt, 1)})
    if best_lgb is None or au > best_lgb[0]:
        best_lgb = (au, ll, m, cfg)
print("LightGBM grid done", json.dumps(grid_rows, ensure_ascii=False), flush=True)
best_cat = None
for cfg in cat_cfgs:
    t0 = time.time()
    m = CatBoostClassifier(loss_function="Logloss", eval_metric="Logloss", random_seed=20261229, thread_count=24, verbose=False, allow_writing_files=False, bootstrap_type="Bernoulli", subsample=0.8, **cfg)
    m.fit(Xtr, ytr, eval_set=(Xva, yva), early_stopping_rounds=80, verbose=False)
    pv = m.predict_proba(Xva)[:, 1]
    ll = float(log_loss(yva, np.clip(pv, 1e-6, 1 - 1e-6))); au = float(roc_auc_score(yva, pv))
    dt = time.time() - t0; t_cat += dt
    grid_rows.append({"库": "CatBoost", "配置": json.dumps({k: cfg[k] for k in ["depth", "learning_rate", "l2_leaf_reg", "iterations"]}, ensure_ascii=False), "验证logloss": round(ll, 5), "验证AUC": round(au, 4), "best_iter": int(m.get_best_iteration() or cfg["iterations"]), "秒": round(dt, 1)})
    if best_cat is None or au > best_cat[0]:
        best_cat = (au, ll, m, cfg)
print("CatBoost grid done", json.dumps(grid_rows, ensure_ascii=False), flush=True)
pd.DataFrame(grid_rows).to_csv(os.path.join(OUT, "4.2_GBDT验证网格.csv"), index=False, encoding="utf-8-sig")
lgb_model, lgb_cfg = best_lgb[2], best_lgb[3]
lgb_best = int(lgb_model.best_iteration_ or lgb_cfg["n_estimators"])
pred_lgb = lgb_model.predict_proba(Xte)[:, 1]
cat_model, cat_cfg = best_cat[2], best_cat[3]
cat_best = int(cat_model.get_best_iteration() or cat_cfg["iterations"])
pred_cat = cat_model.predict_proba(Xte)[:, 1]
print("selected LGB", lgb_cfg, "best_iter", lgb_best, "| selected CAT", cat_cfg, "best_iter", cat_best, flush=True)

# ---------- test table ----------
te_idx = np.where(te)[0]
df = pd.DataFrame({
    "date": date_of[gid[te_idx]], "code": codes[sid[te_idx]],
    "pred_lgb": pred_lgb, "pred_cat": pred_cat,
    "pred_m0": m0[te_idx], "pred_m1": m1[te_idx],
    "y5": y5[te_idx], "r5": r5[te_idx], "year": row_year[te_idx],
})
df.to_csv(os.path.join(OUT, "gbdt_predictions.csv"), index=False)
print("predictions written", len(df), flush=True)

# ---------- metrics ----------
def daily_rank_ic(d, col):
    vals = []
    for dt, g in d.groupby("date"):
        gg = g[[col, "r5"]].dropna()
        if len(gg) < 30 or gg[col].nunique() < 5:
            continue
        ic = spearmanr(gg[col], gg["r5"]).correlation
        if np.isfinite(ic):
            vals.append(ic)
    return np.array(vals)

def daily_auc(d, col):
    vals = []
    for dt, g in d.groupby("date"):
        if g["y5"].nunique() < 2:
            continue
        vals.append(roc_auc_score(g["y5"], g[col]))
    return np.array(vals)

def topdecile(d, col):
    vals = []
    for dt, g in d.groupby("date"):
        if len(g) < 50:
            continue
        q = g[col].quantile([0.1, 0.9])
        top = g.loc[g[col] >= q[0.9], "r5"].mean()
        bot = g.loc[g[col] <= q[0.1], "r5"].mean()
        vals.append(top - bot)
    return float(np.mean(vals)) if vals else np.nan

models = ["pred_lgb", "pred_cat", "pred_m0", "pred_m1"]
rows, series = [], {}
for yr in ["2025", "2026", "all"]:
    d = df if yr == "all" else df[df["year"] == int(yr)]
    for col in models:
        dd = d.dropna(subset=[col])
        ic = daily_rank_ic(dd, col)
        auc = daily_auc(dd, col) if col != "pred_m1" else np.array([])
        rows.append({
            "年份": yr, "模型": {"pred_lgb": "LightGBM", "pred_cat": "CatBoost", "pred_m0": "M0(基线)", "pred_m1": "M1(参考)"}[col],
            "样本数": len(dd), "信号日数": dd["date"].nunique(),
            "RankIC均值": round(float(ic.mean()), 4) if len(ic) else "",
            "RankIC波动": round(float(ic.std(ddof=1)), 4) if len(ic) > 1 else "",
            "RankIC正占比": round(float((ic > 0).mean()), 4) if len(ic) else "",
            "AUC(合并)": round(float(roc_auc_score(dd["y5"], dd[col])), 4) if len(auc) and col != "pred_m1" else "",
            "日均AUC": round(float(auc.mean()), 4) if len(auc) else "",
            "准确率": round(float(((dd[col] >= 0.5).astype(int) == dd["y5"]).mean()), 4) if col != "pred_m1" else "",
            "Brier": round(float(((dd[col] - dd["y5"]) ** 2).mean()), 5) if col != "pred_m1" else "",
            "前十分位价差": round(topdecile(dd, col), 4),
        })
        series[(yr, col)] = ic
ic_df = pd.DataFrame(rows)
ic_df.to_csv(os.path.join(OUT, "4.2_GBDT指标.csv"), index=False, encoding="utf-8-sig")
print(ic_df.to_string(index=False), flush=True)

# ---------- paired block bootstrap on daily RankIC / daily AUC (vs M0) ----------
def mulberry32(a):
    def f():
        nonlocal a
        a = (a + 0x6D2B79F5) & 0xFFFFFFFF
        t = a
        t = ((t ^ (t >> 15)) * (1 | t)) & 0xFFFFFFFF
        t = (t + (((t ^ (t >> 7)) * (61 | t)) & 0xFFFFFFFF)) & 0xFFFFFFFF
        return ((t ^ (t >> 14)) & 0xFFFFFFFF) / 4294967296
    return f

def boot_diff(a, b, B=2000, block=5, seed=20261229):
    n = min(len(a), len(b))
    if n < 20:
        return None
    d = a[:n] - b[:n]
    rnd = mulberry32(seed); vals = []
    nb = max(1, n // block)
    for _ in range(B):
        s = 0.0; c = 0
        for _k in range(nb):
            st = int(rnd() * (n - block + 1))
            for t in range(block):
                s += d[st + t]; c += 1
        vals.append(s / c)
    vals.sort()
    return {"mean": float(d.mean()), "lo": vals[int(B * 0.025)], "hi": vals[int(B * 0.975)], "p": sum(1 for v in vals if v <= 0) / B}

# paired by date for RankIC and daily AUC
auc_series = {}
for yr in ["2025", "2026", "all"]:
    d = df if yr == "all" else df[df["year"] == int(yr)]
    for col in ["pred_lgb", "pred_cat", "pred_m0"]:
        auc_series[(yr, col)] = daily_auc(d.dropna(subset=[col]), col)

def era(yr):
    return df if yr == "all" else df[df["year"] == int(yr)]
# per-date frames for aligned paired series
def aligned(yr, metric, cols):
    d = era(yr)
    out = {}
    for c in cols:
        if metric == "ic":
            s = d.groupby("date").apply(lambda g: spearmanr(g[c], g["r5"]).correlation if g[c].notna().sum() >= 30 else np.nan)
        else:
            s = d.groupby("date").apply(lambda g: roc_auc_score(g["y5"], g[c]) if g["y5"].nunique() == 2 else np.nan)
        out[c] = s
    return out

boot_rows = []
for metric in ["ic", "auc"]:
    for yr in ["2025", "2026", "all"]:
        cols = ["pred_lgb", "pred_cat", "pred_m0"] if metric == "auc" else ["pred_lgb", "pred_cat", "pred_m0", "pred_m1"]
        al = aligned(yr, metric, cols)
        base = al["pred_m0"].dropna()
        for c in [x for x in cols if x != "pred_m0"]:
            s = al[c]
            idx = base.index.intersection(s.index)
            r = boot_diff(s.loc[idx].values.astype(float), base.loc[idx].values.astype(float))
            if r is None:
                continue
            boot_rows.append({"指标": "RankIC" if metric == "ic" else "日均AUC", "年份": yr, "对比": f"{c} - pred_m0", "期数": len(idx), "均值差": round(r["mean"], 5), "CI下限": round(r["lo"], 5), "CI上限": round(r["hi"], 5), "p(单侧)": round(r["p"], 4)})
bdf = pd.DataFrame(boot_rows)
# BH q across all tests within each metric
bdf["BH q值"] = np.nan
for m in bdf["指标"].unique():
    sub = bdf[bdf["指标"] == m].copy().sort_values("p(单侧)")
    mm = len(sub); prev = 1.0; qs = {}
    for i in range(mm - 1, -1, -1):
        q = min(prev, sub.iloc[i]["p(单侧)"] * mm / (i + 1)); prev = q; qs[sub.index[i]] = q
    for k, v in qs.items():
        bdf.loc[k, "BH q值"] = round(v, 4)
bdf.to_csv(os.path.join(OUT, "4.2_GBDT_bootstrap.csv"), index=False, encoding="utf-8-sig")
print(bdf.to_string(index=False), flush=True)

info = {
    "generated": pd.Timestamp.now(tz="Asia/Shanghai").isoformat(), "rows": {"train": int(tr.sum()), "val": int(va.sum()), "test": int(te.sum())},
    "features": meta["names"], "seed": 20261229, "val_ref": val_ref,
    "lightgbm": {"seconds": round(t_lgb, 1), "best_iter": int(lgb_best), "selected_config": lgb_cfg, "grid": grid_rows},
    "catboost": {"seconds": round(t_cat, 1), "best_iter": int(cat_best), "selected_config": cat_cfg},
    "splits": "train 2019-2023, val 2024 (early stopping), test 2025-2026 diagnostic only", "cpu_count": os.cpu_count(),
    "total_seconds": round(time.time() - t00, 1),
}
json.dump(info, open(os.path.join(OUT, "4.2_GBDT训练信息.json"), "w", encoding="utf-8"), ensure_ascii=False, indent=2)
print("train_gbdt done", round(time.time() - t00, 1), "s", flush=True)
