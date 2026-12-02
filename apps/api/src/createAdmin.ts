/**
 * Creates the first administrator on an install without demo accounts (production).
 * Usage: ADMIN_EMAIL=you@college.edu ADMIN_PASSWORD='…' node dist/createAdmin.js
 * The password is read from the environment, not the command line, so it does not land in shell history or `ps`.
 * Refuses to run if the email already exists; does nothing else.
 */
import mongoose from 'mongoose';
import { z } from 'zod';
import { config } from './config.js';
import { hashPassword } from './lib/crypto.js';
import { UserModel } from './models/user.js';

const input = z
  .object({ ADMIN_EMAIL: z.string().email(), ADMIN_PASSWORD: z.string().min(12, 'ADMIN_PASSWORD needs at least 12 characters') })
  .safeParse(process.env);
if (!input.success) {
  console.error(input.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('\n'));
  process.exit(1);
}

await mongoose.connect(config().MONGO_URL);
const email = input.data.ADMIN_EMAIL.toLowerCase();
if (await UserModel.exists({ email })) {
  console.error(`An account with ${email} already exists; nothing changed.`);
  await mongoose.disconnect();
  process.exit(1);
}
await UserModel.create({ email, role: 'admin', passwordHash: hashPassword(input.data.ADMIN_PASSWORD) });
console.log(`Administrator ${email} created. Sign in and add your name on the profile page.`);
await mongoose.disconnect();
