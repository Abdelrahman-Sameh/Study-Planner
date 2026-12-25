"""Generic Study Planner Backend API (FastAPI)

Run locally:
    pip install -r requirements.txt
    uvicorn main:app --reload --port 8000
"""
from __future__ import annotations

import json
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel

DATA_FILE = Path(__file__).parent / "data.json"

app = FastAPI(title="Study Planner API", version="1.0.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


class StatePayload(BaseModel):
    rev: int = 0
    updatedAt: int = 0
    notes: str = ""
    rules: dict[str, Any] = {}
    queue: list[dict[str, Any]] = []
    schedule: list[dict[str, Any]] = []


class ReflowRequest(BaseModel):
    slots: list[dict[str, Any]]
    changed_index: int
    prayers: list[dict[str, str]]
    prayer_buffer: int = 45
    break_min: int = 10


def _to_min(hhmm: str) -> int:
    parts = (hhmm or "00:00").split(":")
    return int(parts[0]) * 60 + int(parts[1])


def _fmt_time(total_min: int) -> str:
    m = total_min % 1440
    return f"{m // 60:02d}:{m % 60:02d}"


def _skip_prayer(cursor: int, dur: int, blocks: list[tuple[int, int]]) -> int:
    for _ in range(12):
        moved = False
        for start, end in blocks:
            if cursor < end and cursor + dur > start:
                cursor = end
                moved = True
        if not moved:
            break
    return cursor


@app.get("/api/health")
def health() -> dict[str, str]:
    return {"status": "ok"}


@app.get("/api/state")
def get_state() -> dict[str, Any]:
    if not DATA_FILE.exists():
        return {"rev": 0, "updatedAt": 0, "notes": "", "rules": {}, "queue": [], "schedule": []}
    return json.loads(DATA_FILE.read_text(encoding="utf-8"))


@app.put("/api/state")
def put_state(payload: StatePayload) -> dict[str, Any]:
    data = payload.model_dump()
    if DATA_FILE.exists():
        current = json.loads(DATA_FILE.read_text(encoding="utf-8"))
        if data["rev"] < current.get("rev", 0):
            raise HTTPException(status_code=409, detail="Stale revision; pull latest state first.")
    DATA_FILE.write_text(json.dumps(data, indent=2), encoding="utf-8")
    return {"saved": True, "rev": data["rev"]}


@app.post("/api/reflow-day")
def reflow_day(req: ReflowRequest) -> dict[str, Any]:
    """Auto-reflow a day's timeline from `changed_index` while skipping prayer buffers."""
    if not req.slots or req.changed_index < 0 or req.changed_index >= len(req.slots):
        return {"slots": req.slots}

    blocks = sorted(
        [(_to_min(p["time"]), _to_min(p["time"]) + req.prayer_buffer) for p in req.prayers]
    )
    first = req.slots[req.changed_index]
    dur = max(5, int(first.get("dur", 30)))
    cursor = _skip_prayer(_to_min(first["start"]), dur, blocks)
    first["start"] = _fmt_time(cursor)
    first["end"] = _fmt_time(cursor + dur)
    first["dur"] = dur
    cursor += dur + req.break_min

    for slot in req.slots[req.changed_index + 1 :]:
        s_dur = max(5, int(slot.get("dur", 30)))
        s_start = _skip_prayer(cursor, s_dur, blocks)
        slot["start"] = _fmt_time(s_start)
        slot["end"] = _fmt_time(s_start + s_dur)
        slot["dur"] = s_dur
        cursor = s_start + s_dur + req.break_min

    return {"slots": req.slots}
