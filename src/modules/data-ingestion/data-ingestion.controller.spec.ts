import { BadRequestException, NotFoundException } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Test, TestingModule } from '@nestjs/testing';
import * as ExcelJS from 'exceljs';
import { Readable } from 'stream';
import { PrismaService } from '../../core/prisma/prisma.service';
import { AiProcessorService } from '../ai-processor/ai-processor.service';
import type { AuthenticatedRequest } from '../auth/jwt-auth.guard';
import { DataMartService } from '../data-mart/data-mart.service';
import { DataIngestionController } from './data-ingestion.controller';
import { DataIngestionService } from './data-ingestion.service';

describe('DataIngestionController & DataIngestionService', () => {
  let controller: DataIngestionController;
  let service: DataIngestionService;
  let eventEmitterMock: { emit: jest.Mock };
  let prismaMock: {
    upload_Job: {
      create: jest.Mock;
      findMany: jest.Mock;
      findFirst: jest.Mock;
      delete: jest.Mock;
      deleteMany: jest.Mock;
    };
    fact_Ventas: { deleteMany: jest.Mock };
    staging_Rechazos: { deleteMany: jest.Mock };
    dim_Cliente: { deleteMany: jest.Mock };
    dim_Producto: { deleteMany: jest.Mock };
    usage_Log: { create: jest.Mock };
    user: { findUnique: jest.Mock };
    $transaction: jest.Mock;
  };

  beforeEach(async () => {
    eventEmitterMock = {
      emit: jest.fn().mockReturnValue(true),
    };
    prismaMock = {
      upload_Job: {
        create: jest.fn().mockResolvedValue({ id: 77 }),
        findMany: jest.fn().mockResolvedValue([]),
        findFirst: jest.fn(),
        delete: jest.fn().mockResolvedValue({ id: 77 }),
        deleteMany: jest.fn().mockResolvedValue({ count: 2 }),
      },
      fact_Ventas: {
        deleteMany: jest.fn().mockResolvedValue({ count: 5 }),
      },
      staging_Rechazos: {
        deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      dim_Cliente: {
        deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      dim_Producto: {
        deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      usage_Log: {
        create: jest.fn().mockResolvedValue({ id: 1 }),
      },
      user: {
        findUnique: jest.fn(),
      },
      $transaction: jest.fn(async (cb: (tx: unknown) => Promise<unknown>) =>
        cb(prismaMock),
      ),
    };

    const module: TestingModule = await Test.createTestingModule({
      controllers: [DataIngestionController],
      providers: [
        DataIngestionService,
        {
          provide: AiProcessorService,
          useValue: { transformarDatosExcel: jest.fn() },
        },
        {
          provide: DataMartService,
          useValue: { cargarDatosLimpios: jest.fn() },
        },
        {
          provide: EventEmitter2,
          useValue: eventEmitterMock,
        },
        {
          provide: PrismaService,
          useValue: prismaMock,
        },
      ],
    }).compile();

    controller = module.get<DataIngestionController>(DataIngestionController);
    service = module.get<DataIngestionService>(DataIngestionService);
  });

  const mockReq = {
    user: { sub: 12, email: 'user@corp.com', name: 'Ana', role: 'USER' },
  } as unknown as AuthenticatedRequest;

  const buildMockFile = (
    overrides: Partial<Express.Multer.File>,
  ): Express.Multer.File => ({
    fieldname: 'file',
    originalname: 'ventas.xlsx',
    encoding: '7bit',
    mimetype:
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    size: overrides.buffer ? overrides.buffer.length : 1024,
    buffer: overrides.buffer ?? Buffer.from(''),
    stream: Readable.from([]),
    destination: '',
    filename: '',
    path: '',
    ...overrides,
  });

  it('should extract valid rows, create Upload_Job scoped to userId, emit event, and return 202', async () => {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('Ventas');
    sheet.addRow(['Fecha', 'Cliente', 'Producto', 'Cantidad', 'Monto']);
    sheet.addRow(['2026-01-01', 'Cliente 1', 'Prod 1', 2, 200]);

    const arrayBuffer = await workbook.xlsx.writeBuffer();
    const buffer = Buffer.from(arrayBuffer);

    const file = buildMockFile({ buffer, size: buffer.length });
    const result = await controller.uploadExcel(file, mockReq);

    expect(eventEmitterMock.emit).toHaveBeenCalledWith('excel.procesar', {
      userId: 12,
      jobId: 77,
      filas: [
        {
          Fecha: '2026-01-01',
          Cliente: 'Cliente 1',
          Producto: 'Prod 1',
          Cantidad: 2,
          Monto: 200,
        },
      ],
    });
    expect(result).toEqual({
      jobId: 77,
      message: 'Archivo recibido. Procesamiento ETL en segundo plano',
      totalFilas: 1,
    });
  });

  it('should throw BadRequestException if no file is provided', async () => {
    await expect(
      controller.uploadExcel(
        undefined as unknown as Express.Multer.File,
        mockReq,
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it('should throw BadRequestException for invalid mimetype', async () => {
    const file = buildMockFile({
      mimetype: 'text/csv',
      buffer: Buffer.from('a,b,c'),
    });

    await expect(controller.uploadExcel(file, mockReq)).rejects.toThrow(
      BadRequestException,
    );
  });

  it('should throw BadRequestException if file exceeds 5MB', async () => {
    const oversizedSize = 5 * 1024 * 1024 + 1;
    const file = buildMockFile({
      size: oversizedSize,
      buffer: Buffer.from('dummy'),
    });

    await expect(controller.uploadExcel(file, mockReq)).rejects.toThrow(
      BadRequestException,
    );
  });

  it('should throw BadRequestException for empty or corrupt excel buffer', async () => {
    await expect(
      service.extractValidRowsFromBuffer(Buffer.alloc(0)),
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.extractValidRowsFromBuffer(Buffer.from('not-an-excel-file')),
    ).rejects.toThrow(BadRequestException);
  });

  it('should delete an upload job and its scoped sales rows for the owner', async () => {
    prismaMock.upload_Job.findFirst.mockResolvedValue({ id: 77 });

    const res = await controller.deleteUploadJob(77, mockReq);

    expect(prismaMock.upload_Job.findFirst).toHaveBeenCalledWith({
      where: { id: 77, user_id: 12 },
      select: { id: true },
    });
    expect(prismaMock.fact_Ventas.deleteMany).toHaveBeenCalledWith({
      where: { upload_job_id: 77, user_id: 12 },
    });
    expect(res).toEqual({ deleted: true, jobId: 77, deletedSalesRows: 5 });
  });

  it('should throw NotFoundException when trying to delete a job not owned by user', async () => {
    prismaMock.upload_Job.findFirst.mockResolvedValue(null);

    await expect(controller.deleteUploadJob(999, mockReq)).rejects.toThrow(
      NotFoundException,
    );
  });
});
