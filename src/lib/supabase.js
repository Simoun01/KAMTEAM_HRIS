'use strict';
/**
 * Three ways into Supabase, used deliberately:
 *
 *  authClient()      anon key, no session persistence. Sign-in and refresh only.
 *  userClient(token) the signed-in user's access token. Every read and write
 *                    made on a user's behalf goes through this, so row level
 *                    security decides what they may touch.
 *  adminClient()     service-role key, which bypasses RLS. Reserved for jobs no
 *                    user may do in their own right: creating accounts, the
 *                    login throttle, signing document URLs, writing the trail.
 */
const { createClient } = require('@supabase/supabase-js');
const config = require('../config/env');

const common = {
  auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  global: { headers: { 'x-application-name': config.appName } }
};

let adminSingleton = null;
let authSingleton = null;

function authClient() {
  if (!authSingleton) {
    authSingleton = createClient(config.supabase.url, config.supabase.anonKey, common);
  }
  return authSingleton;
}

function adminClient() {
  if (!adminSingleton) {
    adminSingleton = createClient(config.supabase.url, config.supabase.serviceRoleKey, common);
  }
  return adminSingleton;
}

function userClient(accessToken) {
  if (!accessToken) throw new Error('userClient requires an access token');
  return createClient(config.supabase.url, config.supabase.anonKey, {
    ...common,
    global: {
      headers: {
        ...common.global.headers,
        Authorization: `Bearer ${accessToken}`
      }
    }
  });
}

module.exports = { authClient, adminClient, userClient };
