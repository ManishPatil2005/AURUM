// Stage 1 & Production v2: Central Simulation Engine with OSRM OpenStreetMap Road Routing

const OSRM_BASE_URL = (process.env.OSRM_BASE_URL || 'https://router.project-osrm.org').replace(/\/$/, '');

export const MOCK_AMBULANCE = {
  id: "AMB-002",
  driver: "Rajesh Kumar",
  lat: 18.5204,
  lng: 73.8567,
  status: "AVAILABLE",
  type: "ALS"
};

export const MOCK_HOSPITALS = [
  { id: "H-01", name: "Ruby Hall Clinic", hasCathLab: true, lat: 18.5360, lng: 73.8785 },
  { id: "H-02", name: "Jehangir Hospital", hasCathLab: false, lat: 18.5303, lng: 73.8766 },
  { id: "H-03", name: "KEM Hospital", hasCathLab: true, lat: 18.5222, lng: 73.8718 }
];

export const MOCK_PATIENT = {
  id: "P-SIM-01",
  age: 58,
  sex: "Male",
  chief_complaint: "Severe Chest Pain, Radiating to Left Arm",
  mechanism_of_injury: "Medical (Suspected MI)",
  lat: 18.5085,
  lng: 73.8643
};

const ActiveSimulations = new Map();

function generateFallbackRoute(startLat, startLng, endLat, endLng) {
  const steps = 6;
  const path = [[startLng, startLat]];
  const dLat = (endLat - startLat) / steps;
  const dLng = (endLng - startLng) / steps;
  let curLat = startLat;
  let curLng = startLng;

  for (let i = 1; i < steps; i++) {
    if (i % 2 === 0) curLng += dLng * 2;
    else curLat += dLat * 2;
    path.push([curLng, curLat]);
  }
  path.push([endLng, endLat]);
  return path;
}

export async function fetchOsrmRoute(startLat, startLng, endLat, endLng) {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2500);
    const url = `${OSRM_BASE_URL}/route/v1/driving/${startLng},${startLat};${endLng},${endLat}?overview=full&geometries=geojson&steps=true`;
    const res = await fetch(url, { signal: controller.signal });
    clearTimeout(timer);
    if (res.ok) {
      const data = await res.json();
      const route = data.routes?.[0];
      if (route?.geometry?.coordinates?.length >= 2) {
        return {
          coordinates: route.geometry.coordinates,
          distance_km: Math.round((route.distance / 1000) * 100) / 100,
          duration_min: Math.max(1, Math.round(route.duration / 60)),
          steps: (route.legs?.[0]?.steps || []).slice(0, 12).map(s => ({
            instruction: `${s.maneuver?.type || 'continue'} ${s.maneuver?.modifier || ''} onto ${s.name || 'road'}`.trim(),
            distance_m: Math.round(s.distance || 0),
            duration_s: Math.round(s.duration || 0),
          })),
          source: 'osrm'
        };
      }
    }
  } catch (err) {
    console.warn('[AURUM OSRM] Fallback to local route geometry:', err.message);
  }
  return {
    coordinates: generateFallbackRoute(startLat, startLng, endLat, endLng),
    distance_km: null,
    duration_min: null,
    steps: [],
    source: 'fallback'
  };
}

function animateAmbulance(io, ambId, routeCoords, stepsPerSegment, totalDurationMs) {
  if (!routeCoords || routeCoords.length < 2) return null;
  const segments = routeCoords.length - 1;
  const timePerStep = Math.max(80, Math.floor(totalDurationMs / (segments * stepsPerSegment)));

  let currentSeg = 0;
  let currentStep = 0;

  return setInterval(() => {
    if (currentSeg >= segments) return;
    const start = routeCoords[currentSeg];
    const end = routeCoords[currentSeg + 1];
    const newLng = start[0] + ((end[0] - start[0]) / stepsPerSegment) * currentStep;
    const newLat = start[1] + ((end[1] - start[1]) / stepsPerSegment) * currentStep;

    io.emit('ambulance:location_broadcast', {
      ambulance_id: ambId,
      lat: newLat,
      lng: newLng
    });

    currentStep++;
    if (currentStep > stepsPerSegment) {
      currentStep = 0;
      currentSeg++;
    }
  }, timePerStep);
}

export const runSim01 = (io) => {
  console.log("▶️ Initiating Sim_01: Severe Heart Attack (OSRM Road Routing)");

  if (ActiveSimulations.has("Sim_01")) {
    return { success: false, message: "Simulation active" };
  }

  ActiveSimulations.set("Sim_01", true);

  const sceneLat = MOCK_PATIENT.lat;
  const sceneLng = MOCK_PATIENT.lng;
  const h2 = MOCK_HOSPITALS.find(h => h.id === "H-02");
  const h1 = MOCK_HOSPITALS.find(h => h.id === "H-01");

  const t1 = setTimeout(async () => {
    const rScene = await fetchOsrmRoute(MOCK_AMBULANCE.lat, MOCK_AMBULANCE.lng, sceneLat, sceneLng);
    io.emit('routing:decision', {
      sim_id: "Sim_01",
      ambulance: { ...MOCK_AMBULANCE, route: rScene.coordinates },
      patient: MOCK_PATIENT,
      assigned_hospital: h2,
      steps: rScene.steps,
      routing_source: rScene.source
    });

    const anim = animateAmbulance(io, "AMB-002", rScene.coordinates, 6, 10000);
    if (anim) ActiveSimulations.set("Sim_01_Anim1", anim);
  }, 2000);
  ActiveSimulations.set("Sim_01_T1", t1);

  const t2 = setTimeout(async () => {
    if (ActiveSimulations.has("Sim_01_Anim1")) clearInterval(ActiveSimulations.get("Sim_01_Anim1"));
    io.emit('ambulance:status', { id: "AMB-002", status: "EN_ROUTE" });

    const rH2 = await fetchOsrmRoute(sceneLat, sceneLng, h2.lat, h2.lng);
    io.emit('ambulance:location_broadcast', {
      ambulance_id: "AMB-002",
      lat: sceneLat,
      lng: sceneLng,
      route: rH2.coordinates,
      steps: rH2.steps
    });

    const anim = animateAmbulance(io, "AMB-002", rH2.coordinates, 6, 15000);
    if (anim) ActiveSimulations.set("Sim_01_Anim2", anim);
  }, 15000);
  ActiveSimulations.set("Sim_01_T2", t2);

  const t3 = setTimeout(async () => {
    if (ActiveSimulations.has("Sim_01_Anim2")) clearInterval(ActiveSimulations.get("Sim_01_Anim2"));

    const midLat = (sceneLat + h2.lat) / 2;
    const midLng = (sceneLng + h2.lng) / 2;
    const rH1 = await fetchOsrmRoute(midLat, midLng, h1.lat, h1.lng);

    io.emit('routing:reroute', {
      sim_id: "Sim_01",
      reason: "CRITICAL VITALS: Patient requires immediate Cardiologist & Cath Lab. Previous destination Cath Lab occupied.",
      new_assigned_hospital: h1,
      patient: MOCK_PATIENT,
      steps: rH1.steps,
      routing_source: rH1.source,
      ambulance: { ...MOCK_AMBULANCE, route: rH1.coordinates, lat: midLat, lng: midLng }
    });

    const anim = animateAmbulance(io, "AMB-002", rH1.coordinates, 6, 10000);
    if (anim) ActiveSimulations.set("Sim_01_Anim3", anim);
  }, 25000);
  ActiveSimulations.set("Sim_01_T3", t3);

  const t4 = setTimeout(() => {
    io.emit('hospital:status_update', { id: "H-01", message: "ARRIVED: Requesting Stretcher and Cardiac Defibrillator." });
    stopSim01();
  }, 36000);
  ActiveSimulations.set("Sim_01_T4", t4);

  return { success: true, session: "Sim_01_Active" };
};

export const stopSim01 = () => {
  for (const [k, handle] of ActiveSimulations.entries()) {
    if (k.includes('_Anim')) clearInterval(handle);
    if (k.includes('_T')) clearTimeout(handle);
  }
  ActiveSimulations.clear();
  console.log("⏹️ Simulation 01 Halted");
};
