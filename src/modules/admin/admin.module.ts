import { Module } from '@nestjs/common';
import { AdminController } from './admin.controller';
import { AdminService } from './admin.service';
import { TelemetryController } from './telemetry.controller';

@Module({
  controllers: [AdminController, TelemetryController],
  providers: [AdminService],
  exports: [AdminService],
})
export class AdminModule {}

