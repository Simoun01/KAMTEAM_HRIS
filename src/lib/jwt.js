'use strict';
/**
 * Local verification of Supabase access tokens.
 *
 * With SUPABASE_JWT_SECRET set (Project settings -> API -> JWT secret) every
 * request is verified in-process with a constant-time signature check. Without
 * it the caller falls back to the Auth API, which is correct but adds a network
 * round trip per request.
 */
const crypto = require('crypto');

function decodeSegment(segment) {
  return JSON.parse(Buffer.from(segment.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'));
}

/** Reads the claims without checking the signature. Never use for access decisions. */
function decode(token) {
  const parts = String(token || '').split('.');
  if (parts.length !== 3) return null;
  try { return decodeSegment(parts[1]); } catch { return null; }
}

/**
 * @returns {{claims: object}|{error: 'malformed'|'signature'|'expired'|'algorithm'}}
 */
function verifyHS256(token, secret) {
  const parts = String(token || '').split('.');
  if (parts.length !== 3) return { error: 'malformed' };
  const [headerB64, payloadB64, signatureB64] = parts;
  let header;
  try { header = decodeSegment(headerB64); } catch { return { error: 'malformed' }; }
  if (header.alg !== 'HS256') return { error: 'algorithm' };

  const expected = crypto.createHmac('sha256', secret).update(`${headerB64}.${payloadB64}`).digest();
  const actual = Buffer.from(signatureB64.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
  if (expected.length !== actual.length || !crypto.timingSafeEqual(expected, actual)) {
    return { error: 'signature' };
  }
  let claims;
  try { claims = decodeSegment(payloadB64); } catch { return { error: 'malformed' }; }
  const now = Math.floor(Date.now() / 1000);
  if (Number(claims.exp || 0) <= now) return { error: 'expired' };
  if (Number(claims.nbf || 0) > now + 5) return { error: 'expired' };
  return { claims };
}

const expiresAt = token => Number(decode(token)?.exp || 0) * 1000;
const secondsUntilExpiry = token => Math.max(0, Math.floor((expiresAt(token) - Date.now()) / 1000));

module.exports = { decode, verifyHS256, expiresAt, secondsUntilExpiry };
