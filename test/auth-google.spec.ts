import { afterEach, describe, expect, it, vi } from 'vitest';
import axios from 'axios';
import bcrypt from 'bcrypt';
import { AuthService } from '../src/auth/auth.service.js';

const claims = {
  aud: '194931445554-lk6nnuelqbb8jtgapq8so9a4vdtjd5g3.apps.googleusercontent.com',
  iss: 'https://accounts.google.com',
  email: 'Owner@Gmail.com',
  email_verified: 'true',
  given_name: 'Ramesh',
  family_name: 'Patel',
};

function setup(existing?: Record<string, any>, distributor?: Record<string, any>) {
  const persisted: any[] = [];
  const em = {
    flush: vi.fn(async () => undefined),
    persist: vi.fn((items: any[]) => persisted.push(...items)),
    create: vi.fn((_e: unknown, data: any) => data),
  };
  const users = {
    findOne: vi.fn(async (where: any) => (where.email && existing?.email === where.email ? existing : null)),
    create: vi.fn((data: any) => data),
    getEntityManager: () => em,
  };
  const distributors = {
    findOne: vi.fn(async () => distributor ?? null),
    create: vi.fn((data: any) => data),
  };
  // Signs as plain JSON so verify can read it back, like a real JWT would.
  const jwt = {
    sign: vi.fn((p: any) => (p.purpose ? JSON.stringify(p) : 'signed.jwt.token')),
    verify: vi.fn((t: string) => JSON.parse(t)),
  };
  const auth = new AuthService(users as any, distributors as any, jwt as any, {} as any);
  return { auth, persisted, em };
}

const form = { firstName: 'Ramesh', lastName: 'Patel', dairyName: 'Shree Dairy', phoneNumber: '98765 43210' };

describe('Google sign-in', () => {
  afterEach(() => vi.restoreAllMocks());

  it('creates nothing on first sign-in: setup token only, account made when the setup page is submitted', async () => {
    vi.spyOn(axios, 'get').mockResolvedValue({ data: claims });
    const { auth, persisted } = setup();
    const res: any = await auth.googleLogin('id-token');
    expect(res.needsSetup).toBe(true);
    expect(res.accessToken).toBeUndefined();
    expect(res.user).toEqual({ email: 'owner@gmail.com', firstName: 'Ramesh', lastName: 'Patel' });
    expect(persisted).toHaveLength(0);

    const done = await auth.completeGoogleSignup({ ...form, setupToken: res.setupToken });
    expect(done.accessToken).toBe('signed.jwt.token');
    expect(done.user.dairyName).toBe('Shree Dairy');
    expect(persisted).toHaveLength(3); // user, distributor, trial plan
    expect(persisted[0]).toMatchObject({ email: 'owner@gmail.com', emailVerified: true, authProvider: 'google', phoneNumber: '+919876543210' });
  });

  it('refuses a setup token that is not one', async () => {
    const { auth } = setup();
    await expect(auth.completeGoogleSignup({ ...form, setupToken: JSON.stringify({ sub: 'u1' }) })).rejects.toThrow('Sign-in expired');
    await expect(auth.completeGoogleSignup({ ...form, setupToken: 'garbage' })).rejects.toThrow('Sign-in expired');
  });

  it('never makes a second account when the setup is submitted again', async () => {
    const user: any = { uid: 'u1', email: 'owner@gmail.com', authProvider: 'google' };
    const { auth, persisted } = setup(user, { did: 'd1', dairyName: 'Shree Dairy', isActive: true });
    const token = JSON.stringify({ purpose: 'google-setup', email: 'owner@gmail.com' });
    const res = await auth.completeGoogleSignup({ ...form, setupToken: token });
    expect(res.user.id).toBe('u1');
    expect(persisted).toHaveLength(0);
  });

  it('asks an older half-made Google account for setup until it has a mobile number', async () => {
    vi.spyOn(axios, 'get').mockResolvedValue({ data: claims });
    const user: any = { uid: 'u1', email: 'owner@gmail.com', emailVerified: true, authProvider: 'google' };
    const { auth } = setup(user, { did: 'd1', dairyName: 'Shree Dairy', isActive: true });
    const res = await auth.googleLogin('id-token');
    expect(res.user!.dairyName).toBe('Shree Dairy');
    expect(res.needsSetup).toBe(true);
    user.phoneNumber = '+919876543210';
    expect((await auth.googleLogin('id-token')).needsSetup).toBe(false);
  });

  it('signs in a verified email/password account and keeps its password', async () => {
    vi.spyOn(axios, 'get').mockResolvedValue({ data: claims });
    const user: any = { uid: 'u1', email: 'owner@gmail.com', emailVerified: true, authProvider: 'email', passwordHash: 'kept', phoneNumber: '+919876543210' };
    const { auth } = setup(user, { did: 'd1', dairyName: 'D', isActive: true });
    const res = await auth.googleLogin('t');
    expect(res.accessToken).toBe('signed.jwt.token');
    expect(user.passwordHash).toBe('kept');
    expect(user.authProvider).toBe('email+google');
  });

  it('gives an unverified email/password account to the Google owner and voids the old password', async () => {
    vi.spyOn(axios, 'get').mockResolvedValue({ data: claims });
    const user: any = { uid: 'u1', email: 'owner@gmail.com', emailVerified: false, authProvider: 'email', passwordHash: 'kept', verificationCodeHash: 'h' };
    const { auth } = setup(user, { did: 'd1', dairyName: 'D', isActive: true });
    await auth.googleLogin('t');
    expect(user.emailVerified).toBe(true);
    expect(user.passwordHash).not.toBe('kept');
    expect(user.verificationCodeHash).toBeUndefined();
    expect(user.authProvider).toBe('google');
  });

  it('tells a Google account that tries a password to use Continue with Google', async () => {
    const user: any = { uid: 'u1', email: 'owner@gmail.com', emailVerified: true, authProvider: 'google', passwordHash: await bcrypt.hash('x', 4) };
    const { auth } = setup(user);
    await expect(auth.login({ email: 'owner@gmail.com', password: 'guess1!' } as any)).rejects.toThrow('This account uses Google sign-in');
    user.authProvider = 'email';
    await expect(auth.login({ email: 'owner@gmail.com', password: 'guess1!' } as any)).rejects.toThrow('Invalid credentials');
  });

  it('rejects a token made for another app or with an unverified email', async () => {
    const { auth } = setup();
    vi.spyOn(axios, 'get').mockResolvedValue({ data: { ...claims, aud: 'other-app' } });
    await expect(auth.googleLogin('t')).rejects.toThrow('Google sign-in failed');
    vi.spyOn(axios, 'get').mockResolvedValue({ data: { ...claims, email_verified: 'false' } });
    await expect(auth.googleLogin('t')).rejects.toThrow('Google sign-in failed');
    vi.spyOn(axios, 'get').mockRejectedValue(new Error('400 invalid_token'));
    await expect(auth.googleLogin('t')).rejects.toThrow('Google sign-in failed');
  });

  it('refuses a deactivated account', async () => {
    vi.spyOn(axios, 'get').mockResolvedValue({ data: claims });
    const { auth } = setup({ uid: 'u1', email: 'owner@gmail.com', emailVerified: true, authProvider: 'google' }, { did: 'd1', isActive: false });
    await expect(auth.googleLogin('t')).rejects.toThrow('deactivated');
  });
});
