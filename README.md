# Study Planner (Frontend + Backend)

A generic, mobile-friendly **Study Planner** with prayer-aware auto-scheduling, automatic day timeline reflow, **`.ics` calendar export**, and optional **Windows ↔ iPhone live sync**.

## Project Structure

```text
Study-Planner/
├── index.html              # Entry HTML (GitHub Pages root)
├── frontend/
│   ├── styles.css          # Theme, layout & mobile bottom navigation
│   ├── scheduler.js        # Generic auto-scheduler, prayer buffers & day auto-reflow
│   └── app.js              # UI state, tabs, .ics export & Firebase live sync
└── backend/
    ├── main.py             # Optional FastAPI REST API (generic state & reflow endpoints)
    └── requirements.txt    # Python dependencies
```

## Key Features
- **Auto-reflow on time change:** Changing any sprint's start time automatically shifts its end time and **every remaining sprint that day** (preserving durations, adding a `10m` break, and skipping any prayer + `45m` buffer).
- **Prayer-aware scheduling:** Blocks all 5 daily prayers + `45m` buffer (Cairo defaults, editable anytime).
- **Vacation / Workday rules:** Vacation `10:30` (Fridays `14:00`), after work `22:00`.
- **Single source of truth:** Today, Schedule, Stats, Progress Bar, and `.ics` export all render from the same live schedule.
- **Monotonic `rev #` sync:** Fixes Windows/iPhone clock drift issues in Firebase Firestore.

## Run Backend Locally (Optional)
```bash
cd backend
pip install -r requirements.txt
uvicorn main:app --reload --port 8000
```

Endpoints: `GET /api/health`, `GET /api/state`, `PUT /api/state`, `POST /api/reflow-day`.

## Deploy Frontend (Free on GitHub Pages)
Push to `main` on `https://github.com/Abdelrahman-Sameh/Study-Planner`, then enable **Settings → Pages → Deploy from a branch (`main` / root)**.
No build step required!
