import {
  Entity,
  Enum,
  PrimaryKey,
  Property,
} from '@mikro-orm/decorators/legacy';

export enum UserRole {
  DISTRIBUTOR = 'distributor',
  USER = 'user',
  ADMIN = 'admin',
  SUPER_ADMIN = 'super_admin',
}

/** A login account: distributor or admin. */
@Entity({ tableName: 'users' })
export class User {
  @PrimaryKey({ type: 'uuid', defaultRaw: 'gen_random_uuid()' })
  uid!: string;

  @Property({ type: 'string', nullable: true })
  name?: string;

  @Property({ type: 'string', default: 'Dairy' })
  firstName = 'Dairy';

  @Property({ type: 'string', default: 'Owner' })
  lastName = 'Owner';

  @Property({ type: 'string', unique: true })
  email!: string;

  @Property({ type: 'string', fieldName: 'password_hash', hidden: true })
  passwordHash!: string;

  @Property({ type: 'boolean', fieldName: 'email_verified', default: true })
  emailVerified = true;

  @Property({
    type: 'string',
    fieldName: 'verification_code_hash',
    nullable: true,
    hidden: true,
  })
  verificationCodeHash?: string;

  @Property({
    type: 'datetime',
    fieldName: 'verification_expires_at',
    nullable: true,
    hidden: true,
  })
  verificationExpiresAt?: Date;

  @Property({
    type: 'string',
    fieldName: 'reset_code_hash',
    nullable: true,
    hidden: true,
  })
  resetCodeHash?: string;

  @Property({
    type: 'datetime',
    fieldName: 'reset_expires_at',
    nullable: true,
    hidden: true,
  })
  resetExpiresAt?: Date;

  @Enum(() => UserRole)
  role: UserRole = UserRole.USER;

  @Property({
    type: 'string',
    fieldName: 'phone_number',
    unique: true,
    nullable: true,
  })
  phoneNumber?: string;

  /** How the account was created: 'email' (signup form) or 'google'. Google sign-in only opens 'google' accounts. */
  @Property({ type: 'string', fieldName: 'auth_provider', default: 'email' })
  authProvider: string = 'email';

  @Property({ type: 'boolean', fieldName: 'is_active', default: true })
  isActive = true;

  /** Set when the owner deletes the account in the app (soft delete); signing in again clears it. */
  @Property({ type: 'datetime', fieldName: 'deleted_at', nullable: true })
  deletedAt?: Date;

  @Property({
    type: 'datetime',
    fieldName: 'created_at',
    defaultRaw: 'CURRENT_TIMESTAMP',
  })
  createdAt?: Date = new Date();

  @Property({
    type: 'datetime',
    fieldName: 'updated_at',
    defaultRaw: 'CURRENT_TIMESTAMP',
    onUpdate: () => new Date(),
  })
  updatedAt?: Date = new Date();
}
