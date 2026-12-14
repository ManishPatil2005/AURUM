import crypto from 'crypto';

const JWT_SECRET = process.env.JWT_SECRET || 'aurum-gov-ems-dev-secret-change-in-prod';
export const INTERNAL_SECRET = process.env.INTERNAL_SECRET || 'aurum-internal-secret-dev';

// Role-based credential directory (in production, back with PostgreSQL users table + bcrypt)
const DEMO_USERS = [
  { id: 'erc-admin', pin: '1234', role: 'hospital', name: 'Hospital ERC Officer', hospital_id: 'PUN001' },
  { id: 'amb-001', pin: '1081', role: 'ambulance', name: 'Rakesh Patil (AMB-001)', ambulance_id: 'amb-001', call_sign: 'AMB-001' },
  { id: 'amb-002', pin: '1082', role: 'ambulance', name: 'Rajesh Kumar (AMB-002)', ambulance_id: 'amb-002', call_sign: 'AMB-002' },
  { id: 'amb-003', pin: '1083', role: 'ambulance', name: 'Vikram Shinde (AMB-003)', ambulance_id: 'amb-003', call_sign: 'AMB-003' },
  { id: 'monitor-01', pin: '1120', role: 'monitor', name: 'In-Vehicle Telemetry Unit', ambulance_id: 'amb-001' },
  { id: 'gov-dispatch', pin: '9112', role: 'dispatcher', name: 'State 108/112 Command', hospital_id: null },
];

function base64url(input) {
  return Buffer.from(input)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

export function signJwt(payload, expiresInSec = 86400) {
  const header = base64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const now = Math.floor(Date.now() / 1000);
  const body = base64url(JSON.stringify({ ...payload, iat: now, exp: now + expiresInSec }));
  const sig = crypto
    .createHmac('sha256', JWT_SECRET)
    .update(`${header}.${body}`)
    .digest('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
  return `${header}.${body}.${sig}`;
}

export function verifyJwt(token) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [header, body, sig] = parts;
  const expected = crypto
    .createHmac('sha256', JWT_SECRET)
    .update(`${header}.${body}`)
    .digest('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  try {
    const decoded = JSON.parse(Buffer.from(body.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'));
    if (decoded.exp && decoded.exp < Math.floor(Date.now() / 1000)) return null;
    return decoded;
  } catch {
    return null;
  }
}

export function authenticateUser(identifier, pin) {
  const normId = (identifier || '').trim().toLowerCase();
  const normPin = (pin || '').trim();
  const user = DEMO_USERS.find(
    u => (u.id === normId || (u.call_sign && u.call_sign.toLowerCase() === normId)) && u.pin === normPin
  );
  if (!user) return null;
  const token = signJwt({
    sub: user.id,
    role: user.role,
    name: user.name,
    hospital_id: user.hospital_id || null,
    ambulance_id: user.ambulance_id || null,
  });
  return { token, user: { id: user.id, role: user.role, name: user.name, hospital_id: user.hospital_id, ambulance_id: user.ambulance_id } };
}

export function requireAuth(allowedRoles = []) {
  return (req, res, next) => {
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null;
    const claims = verifyJwt(token);
    if (!claims) {
      return res.status(401).json({ error: 'Authentication required (valid Bearer JWT)' });
    }
    if (allowedRoles.length > 0 && !allowedRoles.includes(claims.role) && claims.role !== 'dispatcher') {
      return res.status(403).json({ error: `Forbidden: requires role ${allowedRoles.join(' or ')}` });
    }
    req.user = claims;
    next();
  };
}

export function requireInternalSecret(req, res, next) {
  const provided = req.headers['x-internal-secret'];
  if (provided !== INTERNAL_SECRET) {
    return res.status(403).json({ error: 'Forbidden: invalid internal service secret' });
  }
  next();
}
