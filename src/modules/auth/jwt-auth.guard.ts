import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import * as jwt from 'jsonwebtoken';
import { PrismaService } from '../../core/prisma/prisma.service';
import { Role } from '../../generated/prisma/client.js';
import type { AuthenticatedUser } from './auth.types';
import { ROLES_KEY } from './roles.decorator';

export interface AuthenticatedRequest extends Request {
  user?: AuthenticatedUser;
}

export function getJwtSecret(): string {
  return (
    process.env.JWT_SECRET?.trim() ||
    'nexus-bi-dev-jwt-secret-change-in-production-2026'
  );
}

@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(private readonly prisma: PrismaService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const authHeader = request.headers.authorization;

    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      throw new UnauthorizedException(
        'Debes iniciar sesión para acceder o subir tus datos.',
      );
    }

    const token = authHeader.slice(7).trim();
    if (!token) {
      throw new UnauthorizedException('Token de autenticación vacío.');
    }

    let payload: jwt.JwtPayload;
    try {
      const decoded = jwt.verify(token, getJwtSecret());
      if (typeof decoded === 'string' || !decoded || !decoded.sub) {
        throw new UnauthorizedException('Token inválido.');
      }
      payload = decoded;
    } catch {
      throw new UnauthorizedException(
        'Tu sesión ha expirado o el token es inválido. Inicia sesión nuevamente.',
      );
    }

    const userId = Number(payload.sub);
    if (!Number.isInteger(userId) || userId <= 0) {
      throw new UnauthorizedException('Identificador de usuario inválido.');
    }

    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, email: true, name: true, role: true },
    });

    if (!user) {
      throw new UnauthorizedException('Usuario no encontrado o revocado.');
    }

    request.user = {
      sub: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
    };

    return true;
  }
}

@Injectable()
export class OptionalJwtAuthGuard implements CanActivate {
  constructor(private readonly prisma: PrismaService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const authHeader = request.headers.authorization;

    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return true;
    }

    const token = authHeader.slice(7).trim();
    if (!token) {
      return true;
    }

    try {
      const decoded = jwt.verify(token, getJwtSecret());
      if (typeof decoded !== 'string' && decoded && decoded.sub) {
        const userId = Number(decoded.sub);
        if (Number.isInteger(userId) && userId > 0) {
          const user = await this.prisma.user.findUnique({
            where: { id: userId },
            select: { id: true, email: true, name: true, role: true },
          });
          if (user) {
            request.user = {
              sub: user.id,
              email: user.email,
              name: user.name,
              role: user.role,
            };
          }
        }
      }
    } catch {
      // Token opcional inválido: se trata como visitante anónimo
    }

    return true;
  }
}

@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const requiredRoles = this.reflector.getAllAndOverride<Role[]>(ROLES_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);

    if (!requiredRoles || requiredRoles.length === 0) {
      return true;
    }

    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const user = request.user;

    if (!user) {
      throw new UnauthorizedException('Autenticación requerida.');
    }

    if (!requiredRoles.includes(user.role)) {
      throw new ForbiddenException(
        'No tienes permisos de administrador para acceder a este recurso.',
      );
    }

    return true;
  }
}

