// Create a real Admin login (or reset an existing account to Admin with a new password).
//   npm run create-admin -- you@company.com
// The password is typed at the prompt (not on the command line, so it is not kept in shell history).
import 'dotenv/config';
import readline from 'node:readline';
import bcrypt from 'bcryptjs';
import prisma from '../src/config/prisma.js';
import { createAuditLog } from '../src/middleware/auditMiddleware.js';

const email = String(process.argv[2] || '').trim().toLowerCase();
if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
  console.error('Usage: npm run create-admin -- you@company.com');
  process.exit(1);
}

// Read a line without echoing it
const askHidden = (question) => new Promise((resolve) => {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  rl._writeToOutput = (s) => { if (s.includes(question)) rl.output.write(s); else rl.output.write(''); };
  rl.question(question, (answer) => { rl.close(); process.stdout.write('\n'); resolve(answer); });
});

const password = process.env.ADMIN_PASSWORD || await askHidden('New password (12+ characters, letters and numbers): ');
if (password.length < 12 || !/[A-Za-z]/.test(password) || !/\d/.test(password)) {
  console.error('Password must be at least 12 characters and contain letters and numbers.');
  process.exit(1);
}
if (!process.env.ADMIN_PASSWORD && password !== await askHidden('Repeat password: ')) {
  console.error('Passwords do not match.');
  process.exit(1);
}

const hashed = await bcrypt.hash(password, parseInt(process.env.BCRYPT_ROUNDS || '12', 10));
const data = { password: hashed, role: 'ADMIN', isActive: true, failedLoginAttempts: 0, lockedUntil: null, mustChangePassword: false, passwordChangedAt: new Date() };
const existing = await prisma.user.findUnique({ where: { email } });
const user = existing
  ? await prisma.user.update({ where: { email }, data })
  : await prisma.user.create({ data: { email, ...data } });
await createAuditLog(null, existing ? 'UPDATE' : 'CREATE', 'users', user.id, existing && { role: existing.role }, { email, role: 'ADMIN', via: 'create-admin script' });
console.log(`${existing ? 'Updated' : 'Created'} Admin login ${email}. Sign in at /admin/login.`);
await prisma.$disconnect();
