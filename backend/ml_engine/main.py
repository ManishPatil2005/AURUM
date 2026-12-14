import pandas as pd
import numpy as np
import xgboost as xgb
import shap
import pickle
import os
import requests
from fastapi import FastAPI, HTTPException, UploadFile, File
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel
from typing import List, Optional, Dict, Any

from nexus import (
    RouteRequest,
    BatchRouteRequest,
    Hospital,
    ApexOutput,
    route_single_patient,
    route_mce_batch,
    add_roadblock,
    clear_roadblocks,
    get_osrm_route,
)

NODE_SERVER_URL = os.getenv("NODE_SERVER_URL", "http://localhost:3001").rstrip("/")
INTERNAL_SECRET = os.getenv("INTERNAL_SECRET", "aurum-internal-secret-dev")
ALLOWED_ORIGINS = [
    o.strip() for o in os.getenv("ALLOWED_ORIGINS", "*").split(",") if o.strip()
]

app = FastAPI(title="AURUM ML Engine — APEX & NEXUS (Production v2)")

app.add_middleware(
    CORSMiddleware,
    allow_origins=ALLOWED_ORIGINS,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

DIR_PATH = os.path.dirname(__file__)
MODELS_DIR = os.path.join(DIR_PATH, "models")

# Load APEX models and Encoders on startup
try:
    with open(os.path.join(MODELS_DIR, "apex_icu.pkl"), "rb") as f:
        apex_icu = pickle.load(f)
    with open(os.path.join(MODELS_DIR, "apex_ventilator.pkl"), "rb") as f:
        apex_ventilator = pickle.load(f)
    with open(os.path.join(MODELS_DIR, "apex_specialist.pkl"), "rb") as f:
        apex_specialist = pickle.load(f)
    with open(os.path.join(MODELS_DIR, "shap_explainer.pkl"), "rb") as f:
        shap_explainer = pickle.load(f)
    with open(os.path.join(MODELS_DIR, "label_encoders.pkl"), "rb") as f:
        encoders = pickle.load(f)
        le_spec = encoders.get("specialist")
        le_cc = encoders.get("chief_complaint")
        le_moi = encoders.get("mechanism_of_injury")
except FileNotFoundError:
    print("Warning: ML Models not found. Run train_apex.py first.")
    apex_icu = apex_ventilator = apex_specialist = shap_explainer = None
    le_spec = le_cc = le_moi = None


class PatientVitals(BaseModel):
    patient_id: str
    heart_rate: int
    systolic_bp: int
    diastolic_bp: int
    spo2: float
    respiratory_rate: int
    temperature: float
    gcs_score: int
    age: int
    sex: str
    chief_complaint: str
    mechanism_of_injury: str


def _encode_categorical(encoder, value: str, fallback_map: Dict[str, int]) -> int:
    norm = (value or "").strip().lower()
    if encoder is not None:
        classes = [str(c).lower() for c in encoder.classes_]
        if norm in classes:
            return int(classes.index(norm))
        for idx, c in enumerate(classes):
            if c in norm or norm in c:
                return idx
    for k, v in fallback_map.items():
        if k in norm:
            return v
    return 0


def compute_news2(v: PatientVitals) -> Dict[str, Any]:
    """
    Royal College of Physicians NEWS2 clinical guardrail score.
    Used alongside ML to guarantee deterministic safety overrides for critical physiology.
    """
    score = 0
    # Respiration rate
    if v.respiratory_rate <= 8 or v.respiratory_rate >= 25:
        score += 3
    elif 21 <= v.respiratory_rate <= 24:
        score += 2
    elif 9 <= v.respiratory_rate <= 11:
        score += 1

    # SpO2 (Scale 1)
    if v.spo2 <= 91:
        score += 3
    elif 92 <= v.spo2 <= 93:
        score += 2
    elif 94 <= v.spo2 <= 95:
        score += 1

    # Systolic BP
    if v.systolic_bp <= 90 or v.systolic_bp >= 220:
        score += 3
    elif 91 <= v.systolic_bp <= 100:
        score += 2
    elif 101 <= v.systolic_bp <= 110:
        score += 1

    # Heart Rate
    if v.heart_rate <= 40 or v.heart_rate >= 131:
        score += 3
    elif 111 <= v.heart_rate <= 130:
        score += 2
    elif 41 <= v.heart_rate <= 50 or 91 <= v.heart_rate <= 110:
        score += 1

    # Consciousness (GCS < 15 = altered consciousness -> 3 pts in NEWS2 AVPU)
    if v.gcs_score < 15:
        score += 3

    # Temperature
    if v.temperature <= 35.0:
        score += 3
    elif v.temperature >= 39.1:
        score += 2
    elif 35.1 <= v.temperature <= 36.0 or 38.1 <= v.temperature <= 39.0:
        score += 1

    if score >= 7:
        risk = "HIGH"
    elif score >= 5:
        risk = "MEDIUM"
    else:
        risk = "LOW"
    return {"news2_score": score, "news2_risk": risk}


def preprocess_input(data: PatientVitals) -> pd.DataFrame:
    pulse_pressure = data.systolic_bp - data.diastolic_bp
    shock_index = data.heart_rate / (data.systolic_bp + 1e-5)
    sex_encoded = 1 if data.sex.strip().lower() == "male" else 0

    cc_fallback = {
        "abdominal": 0, "burn": 1, "chest": 2, "head": 3, "breath": 4, "trauma": 5
    }
    moi_fallback = {
        "assault": 0, "burn": 1, "fall": 2, "medical": 3, "motor": 4, "unknown": 5
    }

    # Deterministic saved-encoder mapping (fixes defect D2: no process-random hash())
    cc_encoded = _encode_categorical(le_cc, data.chief_complaint, cc_fallback)
    moi_encoded = _encode_categorical(le_moi, data.mechanism_of_injury, moi_fallback)

    return pd.DataFrame([{
        "age": data.age,
        "sex_encoded": sex_encoded,
        "cc_encoded": cc_encoded,
        "moi_encoded": moi_encoded,
        "heart_rate": data.heart_rate,
        "systolic_bp": data.systolic_bp,
        "diastolic_bp": data.diastolic_bp,
        "spo2": data.spo2,
        "respiratory_rate": data.respiratory_rate,
        "temperature": data.temperature,
        "gcs_score": data.gcs_score,
        "pulse_pressure": pulse_pressure,
        "shock_index": shock_index,
    }])


def _broadcast_internal(event: str, payload: dict):
    try:
        requests.post(
            f"{NODE_SERVER_URL}/api/internal/broadcast",
            json={"event": event, "payload": payload},
            headers={"X-Internal-Secret": INTERNAL_SECRET},
            timeout=2,
        )
    except Exception as bridge_err:
        print(f"[AURUM ML Engine] Broadcast warning ({event}): {bridge_err}")


@app.get("/health")
async def health_check():
    return {
        "status": "ok",
        "service": "AURUM ML Engine (APEX & NEXUS)",
        "models_loaded": apex_icu is not None,
        "osrm_enabled": True,
    }


@app.post("/ml/predict")
async def apex_predict(vitals: PatientVitals):
    if (
        apex_icu is None
        or apex_ventilator is None
        or apex_specialist is None
        or le_spec is None
        or shap_explainer is None
    ):
        raise HTTPException(status_code=503, detail="Models not loaded")

    df = preprocess_input(vitals)

    needs_icu = bool(int(apex_icu.predict(df)[0]))
    needs_ventilator = bool(int(apex_ventilator.predict(df)[0]))
    spec_pred_idx = int(apex_specialist.predict(df)[0])
    specialist_required = str(le_spec.inverse_transform([spec_pred_idx])[0])

    # Clinical NEWS2 Guardrail Override (safety floor)
    news2 = compute_news2(vitals)
    guardrail_triggered = False
    if news2["news2_score"] >= 7 or vitals.gcs_score < 9 or vitals.spo2 < 88 or vitals.systolic_bp < 85:
        if not needs_icu:
            needs_icu = True
            guardrail_triggered = True
    if vitals.spo2 < 85 or vitals.gcs_score <= 8:
        if not needs_ventilator:
            needs_ventilator = True
            guardrail_triggered = True

    shap_vals = shap_explainer.shap_values(df)
    feature_names = df.columns.tolist()
    if isinstance(shap_vals, list):
        base_shap = shap_vals[1][0] if len(shap_vals) > 1 else shap_vals[0][0]
    else:
        base_shap = shap_vals[0]
    shap_dict = {str(feat): round(float(val), 4) for feat, val in zip(feature_names, base_shap)}

    severity_normalised = ((vitals.gcs_score / 15) * 0.4) + ((vitals.spo2 / 100) * 0.6)
    gcs_normalised = vitals.gcs_score / 15
    spo2_normalised = vitals.spo2 / 100
    survivability_score = (0.4 * (1 - severity_normalised)) + (0.3 * gcs_normalised) + (0.3 * spo2_normalised)

    predicted_severity = 5 if (needs_icu or needs_ventilator or news2["news2_score"] >= 7) else 3
    if vitals.gcs_score == 15 and vitals.systolic_bp > 100 and news2["news2_score"] <= 2:
        predicted_severity = 1
    elif vitals.gcs_score < 9:
        predicted_severity = 5

    return {
        "needs_icu": needs_icu,
        "needs_ventilator": needs_ventilator,
        "specialist_required": specialist_required,
        "predicted_severity": predicted_severity,
        "survivability_score": round(survivability_score, 2),
        "news2_score": news2["news2_score"],
        "news2_risk": news2["news2_risk"],
        "clinical_guardrail_triggered": guardrail_triggered,
        "shap_values": shap_dict,
    }


class DispatchRequest(BaseModel):
    vitals: dict
    lat: float
    lng: float
    scene_severity: Optional[str] = None


@app.post("/api/dispatch")
async def handle_dispatch(req: DispatchRequest):
    try:
        vitals_obj = PatientVitals(
            patient_id=f"PAT-{np.random.randint(1000, 9999)}",
            heart_rate=req.vitals.get("heart_rate", 90),
            systolic_bp=req.vitals.get("systolic_bp", 120),
            diastolic_bp=req.vitals.get("diastolic_bp", 80),
            spo2=req.vitals.get("spo2", 98.0),
            respiratory_rate=req.vitals.get("respiratory_rate", 16),
            temperature=req.vitals.get("temperature", 37.0),
            gcs_score=req.vitals.get("gcs", 15),
            age=req.vitals.get("age", 45),
            sex=req.vitals.get("sex", "Male"),
            chief_complaint=req.vitals.get("chief_complaint", "trauma"),
            mechanism_of_injury=req.vitals.get("mechanism_of_injury", "fall"),
        )

        apex_res = await apex_predict(vitals_obj)
        apex_output = ApexOutput(**apex_res)

        try:
            hospitals_resp = requests.get(f"{NODE_SERVER_URL}/api/hospitals", timeout=3)
            hospitals = hospitals_resp.json()
        except Exception:
            raise HTTPException(status_code=502, detail="Backend hospital data service unavailable")

        h_objs = [
            Hospital(
                id=str(x.get("id")),
                name=x.get("name"),
                lat=float(x.get("lat")),
                lng=float(x.get("lng")),
                avail_icu_beds=int(x.get("avail_icu_beds", 0)),
                avail_gen_beds=int(x.get("avail_gen_beds", 0)),
                avail_ventilators=int(x.get("avail_ventilators", 0)),
                current_load_pct=int(x.get("current_load_pct", 50)),
                has_trauma_centre=bool(x.get("has_trauma_centre", False)),
                has_neurosurgery=bool(x.get("has_neurosurgery", False)),
                has_cardiac_surgery=bool(x.get("has_cardiac_surgery", False)),
                has_cath_lab=bool(x.get("has_cath_lab", False)),
                has_burn_unit=bool(x.get("has_burn_unit", False)),
                has_paediatrics=bool(x.get("has_paediatrics", False)),
            )
            for x in hospitals
        ]

        if req.scene_severity == "SEVERE":
            trauma_only = [h for h in h_objs if h.has_trauma_centre]
            if trauma_only:
                h_objs = trauma_only

        route_req = RouteRequest(
            patient_id=vitals_obj.patient_id,
            patient_lat=req.lat,
            patient_lng=req.lng,
            age=vitals_obj.age,
            apex_output=apex_output,
            hospitals_list=h_objs,
        )

        routing_result = await nexus_route_single(route_req)
        if routing_result["status"] != "success":
            return {
                "status": "failed",
                "message": routing_result.get("reason", "No hospital satisfies hard clinical constraints."),
                "prediction": apex_res,
            }

        rec = routing_result["recommended_hospital"]
        return {
            "status": "success",
            "routed_to": rec["hospital_name"],
            "hospital_id": rec["hospital_id"],
            "transit_min": rec["transit_time_min"],
            "distance_km": rec["distance_km"],
            "routing_source": rec["routing_source"],
            "route_geometry": rec["route_geometry"],
            "steps": rec["steps"],
            "prediction": apex_res,
        }
    except HTTPException:
        raise
    except Exception as e:
        return {"status": "error", "message": str(e)}


@app.post("/api/analyze-scene")
async def analyze_scene(image: UploadFile = File(...)):
    content = await image.read()
    size_kb = len(content) / 1024
    filename = (image.filename or "").lower()

    if "crash" in filename or "severe" in filename or size_kb > 500:
        severity = "SEVERE"
        confidence = 0.88
    elif "minor" in filename or size_kb < 100:
        severity = "LOW"
        confidence = 0.80
    else:
        severity = "MODERATE"
        confidence = 0.72

    return {
        "scene_severity": severity,
        "confidence": confidence,
        "pilot_notice": "Heuristic pilot endpoint; clinician confirmation required.",
        "message": f"Scene assessed as {severity} TRAUMA (pilot triage).",
    }


class Roadblock(BaseModel):
    lat: float
    lng: float
    radius_km: float = 2.0


@app.post("/api/roadblock")
async def trigger_roadblock(block: Roadblock):
    add_roadblock(block.lat, block.lng, block.radius_km)
    _broadcast_internal("roadblock:added", {"lat": block.lat, "lng": block.lng, "radius_km": block.radius_km})
    return {"status": "success", "message": "Roadblock added and OSRM route penalties updated."}


@app.post("/api/clear-roadblocks")
async def clr_roadblocks():
    clear_roadblocks()
    _broadcast_internal("roadblock:cleared", {"cleared": True})
    return {"status": "success"}


@app.get("/api/osrm/route")
async def osrm_route_preview(start_lat: float, start_lng: float, end_lat: float, end_lng: float):
    """Direct OSRM road-network route preview for frontend navigation."""
    return get_osrm_route(start_lat, start_lng, end_lat, end_lng)


@app.post("/ml/route")
async def nexus_route_single(req: RouteRequest):
    try:
        routing_result = route_single_patient(req)
        recommended = routing_result.get("recommended_hospital") or {}
        if routing_result["status"] == "success":
            payload = {
                "patient_id": req.patient_id,
                "patient_code": req.patient_id,
                "routed_to_hospital_id": recommended.get("hospital_id"),
                "hospital_name": recommended.get("hospital_name"),
                "transit_time_min": recommended.get("transit_time_min"),
                "distance_km": recommended.get("distance_km"),
                "route_geometry": recommended.get("route_geometry"),
                "steps": recommended.get("steps"),
                "survivability_score": req.apex_output.survivability_score,
                "all_hospitals_scored": routing_result.get("all_scored", []),
                "shap_explanation": req.apex_output.shap_values,
            }
            _broadcast_internal("routing:decision", payload)
        return routing_result
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@app.post("/ml/mce-route")
async def nexus_route_mce(req: BatchRouteRequest, global_hospitals: List[Hospital]):
    try:
        batch_result = route_mce_batch(req, global_hospitals)
        if batch_result.get("status") == "success":
            payload = {
                "event_id": req.event_id or "MCE-UNKNOWN",
                "patient_ids": [p.patient_id for p in req.patients],
                "assignments": batch_result.get("assignments", []),
            }
            _broadcast_internal("mce:triggered", payload)
        return batch_result
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


if __name__ == "__main__":
    import uvicorn
    uvicorn.run("main:app", host="0.0.0.0", port=int(os.getenv("UVICORN_PORT", 8000)), reload=True)
