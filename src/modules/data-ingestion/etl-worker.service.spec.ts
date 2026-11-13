import { PrismaService } from '../../core/prisma/prisma.service';
import { AiProcessorService } from '../ai-processor/ai-processor.service';
import { DataMartService } from '../data-mart/data-mart.service';
import { EtlWorkerService } from './etl-worker.service';
import {
  WeatherContextService,
  type WeatherContextData,
} from './weather-context.service';

describe('EtlWorkerService', () => {
  let worker: EtlWorkerService;
  let aiProcessorMock: { transformarDatosExcel: jest.Mock };
  let dataMartMock: { cargarDatosLimpios: jest.Mock };
  let prismaMock: {
    staging_Rechazos: { create: jest.Mock };
    usage_Log: { create: jest.Mock };
    upload_Job: { update: jest.Mock };
  };
  let weatherContextMock: { obtenerClimaActual: jest.Mock };

  beforeEach(() => {
    aiProcessorMock = {
      transformarDatosExcel: jest.fn(),
    };
    dataMartMock = {
      cargarDatosLimpios: jest
        .fn()
        .mockResolvedValue({ registrosInsertados: 1 }),
    };
    prismaMock = {
      staging_Rechazos: {
        create: jest.fn().mockResolvedValue({ id: 1 }),
      },
      usage_Log: {
        create: jest.fn().mockResolvedValue({ id: 1 }),
      },
      upload_Job: {
        update: jest.fn().mockResolvedValue({ id: 10 }),
      },
    };
    weatherContextMock = {
      obtenerClimaActual: jest.fn().mockResolvedValue({
        temperatura_promedio: 28.4,
        clima: 'Despejado',
        evento_anomalo: null,
      } satisfies WeatherContextData),
    };

    worker = new EtlWorkerService(
      aiProcessorMock as unknown as AiProcessorService,
      dataMartMock as unknown as DataMartService,
      prismaMock as unknown as PrismaService,
      weatherContextMock as unknown as WeatherContextService,
    );
  });

  it('should isolate records by userId, fetch weather context, and finalize Upload_Job', async () => {
    const filas = [
      { Cliente: 'ACME', Producto: 'Laptop', Cantidad: 2, Monto: 2400 },
      { Cliente: 'Malo', Producto: 'Mouse', Cantidad: -3, Monto: 50 },
    ];

    aiProcessorMock.transformarDatosExcel.mockResolvedValue([
      {
        cliente: { nombre: 'ACME', categoria: 'Corporativo', zona: 'Norte' },
        producto: {
          nombre: 'Laptop',
          categoria: 'Hardware',
          precio_base: 1200,
        },
        venta: { cantidad: 2, monto_total: 2400, tiempo_entrega_minutos: 45 },
      },
      {
        cliente: { nombre: 'Malo', categoria: 'PyME', zona: 'Sur' },
        producto: { nombre: 'Mouse', categoria: 'Hardware', precio_base: 25 },
        venta: { cantidad: -3, monto_total: 50, tiempo_entrega_minutos: 15 },
      },
    ]);

    await worker.handleExcelProcessing({ userId: 5, jobId: 10, filas });

    expect(weatherContextMock.obtenerClimaActual).toHaveBeenCalledWith('Norte');
    expect(prismaMock.staging_Rechazos.create).toHaveBeenCalledWith({
      data: {
        user_id: 5,
        upload_job_id: 10,
        datos_originales: filas[1],
        motivo_error:
          'Cantidad de venta inválida (debe ser un entero positivo).',
      },
    });
    expect(dataMartMock.cargarDatosLimpios).toHaveBeenCalledWith(
      5,
      [
        {
          cliente: { nombre: 'ACME', categoria: 'Corporativo', zona: 'Norte' },
          producto: {
            nombre: 'Laptop',
            categoria: 'Hardware',
            precio_base: 1200,
          },
          venta: { cantidad: 2, monto_total: 2400, tiempo_entrega_minutos: 45 },
        },
      ],
      {
        temperatura_promedio: 28.4,
        clima: 'Despejado',
        evento_anomalo: null,
      },
      10,
    );
    expect(prismaMock.upload_Job.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 10 },
        data: expect.objectContaining({
          status: 'completed',
          inserted_rows: 1,
          rejected_rows: 1,
        }),
      }),
    );
  });

  it('should log rejection and mark job failed if AiProcessorService throws', async () => {
    const filas = [{ Cliente: 'Test' }];
    aiProcessorMock.transformarDatosExcel.mockRejectedValue(
      new Error('Gemini timeout'),
    );

    await worker.handleExcelProcessing({ userId: 5, jobId: 11, filas });

    expect(weatherContextMock.obtenerClimaActual).not.toHaveBeenCalled();
    expect(dataMartMock.cargarDatosLimpios).not.toHaveBeenCalled();
    expect(prismaMock.staging_Rechazos.create).toHaveBeenCalledWith({
      data: {
        user_id: 5,
        upload_job_id: 11,
        datos_originales: filas,
        motivo_error: 'Error en IA: Gemini timeout',
      },
    });
    expect(prismaMock.upload_Job.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 11 },
        data: expect.objectContaining({ status: 'failed' }),
      }),
    );
  });
});
