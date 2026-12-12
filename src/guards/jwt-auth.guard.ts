// Guard for signed-in distributor routes.
import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { InjectRepository } from '@mikro-orm/nestjs';
import { EntityRepository } from '@mikro-orm/postgresql';
import type { FilterQuery } from '@mikro-orm/core';
import type { Request } from 'express';
import type { AuthenticatedUser } from '../auth/auth.types.js';
import { User, UserRole } from '../entities/user.entity.js';
import { Distributor } from '../entities/distributor.entity.js';

type AuthenticatedRequest = Request & { user: AuthenticatedUser };

/** uid → did of signed-in dairies, from verified tokens (a user's dairy never changes). */
export const didByUser = new Map<string, string>();

/**
 * Filter for a user's dairy: by primary key once the guard has seen the user, so the request's
 * identity map (filled by the guard) answers it without another ~100 ms database round trip.
 */
export function dairyOf(userId: string): FilterQuery<Distributor> {
  const did = didByUser.get(userId);
  return did ? { did } : { user: { uid: userId } };
}

/** Allows only signed-in, active distributors. */
@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private readonly jwtService: JwtService,
    @InjectRepository(User)
    private readonly users?: EntityRepository<User>,
    @InjectRepository(Distributor)
    private readonly distributors?: EntityRepository<Distributor>,
  ) {}

  /** Checks the JWT and puts the user on the request. */
  canActivate(context: ExecutionContext): boolean | Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const header = request.headers.authorization;
    if (!header?.startsWith('Bearer ')) {
      throw new UnauthorizedException('Bearer token required');
    }

    let payload: AuthenticatedUser;
    try {
      payload = this.jwtService.verify<AuthenticatedUser>(
        header.slice('Bearer '.length),
      );
      // A Google setup token (purpose, no sub) is not a login.
      if (!payload?.sub || (payload as { purpose?: string }).purpose) throw new Error();
      request.user = payload;
    } catch {
      throw new UnauthorizedException('Invalid or expired token');
    }

    if (this.users) {
      return this.validateActive(payload);
    }

    return true;
  }

  /** True if the account is still active. */
  private async validateActive(payload: AuthenticatedUser): Promise<boolean> {
    // One query loads the dairy with its owner (and plan); the owner lookup below is then served
    // from the identity map, as are the services' later lookups of both.
    const distributor =
      this.distributors && payload.did
        ? await this.distributors.findOne(
            { did: payload.did },
            { populate: ['user'] },
          )
        : null;
    const user = await this.users!.findOne({ uid: payload.sub });
    if (!user || user.isActive === false) {
      throw new UnauthorizedException(
        'Your account has been deactivated. Please contact support.',
      );
    }
    // Deleted in the app: tokens on other phones stop working until the owner signs in again.
    if (user.deletedAt) {
      throw new UnauthorizedException(
        'This account was deleted. Sign in again to restore it.',
      );
    }

    if (this.distributors) {
      if (payload.did) {
        if (!distributor || distributor.isActive === false) {
          throw new UnauthorizedException(
            'Your distributor account has been deactivated. Please contact support.',
          );
        }
        if (distributor.user?.uid === payload.sub)
          didByUser.set(payload.sub, distributor.did);
      } else if (
        payload.role === UserRole.DISTRIBUTOR ||
        user.role === UserRole.DISTRIBUTOR
      ) {
        const distributor = await this.distributors.findOne({ user });
        if (!distributor || distributor.isActive === false) {
          throw new UnauthorizedException(
            'Your distributor account has been deactivated. Please contact support.',
          );
        }
      }
    }

    return true;
  }
}
