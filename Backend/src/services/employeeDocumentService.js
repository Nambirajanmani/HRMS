// src/services/employeeDocumentService.js
//
// Private storage for employee documents (ID proof, offer letter, certificates...).
// Files live outside any public/static folder and are only served through an
// authenticated download route. Stored names are random; the original name is kept in the DB.
import path from 'path';
import { promises as fs, createReadStream } from 'fs';
import { randomUUID } from 'crypto';
import { fileURLToPath } from 'url';
import multer from 'multer';
import { z } from 'zod';
import prisma from '../config/prisma.js';
import { NotFoundError, ValidationError } from '../utils/errors.js';
import { createAuditLog } from '../middleware/auditMiddleware.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// Override with DOCUMENT_STORAGE_DIR (e.g. a backed-up disk in production, a temp folder in tests)
export const STORAGE_ROOT = process.env.DOCUMENT_STORAGE_DIR
  ? path.resolve(process.env.DOCUMENT_STORAGE_DIR)
  : path.resolve(__dirname, '../../storage/employee-documents');
export const MAX_FILE_BYTES = 10 * 1024 * 1024;

// Extension -> expected MIME and a check of the file's first bytes ("magic number")
const ALLOWED = {
  '.pdf': { mime: 'application/pdf', sniff: (b) => b.slice(0, 4).toString('latin1') === '%PDF' },
  '.png': { mime: 'image/png', sniff: (b) => b[0] === 0x89 && b.slice(1, 4).toString('latin1') === 'PNG' },
  '.jpg': { mime: 'image/jpeg', sniff: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  '.jpeg': { mime: 'image/jpeg', sniff: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  '.docx': {
    mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    sniff: (b) => b[0] === 0x50 && b[1] === 0x4b, // zip container
  },
  '.doc': { mime: 'application/msword', sniff: (b) => b.slice(0, 4).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0])) },
};
export const ALLOWED_EXTENSIONS = Object.keys(ALLOWED);

// Shared check for any upload (also used for candidate resumes): allowed extension and matching content
export const checkUploadedFile = (file) => {
  if (!file) throw new ValidationError('Choose a file to upload', null, 'NO_FILE');
  const ext = path.extname(file.originalname || '').toLowerCase();
  const rule = ALLOWED[ext];
  if (!rule) throw new ValidationError(`File type not allowed. Use: ${ALLOWED_EXTENSIONS.join(', ')}`, null, 'FILE_TYPE');
  if (!file.buffer?.length) throw new ValidationError('The file is empty', null, 'EMPTY_FILE');
  if (!rule.sniff(file.buffer)) throw new ValidationError(`The file content does not match a ${ext} file`, null, 'FILE_CONTENT_MISMATCH');
  return { ext, mime: rule.mime };
};

export const DOCUMENT_TYPES = [
  'ID_CARD', 'PASSPORT', 'DRIVING_LICENSE', 'RESUME', 'EDUCATION_CERTIFICATE',
  'EXPERIENCE_LETTER', 'CONTRACT', 'BANK_STATEMENT', 'SALARY_SLIP', 'POLICY', 'OTHER',
];

// Keep the upload in memory (max 10 MB) so it can be validated before anything touches disk
export const uploadMiddleware = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_FILE_BYTES, files: 1 },
}).single('file');

// Turn multer's errors into normal validation errors
export const handleUpload = (req, res, next) => uploadMiddleware(req, res, (err) => {
  if (!err) return next();
  if (err.code === 'LIMIT_FILE_SIZE') return next(new ValidationError('File is larger than 10 MB', null, 'FILE_TOO_LARGE'));
  return next(new ValidationError(err.message || 'Upload failed', null, 'UPLOAD_FAILED'));
});

const metaSchema = z.object({
  title: z.string().trim().min(1, 'Title is required').max(150),
  documentType: z.enum(DOCUMENT_TYPES).default('OTHER'),
  description: z.string().trim().max(500).optional(),
  expiresAt: z.preprocess(
    (v) => (v ? v : undefined),
    z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Expiry must be YYYY-MM-DD').transform((v) => new Date(`${v}T00:00:00.000Z`)).optional()
  ),
  isConfidential: z.preprocess((v) => v === true || v === 'true', z.boolean()).default(false),
});

export const safeDisplayName = (name) => path.basename(String(name || 'document')).replace(/[^\w.\- ()]/g, '_').slice(0, 150);

const storedPath = (doc) => {
  // Never trust the DB path blindly: it must resolve inside STORAGE_ROOT
  const full = path.resolve(STORAGE_ROOT, doc.filePath);
  if (!full.startsWith(STORAGE_ROOT + path.sep)) throw new NotFoundError('Document file not found');
  return full;
};

export const listDocuments = async (employeeId) => prisma.document.findMany({
  where: { employeeId },
  select: {
    id: true, title: true, description: true, documentType: true, fileName: true, fileSize: true,
    mimeType: true, expiresAt: true, isConfidential: true, createdAt: true,
  },
  orderBy: { createdAt: 'desc' },
});

export const uploadDocument = async (employeeId, file, body, req) => {
  const employee = await prisma.employee.findUnique({ where: { id: employeeId }, select: { id: true, employeeId: true } });
  if (!employee) throw new NotFoundError('Employee not found');
  if (!file) throw new ValidationError('Choose a file to upload', null, 'NO_FILE');

  const meta = metaSchema.safeParse(body || {});
  if (!meta.success) throw new ValidationError(meta.error.errors[0].message, null, 'VALIDATION_FAILED');

  const ext = path.extname(file.originalname || '').toLowerCase();
  const rule = ALLOWED[ext];
  if (!rule) throw new ValidationError(`File type not allowed. Use: ${ALLOWED_EXTENSIONS.join(', ')}`, null, 'FILE_TYPE');
  if (!file.buffer?.length) throw new ValidationError('The file is empty', null, 'EMPTY_FILE');
  if (!rule.sniff(file.buffer)) {
    throw new ValidationError(`The file content does not match a ${ext} file`, null, 'FILE_CONTENT_MISMATCH');
  }

  const relative = path.join(employee.id, `${randomUUID()}${ext}`);
  const full = path.resolve(STORAGE_ROOT, relative);
  await fs.mkdir(path.dirname(full), { recursive: true });
  await fs.writeFile(full, file.buffer, { flag: 'wx' });

  try {
    const doc = await prisma.document.create({
      data: {
        employeeId: employee.id,
        uploadedById: req.user.employee?.id || null,
        title: meta.data.title,
        description: meta.data.description,
        documentType: meta.data.documentType,
        expiresAt: meta.data.expiresAt,
        isConfidential: meta.data.isConfidential,
        fileName: safeDisplayName(file.originalname),
        filePath: relative,
        fileSize: file.size,
        mimeType: rule.mime,
      },
    });
    await createAuditLog(req.user.id, 'CREATE', 'documents', doc.id, null,
      { employee: employee.employeeId, title: doc.title, type: doc.documentType, fileName: doc.fileName, size: doc.fileSize }, req);
    return doc;
  } catch (err) {
    await fs.unlink(full).catch(() => {});
    throw err;
  }
};

export const getDocumentForDownload = async (employeeId, docId) => {
  const doc = await prisma.document.findFirst({ where: { id: docId, employeeId } });
  if (!doc) throw new NotFoundError('Document not found');
  const full = storedPath(doc);
  try {
    await fs.access(full);
  } catch {
    throw new NotFoundError('The stored file is missing');
  }
  return { doc, stream: createReadStream(full) };
};

export const deleteDocument = async (employeeId, docId, req) => {
  const doc = await prisma.document.findFirst({ where: { id: docId, employeeId } });
  if (!doc) throw new NotFoundError('Document not found');
  await prisma.document.delete({ where: { id: doc.id } });
  await fs.unlink(storedPath(doc)).catch(() => {}); // record is gone either way
  await createAuditLog(req.user.id, 'DELETE', 'documents', doc.id,
    { title: doc.title, type: doc.documentType, fileName: doc.fileName }, null, req);
};
