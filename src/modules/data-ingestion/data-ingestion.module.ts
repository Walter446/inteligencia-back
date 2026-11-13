import { Module } from '@nestjs/common';
import { AiProcessorModule } from '../ai-processor/ai-processor.module';
import { DataMartModule } from '../data-mart/data-mart.module';
import { DataIngestionController } from './data-ingestion.controller';
import { DataIngestionService } from './data-ingestion.service';
import { EtlWorkerService } from './etl-worker.service';
import { WeatherContextService } from './weather-context.service';

@Module({
  imports: [AiProcessorModule, DataMartModule],
  controllers: [DataIngestionController],
  providers: [DataIngestionService, EtlWorkerService, WeatherContextService],
  exports: [DataIngestionService, EtlWorkerService, WeatherContextService],
})
export class DataIngestionModule {}
