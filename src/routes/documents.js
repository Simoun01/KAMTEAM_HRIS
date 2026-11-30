'use strict';
/**
 * HR documents. Files live in a private Supabase Storage bucket; nothing is
 * served from a public URL. A download is a short-lived signed URL, issued
 * only after the database has confirmed the caller may see that row.
 */
const express = require('express');
const crypto = require('crypto');
const path = require('path');
const multer = require('multer');
const config = require('../config/env');
const { crudRouter } = require('./_crud');
const schemas = require('../lib/schemas');
const { requireAuth, requirePermission } = require('../middleware/auth');
const { requireUuidParam } = require('../middleware/validate');
const { writeLimiter } = require('../middleware/security');
const { asyncRoute, unwrap } = require('../lib/http');
const { HttpError } = require('../lib/errors');
const { adminClient } = require('../lib/supabase');
const { recordAudit, recordSecurityEvent } = require('../lib/audit');

const ALLOWED = new Map([
  ['application/pdf', '.pdf'],
  ['image/png', '.png'],
  ['image/jpeg', '.jpg'],
  ['image/webp', '.webp'],
  ['application/msword', '.doc'],
  ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', '.docx'],
  ['application/vnd.ms-excel', '.xls'],
  ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', '.xlsx'],
  ['text/plain', '.txt'],
  ['text/csv', '.csv']
]);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: config.security.maxUploadBytes, files: 1, fields: 12 },
  fileFilter(req, file, done) {
    if (!ALLOWED.has(file.mimetype)) {
      return done(new HttpError(400, `That file type is not accepted. Allowed: ${[...ALLOWED.values()].join(', ')}`));
    }
    done(null, true);
  }
});

/** Strips directories and anything but a conservative character set. */
function safeName(original) {
  const base = path.basename(String(original || 'document'));
  const cleaned = base.replace(/[^A-Za-z0-9._ -]/g, '_').replace(/\s+/g, ' ').trim().slice(0, 120);
  return cleaned || 'document';
}

const router = crudRouter({
  table: 'documents',
  module: 'documents',
  schema: schemas.document,
  updateSchema: schemas.document.partial(),
  searchColumns: ['title', 'owner', 'category', 'filename'],
  filters: ['employee_id', 'status', 'category'],
  order: 'created_at',
  employeeFk: 'documents_employee_id_fkey',
  embedEmployee: true
});

// ------------------------------- upload -------------------------------

router.post('/upload', writeLimiter, requireAuth, requirePermission('documents', 'write'),
  upload.single('file'), asyncRoute(async (req, res) => {
    if (!req.file) throw new HttpError(400, 'Attach a file to upload');

    const parsed = schemas.document.safeParse({
      title: req.body.title || safeName(req.file.originalname),
      employee_id: req.body.employee_id || null,
      owner: req.body.owner || 'Company',
      category: req.body.category || 'General',
      status: req.body.status || 'Active',
      expiry_date: req.body.expiry_date || null,
      filename: safeName(req.file.originalname)
    });
    if (!parsed.success) {
      throw new HttpError(400, parsed.error.issues.map(i => `${i.path.join('.')}: ${i.message}`).join('; '));
    }

    const extension = ALLOWED.get(req.file.mimetype);
    const folder = parsed.data.employee_id ? `employees/${parsed.data.employee_id}` : 'company';
    const objectKey = `${folder}/${crypto.randomUUID()}${extension}`;

    // The service role writes the object; the row that points at it is
    // written with the user's token, so RLS still decides whether they may
    // create a document at all.
    const uploadResult = await adminClient().storage
      .from(config.supabase.documentsBucket)
      .upload(objectKey, req.file.buffer, { contentType: req.file.mimetype, upsert: false });
    if (uploadResult.error) throw new HttpError(502, `Upload failed: ${uploadResult.error.message}`);

    try {
      const row = unwrap(
        await req.auth.db.from('documents').insert({
          ...parsed.data,
          storage_path: objectKey,
          mime_type: req.file.mimetype,
          file_size: req.file.size,
          checksum: crypto.createHash('sha256').update(req.file.buffer).digest('hex')
        }).select('*').single(),
        'Could not save the document record'
      );
      await recordAudit(req, 'DOCUMENT_UPLOADED', {
        module: 'documents', recordId: row.id, details: `${row.filename} (${req.file.size} bytes)`
      });
      res.status(201).json({ data: row });
    } catch (error) {
      // No orphaned objects: if the row cannot be written, the file goes too.
      await adminClient().storage.from(config.supabase.documentsBucket).remove([objectKey]).catch(() => {});
      throw error;
    }
  }));

// ------------------------------ download ------------------------------

router.get('/:id([0-9a-fA-F-]{36})/download', requireAuth, requireUuidParam(), asyncRoute(async (req, res) => {
  // Read with the user's token: if they may not see this row, there is
  // nothing to sign.
  const row = unwrap(
    await req.auth.db.from('documents').select('id, title, filename, storage_path, mime_type, status')
      .eq('id', req.params.id).maybeSingle(),
    'Could not load that document'
  );
  if (!row) {
    await recordSecurityEvent(req, 'document_access_denied', {
      severity: 'low', detail: { document_id: req.params.id }
    });
    throw new HttpError(404, 'Document not found, or you may not view it');
  }
  if (!row.storage_path) throw new HttpError(404, 'This record has no uploaded file');

  const signed = await adminClient().storage
    .from(config.supabase.documentsBucket)
    .createSignedUrl(row.storage_path, config.security.signedUrlSeconds, {
      download: row.filename || row.title
    });
  if (signed.error) throw new HttpError(502, `Could not prepare the download: ${signed.error.message}`);

  await recordAudit(req, 'DOCUMENT_DOWNLOADED', { module: 'documents', recordId: row.id, details: row.title });
  res.json({
    data: {
      url: signed.data.signedUrl,
      expires_in_seconds: config.security.signedUrlSeconds,
      filename: row.filename || row.title
    }
  });
}));

module.exports = router;
