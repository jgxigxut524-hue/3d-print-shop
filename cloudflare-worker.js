// Voxelora Cloudflare Worker - private R2 uploads using Firebase ID-token verification.
// Required R2 binding: VOXELORA_BUCKET -> your private R2 bucket.
// Required Worker variable: OWNER_UID -> same Firebase UID configured in app.js.

const FIREBASE_PROJECT_ID = 'voxelora-123fc';
const MAX_MODEL_BYTES = 25 * 1024 * 1024;
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const ALLOWED_MODEL_EXTENSIONS = new Set(['stl', 'obj', '3mf']);
const ALLOWED_IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const JWKS_URL = 'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';
let jwksCache = null;
let jwksFetchedAt = 0;

function response(data, status = 200, extraHeaders = {}) {
  return new Response(typeof data === 'string' ? data : JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': typeof data === 'string' ? 'text/plain; charset=utf-8' : 'application/json; charset=utf-8',
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Authorization, Content-Type',
      'Vary': 'Origin',
      'X-Content-Type-Options': 'nosniff',
      ...extraHeaders
    }
  });
}

function decodeBase64Url(value) {
  const padded = value.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - value.length % 4) % 4);
  return Uint8Array.from(atob(padded), c => c.charCodeAt(0));
}

function decodeJsonPart(value) {
  return JSON.parse(new TextDecoder().decode(decodeBase64Url(value)));
}

async function getFirebaseKeys() {
  if (jwksCache && Date.now() - jwksFetchedAt < 60 * 60 * 1000) return jwksCache;
  const res = await fetch(JWKS_URL);
  if (!res.ok) throw new Error('Firebase public keys fetch nahi ho payi');
  jwksCache = await res.json();
  jwksFetchedAt = Date.now();
  return jwksCache;
}

async function verifyFirebaseToken(request) {
  const authHeader = request.headers.get('Authorization') || '';
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  if (!match) throw new Error('Login token missing hai');
  const token = match[1];
  const parts = token.split('.');
  if (parts.length !== 3) throw new Error('Invalid login token');
  const header = decodeJsonPart(parts[0]);
  const claims = decodeJsonPart(parts[1]);
  if (header.alg !== 'RS256' || !header.kid) throw new Error('Invalid token algorithm');
  const keys = await getFirebaseKeys();
  const jwk = (keys.keys || []).find(key => key.kid === header.kid);
  if (!jwk) throw new Error('Firebase signing key nahi mili');
  const publicKey = await crypto.subtle.importKey('jwk', jwk, {
    name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256'
  }, false, ['verify']);
  const signingInput = new TextEncoder().encode(`${parts[0]}.${parts[1]}`);
  const signature = decodeBase64Url(parts[2]);
  const valid = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', publicKey, signature, signingInput);
  const now = Math.floor(Date.now() / 1000);
  if (!valid || claims.aud !== FIREBASE_PROJECT_ID || claims.iss !== `https://securetoken.google.com/${FIREBASE_PROJECT_ID}` ||
      !claims.sub || claims.sub.length > 128 || !claims.exp || claims.exp <= now ||
      !claims.iat || claims.iat > now + 300 || !claims.auth_time || claims.auth_time > now + 300) {
    throw new Error('Login token invalid ya expire ho gaya hai');
  }
  return claims;
}

function safeKey(key) {
  return typeof key === 'string' && key.length <= 500 &&
    !key.startsWith('/') && !key.includes('..') && /^[a-z0-9-]+\/[a-zA-Z0-9._-]+$/.test(key);
}

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') return response('', 204);
    if (!env.VOXELORA_BUCKET) return response({ error: 'R2 binding VOXELORA_BUCKET configure nahi hai' }, 500);

    try {
      if (request.method === 'POST') {
        const claims = await verifyFirebaseToken(request);
        const form = await request.formData();
        const file = form.get('file');
        const folder = form.get('folder');
        if (!(file instanceof File)) return response({ error: 'File missing hai' }, 400);
        if (!['products', 'payments', 'custom'].includes(folder)) return response({ error: 'Invalid upload category' }, 400);

        if (folder === 'products' && claims.sub !== env.OWNER_UID) {
          return response({ error: 'Product upload sirf owner kar sakta hai' }, 403);
        }

        const originalName = file.name || 'upload';
        const ext = (originalName.split('.').pop() || '').toLowerCase();
        let maxBytes;
        let contentType;
        if (folder === 'products' || folder === 'custom') {
          if (!ALLOWED_MODEL_EXTENSIONS.has(ext)) return response({ error: 'Sirf STL, OBJ, 3MF files allowed hain' }, 415);
          maxBytes = MAX_MODEL_BYTES;
          contentType = 'application/octet-stream';
        } else {
          if (!ALLOWED_IMAGE_TYPES.has((file.type || '').toLowerCase())) return response({ error: 'Payment ke liye JPG, PNG ya WEBP image allowed hai' }, 415);
          maxBytes = MAX_IMAGE_BYTES;
          contentType = file.type.toLowerCase();
        }
        if (file.size <= 0 || file.size > maxBytes) return response({ error: `File size limit ${Math.floor(maxBytes / 1024 / 1024)} MB hai` }, 413);

        const key = `${folder}/${claims.sub}/${crypto.randomUUID()}.${ext}`;
        await env.VOXELORA_BUCKET.put(key, file.stream(), {
          httpMetadata: { contentType, cacheControl: folder === 'products' ? 'public, max-age=3600' : 'private, no-store' },
          customMetadata: { ownerUid: claims.sub, originalName: originalName.slice(0, 160) }
        });
        return response({ key, size: file.size, fileType: ext });
      }

      if (request.method === 'GET') {
        const key = new URL(request.url).searchParams.get('key');
        if (!safeKey(key)) return response({ error: 'Invalid file key' }, 400);
        const isPublicProduct = key.startsWith('products/');
        if (!isPublicProduct) {
          const claims = await verifyFirebaseToken(request);
          if (claims.sub !== env.OWNER_UID) return response({ error: 'Private file sirf owner dekh sakta hai' }, 403);
        }
        const object = await env.VOXELORA_BUCKET.get(key);
        if (!object) return response({ error: 'File nahi mili' }, 404);
        const headers = new Headers();
        object.writeHttpMetadata(headers);
        headers.set('Cache-Control', isPublicProduct ? 'public, max-age=3600' : 'private, no-store');
        headers.set('X-Content-Type-Options', 'nosniff');
        headers.set('Access-Control-Allow-Origin', '*');
        headers.set('Access-Control-Expose-Headers', 'Content-Type, Content-Length');
        return new Response(object.body, { headers });
      }

      return response({ error: 'Method not allowed' }, 405);
    } catch (error) {
      const message = error && error.message ? error.message : 'Request fail hua';
      const status = /token|login/i.test(message) ? 401 : 500;
      return response({ error: message }, status);
    }
  }
};
