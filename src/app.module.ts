import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { EventEmitterModule } from '@nestjs/event-emitter';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { PrismaModule } from './core/prisma/prisma.module';
import { AdminModule } from './modules/admin/admin.module';
import { AiProcessorModule } from './modules/ai-processor/ai-processor.module';
import { AnalyticsModule } from './modules/analytics/analytics.module';
import { AuthModule } from './modules/auth/auth.module';
import { DataIngestionModule } from './modules/data-ingestion/data-ingestion.module';
import { DataMartModule } from './modules/data-mart/data-mart.module';

@Module({
  imports: [
    ThrottlerModule.forRoot([
      {
        name: 'default',
        ttl: 60000,
        limit: 60,
      },
      {
        name: 'upload',
        ttl: 60000,
        limit: 5,
        skipIf: (context) => context.getHandler().name !== 'uploadExcel',
      },
    ]),
    EventEmitterModule.forRoot(),
    PrismaModule,
    AuthModule,
    AdminModule,
    AiProcessorModule,
    DataMartModule,
    DataIngestionModule,
    AnalyticsModule,
  ],
  controllers: [AppController],
  providers: [
    AppService,
    {
      provide: APP_GUARD,
      useClass: ThrottlerGuard,
    },
  ],
})
export class AppModule {}
