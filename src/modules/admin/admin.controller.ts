import { Controller, Get, UseGuards } from '@nestjs/common';
import { Role } from '../../generated/prisma/client.js';
import { JwtAuthGuard, RolesGuard } from '../auth/jwt-auth.guard';
import { Roles } from '../auth/roles.decorator';
import { AdminOverviewResponse, AdminService } from './admin.service';

@Controller('admin')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(Role.ADMIN)
export class AdminController {
  constructor(private readonly adminService: AdminService) {}

  @Get('overview')
  async getOverview(): Promise<AdminOverviewResponse> {
    return await this.adminService.getPlatformOverview();
  }
}

