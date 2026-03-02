"""
Central API for comp-scraper: search and aggregate listings across Poshmark, Mercari, Depop, OfferUp.
Single marketplace or multi-marketplace aggregate; same response shape for both.
"""

import json
import os
import subprocess
from pathlib import Path

from fastapi import FastAPI, HTTPException, Query
from pydantic import BaseModel

ALL_MARKETPLACES = ["poshmark", "mercari", "depop", "offerup"]

app = FastAPI(
    title="Comp-scraper API",
    description="Central search & aggregate API: Poshmark, Mercari, Depop, OfferUp. One query, one response shape.",
)

SCRIPT_DIR = Path(__file__).resolve().parent
LOOKUP_SCRIPT = SCRIPT_DIR / "lookup.js"
AGGREGATE_SCRIPT = SCRIPT_DIR / "aggregate.js"


class SearchResponse(BaseModel):
    query: str
    url: str
    marketplace: str
    results: list[dict]


class AggregateResponse(BaseModel):
    query: str
    summary: dict
    results: list[dict]
    byMarketplace: dict


def run_lookup(query: str, marketplace: str = "poshmark", session_id: int = 0, fast: bool = False) -> dict:
    env = os.environ.copy()
    env["OUTPUT"] = "json"
    env["SEARCH_QUERY"] = query
    env["MARKETPLACE"] = marketplace
    env["SESSION_ID"] = str(session_id)
    if fast:
        env["FAST"] = "1"
    out = subprocess.run(
        ["node", str(LOOKUP_SCRIPT)],
        capture_output=True,
        text=True,
        timeout=120,
        cwd=str(SCRIPT_DIR),
        env=env,
    )
    if out.returncode != 0:
        raise HTTPException(status_code=502, detail=out.stderr or "Lookup failed")
    try:
        return json.loads(out.stdout)
    except json.JSONDecodeError as e:
        raise HTTPException(status_code=502, detail=f"Invalid response: {e}")


def run_aggregate(
    query: str,
    marketplaces: list[str] | None = None,
    parallel: bool = False,
    fast: bool = False,
) -> dict:
    env = os.environ.copy()
    env["OUTPUT"] = "json"
    env["SEARCH_QUERY"] = query
    if marketplaces:
        env["MARKETPLACES"] = ",".join(marketplaces)
    if parallel:
        env["AGGREGATE_PARALLEL"] = "1"
    if fast:
        env["FAST"] = "1"
    out = subprocess.run(
        ["node", str(AGGREGATE_SCRIPT)],
        capture_output=True,
        text=True,
        timeout=600,
        cwd=str(SCRIPT_DIR),
        env=env,
    )
    if out.returncode != 0:
        raise HTTPException(status_code=502, detail=out.stderr or "Aggregate failed")
    try:
        return json.loads(out.stdout)
    except json.JSONDecodeError as e:
        raise HTTPException(status_code=502, detail=f"Invalid response: {e}")


def _single_to_aggregate(query: str, lookup_result: dict) -> dict:
    """Shape single-marketplace lookup as central aggregate response."""
    marketplace = lookup_result.get("marketplace", "poshmark")
    results = lookup_result.get("results") or []
    prices = [r["price"] for r in results if r.get("price") is not None]
    n = len(results)
    n_price = len(prices)
    summary = {
        "query": query,
        "marketplaces": [marketplace],
        "totalListings": n,
        "totalWithPrice": n_price,
        "avgPrice": round(sum(prices) / n_price, 2) if n_price else None,
        "minPrice": min(prices) if n_price else None,
        "maxPrice": max(prices) if n_price else None,
        "byMarketplace": {
            marketplace: {
                "count": n,
                "withPrice": n_price,
                "avgPrice": round(sum(prices) / n_price, 2) if n_price else None,
                "minPrice": min(prices) if n_price else None,
                "maxPrice": max(prices) if n_price else None,
            }
        },
    }
    by_marketplace = {marketplace: {"count": n, "results": results}}
    return {"query": query, "summary": summary, "results": results, "byMarketplace": by_marketplace}


@app.get("/health")
def health():
    return {"status": "ok"}


@app.get("/marketplaces")
def list_marketplaces():
    return {"marketplaces": ALL_MARKETPLACES}


def _allowed_marketplaces(s: str) -> list[str]:
    allowed = set(ALL_MARKETPLACES)
    return [m.strip().lower() for m in s.split(",") if m.strip().lower() in allowed]


# ----- Central search: one endpoint, one response shape (aggregate) -----

@app.get("/search", response_model=AggregateResponse)
def search_central_get(
    q: str = Query(..., min_length=1, description="Search query"),
    marketplace: str | None = Query(None, description="Single marketplace (optional); if set, only this one is queried"),
    marketplaces: str = Query("poshmark,mercari,depop,offerup", description="Comma-separated list (used when marketplace is not set)"),
    session_id: int = Query(0, ge=0, le=15, description="Browser session id (single-marketplace only)"),
    parallel: bool = Query(False, description="Run marketplaces in parallel (faster, 2 at a time)"),
    fast: bool = Query(False, description="Shorter page delays and domcontentloaded (faster, slightly higher miss risk)"),
):
    """
    Central search: one query, one response shape.
    - No marketplace → search all marketplaces and return aggregated results.
    - marketplace=poshmark (or mercari, depop, offerup) → search that one only; response shape is the same.
    - parallel=1: run 2 marketplaces at a time. fast=1: shorter waits and domcontentloaded.
    """
    q = q.strip()
    if marketplace:
        if marketplace.lower() not in set(ALL_MARKETPLACES):
            raise HTTPException(status_code=400, detail="marketplace must be poshmark, mercari, depop, or offerup")
        lookup_result = run_lookup(q, marketplace=marketplace.lower(), session_id=session_id, fast=fast)
        return _single_to_aggregate(q, lookup_result)
    plist = _allowed_marketplaces(marketplaces)
    if not plist:
        raise HTTPException(status_code=400, detail="At least one marketplace required")
    data = run_aggregate(q, plist, parallel=parallel, fast=fast)
    data["query"] = data.get("summary", {}).get("query") or q
    return data


@app.get("/search/single", response_model=SearchResponse)
def search_single_get(
    q: str = Query(..., min_length=1),
    marketplace: str = Query("poshmark"),
    session_id: int = Query(0, ge=0, le=15),
):
    """Single-marketplace only; returns query, url, marketplace, results (legacy shape)."""
    if marketplace.lower() not in set(ALL_MARKETPLACES):
        raise HTTPException(status_code=400, detail="marketplace must be poshmark, mercari, depop, or offerup")
    return run_lookup(q.strip(), marketplace=marketplace.lower(), session_id=session_id)


@app.get("/search/aggregate", response_model=AggregateResponse)
def search_aggregate_get(
    q: str = Query(..., min_length=1, description="Search query"),
    marketplaces: str = Query("poshmark,mercari,depop,offerup", description="Comma-separated: poshmark,mercari,depop,offerup"),
    parallel: bool = Query(False, description="Run marketplaces in parallel (faster)"),
    fast: bool = Query(False, description="Shorter page delays (faster)"),
):
    """Multi-marketplace aggregate only. Same response shape as GET /search. Use parallel=1 and/or fast=1 for speed."""
    plist = _allowed_marketplaces(marketplaces)
    if not plist:
        raise HTTPException(status_code=400, detail="At least one marketplace required")
    q = q.strip()
    data = run_aggregate(q, plist, parallel=parallel, fast=fast)
    data["query"] = data.get("summary", {}).get("query") or q
    return data


def sourcing_recommend(aggregate_data: dict, thrift_cost: float, min_profit: float = 5.0, fee_rate: float = 0.15) -> dict:
    """Buy/pass recommendation from aggregate comps and thrift cost."""
    from math import floor, ceil
    summary = aggregate_data.get("summary") or {}
    results = aggregate_data.get("results") or []
    prices = [r["price"] for r in results if r.get("price") is not None]
    total_listings = summary.get("totalListings") or len(results)
    total_with_price = summary.get("totalWithPrice") or len(prices)
    if not prices:
        return {
            "recommendation": "pass",
            "reason": "No comps with prices. Cannot estimate resale value.",
            "thriftCost": thrift_cost,
            "minProfit": min_profit,
            "estimatedNet": None,
            "estimatedProfit": None,
            "summary": {"totalListings": total_listings, "totalWithPrice": 0, "avgPrice": None, "minPrice": None, "maxPrice": None},
        }
    sorted_prices = sorted(prices)
    def pct(arr, q):
        i = (q / 100.0) * (len(arr) - 1)
        lo, hi = floor(i), ceil(i)
        return arr[lo] if lo == hi else arr[lo] + (i - lo) * (arr[hi] - arr[lo])
    conservative = pct(sorted_prices, 25)
    avg_price = sum(prices) / len(prices)
    min_price = min(prices)
    max_price = max(prices)
    estimated_net = round(conservative * (1 - fee_rate), 2)
    estimated_profit = round(estimated_net - thrift_cost, 2)
    oversaturate = 250
    rec = "pass"
    reason = ""
    if thrift_cost >= max_price:
        reason = f"Your cost (${thrift_cost}) is at or above the highest comp (${max_price}). No margin."
    elif estimated_profit < min_profit:
        reason = f"Est. profit ~${estimated_profit} (sell ~${conservative:.0f}, net ~${estimated_net} after ~{round(fee_rate * 100)}% fees). Below your ${min_profit} minimum."
    elif total_listings >= oversaturate and avg_price < 15:
        reason = f"Market is saturated ({total_listings} listings) and avg comp is low (${avg_price:.2f}). Hard to stand out."
    else:
        rec = "buy"
        reason = f"Est. profit ~${estimated_profit} (sell ~${conservative:.0f}, net ~${estimated_net} after fees). {total_listings} comps; avg ${avg_price:.2f}."
    return {
        "recommendation": rec,
        "reason": reason,
        "thriftCost": thrift_cost,
        "minProfit": min_profit,
        "feeRate": fee_rate,
        "estimatedNet": estimated_net,
        "estimatedProfit": estimated_profit,
        "conservativeSellPrice": round(conservative, 2),
        "summary": {
            "totalListings": total_listings,
            "totalWithPrice": total_with_price,
            "avgPrice": round(avg_price, 2),
            "minPrice": min_price,
            "maxPrice": max_price,
        },
    }


@app.get("/search/source")
def search_source_get(
    q: str = Query(..., min_length=1, description="Search query"),
    cost: float = Query(..., ge=0, description="Thrift price you would pay"),
    min_profit: float = Query(5.0, ge=0, description="Minimum profit after fees to recommend buy"),
    fee_rate: float = Query(0.15, ge=0, le=0.5, description="Assumed selling fee as decimal (e.g. 0.15 = 15%%)"),
    marketplaces: str = Query("poshmark,mercari,depop,offerup", description="Comma-separated marketplaces"),
):
    """Thrift sourcing: run comps then return buy/pass recommendation."""
    plist = _allowed_marketplaces(marketplaces)
    if not plist:
        plist = list(ALL_MARKETPLACES)
    aggregate_data = run_aggregate(q.strip(), plist)
    return sourcing_recommend(aggregate_data, cost, min_profit=min_profit, fee_rate=fee_rate)


class SearchBody(BaseModel):
    query: str
    marketplace: str | None = None
    marketplaces: list[str] | None = None
    session_id: int = 0
    parallel: bool = False
    fast: bool = False


class AggregateBody(BaseModel):
    query: str
    marketplaces: list[str] | None = None
    parallel: bool = False
    fast: bool = False


@app.post("/search", response_model=AggregateResponse)
def search_central_post(body: SearchBody):
    """
    Central search (POST): same contract as GET /search.
    Pass query and optionally marketplace (single) or marketplaces (list). Default: all marketplaces.
    """
    q = (body.query or "").strip()
    if not q:
        raise HTTPException(status_code=400, detail="query required")
    if body.marketplace:
        m = body.marketplace.lower()
        if m not in set(ALL_MARKETPLACES):
            raise HTTPException(status_code=400, detail="marketplace must be poshmark, mercari, depop, or offerup")
        lookup_result = run_lookup(q, marketplace=m, session_id=body.session_id, fast=body.fast)
        data = _single_to_aggregate(q, lookup_result)
        return data
    plist = [x.lower() for x in (body.marketplaces or []) if x.lower() in set(ALL_MARKETPLACES)]
    if not plist:
        plist = list(ALL_MARKETPLACES)
    data = run_aggregate(q, plist, parallel=body.parallel, fast=body.fast)
    data["query"] = data.get("summary", {}).get("query") or q
    return data


@app.post("/search/single", response_model=SearchResponse)
def search_single_post(body: SearchBody):
    """Single-marketplace only (legacy shape)."""
    q = (body.query or "").strip()
    if not q:
        raise HTTPException(status_code=400, detail="query required")
    marketplace = (body.marketplace or "poshmark").lower()
    if marketplace not in set(ALL_MARKETPLACES):
        raise HTTPException(status_code=400, detail="marketplace must be poshmark, mercari, depop, or offerup")
    return run_lookup(q, marketplace=marketplace, session_id=body.session_id)


@app.post("/search/aggregate", response_model=AggregateResponse)
def search_aggregate_post(body: AggregateBody):
    if not (body.query or "").strip():
        raise HTTPException(status_code=400, detail="query required")
    plist = [m.lower() for m in (body.marketplaces or []) if m.lower() in set(ALL_MARKETPLACES)]
    if not plist:
        plist = list(ALL_MARKETPLACES)
    q = body.query.strip()
    data = run_aggregate(q, plist, parallel=body.parallel, fast=body.fast)
    data["query"] = data.get("summary", {}).get("query") or q
    return data
