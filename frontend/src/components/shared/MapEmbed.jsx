import React, { useState, useMemo, useEffect, useRef } from 'react';
import Map, { Marker, Popup, NavigationControl, FullscreenControl, Source, Layer } from 'react-map-gl/maplibre';
import 'maplibre-gl/dist/maplibre-gl.css';
import { useStore } from '../../hooks/useStore';

// Pure OpenStreetMap Raster Style (Zero API keys, 100% open-source & gov-sovereign)
const OSM_MAP_STYLE = {
  version: 8,
  sources: {
    osm: {
      type: 'raster',
      tiles: [
        'https://a.tile.openstreetmap.org/{z}/{x}/{y}.png',
        'https://b.tile.openstreetmap.org/{z}/{x}/{y}.png',
        'https://c.tile.openstreetmap.org/{z}/{x}/{y}.png'
      ],
      tileSize: 256,
      attribution: '© OpenStreetMap contributors · OSRM Navigation'
    }
  },
  layers: [
    {
      id: 'osm-tiles',
      type: 'raster',
      source: 'osm',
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

  const [popupInfo, setPopupInfo] = useState(null);
  const [osrmRoutes, setOsrmRoutes] = useState({});
  const fetchedKeysRef = useRef(new Set());

  const [viewState, setViewState] = useState({
    longitude: activeCity?.lng ?? 73.8567,
    latitude: activeCity?.lat ?? 18.5204,
    zoom: activeCity?.zoom ?? 12,
    pitch: 25,
    bearing: 0,
  });

  // Fly to city when user switches region in All-India selector
  useEffect(() => {
    if (activeCity?.lat && activeCity?.lng) {
      setViewState(v => ({
        ...v,
        latitude: activeCity.lat,
        longitude: activeCity.lng,
        zoom: activeCity.zoom || 12,
      }));
    }
  }, [activeCity]);

  // Fetch real OSRM OpenStreetMap road routes for assigned ambulances if no polyline is attached yet
  useEffect(() => {
    ambulances.forEach(async (a) => {
      if (!a.assigned_hospital_id || (a.route && a.route.length > 2)) return;
      const h = hospitals.find(hosp => hosp.id === a.assigned_hospital_id);
      if (!h) return;
      const key = `${a.id}:${a.current_lat.toFixed(3)},${a.current_lng.toFixed(3)}->${h.id}`;
      if (fetchedKeysRef.current.has(key)) return;
      fetchedKeysRef.current.add(key);

      try {
        const url = `https://router.project-osrm.org/route/v1/driving/${a.current_lng},${a.current_lat};${h.lng},${h.lat}?overview=full&geometries=geojson`;
        const res = await fetch(url);
        if (res.ok) {
          const data = await res.json();
          const coords = data.routes?.[0]?.geometry?.coordinates;
          if (coords && coords.length >= 2) {
            setOsrmRoutes(prev => ({ ...prev, [a.id]: coords }));
          }
        }
      } catch {
        // Fallback to straight line if offline
      }
    });
  }, [ambulances, hospitals]);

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
        mapStyle={OSM_MAP_STYLE}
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
              <div className="text-2xl bg-white rounded-full p-1 shadow-lg z-10 border-2 border-rose-500">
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
              <div
                style={{
                  width: isTarget ? '24px' : '16px',
                  height: isTarget ? '24px' : '16px',
                  borderRadius: '50%',
                  backgroundColor: isTarget ? '#0ea5e9' : '#10b981',
                  border: isTarget ? '3px solid white' : '2px solid white',
                  cursor: 'pointer',
                  boxShadow: '0 0 10px rgba(0,0,0,0.4)',
                }}
              />
            </Marker>
          );
        })}

        {/* Ambulance OSRM Road Routes */}
        {ambulances.map(a => {
          if (!a.assigned_hospital_id) return null;
          const h = hospitals.find(hosp => hosp.id === a.assigned_hospital_id);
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
              <Layer
                id={'route-' + a.id}
                type="line"
                paint={{
                  'line-color': '#0284c7',
                  'line-width': 5,
                  'line-opacity': 0.9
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
            <div
              style={{
                width: '22px',
                height: '22px',
                backgroundColor: '#ef4444',
                animation: 'bounce-pulse 1.5s infinite',
                borderRadius: '50%',
                border: '2px solid white',
                cursor: 'pointer',
                boxShadow: '0 0 8px rgba(0,0,0,0.4)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                fontSize: '11px'
              }}
              title={a.call_sign}
            >
              🚑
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
