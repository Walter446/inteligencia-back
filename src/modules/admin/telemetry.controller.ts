import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { IsOptional, IsString } from 'class-validator';
import {
  type AuthenticatedRequest,
  OptionalJwtAuthGuard,
} from '../auth/jwt-auth.guard';
import { AdminService } from './admin.service';

export class PageViewDto {
  @IsOptional()
  @IsString()
  path?: string;
}

@Controller('telemetry')
export class TelemetryController {
  constructor(private readonly adminService: AdminService) {}

  @Post('pageview')
  @HttpCode(HttpStatus.OK)
  @UseGuards(OptionalJwtAuthGuard)
  async recordPageView(
    @Body() body: PageViewDto,
    @Req() req: AuthenticatedRequest,
  ): Promise<{ ok: boolean }> {
    return await this.adminService.recordPageView(
      body?.path ?? '/',
      req.user?.sub ?? null,
    );
  }
}
