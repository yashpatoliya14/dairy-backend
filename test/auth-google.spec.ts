import { afterEach, describe, expect, it, vi } from 'vitest';
import axios from 'axios';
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
    findOne: vi.fn(async () => existing ?? null),
    create: vi.fn((data: any) => data),
    getEntityManager: () => em,
  };
  const distributors = {
    findOne: vi.fn(async () => distributor ?? null),
    create: vi.fn((data: any) => data),
  };
  const jwt = { sign: vi.fn(() => 'signed.jwt.token') };
  const auth = new AuthService(users as any, distributors as any, jwt as any, {} as any);
  return { auth, persisted, em };
}

describe('Google sign-in', () => {
  afterEach(() => vi.restoreAllMocks());

  it('creates a verified account with a dairy and trial on first sign-in', async () => {
    vi.spyOn(axios, 'get').mockResolvedValue({ data: claims });
    const { auth, persisted } = setup();
    const res = await auth.googleLogin('id-token');
    expect(res.accessToken).toBe('signed.jwt.token');
    expect(res.user.email).toBe('owner@gmail.com');
    expect(res.user.dairyName).toBe('Ramesh Dairy');
    expect([res.user.firstName, res.user.lastName]).toEqual(['Ramesh', 'Patel']);
    expect(persisted).toHaveLength(3); // user, distributor, trial plan
    expect(persisted[0].emailVerified).toBe(true);
    expect(persisted[0].authProvider).toBe('google');
    expect(res.needsSetup).toBe(true);
  });

  it('signs in an existing Google account and asks for setup until it has a mobile number', async () => {
    vi.spyOn(axios, 'get').mockResolvedValue({ data: claims });
    const user: any = { uid: 'u1', email: 'owner@gmail.com', emailVerified: true, authProvider: 'google' };
    const { auth } = setup(user, { did: 'd1', dairyName: 'Shree Dairy', isActive: true });
    const res = await auth.googleLogin('id-token');
    expect(res.user.dairyName).toBe('Shree Dairy');
    expect(res.needsSetup).toBe(true);
    user.phoneNumber = '+919876543210';
    expect((await auth.googleLogin('id-token')).needsSetup).toBe(false);
  });

  it('refuses an email registered with the signup form, verified or not', async () => {
    vi.spyOn(axios, 'get').mockResolvedValue({ data: claims });
    for (const emailVerified of [true, false]) {
      const user = { uid: 'u1', email: 'owner@gmail.com', emailVerified, authProvider: 'email', passwordHash: 'kept' };
      const { auth } = setup(user, { did: 'd1', isActive: true });
      await expect(auth.googleLogin('t')).rejects.toThrow('Email is already registered');
      expect(user.passwordHash).toBe('kept');
    }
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
    const { auth } = setup({ uid: 'u1', emailVerified: true, authProvider: 'google' }, { did: 'd1', isActive: false });
    await expect(auth.googleLogin('t')).rejects.toThrow('deactivated');
  });
});
