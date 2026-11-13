import {
  ArgumentsHost,
  BadRequestException,
  Catch,
  Controller,
  Delete,
  ExceptionFilter,
  Get,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  ParseIntPipe,
  PayloadTooLargeException,
  Post,
  Req,
  UploadedFile,
  UseFilters,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { FileInterceptor } from '@nestjs/platform-express';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { memoryStorage } from 'multer';
import { PrismaService } from '../../core/prisma/prisma.service';
import { type AuthenticatedRequest, JwtAuthGuard } from '../auth/jwt-auth.guard';
import { DataIngestionService } from './data-ingestion.service';

const EXCEL_MIMETYPE =
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const MAX_FILE_SIZE = 5 * 1024 * 1024; // 5MB

export interface AsyncUploadAcceptedResponse {
  jobId: number;
  message: string;
  totalFilas: number;
}

export interface UploadJobSummary {
  id: number;
  fileName: string;
  fileSizeBytes: number;
  totalRows: number;
  insertedRows: number;
  rejectedRows: number;
  status: string;
  errorMessage: string | null;
  createdAt: string;
  completedAt: string | null;
}

@Catch(PayloadTooLargeException)
class FileTooLargeToBadRequestFilter implements ExceptionFilter {
  catch(_exception: PayloadTooLargeException, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const request = ctx.getRequest<Request>();
    const response = ctx.getResponse<Response>();
    const badRequest = new BadRequestException(
      'El archivo excede el tamaño máximo permitido de 5MB.',
    );

    const sendResponse = () => {
      if (!response.headersSent) {
        response.status(badRequest.getStatus()).json(badRequest.getResponse());
      }
    };

    if (request.readableEnded || request.complete) {
      sendResponse();
      return;
    }

    const fallback = setTimeout(sendResponse, 200);
    request.once('end', () => {
      clearTimeout(fallback);
      sendResponse();
    });
    request.resume();
  }
}

@Controller('data-ingestion')
@UseGuards(JwtAuthGuard)
export class DataIngestionController {
  constructor(
    private readonly dataIngestionService: DataIngestionService,
    private readonly eventEmitter: EventEmitter2,
    private readonly prisma: PrismaService,
  ) {}

  @Post('upload-excel')
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  @HttpCode(HttpStatus.ACCEPTED)
  @UseFilters(FileTooLargeToBadRequestFilter)
  @UseInterceptors(
    FileInterceptor('file', {
      storage: memoryStorage(),
      limits: {
        fileSize: MAX_FILE_SIZE,
      },
      fileFilter: (_req, file, callback) => {
        if (file.mimetype !== EXCEL_MIMETYPE) {
          return callback(
            new BadRequestException(
              'Formato inválido. Solo se permiten archivos Excel (.xlsx).',
            ),
            false,
          );
        }
        callback(null, true);
      },
    }),
  )
  async uploadExcel(
    @UploadedFile() file: Express.Multer.File,
    @Req() req: AuthenticatedRequest,
  ): Promise<AsyncUploadAcceptedResponse> {
    if (!file) {
      throw new BadRequestException('Debe proporcionar un archivo Excel.');
    }

    if (file.mimetype !== EXCEL_MIMETYPE) {
      throw new BadRequestException(
        'Formato inválido. Solo se permiten archivos Excel (.xlsx).',
      );
    }

    if (file.size > MAX_FILE_SIZE) {
      throw new BadRequestException(
        'El archivo excede el tamaño máximo permitido de 5MB.',
      );
    }

    const userId = req.user!.sub;
    const filas = await this.dataIngestionService.extractValidRowsFromBuffer(
      file.buffer,
    );

    const job = await this.prisma.upload_Job.create({
      data: {
        user_id: userId,
        file_name: file.originalname || 'archivo_datos.xlsx',
        file_size_bytes: file.size,
        total_rows: filas.length,
        status: 'processing',
      },
    });

    await this.prisma.usage_Log.create({
      data: {
        user_id: userId,
        event_type: 'EXCEL_UPLOAD',
        path: '/data-ingestion/upload-excel',
        metadata: {
          jobId: job.id,
          totalRows: filas.length,
          fileSizeBytes: file.size,
        },
      },
    });

    this.eventEmitter.emit('excel.procesar', {
      userId,
      jobId: job.id,
      filas,
    });

    return {
      jobId: job.id,
      message: 'Archivo recibido. Procesamiento ETL en segundo plano',
      totalFilas: filas.length,
    };
  }

  @Get('jobs')
  async getMyUploadJobs(
    @Req() req: AuthenticatedRequest,
  ): Promise<UploadJobSummary[]> {
    const jobs = await this.prisma.upload_Job.findMany({
      where: { user_id: req.user!.sub },
      orderBy: { created_at: 'desc' },
      take: 20,
    });

    return jobs.map((job) => ({
      id: job.id,
      fileName: job.file_name,
      fileSizeBytes: job.file_size_bytes,
      totalRows: job.total_rows,
      insertedRows: job.inserted_rows,
      rejectedRows: job.rejected_rows,
      status: job.status,
      errorMessage: this.sanitizeJobErrorForUser(job.error_message),
      createdAt: job.created_at.toISOString(),
      completedAt: job.completed_at ? job.completed_at.toISOString() : null,
    }));
  }

  @Delete('jobs/:id')
  async deleteUploadJob(
    @Param('id', ParseIntPipe) jobId: number,
    @Req() req: AuthenticatedRequest,
  ): Promise<{ deleted: true; jobId: number; deletedSalesRows: number }> {
    const userId = req.user!.sub;

    const existing = await this.prisma.upload_Job.findFirst({
      where: { id: jobId, user_id: userId },
      select: { id: true },
    });

    if (!existing) {
      throw new NotFoundException('Archivo o carga no encontrada en tu cuenta.');
    }

    const deletedSalesRows = await this.prisma.$transaction(async (tx) => {
      const deletedSales = await tx.fact_Ventas.deleteMany({
        where: { upload_job_id: jobId, user_id: userId },
      });

      await tx.staging_Rechazos.deleteMany({
        where: { upload_job_id: jobId, user_id: userId },
      });

      await tx.upload_Job.delete({
        where: { id: jobId },
      });

      await tx.dim_Cliente.deleteMany({
        where: { user_id: userId, ventas: { none: {} } },
      });

      await tx.dim_Producto.deleteMany({
        where: { user_id: userId, ventas: { none: {} } },
      });

      return deletedSales.count;
    });

    return {
      deleted: true,
      jobId,
      deletedSalesRows,
    };
  }

  @Delete('jobs')
  async deleteAllMyUploadJobs(
    @Req() req: AuthenticatedRequest,
  ): Promise<{ deleted: true; deletedJobs: number; deletedSalesRows: number }> {
    const userId = req.user!.sub;

    const result = await this.prisma.$transaction(async (tx) => {
      const deletedSales = await tx.fact_Ventas.deleteMany({
        where: { user_id: userId },
      });
      await tx.staging_Rechazos.deleteMany({
        where: { user_id: userId },
      });
      const deletedJobs = await tx.upload_Job.deleteMany({
        where: { user_id: userId },
      });
      await tx.dim_Cliente.deleteMany({
        where: { user_id: userId },
      });
      await tx.dim_Producto.deleteMany({
        where: { user_id: userId },
      });

      return {
        deletedJobs: deletedJobs.count,
        deletedSalesRows: deletedSales.count,
      };
    });

    return {
      deleted: true,
      ...result,
    };
  }

  private sanitizeJobErrorForUser(message: string | null): string | null {
    if (!message) return null;
    const lower = message.toLowerCase();
    if (
      lower.includes('generativelanguage') ||
      lower.includes('googlegenerativeai') ||
      lower.includes('gemini') ||
      lower.includes('https://') ||
      lower.includes('v1beta/models')
    ) {
      return 'No se pudo completar el procesamiento automático de este archivo. Puedes eliminarlo e intentarlo nuevamente.';
    }
    return message;
  }
}
