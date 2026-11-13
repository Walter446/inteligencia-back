import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import * as ExcelJS from 'exceljs';
import helmet from 'helmet';
import request from 'supertest';
import { App } from 'supertest/types';
import { PrismaService } from '../src/core/prisma/prisma.service';
import { AiProcessorService } from '../src/modules/ai-processor/ai-processor.service';
import { type SalesForecastResponse } from '../src/modules/analytics/analytics.service';
import { AppModule } from './../src/app.module';

interface AsyncUploadResponse {
  jobId: number;
  message: string;
  totalFilas: number;
}

interface RegisterAuthResponse {
  accessToken: string;
  user: {
    id: number;
    email: string;
    name: string;
    role: string;
  };
}

const waitForCondition = async (
  predicate: () => Promise<boolean>,
  timeoutMs = 5000,
): Promise<void> => {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await predicate()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error('Timeout esperando procesamiento ETL en segundo plano');
};

describe('BI IA Backend Async ETL & Analytics (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let authToken: string;
  let testUserId: number;
  let testUserEmail: string;

  const mockAiTransform = jest.fn();
  const mockAiStorytelling = jest.fn();
  const mockAiRecommendations = jest.fn();

  const TEST_CLIENT_PREFIX = '__E2E_ASYNC_CLIENTE__';
  const TEST_PRODUCT_PREFIX = '__E2E_ASYNC_PRODUCTO__';
  const TEST_REJECTION_MARKER = '__E2E_ASYNC_REJECT__';
  let initialTiempoIds = new Set<number>();
  let initialContextoIds = new Set<number>();

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(AiProcessorService)
      .useValue({
        transformarDatosExcel: mockAiTransform,
        generarStorytelling: mockAiStorytelling,
        obtenerRecomendacionesPrescriptivas: mockAiRecommendations,
      })
      .compile();

    app = moduleFixture.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ whitelist: true }));
    app.setGlobalPrefix('api/v1');
    app.enableCors({ origin: '*' });
    app.use(helmet());
    await app.init();

    prisma = app.get(PrismaService);
    const existingTiempos = await prisma.dim_Tiempo.findMany({
      select: { id: true },
    });
    const existingContextos = await prisma.dim_Contexto.findMany({
      select: { id_contexto: true },
    });
    initialTiempoIds = new Set(existingTiempos.map((t) => t.id));
    initialContextoIds = new Set(existingContextos.map((c) => c.id_contexto));

    testUserEmail = `__e2e_user_${Date.now()}@nexusbi.local`;
    const authRes = await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send({
        name: 'E2E Test Analyst',
        email: testUserEmail,
        password: 'E2ePassword123!',
        aceptaPoliticas: true,
      })
      .expect(201);

    const authBody = authRes.body as RegisterAuthResponse;
    authToken = authBody.accessToken;
    testUserId = authBody.user.id;
  });

  afterEach(async () => {
    mockAiTransform.mockReset();
    mockAiStorytelling.mockReset();

    if (!prisma) {
      return;
    }

    await prisma.fact_Ventas.deleteMany({
      where: {
        user_id: testUserId,
      },
    });
    await prisma.upload_Job.deleteMany({
      where: {
        user_id: testUserId,
      },
    });
    await prisma.dim_Cliente.deleteMany({
      where: {
        user_id: testUserId,
      },
    });
    await prisma.dim_Producto.deleteMany({
      where: {
        user_id: testUserId,
      },
    });
    await prisma.dim_Tiempo.deleteMany({
      where: {
        id: { notIn: Array.from(initialTiempoIds) },
        ventas: { none: {} },
      },
    });
    await prisma.dim_Contexto.deleteMany({
      where: {
        id_contexto: { notIn: Array.from(initialContextoIds) },
        ventas: { none: {} },
      },
    });
    await prisma.staging_Rechazos.deleteMany({
      where: {
        OR: [
          { user_id: testUserId },
          {
            datos_originales: {
              path: ['Marker'],
              equals: TEST_REJECTION_MARKER,
            },
          },
        ],
      },
    });
  });

  afterAll(async () => {
    if (prisma && testUserId) {
      await prisma.usage_Log.deleteMany({ where: { user_id: testUserId } });
      await prisma.user.deleteMany({ where: { id: testUserId } });
    }
    if (app) {
      await app.close();
    }
  });

  it('GET /api/v1 should return Hello World! with CORS, helmet and default rate-limit headers', async () => {
    const response = await request(app.getHttpServer())
      .get('/api/v1')
      .expect(200)
      .expect('Hello World!');

    expect(response.headers['access-control-allow-origin']).toBe('*');
    expect(response.headers['x-content-type-options']).toBe('nosniff');
    expect(response.headers['x-ratelimit-limit']).toBe('60');
  });

  it('POST /api/v1/auth/register should reject weak passwords or missing aceptaPoliticas with 400', async () => {
    await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send({
        name: 'Weak User',
        email: 'weak@nexusbi.local',
        password: 'weak',
        aceptaPoliticas: true,
      })
      .expect(400);

    await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send({
        name: 'No Policy User',
        email: 'nopolicy@nexusbi.local',
        password: 'StrongPassword123!',
        aceptaPoliticas: false,
      })
      .expect(400);
  });

  it('Protected endpoints should reject unauthenticated requests with 401', async () => {
    await request(app.getHttpServer())
      .get('/api/v1/analytics/dashboard')
      .expect(401);

    await request(app.getHttpServer())
      .get('/api/v1/data-ingestion/jobs')
      .expect(401);
  });

  it('POST /api/v1/data-ingestion/upload-excel should return 202 immediately and process ETL + Staging_Rechazos scoped to userId', async () => {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('Ventas');
    sheet.addRow(['Marker', 'Cliente', 'Producto', 'Cantidad', 'Monto']);
    sheet.addRow([TEST_REJECTION_MARKER, 'Cliente OK', 'Prod OK', 2, 500]);
    sheet.addRow([TEST_REJECTION_MARKER, 'Cliente Bad', 'Prod Bad', -1, 100]);

    const arrayBuffer = await workbook.xlsx.writeBuffer();
    const buffer = Buffer.from(arrayBuffer);

    mockAiTransform.mockResolvedValue([
      {
        cliente: {
          nombre: `${TEST_CLIENT_PREFIX}1`,
          categoria: 'Corporativo',
          zona: 'Norte',
        },
        producto: {
          nombre: `${TEST_PRODUCT_PREFIX}1`,
          categoria: 'Hardware',
          precio_base: 250,
        },
        venta: {
          cantidad: 2,
          monto_total: 500,
          tiempo_entrega_minutos: 40,
        },
      },
      {
        cliente: {
          nombre: `${TEST_CLIENT_PREFIX}BAD`,
          categoria: 'PyME',
          zona: 'Centro',
        },
        producto: {
          nombre: `${TEST_PRODUCT_PREFIX}BAD`,
          categoria: 'Software',
          precio_base: 100,
        },
        venta: {
          cantidad: -1,
          monto_total: 100,
          tiempo_entrega_minutos: null,
        },
      },
    ]);

    const response = await request(app.getHttpServer())
      .post('/api/v1/data-ingestion/upload-excel')
      .set('Authorization', `Bearer ${authToken}`)
      .attach('file', buffer, {
        filename: 'ventas_async.xlsx',
        contentType:
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      })
      .expect(202);

    const body = response.body as AsyncUploadResponse;
    expect(body).toEqual({
      jobId: expect.any(Number),
      message: 'Archivo recibido. Procesamiento ETL en segundo plano',
      totalFilas: 2,
    });

    await waitForCondition(async () => {
      const factsCount = await prisma.fact_Ventas.count({
        where: { user_id: testUserId },
      });
      const rechazosCount = await prisma.staging_Rechazos.count({
        where: {
          user_id: testUserId,
          datos_originales: {
            path: ['Marker'],
            equals: TEST_REJECTION_MARKER,
          },
        },
      });
      return factsCount === 1 && rechazosCount === 1;
    });

    const facts = await prisma.fact_Ventas.findMany({
      where: { user_id: testUserId },
      include: { contexto: true },
    });
    expect(facts).toHaveLength(1);
    expect(facts[0].user_id).toBe(testUserId);
    expect(typeof facts[0].contexto.temperatura_promedio).toBe('number');
    expect(facts[0].contexto.clima).not.toBe('Desconocido');

    const rechazos = await prisma.staging_Rechazos.findMany({
      where: {
        user_id: testUserId,
        datos_originales: {
          path: ['Marker'],
          equals: TEST_REJECTION_MARKER,
        },
      },
    });
    expect(rechazos).toHaveLength(1);
    expect(rechazos[0].motivo_error).toContain('Cantidad de venta inválida');
  });

  it('GET /api/v1/analytics/storytelling and GET /api/v1/analytics/forecast/ventas should return executive storytelling and 3-month forecast isolated by user_id', async () => {
    const cliente = await prisma.dim_Cliente.create({
      data: {
        user_id: testUserId,
        nombre: `${TEST_CLIENT_PREFIX}ANALYTICS`,
        categoria: 'Corporativo',
        zona: 'Norte',
      },
    });
    const producto = await prisma.dim_Producto.create({
      data: {
        user_id: testUserId,
        nombre: `${TEST_PRODUCT_PREFIX}ANALYTICS`,
        categoria: 'Hardware',
        precio_base: 500,
      },
    });
    const contexto = await prisma.dim_Contexto.create({
      data: {
        temperatura_promedio: 22,
        clima: '__E2E_SOLEADO__',
        evento_anomalo: null,
      },
    });

    const meses = [
      { fecha: new Date('2024-01-15T00:00:00.000Z'), mes: 1, monto: 1000 },
      { fecha: new Date('2024-02-15T00:00:00.000Z'), mes: 2, monto: 1500 },
      { fecha: new Date('2024-03-15T00:00:00.000Z'), mes: 3, monto: 2000 },
    ];

    for (const item of meses) {
      const tiempo = await prisma.dim_Tiempo.create({
        data: {
          fecha: item.fecha,
          anio: 2024,
          mes: item.mes,
          trimestre: 1,
        },
      });

      await prisma.fact_Ventas.create({
        data: {
          user_id: testUserId,
          tiempo_id: tiempo.id,
          cliente_id: cliente.id,
          producto_id: producto.id,
          id_contexto: contexto.id_contexto,
          cantidad: 2,
          monto_total: item.monto,
          tiempo_entrega_minutos: 30,
        },
      });
    }

    mockAiStorytelling.mockResolvedValue(
      'Crecimiento sostenido mensual de $500 en Zona Norte; recomendamos ampliar capacidad logística.',
    );

    const storytellingResponse = await request(app.getHttpServer())
      .get('/api/v1/analytics/storytelling')
      .set('Authorization', `Bearer ${authToken}`)
      .expect(200);

    expect(storytellingResponse.text).toContain('Zona Norte');
    expect(storytellingResponse.headers['x-ratelimit-limit']).toBe('5');
    expect(mockAiStorytelling).toHaveBeenCalledTimes(1);

    const forecastResponse = await request(app.getHttpServer())
      .get('/api/v1/analytics/forecast/ventas')
      .set('Authorization', `Bearer ${authToken}`)
      .expect(200);

    expect(forecastResponse.headers['x-ratelimit-limit']).toBe('60');

    const forecast = forecastResponse.body as SalesForecastResponse;
    expect(forecast.historico).toEqual([
      { anio: 2024, mes: 1, monto_total: 1000 },
      { anio: 2024, mes: 2, monto_total: 1500 },
      { anio: 2024, mes: 3, monto_total: 2000 },
    ]);
    expect(forecast.proyecciones).toEqual([
      { anio: 2024, mes: 4, monto_proyectado: 2500 },
      { anio: 2024, mes: 5, monto_proyectado: 3000 },
      { anio: 2024, mes: 6, monto_proyectado: 3500 },
    ]);

    mockAiRecommendations.mockResolvedValue([
      {
        titulo: 'Focalizar Campañas en Zona Norte',
        kpi_objetivo: 'Ticket Promedio',
        nivel_impacto: 'Alto',
        instruccion_paso_a_paso: 'Priorizar inventario de hardware.',
      },
    ]);

    const recsResponse = await request(app.getHttpServer())
      .get('/api/v1/analytics/recommendations')
      .set('Authorization', `Bearer ${authToken}`)
      .expect(200);

    expect(Array.isArray(recsResponse.body)).toBe(true);
    expect(recsResponse.body[0].titulo).toBe('Focalizar Campañas en Zona Norte');
    expect(recsResponse.body[0].kpi_objetivo).toBe('Ticket Promedio');
    expect(mockAiRecommendations).toHaveBeenCalledTimes(1);
  });

  it('POST /api/v1/data-ingestion/upload-excel should reject non-xlsx mimetype with 400', async () => {
    await request(app.getHttpServer())
      .post('/api/v1/data-ingestion/upload-excel')
      .set('Authorization', `Bearer ${authToken}`)
      .attach('file', Buffer.from('a,b,c'), {
        filename: 'data.csv',
        contentType: 'text/csv',
      })
      .expect(400);
  });

  it('POST /api/v1/data-ingestion/upload-excel should reject missing file with 400', async () => {
    await request(app.getHttpServer())
      .post('/api/v1/data-ingestion/upload-excel')
      .set('Authorization', `Bearer ${authToken}`)
      .expect(400);
  });

  it('POST /api/v1/data-ingestion/upload-excel should reject corrupt .xlsx buffer with 400', async () => {
    await request(app.getHttpServer())
      .post('/api/v1/data-ingestion/upload-excel')
      .set('Authorization', `Bearer ${authToken}`)
      .attach('file', Buffer.from('corrupt-content'), {
        filename: 'corrupt.xlsx',
        contentType:
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      })
      .expect(400);
  });

  it('POST /api/v1/data-ingestion/upload-excel should reject files > 5MB with 400', async () => {
    const oversizedBuffer = Buffer.alloc(5 * 1024 * 1024 + 1024);

    await request(app.getHttpServer())
      .post('/api/v1/data-ingestion/upload-excel')
      .set('Authorization', `Bearer ${authToken}`)
      .attach('file', oversizedBuffer, {
        filename: 'large.xlsx',
        contentType:
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      })
      .expect(400);
  });

  it('should enforce strict rate limit (5 req/min -> 429) on protected endpoints while allowing >5 on general endpoints', async () => {
    for (let i = 0; i < 6; i++) {
      const res = await request(app.getHttpServer()).get('/api/v1').expect(200);
      expect(res.headers['x-ratelimit-limit']).toBe('60');
    }

    // storytelling already had 1 request in the earlier analytics test -> 4 more succeed, 6th returns 429
    for (let i = 0; i < 4; i++) {
      await request(app.getHttpServer())
        .get('/api/v1/analytics/storytelling')
        .set('Authorization', `Bearer ${authToken}`)
        .expect(200);
    }
    await request(app.getHttpServer())
      .get('/api/v1/analytics/storytelling')
      .set('Authorization', `Bearer ${authToken}`)
      .expect(429);

    // upload-excel already had 5 requests in the previous upload tests -> 6th returns 429
    await request(app.getHttpServer())
      .post('/api/v1/data-ingestion/upload-excel')
      .set('Authorization', `Bearer ${authToken}`)
      .expect(429);
  });
});
