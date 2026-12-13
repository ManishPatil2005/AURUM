<div align="center">

# AURUM — Adaptive Unified Routing for Urgent Medicine

**A Real-Time, Capability-Aware Emergency Triage & Constraint-Based Hospital Routing Platform**

[![Live Frontend](https://img.shields.io/badge/Frontend-Vercel-000000?style=for-the-badge&logo=vercel&logoColor=white)](https://aurum-omega-rose.vercel.app/)
[![Live Backend](https://img.shields.io/badge/API%20Hub-Render-46E3B7?style=for-the-badge&logo=render&logoColor=black)](https://aurum-mz2v.onrender.com)
[![Swagger UI](https://img.shields.io/badge/Swagger-OpenAPI%203.0.3-85EA2D?style=for-the-badge&logo=swagger&logoColor=black)](https://aurum-mz2v.onrender.com/swagger)
[![React 18](https://img.shields.io/badge/React-18.3-61DAFB?style=for-the-badge&logo=react&logoColor=black)](https://react.dev/)
[![Node.js](https://img.shields.io/badge/Node.js-Express%20%2B%20Socket.IO-339933?style=for-the-badge&logo=nodedotjs&logoColor=white)](https://nodejs.org/)
[![FastAPI](https://img.shields.io/badge/FastAPI-XGBoost%20%2B%20SHAP-009688?style=for-the-badge&logo=fastapi&logoColor=white)](https://fastapi.tiangolo.com/)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL%2015-PostGIS%203.3-4169E1?style=for-the-badge&logo=postgresql&logoColor=white)](https://postgis.net/)

*Choosing the **right** hospital, not merely the nearest road.*

[Launch Live App](https://aurum-omega-rose.vercel.app/) · [Hospital ERC](https://aurum-omega-rose.vercel.app/app/hospital) · [Ambulance Console](https://aurum-omega-rose.vercel.app/app/ambulance) · [Patient Monitor](https://aurum-omega-rose.vercel.app/app/monitor) · [Swagger API](https://aurum-mz2v.onrender.com/swagger)

</div>

---

## Live Deployments

| Service | Platform | URL | Purpose |
| :--- | :--- | :--- | :--- |
| **Web Application (SPA)** | Vercel | [`https://aurum-omega-rose.vercel.app/`](https://aurum-omega-rose.vercel.app/) | Role selector, `Sim_01` launcher & all 3 synchronized UIs |
| **Hospital ERC Dashboard** | Vercel | [`/app/hospital`](https://aurum-omega-rose.vercel.app/app/hospital) | Bed/ventilator management, incoming queue, SHAP rationale & MCE |
| **Ambulance Driver Console** | Vercel | [`/app/ambulance`](https://aurum-omega-rose.vercel.app/app/ambulance) | Patient intake, APEX triage, NEXUS navigation & reroute alerts |
| **Patient Monitor** | Vercel | [`/app/monitor`](https://aurum-omega-rose.vercel.app/app/monitor) | Live telemetry waveforms (HR, BP, SpO2, RR, Temp, GCS) |
| **Node.js API & WebSocket Hub** | Render | [`https://aurum-mz2v.onrender.com`](https://aurum-mz2v.onrender.com) | REST endpoints, Socket.IO event bus & `Sim_01` engine |
| **Interactive API Explorer** | Render | [`/swagger`](https://aurum-mz2v.onrender.com/swagger) · [`/docs`](https://aurum-mz2v.onrender.com/docs) | OpenAPI 3.0.3 specification & live endpoint testing |
| **Service Health Check** | Render | [`/health`](https://aurum-mz2v.onrender.com/health) | Uptime & process telemetry (`{ status: "ok", uptime }`) |

> **Note on Cold Starts:** The hosted Node.js hub runs on Render's free tier and may take 30–50 seconds to wake on the first request after inactivity. Visit `/health` first if the live app is waking up.

---

## The Problem: Clinical Blindness in Pre-Hospital Dispatch

Conventional ambulance dispatch and consumer navigation tools optimize a single variable—**travel time to the nearest hospital**—while remaining completely blind to whether that facility can actually treat the patient upon arrival.

* A STEMI patient delivered to a hospital whose **catheterization lab is occupied** or a head-injury patient delivered to a center without an **on-duty neurosurgeon or free ventilator** must undergo secondary inter-facility transfer (*"patient bouncing"*), consuming the critical **Golden Hour** in transit rather than definitive care.
* Pre-hospital data is trapped in three disconnected silos:
  1. **In-Transit Silo:** Vitals observed by paramedics reach hospitals only via fragmented voice calls.
  2. **Hospital Silo:** ICU beds, ventilators, and specialist rosters are tracked locally inside hospitals.
  3. **Dispatch Silo:** Control rooms track GPS locations without real-time clinical or capacity context.

**AURUM** unifies all three streams onto a single real-time event bus and couples **explainable ML triage (APEX)** with **hard-constraint optimization (NEXUS)**.

<div align="center">
  <img src="diagrams/fig1_golden_hour.png" alt="Golden Hour Principle" width="680" />
  <br />
  <sub><em>Conceptual illustration of the Golden Hour principle: definitive intervention benefit declines as time to appropriate care increases.</em></sub>
</div>

---

## System Architecture

AURUM is organized into five decoupled layers. Requests flow downward via REST/JSON; real-time state updates fan out upward through a single authoritative **Socket.IO hub** into a unified **Zustand** store shared across all three client interfaces.

```mermaid
flowchart TB
    subgraph L1["LAYER 1 — PRESENTATION (React 18 · Vite 6 · Tailwind CSS · Zustand · MapLibre GL)"]
        UI1["Hospital ERC Dashboard\n(/app/hospital)"]
        UI2["Ambulance Driver Console\n(/app/ambulance)"]
        UI3["Patient Monitor\n(/app/monitor)"]
    end

    subgraph L2["LAYER 2 — REAL-TIME COMMUNICATION HUB (Node.js · Express 4 · Socket.IO 4)"]
        REST["REST API\n/api/hospitals · /api/patients · /api/ambulances · /health"]
        WS["Socket.IO Event Bus\nvitals:update · routing:decision · routing:reroute · hospital:status_update"]
        SIM["Simulation & Docs\nsimEngine.js (Sim_01) · OpenAPI 3.0.3 (/swagger, /docs)"]
    end

    subgraph L3["LAYER 3 — INTELLIGENCE ENGINE (Python · FastAPI · XGBoost · SHAP · PuLP)"]
        APEX["APEX Severity Engine\n3× XGBoost Classifiers + TreeSHAP"]
        NEXUS["NEXUS Constraint Router\nHard Filter + 40/30/20/10 Score + ILP Batch"]
        AUX["Auxiliary Helpers\nRoadblock Penalty Model · Scene Pilot"]
    end

    subgraph L4["LAYER 4 — PERSISTENCE (PostgreSQL 15 + PostGIS 3.3)"]
        DB[("7 Relational + Spatial Tables\nGEOGRAPHY(POINT, 4326) · JSONB · UUID\n(Graceful mock fallback when offline)")]
    end

    UI1 <-->|"HTTP + WSS"| REST
    UI2 <-->|"HTTP + WSS"| WS
    UI3 <-->|"HTTP + WSS"| WS

    L2 -->|"GET /api/hospitals"| NEXUS
    L3 -->|"POST /api/internal/broadcast"| WS
    REST <-->|"pg Pool"| DB
```

<div align="center">
  <img src="diagrams/fig2_system_architecture.png" alt="AURUM Layered System Architecture" width="760" />
</div>

---

## Core Intelligence Modules

### 1. APEX — Acuity Prediction EXpert (`backend/ml_engine/train_apex.py`, `main.py`)
Predicts patient resource needs from **13 clinical & engineered features** (`age`, `sex`, `chief_complaint`, `mechanism_of_injury`, `heart_rate`, `systolic_bp`, `diastolic_bp`, `spo2`, `respiratory_rate`, `temperature`, `gcs_score`, `pulse_pressure`, `shock_index`):
* **Three XGBoost Classifiers:** Binary ICU need, binary Ventilator need, and 5-class Specialist prediction (`none`, `neurosurgeon`, `cardiologist`, `trauma_surgeon`, `burn_specialist`).
* **Explainable AI (`shap.TreeExplainer`):** Computes per-feature SHAP attributions for every prediction so clinicians and dispatchers can audit *why* a care level was recommended.
* **Heuristic Survivability & Severity:** Computes a 1–5 severity tier and bounded survivability index from GCS and SpO₂.

### 2. NEXUS — Networked EXpert Unified Router (`backend/ml_engine/nexus.py`)
Operates in two distinct modes—never relaxing safety-critical medical constraints:
* **Single-Patient Two-Stage Routing:**
  1. **Stage 1 (Hard-Constraint Filter):** Eliminates any hospital lacking required ICU/general beds, ventilators, or specialist facilities (`has_neurosurgery`, `has_cardiac_surgery` / `has_cath_lab`, `has_trauma_centre`, `has_burn_unit`). Returns `status: "failed"` cleanly if zero hospitals qualify.
  2. **Stage 2 (Transparent Weighted Ranking):** Ranks eligible hospitals using a decomposable 100-point score:
     $$\text{Score}(h) = 40\left(1 - \frac{t_h}{t_{\max}}\right) + 30 \cdot S + 20\left(1 - \frac{L_h}{100}\right) + 10$$
     *(Transit time weight `40` + Survivability weight `30` + Load balance weight `20` + Resource richness `10`, with a +15 min detour penalty for intersecting roadblocks).*
* **Mass-Casualty Event (MCE) Batch Optimizer:** Formulates multi-patient, multi-hospital assignment as a **Binary Integer Linear Program (ILP)** solved via **PuLP + CBC** under a 2-second solver cap, enforcing per-hospital bed limits and a **40% maximum batch load-balancing cap**.

---

## Three Synchronized Interfaces & `Sim_01` Workflow

| Route | Interface | Target Form Factor | Key Capabilities |
| :--- | :--- | :--- | :--- |
| **`/`** | **Control Landing** | All screens | Role selector & one-click `Sim_01` emergency simulator |
| **`/app/hospital`** | **Hospital ERC** | Desktop (`1920×1080`) | Live bed/ventilator toggles, specialist roster, incoming ambulance queue, SHAP rationale, pre-arrival checklist, MCE console, `/resources`, `/incidents`, `/analytics` |
| **`/app/ambulance`** | **Ambulance Driver** | Tablet / Mobile | Unit PIN login, patient intake & APEX triage, MapLibre GL navigation, ranked hospitals, dynamic reroute alerts, `/dispatch`, `/mce` |
| **`/app/monitor`** | **Patient Monitor** | Embedded (`800×480`) | Live HR waveform, BP, SpO₂ ring, RR, Temp, GCS telemetry & APEX severity banner |

### Real-Time Event Sequence (`Sim_01`: Severe Heart Attack)

```mermaid
sequenceDiagram
    autonumber
    participant PM as Patient Monitor
    participant HUB as Node.js + Socket.IO Hub
    participant ML as FastAPI (APEX + NEXUS)
    participant AMB as Ambulance Console
    participant ERC as Hospital ERC

    Note over HUB,ERC: T+2s: Initial Dispatch
    HUB-->>AMB: routing:decision (Jehangir Hospital, nearest)
    HUB-->>ERC: ambulance:location_broadcast (en route)

    Note over PM,ERC: T+15s: Patient Loaded & Vitals Deteriorate
    PM->>HUB: POST /api/patients/:id/vitals (SpO2 drops, HR spikes)
    HUB-->>ERC: vitals:update
    AMB->>ML: POST /ml/predict + POST /ml/route
    ML->>HUB: POST /api/internal/broadcast

    Note over HUB,ERC: T+25s (The Twist): Cath Lab Occupied / Reroute
    HUB-->>AMB: routing:reroute (Ruby Hall Clinic — Cath Lab Required)
    HUB-->>ERC: routing:reroute (Update incoming queue & checklist)

    Note over HUB,ERC: T+36s: Arrival
    HUB-->>ERC: hospital:status_update (CRITICAL ARRIVAL modal)
```

---

## API & WebSocket Protocol

### Node.js API Hub (`backend/api/server.js` — Port `3001`)
| Method & Path | Purpose | Notes |
| :--- | :--- | :--- |
| `GET /` · `GET /health` | Service status & uptime | Used by cloud uptime monitors |
| `GET /api/hospitals` · `GET /api/hospitals/:id` | List / fetch active hospitals | PostgreSQL or graceful mock fallback |
| `PUT /api/hospitals/:id/resources` | Update ICU, general beds, ventilators, load | Emits `hospital:status_update` |
| `POST /api/patients` | Register patient session | Generates human-readable `session_code` |
| `POST /api/patients/:id/vitals` | Stream vital-sign reading | Inserts to `vitals_stream` & emits `vitals:update` |
| `GET /api/ambulances` · `PUT /api/ambulances/:id/location` | Fleet status & GPS updates | Emits `ambulance:location_broadcast` |
| `POST /api/sim/01/start` · `/stop` | Control `Sim_01` demonstration | Timed multi-tab event chain |
| `POST /api/internal/broadcast` | ML-to-WebSocket bridge | Relays ML events to all connected clients |
| `GET /swagger` · `/docs` · `/openapi.json` | API documentation | Interactive OpenAPI 3.0.3 explorer |

### FastAPI ML Engine (`backend/ml_engine/main.py` — Port `8000`)
| Method & Path | Purpose | Input → Output |
| :--- | :--- | :--- |
| `POST /ml/predict` | APEX prediction + SHAP | `PatientVitals` → care needs, severity (1–5), survivability, 13 SHAP values |
| `POST /ml/route` | NEXUS single-patient routing | `RouteRequest` → recommended hospital, score breakdown & full ranking |
| `POST /ml/mce-route` | NEXUS ILP batch routing | `BatchRouteRequest` → capacity-constrained assignments & `mce:triggered` |
| `POST /api/dispatch` | End-to-end dispatch pipeline | Vitals + coordinates + severity → APEX + NEXUS + broadcast |
| `POST /api/roadblock` · `/api/clear-roadblocks` | Dynamic detour modeling | `{ lat, lng, radius_km }` → adds +15 min penalty to intersecting paths |

### Socket.IO Events
`ambulance:location` · `ambulance:location_broadcast` · `vitals:update` · `routing:decision` · `routing:reroute` · `hospital:status_update` · `mce:triggered` · `roadblock:added` · `ambulance:status`

---

## Database Schema (PostgreSQL 15 + PostGIS 3.3)

Defined in [`backend/db/schema.sql`](backend/db/schema.sql) and seeded with 10 regional Pune hospitals and 3 ambulances in [`backend/db/seed.sql`](backend/db/seed.sql) (plus an expansion dataset of 205 records in [`pune_hospitals.csv`](pune_hospitals.csv)):

* **`hospitals`** — `GEOGRAPHY(POINT, 4326)`, ICU/general bed totals & availability, ventilators, 6 capability flags, `current_load_pct`.
* **`specialists_on_duty`** — Active specialist roster linked via `hospital_id` (`ON DELETE CASCADE`).
* **`ambulances`** — `call_sign`, GPS coordinates, operational status, assigned hospital & active patient.
* **`patients`** — `session_code`, demographics, latest vitals snapshot, `predicted_care_needs` (`JSONB`), `routing_rationale` (`JSONB`).
* **`vitals_stream`** — Time-series vitals indexed on `(patient_id, recorded_at DESC)`.
* **`routing_events`** — Full audit trail of routing decisions, SHAP explanations, and ranked candidate hospitals (`JSONB`).
* **`mce_events`** — Mass-casualty batch records (`patient_ids UUID[]`, `batch_assignments JSONB`).

<div align="center">
  <img src="diagrams/fig5_er_diagram.png" alt="AURUM Entity-Relationship Diagram" width="720" />
</div>

---

## Evaluation & Measured Benchmarks

All benchmarks below were measured by executing the repository codebase on a local test bench (10,000 synthetic patient records; 80/20 stratified split; 1,000 simulated dispatch incidents):

| Benchmark | Metric | Measured Result |
| :--- | :--- | :--- |
| **APEX ICU Classifier** *(n = 2,000)* | Accuracy / ROC-AUC | **96.4%** / **0.995** |
| **APEX Ventilator Classifier** *(n = 2,000)* | Accuracy / ROC-AUC | **100.0%** / **1.000** |
| **APEX Specialist Classifier** *(5-class, n = 2,000)* | Macro Accuracy / F1 | **98.5%** / **0.971** |
| **NEXUS vs. Nearest-Hospital** *(N = 1,000)* | Hard-Constraint Mismatches | **0.0%** (NEXUS) vs. **40.5%** (Nearest-Hospital) |
| **Inference Latency** *(`/ml/predict` + SHAP)* | Mean / p95 | **12.4 ms** / **15.3 ms** |
| **Single-Patient Routing** *(NEXUS)* | Execution Time | **< 0.1 ms** (MCE 8×10 batch: **11.3 ms**) |
| **WebSocket Fan-Out** *(200 concurrent clients)* | Mean / p95 Broadcast | **6.77 ms** / **18.18 ms** |
| **HTTP Load** *(`/api/hospitals`, c = 200)* | Throughput / Errors | **3,348 req/s** / **0 errors** |

<div align="center">
  <img src="diagrams/fig3_roc_curves.png" alt="APEX ROC Curves" width="46%" />
  <img src="diagrams/fig4_stress_latency.png" alt="Stress and WebSocket Latency" width="46%" />
</div>

---

## Repository Structure

```text
AURUM/
├── backend/
│   ├── api/                  # Node.js Express + Socket.IO Hub (server.js, simEngine.js, swaggerDoc.js)
│   ├── ml_engine/            # FastAPI + APEX (XGBoost/SHAP) + NEXUS (PuLP ILP)
│   └── db/                   # PostgreSQL + PostGIS schema (schema.sql) & Pune seed data (seed.sql)
├── frontend/
│   └── src/
│       ├── apps/             # hospital-erc/, ambulance-driver/, patient-monitor/
│       ├── components/       # Shared UI, MapEmbed.jsx (MapLibre GL), ShapPanel.jsx
│       ├── hooks/            # useStore.js (Zustand + Socket.IO), useSocket.js
│       └── data/             # mockData.js (graceful offline fallback)
├── diagrams/                 # Architecture, Golden Hour, ROC, Latency & ER diagrams
├── Resources/                # Master build prompt, ideation & architecture docs
├── docker-compose.yml        # PostGIS 15-3.3 container definition
├── pune_hospitals.csv        # 205 Pune-area hospital records for expansion
└── run_aurum.bat             # One-click Windows local stack launcher
```

---

## Local Setup & Quickstart

### Prerequisites
* **Node.js** v18+ (`v22` tested)
* **Python** 3.10+
* **Docker Desktop** *(optional—the Node.js hub gracefully falls back to mock state if PostgreSQL is offline)*

### 1. Clone & Configure Environment
```bash
git clone https://github.com/ManishPatil2005/AURUM.git
cd AURUM
```

Create a `.env` file in the root directory (and `frontend/.env` for Vite variables):

| Variable | Component | Example / Description |
| :--- | :--- | :--- |
| `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB`, `POSTGRES_HOST` | Node Hub | Database credentials (`aurum_admin` / `aurum_db` / `localhost`) |
| `PORT` | Node Hub | Listening port (`3001`) |
| `NODE_SERVER_URL` | ML Engine | Hub URL for internal broadcast bridge (`http://localhost:3001`) |
| `VITE_API_BASE_URL` | Frontend | Hub URL (`http://localhost:3001`) |
| `VITE_ML_API_BASE_URL` | Frontend | ML Engine URL (`http://localhost:8000`) |
| `VITE_STADIA_MAPS_API_KEY` | Frontend | Optional Stadia Maps key for vector tiles |

### 2. Run the Full Stack

**Windows One-Click Launcher:**
```powershell
.\run_aurum.bat
```

**Manual Startup (Cross-Platform):**
```bash
# 1. Start PostgreSQL + PostGIS (optional)
docker-compose up -d

# 2. Start Node.js API & Socket.IO Hub (http://localhost:3001)
cd backend/api && npm install && npm start

# 3. Train APEX models & start FastAPI ML Engine (http://localhost:8000)
cd backend/ml_engine
pip install -r requirements.txt
python generate_training_data.py && python train_apex.py
uvicorn main:app --host 0.0.0.0 --port 8000

# 4. Start React + Vite Frontend (http://localhost:5173)
cd frontend && npm install && npm run dev
```

---

## Scope & Known Prototype Limitations

AURUM is an academic research and engineering prototype—**not a certified medical device**. Key documented limitations include:
* **Synthetic Training Data:** APEX models are trained on 10,000 rule-derived synthetic records (`generate_training_data.py`) rather than clinically validated pre-hospital registries.
* **Euclidean Transit Approximation:** `nexus.py` estimates transit time using Euclidean distance (`1.5 min/km`) rather than live road-network routing (OSRM integration is planned).
* **Prototype Security Posture:** The ambulance 4-digit PIN gate is client-side only for demonstration, and endpoints do not yet enforce JWT/RBAC authentication.
* **Known Code-Level Items:** Pin `pulp==2.9` for MCE batch routing compatibility; `analyze-scene` is a pilot placeholder endpoint; `ORACLE` (30-min demand forecasting) and `HELIX` (post-incident analytics) are planned roadmap modules.

---

## Project Team & Credits

Developed as a Final-Year **B.Tech. Computer Science & Engineering** Major Project (2026–2027) at **Jawaharlal Nehru Engineering College, MGM University, Chhatrapati Sambhajinagar (MH), India**.

| Role | Name | PRN |
| :--- | :--- | :--- |
| **Project Guide** | **Asst. Prof. Kanchan Vaishnav** | *Dept. of Computer Science & Engineering* |
| **Developer** | **Shreyas Mudholkar** | `202301103135` |
| **Developer** | **Manish Patil** | `202301103137` |
| **Developer** | **Krish Makariye** | `202301103143` |
| **Developer** | **Abid Abdulla** | `202401103717` |
