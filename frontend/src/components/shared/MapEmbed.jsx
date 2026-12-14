import React, { useState, useMemo, useEffect, useRef } from 'react';
import Map, { Marker, Popup, NavigationControl, FullscreenControl, Source, Layer } from 'react-map-gl/maplibre';
import 'maplibre-gl/dist/maplibre-gl.css';
import { useStore } from '../../hooks/useStore';

// Dark Tactical OpenStreetMap Style (Carto Dark Matter backed by OpenStreetMap — zero API key)
const OSM_DARK_STYLE = {
  version: 8,
  sources: {
    osm_dark: {
      type: 'raster',
      tiles: [
        'https://a.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}@2x.png',
        'https://b.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}@2x.png',
        'https://c.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}@2x.png'
      ],
      tileSize: 256,
      attribution: '© OpenStreetMap contributors · © CARTO · OSRM Routing'
    }
  },
  layers: [
    {
      id: 'osm-dark-tiles',
      type: 'raster',
      source: 'osm_dark',
      minzoom: 0,
      maxzoom: 19
    }
  ]
};

export default function MapEmbed({ targetHospitalId, height = '100%', showAllHospitals = true }) {
  const hospitals = useStore(s => s.hospitals);
  const ambulances = useStore(s => s.ambulances);
  const patients = useStore(s => s.patients);
  const roadblocks = useStore(s => s.roadblocks);
  const activeCity = useStore(s => s.activeCity);
  const setActiveRouteMeta = useStore(s => s.setActiveRouteMeta);

  const [popupInfo, setPopupInfo] = useState(null);
  const [osrmRoutes, setOsrmRoutes] = useState({});
  const fetchedKeysRef = useRef(new Set());

  const [viewState, setViewState] = useState({
    longitude: activeCity?.lng ?? 73.8567,
    latitude: activeCity?.lat ?? 18.5204,
    zoom: activeCity?.zoom ?? 12.5,
    pitch: 35,
    bearing: -8,
  });

  // Fly to city when user switches region in All-India selector
  useEffect(() => {
    if (activeCity?.lat && activeCity?.lng) {
      setViewState(v => ({
        ...v,
        latitude: activeCity.lat,
        longitude: activeCity.lng,
        zoom: activeCity.zoom || 12.5,
      }));
    }
  }, [activeCity]);

  // Fetch real OSRM OpenStreetMap road routes + turn-by-turn steps
  useEffect(() => {
    ambulances.forEach(async (a) => {
      const destId = a.assigned_hospital_id || targetHospitalId;
      if (!destId) return;
      const h = hospitals.find(hosp => hosp.id === destId);
      if (!h) return;

      const key = `${a.id}:${Number(a.current_lat).toFixed(3)},${Number(a.current_lng).toFixed(3)}->${h.id}`;
      if (fetchedKeysRef.current.has(key)) return;
      fetchedKeysRef.current.add(key);

      try {
        const url = `https://router.project-osrm.org/route/v1/driving/${a.current_lng},${a.current_lat};${h.lng},${h.lat}?overview=full&geometries=geojson&steps=true`;
        const res = await fetch(url);
        if (res.ok) {
          const data = await res.json();
          const r0 = data.routes?.[0];
          const coords = r0?.geometry?.coordinates;
          if (coords && coords.length >= 2) {
            setOsrmRoutes(prev => ({ ...prev, [a.id]: coords }));
            const steps = (r0.legs?.[0]?.steps || []).slice(0, 12).map(s => ({
              instruction: `${s.maneuver?.type || 'continue'} ${s.maneuver?.modifier || ''} onto ${s.name || 'road'}`.trim(),
              distance_m: Math.round(s.distance || 0),
              duration_s: Math.round(s.duration || 0),
            }));
            setActiveRouteMeta(
              {
                distance_km: Math.round((r0.distance / 1000) * 10) / 10,
                duration_min: Math.max(1, Math.round(r0.duration / 60)),
                source: 'osrm'
              },
              steps
            );
          }
        }
      } catch {
        // Fallback to straight line if offline
      }
    });
  }, [ambulances, hospitals, targetHospitalId, setActiveRouteMeta]);

  const displayHospitals = useMemo(() => {
    if (showAllHospitals) return hospitals;

    const activeRouteHosps = new Set(
      ambulances
        .filter(a => ['en_route_to_hospital', 'en_route'].includes(a.status) && a.assigned_hospital_id)
        .map(a => a.assigned_hospital_id)
    );

    if (activeRouteHosps.size > 0 && targetHospitalId) {
      return hospitals.filter(h => activeRouteHosps.has(h.id) || h.id === targetHospitalId);
    } else if (activeRouteHosps.size > 0) {
      return hospitals.filter(h => activeRouteHosps.has(h.id));
    } else if (targetHospitalId) {
      return hospitals.filter(h => h.id === targetHospitalId);
    }
    return hospitals.slice(0, 15);
  }, [hospitals, showAllHospitals, targetHospitalId, ambulances]);

  return (
    <div style={{ height, width: '100%', position: 'relative' }}>
      <Map
        {...viewState}
        onMove={evt => setViewState(evt.viewState)}
        style={{ width: '100%', height: '100%' }}
        mapStyle={OSM_DARK_STYLE}
      >
        <NavigationControl position="top-right" />
        <FullscreenControl position="top-right" />

        {/* Dynamic Roadblocks */}
        {roadblocks?.map((rb, i) => (
          <Marker key={`rb-${i}`} longitude={rb.lng} latitude={rb.lat} anchor="center">
            <div className="relative flex items-center justify-center">
              <div
                className="absolute bg-rose-500 opacity-30 rounded-full animate-pulse pointer-events-none"
                style={{ width: `${(rb.radius_km || 2) * 20}px`, height: `${(rb.radius_km || 2) * 20}px` }}
              />
              <div className="text-xl bg-[#0d1117] rounded-full p-1 shadow-lg z-10 border-2 border-rose-500">
                🚧
              </div>
            </div>
          </Marker>
        ))}

        {/* Hospitals */}
        {displayHospitals.map(h => {
          const isTarget = h.id === targetHospitalId;
          const pts = patients.filter(p => p.assigned_hospital_id === h.id);

          return (
            <Marker
              key={h.id}
              longitude={h.lng}
              latitude={h.lat}
              anchor="center"
              onClick={e => {
                e.originalEvent.stopPropagation();
                setPopupInfo({ type: 'hospital', data: h, patients: pts });
              }}
            >
              <div className="relative flex items-center justify-center" style={{ cursor: 'pointer' }}>
                {isTarget && (
                  <span
                    className="absolute rounded-full animate-ping"
                    style={{ width: 34, height: 34, background: 'rgba(6, 182, 212, 0.35)' }}
                  />
                )}
                <div
                  style={{
                    width: isTarget ? '20px' : '13px',
                    height: isTarget ? '20px' : '13px',
                    borderRadius: '50%',
                    backgroundColor: isTarget ? '#06b6d4' : '#10b981',
                    border: isTarget ? '3px solid #ffffff' : '2px solid rgba(255,255,255,0.8)',
                    boxShadow: isTarget ? '0 0 18px rgba(6,182,212,0.9)' : '0 0 8px rgba(16,185,129,0.6)',
                  }}
                />
              </div>
            </Marker>
          );
        })}

        {/* Ambulance Glowing Neon OSRM Road Routes */}
        {ambulances.map(a => {
          const destId = a.assigned_hospital_id || targetHospitalId;
          if (!destId) return null;
          const h = hospitals.find(hosp => hosp.id === destId);
          if (!h) return null;

          const coords = (a.route && a.route.length >= 2)
            ? a.route
            : (osrmRoutes[a.id] || [[a.current_lng, a.current_lat], [h.lng, h.lat]]);

          const data = {
            type: 'Feature',
            geometry: { type: 'LineString', coordinates: coords }
          };

          return (
            <Source key={'src-' + a.id} id={'src-' + a.id} type="geojson" data={data}>
              {/* Outer Neon Glow Halo */}
              <Layer
                id={'route-glow-' + a.id}
                type="line"
                paint={{
                  'line-color': '#06b6d4',
                  'line-width': 11,
                  'line-opacity': 0.25,
                  'line-blur': 4
                }}
              />
              {/* Crisp Inner Path */}
              <Layer
                id={'route-' + a.id}
                type="line"
                paint={{
                  'line-color': '#38bdf8',
                  'line-width': 4,
                  'line-opacity': 0.95
                }}
              />
            </Source>
          );
        })}

        {/* Ambulances */}
        {ambulances.map(a => (
          <Marker
            key={a.id}
            longitude={a.current_lng}
            latitude={a.current_lat}
            anchor="center"
            onClick={e => {
              e.originalEvent.stopPropagation();
              setPopupInfo({ type: 'ambulance', data: a });
            }}
          >
            <div className="relative flex items-center justify-center" style={{ cursor: 'pointer' }}>
              <span
                className="absolute rounded-full animate-ping"
                style={{ width: 32, height: 32, background: 'rgba(232, 69, 69, 0.45)' }}
              />
              <div
                style={{
                  width: '24px',
                  height: '24px',
                  backgroundColor: '#e84545',
                  borderRadius: '50%',
                  border: '2px solid #ffffff',
                  boxShadow: '0 0 14px rgba(232,69,69,0.9)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  fontSize: '12px'
                }}
                title={a.call_sign}
              >
                🚑
              </div>
            </div>
          </Marker>
        ))}

        {popupInfo && (
          <Popup
            longitude={popupInfo.type === 'hospital' ? popupInfo.data.lng : popupInfo.data.current_lng}
            latitude={popupInfo.type === 'hospital' ? popupInfo.data.lat : popupInfo.data.current_lat}
            anchor="bottom"
            onClose={() => setPopupInfo(null)}
            closeOnClick={false}
          >
            {popupInfo.type === 'hospital' ? (
              <div style={{ fontFamily: 'Inter, sans-serif', color: '#1f2937' }}>
                <div style={{ fontWeight: 700, fontSize: 13, marginBottom: 6 }}>{popupInfo.data.name}</div>
                <div style={{ fontSize: 11, lineHeight: 1.6 }}>
                  <div>ICU: <b>{popupInfo.data.avail_icu_beds}/{popupInfo.data.total_icu_beds}</b></div>
                  <div>Load: <b style={{ color: popupInfo.data.current_load_pct >= 90 ? '#e84545' : popupInfo.data.current_load_pct >= 70 ? '#f59e0b' : '#10b981' }}>{popupInfo.data.current_load_pct}%</b></div>
                  {popupInfo.patients?.length > 0 && <div className="text-rose-600 mt-1">⚡ {popupInfo.patients.length} incoming</div>}
                </div>
              </div>
            ) : (
              <div style={{ fontFamily: 'Inter, sans-serif', color: '#1f2937' }}>
                <div style={{ fontWeight: 700, fontSize: 13, marginBottom: 6 }}>{popupInfo.data.call_sign}</div>
                <div style={{ fontSize: 11, lineHeight: 1.6 }}>
                  <div>Driver: <b>{popupInfo.data.driver_name}</b></div>
                  <div>Status: <b className="capitalize">{popupInfo.data.status.replace(/_/g, ' ')}</b></div>
                </div>
              </div>
            )}
          </Popup>
        )}
      </Map>
    </div>
  );
}
