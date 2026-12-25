# Study Planner (Frontend + Backend)

A generic, mobile-friendly **Planner App** with **prayer-aware auto-scheduling**, **domain-grouped parallel tracks**, **Friday/Saturday weekly off-days**, **hour/minute duration syntax**, **automatic day timeline reflow**, **`.ics` calendar export**, and **Windows ↔ iPhone live sync**.

## Project Structure

```text
Study-Planner/
├── index.html              # Entry point (GitHub Pages root)
├── frontend/
│   ├── styles.css          # Dark/Light theme & mobile bottom nav
│   ├── scheduler.js        # Generic scheduling engine, prayer buffers, parseDuration & reflowDay
│   └── app.js              # UI tabs, .ics export & rev-based Firebase sync
└── backend/
    ├── main.py             # Optional FastAPI REST API (state sync & reflow)
    └── requirements.txt    # Python dependencies
```

## Current Plan Recap (4 Tracks · 80 Queue Items · 31 Days)

| Track | Content | Est. Total (1.0x) | Target Finish |
| :--- | :--- | :---: | :--- |
| **Rust** | `R1–R4` (local MP4s) | `7h 36m` | **D3 · Sun, Dec 27, 2026** |
| **Design Patterns** | `DP1–DP5` (local MP4s) | `11h 51m` | **D6 · Wed, Dec 30, 2026** |
| **QNX** | Modules `5–10` + Conclusion | `17h 15m` | **D11 · Mon, Jan 4, 2027** |
| **CCNA 200-301** | Days `1–63` (`Vid #1–#126`) + Mega Lab | `60h 15m` | **D31 · Sun, Jan 24, 2027** |
| **Total** | **All 4 tracks** | **`96h 57m`** (`~77h 34m` @ `1.25x`) | **31 days (`Dec 25 → Jan 24`)** |

### Scheduling Rules
- **Prayers:** All 5 daily prayers (Cairo defaults) + **`45m` buffer** after each prayer — **0 overlaps verified**.
- **Vacation (`Dec 25 – Jan 3`):** Starts **`10:30`**, **Fridays start `14:00` (2:00 PM)**.
- **Weekly Off Days (all year):** **`Fri` & `Sat`** checked by default.
- **After work (Sun–Thu post-vacation):** Starts **`22:00` (10:00 PM)**.
- **Flexible duration syntax:** Accepts `90m`, `1.5h`, `1h 30m`, `1:30`, `2:14:19`.

## Fix: Stuck on "Connecting…" (Exact Steps)

If **Sync & Data** stays on `Connecting…`, follow these 5 checks in order:

1. **Create the Firestore Database (not just the project):**
   Firebase Console → **Build → Firestore Database → Create database** → choose a region → **Start in test mode** → **Enable**.
2. **Check Firestore Rules:**
   In **Firestore Database → Rules**, verify Test mode hasn't expired (30 days). For personal testing:
   ```text
   rules_version = '2';
   service cloud.firestore {
     match /databases/{database}/documents {
       match /timetables/{room} {
         allow read, write: if true;
       }
     }
   }
   ```
   Click **Publish**. *(Lock this down with Firebase Auth if sharing publicly.)*
3. **Copy valid JSON config:**
   Keys must have **double quotes**, no trailing commas, and **`authDomain` must end in `.com`** (e.g., `"study-plan-asameh.firebaseapp.com"`).
4. **Use the same HTTPS URL on both devices:**
   GitHub Pages: **Settings → Pages → Branch: `master` / `(root)`** → open `https://abdelrahman-sameh.github.io/Study-Planner/` on **both** Windows and iPhone (do not use `file://`).
5. **Disable blockers for Firestore:**
   Brave Shields, uBlock, or strict VPN/proxy rules can block `firestore.googleapis.com` and cause `Connecting…` to hang.

## Run Optional Python Backend Locally

```bash
cd backend
pip install -r requirements.txt
uvicorn main:app --reload --port 8000
```
Endpoints: `GET /api/health`, `GET /api/state`, `PUT /api/state`, `POST /api/reflow-day`.
