// Types for the signed-in user carried in the JWT.
export interface AuthenticatedUser {
  sub: string;
  did?: string;
  email: string;
  role: string;
}
