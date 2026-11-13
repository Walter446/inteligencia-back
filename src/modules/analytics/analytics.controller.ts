import { Controller, Get, Req, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { type AuthenticatedRequest, JwtAuthGuard } from '../auth/jwt-auth.guard';
import {
  AnalyticsService,
  type RecomendacionPrescriptiva,
  type SalesForecastResponse,
  type StarSchemaResponse,
  type UserDashboardSummaryResponse,
  type UserTransactionDto,
} from './analytics.service';

@Controller('analytics')
@UseGuards(JwtAuthGuard)
export class AnalyticsController {
  constructor(private readonly analyticsService: AnalyticsService) {}

  @Get('storytelling')
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  async getStorytelling(@Req() req: AuthenticatedRequest): Promise<string> {
    return await this.analyticsService.generarStorytelling(req.user!.sub);
  }

  @Get('forecast/ventas')
  async getSalesForecast(
    @Req() req: AuthenticatedRequest,
  ): Promise<SalesForecastResponse> {
    return await this.analyticsService.proyectarVentasFuturas(req.user!.sub);
  }

  @Get('dashboard')
  async getDashboardSummary(
    @Req() req: AuthenticatedRequest,
  ): Promise<UserDashboardSummaryResponse> {
    return await this.analyticsService.getUserDashboardSummary(req.user!.sub);
  }

  @Get('transactions')
  async getTransactions(
    @Req() req: AuthenticatedRequest,
  ): Promise<UserTransactionDto[]> {
    return await this.analyticsService.getUserTransactions(req.user!.sub);
  }

  @Get('star-schema')
  async getStarSchema(
    @Req() req: AuthenticatedRequest,
  ): Promise<StarSchemaResponse> {
    return await this.analyticsService.getStarSchemaSummary(req.user!.sub);
  }

  @Get('recommendations')
  @UseGuards(JwtAuthGuard)
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  async getRecommendations(
    @Req() req: AuthenticatedRequest,
  ): Promise<RecomendacionPrescriptiva[]> {
    return await this.analyticsService.obtenerRecomendacionesPrescriptivas(
      req.user!.sub,
    );
  }
}
