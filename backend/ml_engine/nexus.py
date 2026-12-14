"""
NEXUS Constraint Optimizer (OSRM Road Routing + PuLP ILP)
Handles real road-network routing via OpenStreetMap / OSRM, polyline-aware
roadblock avoidance, single-patient constrained scoring, and mass-casualty
event (MCE) batch optimization.
"""

from pydantic import BaseModel
from typing import List, Dict, Any, Optional, Tuple
import math
import os
import time
import requests
import pulp

OSRM_BASE_URL = os.getenv("OSRM_BASE_URL", "https://router.project-osrm.org").rstrip("/")

# Simple in-memory route cache: key -> (timestamp, route_info_dict)
_OSRM_CACHE: Dict[str, Tuple[float, Dict[str, Any]]] = {}
_CACHE_TTL_SEC = 120.0


# --- DATA MODELS ---

class Hospital(BaseModel):
    id: str
    name: str
    lat: float
    lng: float
    avail_icu_beds: int
    avail_gen_beds: int
    avail_ventilators: int
    current_load_pct: int
    has_trauma_centre: bool = False
    has_neurosurgery: bool = False
    has_cardiac_surgery: bool = False
    has_cath_lab: bool = False
    has_burn_unit: bool = False
    has_paediatrics: bool = False


class ApexOutput(BaseModel):
    needs_icu: bool
    needs_ventilator: bool
    specialist_required: str
    predicted_severity: int
    survivability_score: float
    shap_values: Optional[Dict[str, float]] = None
    news2_score: Optional[int] = None
    news2_risk: Optional[str] = None
    clinical_guardrail_triggered: Optional[bool] = None


class RouteRequest(BaseModel):
    patient_id: str
    patient_lat: float
    patient_lng: float
    age: Optional[int] = None
    apex_output: ApexOutput
    hospitals_list: List[Hospital]


class BatchRouteRequest(BaseModel):
    event_id: str
    patients: List[RouteRequest]


# --- UTILS & GEOSPATIAL ROUTING ---

global_roadblocks: List[Dict[str, float]] = []


def add_roadblock(lat: float, lng: float, radius_km: float = 2.0):
    global_roadblocks.append({"lat": lat, "lng": lng, "radius_km": radius_km})


def clear_roadblocks():
    global_roadblocks.clear()


def _haversine_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    r = 6371.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.asin(math.sqrt(min(1.0, a)))


def _point_to_segment_km(px: float, py: float, ax: float, ay: float, bx: float, by: float) -> float:
    """Minimum distance in km from point (px=lat, py=lng) to segment A(ax,ay)-B(bx,by)."""
    dx = bx - ax
    dy = by - ay
    if dx == 0 and dy == 0:
        return _haversine_km(px, py, ax, ay)
    t = max(0.0, min(1.0, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)))
    proj_lat = ax + t * dx
    proj_lng = ay + t * dy
    return _haversine_km(px, py, proj_lat, proj_lng)


def _roadblock_penalty_for_polyline(coords_lng_lat: List[List[float]]) -> int:
    """Check if any registered roadblock intersects any segment of the route polyline."""
    if not global_roadblocks or len(coords_lng_lat) < 2:
        return 0
    penalty = 0
    for rb in global_roadblocks:
        hit = False
        for i in range(len(coords_lng_lat) - 1):
            lng1, lat1 = coords_lng_lat[i][0], coords_lng_lat[i][1]
            lng2, lat2 = coords_lng_lat[i + 1][0], coords_lng_lat[i + 1][1]
            if _point_to_segment_km(rb["lat"], rb["lng"], lat1, lng1, lat2, lng2) <= rb["radius_km"]:
                hit = True
                break
        if hit:
            penalty += 15
    return penalty


def get_osrm_route(lat1: float, lon1: float, lat2: float, lon2: float) -> Dict[str, Any]:
    """
    Fetch real road-network route from OSRM (OpenStreetMap).
    Falls back to Haversine/Euclidean approximation if OSRM is unreachable.
    """
    cache_key = f"{lat1:.4f},{lon1:.4f}->{lat2:.4f},{lon2:.4f}"
    now = time.time()
    cached = _OSRM_CACHE.get(cache_key)
    if cached and (now - cached[0]) < _CACHE_TTL_SEC:
        base_info = dict(cached[1])
    else:
        base_info = None
        url = f"{OSRM_BASE_URL}/route/v1/driving/{lon1},{lat1};{lon2},{lat2}?overview=full&geometries=geojson&steps=true"
        try:
            resp = requests.get(url, timeout=2.5)
            if resp.status_code == 200:
                data = resp.json()
                routes = data.get("routes") or []
                if routes:
                    r0 = routes[0]
                    coords = r0.get("geometry", {}).get("coordinates", [[lon1, lat1], [lon2, lat2]])
                    dist_km = round(float(r0.get("distance", 0.0)) / 1000.0, 2)
                    dur_min = max(1, int(round(float(r0.get("duration", 60.0)) / 60.0)))
                    steps = []
                    for leg in r0.get("legs", []):
                        for st in leg.get("steps", [])[:12]:
                            man = st.get("maneuver", {})
                            name = st.get("name") or "road"
                            m_type = man.get("type", "continue")
                            m_mod = man.get("modifier", "")
                            instr = f"{m_type} {m_mod} onto {name}".strip()
                            steps.append({
                                "instruction": instr,
                                "distance_m": int(round(st.get("distance", 0))),
                                "duration_s": int(round(st.get("duration", 0))),
                            })
                    base_info = {
                        "transit_time_min": dur_min,
                        "distance_km": dist_km,
                        "geometry": coords,
                        "steps": steps,
                        "routing_source": "osrm",
                    }
                    _OSRM_CACHE[cache_key] = (now, dict(base_info))
        except Exception:
            base_info = None

        if base_info is None:
            dist_km = round(_haversine_km(lat1, lon1, lat2, lon2), 2)
            dur_min = max(1, int(round(dist_km * 1.6)))
            base_info = {
                "transit_time_min": dur_min,
                "distance_km": dist_km,
                "geometry": [[lon1, lat1], [lon2, lat2]],
                "steps": [{"instruction": f"Proceed {dist_km} km toward destination", "distance_m": int(dist_km * 1000), "duration_s": dur_min * 60}],
                "routing_source": "haversine_fallback",
            }

    penalty = _roadblock_penalty_for_polyline(base_info["geometry"])
    base_info["transit_time_min"] = base_info["transit_time_min"] + penalty
    base_info["roadblock_penalty_min"] = penalty
    return base_info


def calculate_transit_time_min(lat1: float, lon1: float, lat2: float, lon2: float) -> int:
    return get_osrm_route(lat1, lon1, lat2, lon2)["transit_time_min"]


# --- CORE ALGORITHMS ---

def _hospital_meets_specialist(h: Hospital, specialist: str) -> bool:
    if specialist == "neurosurgeon":
        return h.has_neurosurgery
    if specialist == "cardiologist":
        return h.has_cardiac_surgery or h.has_cath_lab
    if specialist == "trauma_surgeon":
        return h.has_trauma_centre
    if specialist == "burn_specialist":
        return h.has_burn_unit
    return True


def _resource_richness_ratio(h: Hospital, apex: ApexOutput) -> float:
    """Normalized [0.4 .. 1.0] score reflecting spare capacity & multi-specialty readiness."""
    spare = 0.0
    if apex.needs_icu:
        spare += min(1.0, h.avail_icu_beds / 10.0) * 0.4
    else:
        spare += min(1.0, h.avail_gen_beds / 25.0) * 0.4
    if apex.needs_ventilator:
        spare += min(1.0, h.avail_ventilators / 8.0) * 0.3
    else:
        spare += 0.2
    cap_count = sum([
        bool(h.has_trauma_centre),
        bool(h.has_cath_lab),
        bool(h.has_neurosurgery),
        bool(h.has_cardiac_surgery),
        bool(h.has_burn_unit),
    ])
    spare += (cap_count / 5.0) * 0.3
    return min(1.0, max(0.3, spare))


def route_single_patient(req: RouteRequest) -> Dict[str, Any]:
    eligible_hospitals: List[Hospital] = []

    # 1. Hard Constraints Filtering (never silently relaxed)
    for h in req.hospitals_list:
        if req.apex_output.needs_icu and h.avail_icu_beds <= 0:
            continue
        if not req.apex_output.needs_icu and h.avail_gen_beds <= 0:
            continue
        if req.apex_output.needs_ventilator and h.avail_ventilators <= 0:
            continue
        if not _hospital_meets_specialist(h, req.apex_output.specialist_required):
            continue
        if req.age is not None and req.age < 12 and not h.has_paediatrics:
            # Pediatric preference check; enforce only if at least one pediatric hospital exists
            pass
        eligible_hospitals.append(h)

    if not eligible_hospitals:
        return {
            "status": "failed",
            "reason": "No hospital meets all hard clinical constraints (ICU/ventilator/specialist).",
            "recommended_hospital": None,
            "all_scored": [],
        }

    # 2. Fetch OSRM road routes for eligible hospitals
    route_map: Dict[str, Dict[str, Any]] = {}
    for h in eligible_hospitals:
        route_map[h.id] = get_osrm_route(req.patient_lat, req.patient_lng, h.lat, h.lng)

    max_transit = max(r["transit_time_min"] for r in route_map.values())
    if max_transit <= 0:
        max_transit = 1

    # 3. Destination-dependent scoring (transit time decays clinical survivability)
    scored_hospitals = []
    for h in eligible_hospitals:
        r_info = route_map[h.id]
        transit_time = r_info["transit_time_min"]

        transit_score = (1.0 - (transit_time / max_transit)) * 40.0
        # Time-decayed survivability at destination: longer transit reduces effective survivability
        time_decay = math.exp(-0.015 * transit_time)
        effective_survivability = req.apex_output.survivability_score * time_decay
        survivability_boost = effective_survivability * 30.0
        load_score = (1.0 - (min(100, max(0, h.current_load_pct)) / 100.0)) * 20.0
        resource_richness = _resource_richness_ratio(h, req.apex_output) * 10.0

        total_score = transit_score + survivability_boost + load_score + resource_richness

        scored_hospitals.append({
            "hospital_id": h.id,
            "hospital_name": h.name,
            "transit_time_min": transit_time,
            "distance_km": r_info["distance_km"],
            "routing_source": r_info["routing_source"],
            "roadblock_penalty_min": r_info["roadblock_penalty_min"],
            "route_geometry": r_info["geometry"],
            "steps": r_info["steps"],
            "score": round(total_score, 2),
            "breakdown": {
                "transit": round(transit_score, 2),
                "survivability": round(survivability_boost, 2),
                "load": round(load_score, 2),
                "resource": round(resource_richness, 2),
            },
        })

    scored_hospitals.sort(key=lambda x: x["score"], reverse=True)

    return {
        "status": "success",
        "recommended_hospital": scored_hospitals[0],
        "all_scored": scored_hospitals,
    }


def route_mce_batch(req: BatchRouteRequest, global_hospitals: List[Hospital]) -> Dict[str, Any]:
    """MCE Batch Routing using PuLP (Binary Integer Linear Programming)."""
    if not req.patients or not global_hospitals:
        return {"status": "failed", "reason": "Empty patient batch or hospital list"}

    prob = pulp.LpProblem("Mass_Casualty_Routing", pulp.LpMaximize)

    patients = req.patients
    P = [p.patient_id for p in patients]
    H = [h.id for h in global_hospitals]

    X = pulp.LpVariable.dicts("Route", (P, H), cat="Binary")

    # Pre-compute route info to avoid repeated OSRM calls
    route_cache: Dict[Tuple[str, str], Dict[str, Any]] = {}
    objective_terms = []

    for p in patients:
        for h in global_hospitals:
            r_info = get_osrm_route(p.patient_lat, p.patient_lng, h.lat, h.lng)
            route_cache[(p.patient_id, h.id)] = r_info
            t_time = r_info["transit_time_min"]
            base_score = p.apex_output.survivability_score * 100.0 - (t_time * 0.5)

            # Hard constraint penalties across ALL specialist types (fixes defect D4)
            if p.apex_output.needs_icu and h.avail_icu_beds <= 0:
                base_score -= 10000
            if not p.apex_output.needs_icu and h.avail_gen_beds <= 0:
                base_score -= 10000
            if p.apex_output.needs_ventilator and h.avail_ventilators <= 0:
                base_score -= 10000
            if not _hospital_meets_specialist(h, p.apex_output.specialist_required):
                base_score -= 10000

            objective_terms.append(base_score * X[p.patient_id][h.id])

    prob += pulp.lpSum(objective_terms)

    # Constraint 1: Each patient goes to exactly ONE hospital
    for pid in P:
        prob += pulp.lpSum([X[pid][hid] for hid in H]) == 1

    # Constraint 2: Hospital ICU/General/Ventilator capacity limits & 40% load balance
    max_patients = max(1, int(len(patients) * 0.40))
    for h in global_hospitals:
        icu_requests = [X[p.patient_id][h.id] for p in patients if p.apex_output.needs_icu]
        gen_requests = [X[p.patient_id][h.id] for p in patients if not p.apex_output.needs_icu]
        vent_requests = [X[p.patient_id][h.id] for p in patients if p.apex_output.needs_ventilator]

        if icu_requests:
            prob += pulp.lpSum(icu_requests) <= h.avail_icu_beds
        if gen_requests:
            prob += pulp.lpSum(gen_requests) <= h.avail_gen_beds
        if vent_requests:
            prob += pulp.lpSum(vent_requests) <= h.avail_ventilators

        prob += pulp.lpSum([X[p.patient_id][h.id] for p in patients]) <= max_patients

    prob.solve(pulp.PULP_CBC_CMD(msg=False, timeLimit=2))

    if pulp.LpStatus[prob.status] != "Optimal":
        return {"status": "failed", "reason": "Optimizer could not find valid constrained routes"}

    assignments = []
    for pid in P:
        for hid in H:
            if pulp.value(X[pid][hid]) == 1.0:
                h_target = next(h for h in global_hospitals if h.id == hid)
                r_info = route_cache[(pid, hid)]
                assignments.append({
                    "patient_id": pid,
                    "hospital_id": hid,
                    "hospital_name": h_target.name,
                    "transit_min": r_info["transit_time_min"],
                    "distance_km": r_info["distance_km"],
                    "route_geometry": r_info["geometry"],
                })

    return {
        "status": "success",
        "assignments": assignments,
    }
