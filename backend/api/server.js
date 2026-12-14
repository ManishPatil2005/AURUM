import express from 'express';
import { createServer } from 'http';
import { Server } from 'socket.io';
import cors from 'cors';
import { runSim01, stopSim01, fetchOsrmRoute, MOCK_HOSPITALS, MOCK_AMBULANCE } from './simEngine.js';
import { setupSwagger } from './swaggerDoc.js';
import { authenticateUser, requireAuth, requireInternalSecret, verifyJwt } from './auth.js';
import pkg from 'pg';
const { Pool } = pkg;

const ALLOWED_ORIGINS = process.env.ALLOWED_ORIGINS
  ? process.env.ALLOWED_ORIGINS.split(',').map(s => s.trim()).filter(Boolean)
  : '*';

const app = express();
const httpServer = createServer(app);
const io = new Server(httpServer, {
  cors: {
    origin: ALLOWED_ORIGINS,
    methods: ['GET', 'POST', 'PUT']
  }
});

// Security headers & middleware
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});

// Lightweight in-memory rate limiter (120 req / min per IP for mutations)
const _rateHits = new Map();
app.use((req, res, next) => {
  if (req.method === 'GET') return next();
  const ip = req.ip || req.socket.remoteAddress || 'unknown';
  const now = Date.now();
  const entry = _rateHits.get(ip) || { count: 0, resetAt: now + 60000 };
  if (now > entry.resetAt) {
    entry.count = 0;
    entry.resetAt = now + 60000;
  }
  entry.count += 1;
  _rateHits.set(ip, entry);
  if (entry.count > 120) {
    return res.status(429).json({ error: 'Rate limit exceeded. Try again shortly.' });
  }
  next();
});

app.use(cors({ origin: ALLOWED_ORIGINS }));
app.use(express.json({ limit: '2mb' }));
setupSwagger(app);

// Database connection
const pool = new Pool({
  user: process.env.POSTGRES_USER || 'aurum_admin',
  password: process.env.POSTGRES_PASSWORD || 'aurum_password',
  host: process.env.POSTGRES_HOST || 'localhost',
  database: process.env.POSTGRES_DB || 'aurum_db',
  port: Number(process.env.POSTGRES_PORT || 5432),
});

let dbConnected = false;
pool.connect((err) => {
  if (err) {
    console.warn('⚠️ PostgreSQL unavailable - Running in graceful fallback mode with in-memory grid.');
    dbConnected = false;
  } else {
    console.log('✅ Connected to PostgreSQL');
    dbConnected = true;
  }
});

pool.on('error', (err) => {
  console.warn('⚠️ PostgreSQL client error:', err.message);
});

// Dynamic in-memory hospital grid (seeded from MOCK_HOSPITALS, replaceable via /api/hospitals/import)
let activeMemoryHospitals = [...MOCK_HOSPITALS];

// All-India District / City Presets for local & government adoption
const INDIA_CITY_PRESETS = [
  { id: 'pune', name: 'Pune, MH', lat: 18.5204, lng: 73.8567, zoom: 12, emergency_number: '108 / 112' },
  { id: 'csn', name: 'Chhatrapati Sambhajinagar, MH', lat: 19.8762, lng: 75.3433, zoom: 12, emergency_number: '108 / 112' },
  { id: 'mumbai', name: 'Mumbai, MH', lat: 19.0760, lng: 72.8777, zoom: 12, emergency_number: '108 / 112' },
  { id: 'delhi', name: 'New Delhi, DL', lat: 28.6139, lng: 77.2090, zoom: 12, emergency_number: '102 / 112' },
  { id: 'bengaluru', name: 'Bengaluru, KA', lat: 12.9716, lng: 77.5946, zoom: 12, emergency_number: '108 / 112' },
  { id: 'hyderabad', name: 'Hyderabad, TS', lat: 17.3850, lng: 78.4867, zoom: 12, emergency_number: '108 / 112' },
  { id: 'chennai', name: 'Chennai, TN', lat: 13.0827, lng: 80.2707, zoom: 12, emergency_number: '108 / 112' },
];

// --- HEALTH & METADATA ---
app.get('/', (req, res) => {
  res.json({
    status: 'ok',
    service: 'AURUM Emergency Response API Hub (Production v2)',
    db_connected: dbConnected,
    osrm_enabled: true,
    auth_enabled: true,
    timestamp: new Date().toISOString()
  });
});

app.get('/health', (req, res) => {
  res.json({ status: 'ok', uptime: process.uptime(), db_connected: dbConnected });
});

// --- AUTHENTICATION & RBAC ---
app.post('/api/auth/login', (req, res) => {
  const { identifier, pin } = req.body || {};
  if (!identifier || !pin) {
    return res.status(400).json({ error: 'identifier and pin are required' });
  }
  const result = authenticateUser(identifier, pin);
  if (!result) {
    return res.status(401).json({ error: 'Invalid unit/operator ID or PIN' });
  }
  res.json(result);
});

app.get('/api/auth/me', requireAuth(), (req, res) => {
  res.json({ user: req.user });
});

// --- CITY PRESETS & OSRM NAVIGATION ---
app.get('/api/cities', (req, res) => {
  res.json(INDIA_CITY_PRESETS);
});

app.get('/api/osrm/route', async (req, res) => {
  const startLat = Number(req.query.start_lat);
  const startLng = Number(req.query.start_lng);
  const endLat = Number(req.query.end_lat);
  const endLng = Number(req.query.end_lng);
  if ([startLat, startLng, endLat, endLng].some(Number.isNaN)) {
    return res.status(400).json({ error: 'start_lat, start_lng, end_lat, end_lng query params are required' });
  }
  const route = await fetchOsrmRoute(startLat, startLng, endLat, endLng);
  res.json(route);
});

// --- HOSPITAL ENDPOINTS ---
app.get('/api/hospitals', async (req, res) => {
  try {
    if (dbConnected) {
      const result = await pool.query('SELECT * FROM hospitals WHERE is_active = true');
      if (result.rows && result.rows.length > 0) return res.json(result.rows);
    }
    res.json(activeMemoryHospitals);
  } catch (error) {
    console.warn('Fallback to in-memory hospitals:', error.message);
    res.json(activeMemoryHospitals);
  }
});

// Fixed Defect D7: parameterized $1 placeholder
app.get('/api/hospitals/:id', async (req, res) => {
  try {
    if (dbConnected) {
      const result = await pool.query('SELECT * FROM hospitals WHERE id = $1', [req.params.id]);
      if (result.rows && result.rows.length > 0) return res.json(result.rows[0]);
    }
    const found = activeMemoryHospitals.find(h => h.id === req.params.id);
    if (found) return res.json(found);
    res.status(404).json({ error: 'Hospital not found' });
  } catch (error) {
    const found = activeMemoryHospitals.find(h => h.id === req.params.id);
    if (found) return res.json(found);
    res.status(500).json({ error: error.message });
  }
});

app.post('/api/hospitals/import', requireAuth(['hospital', 'dispatcher']), (req, res) => {
  const { hospitals } = req.body || {};
  if (!Array.isArray(hospitals) || hospitals.length === 0) {
    return res.status(400).json({ error: 'Provide a non-empty hospitals array' });
  }
  const sanitized = hospitals
    .filter(h => h.name && typeof h.lat === 'number' && typeof h.lng === 'number')
    .map((h, idx) => ({
      id: h.id || `DIST-${idx + 1}`,
      name: String(h.name),
      address: h.address || '',
      lat: Number(h.lat),
      lng: Number(h.lng),
      avail_icu_beds: Number(h.avail_icu_beds ?? 5),
      total_icu_beds: Number(h.total_icu_beds ?? 10),
      avail_gen_beds: Number(h.avail_gen_beds ?? 25),
      total_gen_beds: Number(h.total_gen_beds ?? 50),
      avail_ventilators: Number(h.avail_ventilators ?? 3),
      has_ventilator: Number(h.avail_ventilators ?? 3) > 0,
      has_trauma_centre: Boolean(h.has_trauma_centre),
      has_cath_lab: Boolean(h.has_cath_lab),
      has_neurosurgery: Boolean(h.has_neurosurgery),
      has_cardiac_surgery: Boolean(h.has_cardiac_surgery),
      has_burn_unit: Boolean(h.has_burn_unit),
      has_paediatrics: Boolean(h.has_paediatrics),
      current_load_pct: Number(h.current_load_pct ?? 50),
      is_active: true,
    }));
  if (sanitized.length === 0) {
    return res.status(400).json({ error: 'No valid hospital records with name, lat, lng found' });
  }
  activeMemoryHospitals = sanitized;
  io.emit('hospital:grid_reloaded', { count: sanitized.length });
  res.json({ status: 'imported', count: sanitized.length });
});

app.put('/api/hospitals/:id/resources', requireAuth(['hospital', 'dispatcher']), async (req, res) => {
  const { avail_icu_beds, avail_gen_beds, avail_ventilators, current_load_pct } = req.body || {};
  if ([avail_icu_beds, avail_gen_beds, avail_ventilators].some(v => typeof v !== 'number' || v < 0)) {
    return res.status(400).json({ error: 'Invalid non-negative numeric resource counts required' });
  }
  try {
    if (dbConnected) {
      const result = await pool.query(`
        UPDATE hospitals 
        SET avail_icu_beds = $1, avail_gen_beds = $2, avail_ventilators = $3, current_load_pct = $4, last_updated_at = NOW() 
        WHERE id = $5 RETURNING *
      `, [avail_icu_beds, avail_gen_beds, avail_ventilators, current_load_pct ?? 50, req.params.id]);
      if (result.rows[0]) {
        io.emit('hospital:status_update', result.rows[0]);
        return res.json(result.rows[0]);
      }
    }
    const idx = activeMemoryHospitals.findIndex(h => h.id === req.params.id);
    if (idx !== -1) {
      activeMemoryHospitals[idx] = {
        ...activeMemoryHospitals[idx],
        avail_icu_beds,
        avail_gen_beds,
        avail_ventilators,
        current_load_pct: current_load_pct ?? activeMemoryHospitals[idx].current_load_pct,
        last_updated_at: new Date().toISOString(),
      };
      io.emit('hospital:status_update', activeMemoryHospitals[idx]);
      return res.json(activeMemoryHospitals[idx]);
    }
    res.status(404).json({ error: 'Hospital not found' });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.put('/api/hospitals/:id/specialists', requireAuth(['hospital', 'dispatcher']), async (req, res) => {
  const { specialist_type, on_duty } = req.body || {};
  io.emit('hospital:specialist_update', { hospital_id: req.params.id, specialist_type, on_duty: Boolean(on_duty) });
  res.json({ message: 'Specialist status updated', hospital_id: req.params.id, specialist_type, on_duty: Boolean(on_duty) });
});

// --- PATIENT & VITALS ENDPOINTS ---
app.post('/api/patients', requireAuth(['ambulance', 'hospital', 'dispatcher']), async (req, res) => {
  const { ambulance_id, age, sex, chief_complaint, mechanism_of_injury } = req.body || {};
  if (!chief_complaint) {
    return res.status(400).json({ error: 'chief_complaint is required' });
  }
  const sessionCode = 'P-' + new Date().toISOString().slice(0, 10).replace(/-/g, '') + '-' + Math.floor(Math.random() * 1000);
  try {
    if (dbConnected) {
      const result = await pool.query(`
        INSERT INTO patients (session_code, ambulance_id, age, sex, chief_complaint, mechanism_of_injury) 
        VALUES ($1, $2, $3, $4, $5, $6) RETURNING *
      `, [sessionCode, ambulance_id, age, sex, chief_complaint, mechanism_of_injury]);
      return res.status(201).json(result.rows[0]);
    }
    res.status(201).json({ id: sessionCode, session_code: sessionCode, ambulance_id, age, sex, chief_complaint, mechanism_of_injury });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.post('/api/patients/:id/vitals', requireAuth(['ambulance', 'monitor', 'hospital']), async (req, res) => {
  const { heart_rate, systolic_bp, diastolic_bp, spo2, respiratory_rate, temperature, gcs_score, source } = req.body || {};
  try {
    let row = { patient_id: req.params.id, source: source || 'monitor', heart_rate, systolic_bp, diastolic_bp, spo2, respiratory_rate, temperature, gcs_score, recorded_at: new Date().toISOString() };
    if (dbConnected) {
      const result = await pool.query(`
        INSERT INTO vitals_stream (patient_id, source, heart_rate, systolic_bp, diastolic_bp, spo2, respiratory_rate, temperature, gcs_score)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING *
      `, [req.params.id, source || 'monitor', heart_rate, systolic_bp, diastolic_bp, spo2, respiratory_rate, temperature, gcs_score]);
      row = result.rows[0];
    }
    io.emit('vitals:update', { patient_id: req.params.id, vitals: row });
    res.status(201).json(row);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// --- AMBULANCE ENDPOINTS ---
app.get('/api/ambulances', async (req, res) => {
  try {
    if (dbConnected) {
      const result = await pool.query('SELECT * FROM ambulances');
      if (result.rows && result.rows.length > 0) return res.json(result.rows);
    }
    res.json([MOCK_AMBULANCE]);
  } catch (error) {
    res.json([MOCK_AMBULANCE]);
  }
});

app.put('/api/ambulances/:id/location', requireAuth(['ambulance', 'dispatcher']), async (req, res) => {
  const { lat, lng } = req.body || {};
  if (typeof lat !== 'number' || typeof lng !== 'number') {
    return res.status(400).json({ error: 'Numeric lat and lng required' });
  }
  try {
    if (dbConnected) {
      const result = await pool.query('UPDATE ambulances SET current_lat = $1, current_lng = $2, last_location_update = NOW() WHERE id = $3 RETURNING *', [lat, lng, req.params.id]);
      io.emit('ambulance:location_broadcast', { ambulance_id: req.params.id, lat, lng });
      return res.json(result.rows[0]);
    }
    io.emit('ambulance:location_broadcast', { ambulance_id: req.params.id, lat, lng });
    res.json({ id: req.params.id, current_lat: lat, current_lng: lng });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// --- SIMULATION & PROTECTED INTERNAL BROADCAST ---
app.post('/api/sim/01/start', (req, res) => {
  runSim01(io);
  res.json({ message: 'Simulation 01 Initiated across all tabs (OSRM road routing active)' });
});

app.post('/api/sim/01/stop', (req, res) => {
  stopSim01();
  res.json({ message: 'Simulation 01 Stopped' });
});

// Protected internal webhook for ML Engine only
app.post('/api/internal/broadcast', requireInternalSecret, (req, res) => {
  const { event, payload } = req.body || {};
  if (!event || !payload) {
    return res.status(400).json({ error: 'Missing event or payload' });
  }
  io.emit(event, payload);
  console.log(`📡 Broadcasted internal event [${event}] to connected clients.`);
  res.json({ success: true, relayed: true });
});

// --- WEBSOCKET EVENTS ---
io.on('connection', (socket) => {
  const token = socket.handshake?.auth?.token;
  const user = token ? verifyJwt(token) : null;
  console.log(`⚡ Connected: ${socket.id} (${user ? user.role : 'observer'})`);

  socket.on('ambulance:location', (data) => {
    if (!user || (user.role !== 'ambulance' && user.role !== 'dispatcher')) {
      return; // Ignore unauthenticated location spoofing
    }
    io.emit('ambulance:location_broadcast', data);
  });

  socket.on('disconnect', () => {
    console.log(`🔌 Disconnected: ${socket.id}`);
  });
});

const PORT = process.env.PORT || 3001;
httpServer.listen(PORT, () => {
  console.log(`🚀 Node.js AURUM API Hub (Production v2) running on port ${PORT}`);
});
