import { Role } from '../../generated/prisma/client.js';

export interface AuthenticatedUser {
  sub: number;
  email: string;
  name: string;
  role: Role;
}

export interface AuthUserDto {
  id: number;
  email: string;
  name: string;
  role: Role;
  createdAt?: string;
  lastLoginAt?: string | null;
}

export interface AuthResponse {
  accessToken: string;
  user: AuthUserDto;
}

