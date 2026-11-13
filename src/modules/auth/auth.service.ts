import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  OnModuleInit,
  UnauthorizedException,
} from '@nestjs/common';
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import * as jwt from 'jsonwebtoken';
import { PrismaService } from '../../core/prisma/prisma.service';
import { Role } from '../../generated/prisma/client.js';
import type { AuthResponse, AuthUserDto } from './auth.types';
import { getJwtSecret } from './jwt-auth.guard';

@Injectable()
export class AuthService implements OnModuleInit {
  private readonly logger = new Logger(AuthService.name);

  constructor(private readonly prisma: PrismaService) {}

  async onModuleInit(): Promise<void> {
    try {
      const adminCount = await this.prisma.user.count({
        where: { role: Role.ADMIN },
      });

      if (adminCount === 0) {
        const seedEmail =
          process.env.ADMIN_SEED_EMAIL?.trim().toLowerCase() ||
          'admin@nexusbi.local';
        const seedPassword =
          process.env.ADMIN_SEED_PASSWORD?.trim() || 'AdminNexus2026!';

        await this.prisma.user.create({
          data: {
            email: seedEmail,
            name: 'Administrador NexusBI',
            password_hash: this.hashPassword(seedPassword),
            role: Role.ADMIN,
          },
        });
        this.logger.log(
          `Usuario administrador inicial creado: ${seedEmail}`,
        );
      }
    } catch (error) {
      this.logger.warn(
        `No se pudo verificar/sembrar el usuario admin inicial: ${
          error instanceof Error ? error.message : 'Error desconocido'
        }`,
      );
    }
  }

  async register(
    name: string,
    email: string,
    password: string,
    aceptaPoliticas = false,
  ): Promise<AuthResponse> {
    const cleanName = String(name ?? '').trim();
    const cleanEmail = String(email ?? '').trim().toLowerCase();
    const cleanPassword = String(password ?? '');

    if (aceptaPoliticas !== true) {
      throw new BadRequestException(
        'Es obligatorio aceptar las políticas de privacidad',
      );
    }

    if (cleanName.length < 2) {
      throw new BadRequestException(
        'El nombre debe tener al menos 2 caracteres.',
      );
    }

    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      throw new BadRequestException('El correo electrónico no es válido.');
    }

    if (cleanPassword.length < 8) {
      throw new BadRequestException('Mínimo 8 caracteres');
    }

    if (!/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[\W_]).+$/.test(cleanPassword)) {
      throw new BadRequestException(
        'La contraseña debe contener mayúsculas, minúsculas, números y caracteres especiales',
      );
    }

    const existing = await this.prisma.user.findUnique({
      where: { email: cleanEmail },
      select: { id: true },
    });

    if (existing) {
      throw new ConflictException(
        'Ya existe una cuenta registrada con ese correo electrónico.',
      );
    }

    // Seguridad: el registro público siempre crea rol USER
    const user = await this.prisma.user.create({
      data: {
        name: cleanName,
        email: cleanEmail,
        password_hash: this.hashPassword(cleanPassword),
        role: Role.USER,
        last_login_at: new Date(),
      },
      select: {
        id: true,
        email: true,
        name: true,
        role: true,
        created_at: true,
        last_login_at: true,
      },
    });

    await this.prisma.usage_Log.create({
      data: {
        user_id: user.id,
        event_type: 'REGISTER',
        path: '/auth/register',
      },
    });

    return this.buildAuthResponse(user);
  }

  async login(email: string, password: string): Promise<AuthResponse> {
    const cleanEmail = String(email ?? '').trim().toLowerCase();
    const cleanPassword = String(password ?? '');

    if (!cleanEmail || !cleanPassword) {
      throw new BadRequestException(
        'Debes ingresar tu correo electrónico y contraseña.',
      );
    }

    const userRecord = await this.prisma.user.findUnique({
      where: { email: cleanEmail },
    });

    if (
      !userRecord ||
      !this.verifyPassword(cleanPassword, userRecord.password_hash)
    ) {
      throw new UnauthorizedException('Credenciales inválidas.');
    }

    const updatedUser = await this.prisma.user.update({
      where: { id: userRecord.id },
      data: { last_login_at: new Date() },
      select: {
        id: true,
        email: true,
        name: true,
        role: true,
        created_at: true,
        last_login_at: true,
      },
    });

    await this.prisma.usage_Log.create({
      data: {
        user_id: updatedUser.id,
        event_type: 'LOGIN',
        path: '/auth/login',
      },
    });

    return this.buildAuthResponse(updatedUser);
  }

  async getProfile(userId: number): Promise<AuthUserDto> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        email: true,
        name: true,
        role: true,
        created_at: true,
        last_login_at: true,
      },
    });

    if (!user) {
      throw new UnauthorizedException('Usuario no encontrado.');
    }

    return {
      id: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
      createdAt: user.created_at.toISOString(),
      lastLoginAt: user.last_login_at ? user.last_login_at.toISOString() : null,
    };
  }

  private buildAuthResponse(user: {
    id: number;
    email: string;
    name: string;
    role: Role;
    created_at: Date;
    last_login_at: Date | null;
  }): AuthResponse {
    const accessToken = jwt.sign(
      {
        sub: user.id,
        email: user.email,
        role: user.role,
      },
      getJwtSecret(),
      { expiresIn: '7d' },
    );

    return {
      accessToken,
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        role: user.role,
        createdAt: user.created_at.toISOString(),
        lastLoginAt: user.last_login_at
          ? user.last_login_at.toISOString()
          : null,
      },
    };
  }

  private hashPassword(password: string): string {
    const salt = randomBytes(16).toString('hex');
    const derived = scryptSync(password, salt, 64).toString('hex');
    return `${salt}:${derived}`;
  }

  private verifyPassword(password: string, storedHash: string): boolean {
    const [salt, keyHex] = storedHash.split(':');
    if (!salt || !keyHex) return false;
    const keyBuffer = Buffer.from(keyHex, 'hex');
    const derived = scryptSync(password, salt, 64);
    if (keyBuffer.length !== derived.length) return false;
    return timingSafeEqual(keyBuffer, derived);
  }
}

