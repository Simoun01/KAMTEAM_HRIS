'use strict';
/**
 * The database already records every row change (app.audit_row triggers) and
 * every self-service action. This adds the events that only the web tier can
 * see: sign-ins, sign-outs, refused requests, uploads, exports.
 */
const { adminClient } = require('./supabase');
const { clientIp, userAgent } = require('./http');

async function recordAudit(req, action, { module = null, recordId = null, details = '', changes = null } = {}) {
  try {
    await adminClient().from('audit_logs').insert({
      actor_id: req.auth?.userId || null,
      actor_email: req.auth?.email || 'anonymous',
      actor_role: req.auth?.role || null,
      action,
      module,
      record_id: recordId ? String(recordId) : null,
      details: String(details || '').slice(0, 1000),
      changes,
      ip_address: clientIp(req) || null,
      user_agent: userAgent(req)
    });
  } catch (error) {
    // Losing an audit line must never take the request down with it, but it
    // is itself worth knowing about.
    console.error('[audit] could not write entry:', error.message);
  }
}

async function recordSecurityEvent(req, type, { severity = 'info', detail = {}, actorEmail = null } = {}) {
  try {
    await adminClient().rpc('record_security_event', {
      p_type: type,
      p_severity: severity,
      p_actor_email: actorEmail || req.auth?.email || null,
      p_ip: clientIp(req) || null,
      p_user_agent: userAgent(req),
      p_detail: detail
    });
  } catch (error) {
    console.error('[security] could not write event:', error.message);
  }
}

module.exports = { recordAudit, recordSecurityEvent };
