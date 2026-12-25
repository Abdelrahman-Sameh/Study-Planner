# Study Planner (Frontend + Backend)

A generic, mobile-friendly **Planner App** with prayer-aware auto-scheduling, **parallel track mixing**, **Friday/Saturday weekly off-days**, automatic day timeline reflow, **`.ics` calendar export**, and **Windows ↔ iPhone live sync**.

## Project Structure

```text
Study-Planner/
├── index.html              # App entry point (served directly by GitHub Pages)
├── frontend/
│   ├── styles.css          # Theme, layout & mobile bottom navigation
│   ├── scheduler.js        # Generic scheduling engine (prayers, weekly off-days, parallel mix, reflow)
│   └── app.js              # UI state, tabs, .ics export & monotonic rev # Firebase sync
└── backend/
    ├── main.py             # Optional FastAPI REST API (state sync & reflow endpoints)
    └── requirements.txt    # Python dependencies
```

## How to Use

### Option 1 — Web App Only (Recommended, Free on GitHub Pages)
1. Enable **Settings → Pages → Branch: `master` / `(root)`** on GitHub.
2. Open your live HTTPS URL on **Windows** and **iPhone** (Safari → **Share → Add to Home Screen**).
3. **Today tab:** Check off sprints, add comments, or change any **start time** to auto-reflow the rest of the day around prayer buffers.
4. **Planner & Prayers tab:**
   - **Weekly Off Days:** Defaults to **`Fri` & `Sat`** all year round (`Fri` starts `14:00`, `Sat` & vacation days start `10:30`, workdays start `22:00`).
   - **Scheduling Mode:** **`Parallel Mix`** alternates tracks on off-days (e.g., `Rust` / `DP` + `CCNA`); switch to **`Sequential`** anytime.
   - **Generic Queue:** Add/edit/remove items for *any* future course or project, or click **Start New Empty Plan**.
   - Click **Rebuild Schedule** whenever you change rules.
5. **Sync & Data tab:** Paste your Firebase JSON + same **Room ID** on both devices (uses monotonic `rev #` so Windows/iPhone clock drift never drops updates). Export **`.ics`** anytime for iPhone notifications.

### Option 2 — With Optional Python Backend (Local or Self-Hosted)
```bash
cd backend
pip install -r requirements.txt
uvicorn main:app --reload --port 8000
```
API endpoints: `GET /api/health`, `GET /api/state`, `PUT /api/state`, `POST /api/reflow-day`.
*(You don't need the backend running for GitHub Pages + Firebase sync to work.)*
