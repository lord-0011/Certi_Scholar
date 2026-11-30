import { Schema, model, type InferSchemaType, type HydratedDocument } from 'mongoose';

export const ROLES = ['student', 'verifier', 'scholarship_officer', 'admin'] as const;
export type Role = (typeof ROLES)[number];

const UserSchema = new Schema(
  {
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    // Entered by the person at first sign-in (accounts are created with email and password only).
    name: String,
    role: { type: String, enum: ROLES, required: true },
    passwordHash: { type: String, required: true, select: false },
    active: { type: Boolean, default: true },
    // Bumped on sign-out and password change; a session token issued with an older value is no longer accepted.
    sessionVersion: { type: Number, default: 0 },
    // Unset until the first sign-in, which is how the app knows to send someone to complete their profile.
    lastLoginAt: Date,
    // Applicant profile, self-declared; used as rule facts and shown as such. Gender and state are set once.
    profile: {
      fatherName: String,
      motherName: String,
      gender: { type: String, enum: ['female', 'male', 'other'] },
      state: String,
      phone: String,
    },
  },
  { timestamps: true },
);

export type User = InferSchemaType<typeof UserSchema>;
export type UserDoc = HydratedDocument<User>;
export const UserModel = model('User', UserSchema);
