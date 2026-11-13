// Usage: node scripts/set-password.js <email> <newPassword> [ROLE]
// Sets a user's password (creating the user if missing) and activates the account.
// Use this to bootstrap or recover ADMIN / HR logins.
import 'dotenv/config';
import bcrypt from 'bcryptjs';
import prisma from '../src/config/prisma.js';

const [email, password, role] = process.argv.slice(2);
if (!email || !password) {
  console.error('Usage: node scripts/set-password.js <email> <newPassword> [ADMIN|HR|MANAGER|EMPLOYEE]');
  process.exit(1);
}
if (password.length < 6) {
  console.error('Password must be at least 6 characters');
  process.exit(1);
}

const hashed = await bcrypt.hash(password, parseInt(process.env.BCRYPT_ROUNDS || '12'));
const data = { password: hashed, isActive: true, failedLoginAttempts: 0, lockedUntil: null, ...(role ? { role: role.toUpperCase() } : {}) };

const user = await prisma.user.upsert({
  where: { email },
  update: data,
  create: { email, role: 'ADMIN', ...data }
});
console.log(`Password set for ${user.email} (role: ${user.role}, active: ${user.isActive})`);
await prisma.$disconnect();
