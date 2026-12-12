import { afterEach, describe, expect, it, vi } from 'vitest';
import axios from 'axios';
import bcrypt from 'bcrypt';
import { AuthService } from '../src/auth/auth.service.js';

function setup(user: Record<string, any>) {
  const em = { flush: vi.fn(async () => undefined) };
  const users = {
    findOne: vi.fn(async (where: any) =>
      where.uid === user.uid || where.email === user.email ? user : null,
    ),
    getEntityManager: () => em,
  };
  const distributors = {
    findOne: vi.fn(async () => ({ did: 'd1', dairyName: 'Shree Dairy', isActive: true })),
  };
  const jwt = { sign: vi.fn(() => 'signed.jwt.token') };
  return { auth: new AuthService(users as any, distributors as any, jwt as any, {} as any), em };
}

describe('Delete account (soft)', () => {
  afterEach(() => vi.restoreAllMocks());

  it('marks the account deleted, and signing in with the password restores it', async () => {
    const user: any = {
      uid: 'u1',
      email: 'owner@gmail.com',
      passwordHash: await bcrypt.hash('secret12', 4),
      emailVerified: true,
      isActive: true,
      authProvider: 'email',
    };
    const { auth, em } = setup(user);

    await auth.deleteAccount('u1');
    expect(user.deletedAt).toBeInstanceOf(Date);
    expect(em.flush).toHaveBeenCalled();

    const res: any = await auth.login({ email: 'owner@gmail.com', password: 'secret12' } as any);
    expect(res.accessToken).toBe('signed.jwt.token');
    expect(res.restored).toBe(true);
    expect(user.deletedAt).toBeUndefined();

    const again: any = await auth.login({ email: 'owner@gmail.com', password: 'secret12' } as any);
    expect(again.restored).toBe(false);
  });

  it('Google sign-in restores a deleted account too', async () => {
    vi.spyOn(axios, 'get').mockResolvedValue({
      data: {
        aud: '194931445554-lk6nnuelqbb8jtgapq8so9a4vdtjd5g3.apps.googleusercontent.com',
        iss: 'https://accounts.google.com',
        email: 'owner@gmail.com',
        email_verified: 'true',
      },
    });
    const user: any = {
      uid: 'u1',
      email: 'owner@gmail.com',
      emailVerified: true,
      isActive: true,
      authProvider: 'google',
      phoneNumber: '+919876543210',
      deletedAt: new Date(),
    };
    const { auth } = setup(user);
    const res: any = await auth.googleLogin('id-token');
    expect(res.restored).toBe(true);
    expect(user.deletedAt).toBeUndefined();
  });
});
