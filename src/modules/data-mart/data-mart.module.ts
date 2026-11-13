import { Module } from '@nestjs/common';
import { DataMartService } from './data-mart.service';

@Module({
  providers: [DataMartService],
  exports: [DataMartService],
})
export class DataMartModule {}
