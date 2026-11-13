import { AiProcessorService } from '../ai-processor/ai-processor.service';
import { PrismaService } from '../../core/prisma/prisma.service';
import { AnalyticsService } from './analytics.service';

describe('AnalyticsService', () => {
  let service: AnalyticsService;
  let prismaMock: {
    fact_Ventas: { findMany: jest.Mock; aggregate: jest.Mock };
    usage_Log: { create: jest.Mock };
  };
  let aiProcessorMock: {
    generarStorytelling: jest.Mock;
    obtenerRecomendacionesPrescriptivas: jest.Mock;
  };

  beforeEach(() => {
    prismaMock = {
      fact_Ventas: {
        findMany: jest.fn(),
        aggregate: jest.fn(),
      },
      usage_Log: {
        create: jest.fn().mockResolvedValue({ id: 1 }),
      },
    };

    aiProcessorMock = {
      generarStorytelling: jest.fn(),
      obtenerRecomendacionesPrescriptivas: jest.fn(),
    };

    service = new AnalyticsService(
      prismaMock as unknown as PrismaService,
      aiProcessorMock as unknown as AiProcessorService,
    );
  });

  describe('generarStorytelling', () => {
    it('should aggregate sales scoped to userId and call Gemini storytelling', async () => {
      prismaMock.fact_Ventas.findMany.mockResolvedValue([
        {
          monto_total: 1000,
          tiempo: { anio: 2026, mes: 1 },
          cliente: { zona: 'Norte' },
        },
        {
          monto_total: 500,
          tiempo: { anio: 2026, mes: 1 },
          cliente: { zona: 'Norte' },
        },
        {
          monto_total: 2000,
          tiempo: { anio: 2026, mes: 2 },
          cliente: { zona: 'Sur' },
        },
      ]);

      aiProcessorMock.generarStorytelling.mockResolvedValue(
        'Las ventas crecieron 33% hacia febrero impulsadas por la Zona Sur.',
      );

      const resultado = await service.generarStorytelling(42);

      expect(prismaMock.fact_Ventas.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { user_id: 42 },
        }),
      );
      expect(aiProcessorMock.generarStorytelling).toHaveBeenCalledTimes(1);
      expect(resultado).toContain('Zona Sur');
    });

    it('should return message when no sales exist for user', async () => {
      prismaMock.fact_Ventas.findMany.mockResolvedValue([]);

      const resultado = await service.generarStorytelling(42);
      expect(aiProcessorMock.generarStorytelling).not.toHaveBeenCalled();
      expect(resultado).toContain('No existen datos de ventas');
    });
  });

  describe('proyectarVentasFuturas', () => {
    it('should use SimpleLinearRegression scoped to userId to predict next 3 months', async () => {
      prismaMock.fact_Ventas.findMany.mockResolvedValue([
        { monto_total: 1000, tiempo: { anio: 2026, mes: 10 } },
        { monto_total: 1500, tiempo: { anio: 2026, mes: 11 } },
        { monto_total: 2000, tiempo: { anio: 2026, mes: 12 } },
      ]);

      const forecast = await service.proyectarVentasFuturas(7);

      expect(prismaMock.fact_Ventas.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { user_id: 7 },
        }),
      );
      expect(forecast.historico).toEqual([
        { anio: 2026, mes: 10, monto_total: 1000 },
        { anio: 2026, mes: 11, monto_total: 1500 },
        { anio: 2026, mes: 12, monto_total: 2000 },
      ]);
      expect(forecast.proyecciones).toEqual([
        { anio: 2027, mes: 1, monto_proyectado: 2500 },
        { anio: 2027, mes: 2, monto_proyectado: 3000 },
        { anio: 2027, mes: 3, monto_proyectado: 3500 },
      ]);
    });

    it('should handle single-month history gracefully without NaN', async () => {
      prismaMock.fact_Ventas.findMany.mockResolvedValue([
        { monto_total: 1200, tiempo: { anio: 2026, mes: 11 } },
      ]);

      const forecast = await service.proyectarVentasFuturas(7);

      expect(forecast.historico).toHaveLength(1);
      expect(forecast.proyecciones).toEqual([
        { anio: 2026, mes: 12, monto_proyectado: 1200 },
        { anio: 2027, mes: 1, monto_proyectado: 1200 },
        { anio: 2027, mes: 2, monto_proyectado: 1200 },
      ]);
    });

    it('should return empty arrays when no sales history exists', async () => {
      prismaMock.fact_Ventas.findMany.mockResolvedValue([]);

      const forecast = await service.proyectarVentasFuturas(7);
      expect(forecast).toEqual({ historico: [], proyecciones: [] });
    });
  });

  describe('getStarSchemaSummary', () => {
    it('should build star schema fact and 4 dimensions scoped to userId', async () => {
      prismaMock.fact_Ventas.findMany.mockResolvedValue([
        {
          cantidad: 2,
          monto_total: 1000,
          cliente_id: 10,
          producto_id: 20,
          tiempo_id: 30,
          id_contexto: 40,
          cliente: { nombre: 'ACME', categoria: 'Corp', zona: 'Norte' },
          producto: {
            nombre: 'Laptop',
            categoria: 'Tech',
            precio_base: 500,
          },
          tiempo: { anio: 2026, mes: 10, trimestre: 4 },
          contexto: { clima: 'Despejado', temperatura_promedio: 28 },
        },
        {
          cantidad: 1,
          monto_total: 500,
          cliente_id: 11,
          producto_id: 20,
          tiempo_id: 31,
          id_contexto: 41,
          cliente: { nombre: 'Beta', categoria: 'PyME', zona: 'Sur' },
          producto: {
            nombre: 'Laptop',
            categoria: 'Tech',
            precio_base: 500,
          },
          tiempo: { anio: 2026, mes: 11, trimestre: 4 },
          contexto: { clima: 'Lluvia', temperatura_promedio: 24 },
        },
      ]);

      const star = await service.getStarSchemaSummary(99);

      expect(prismaMock.fact_Ventas.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { user_id: 99 } }),
      );
      expect(star.hasData).toBe(true);
      expect(star.fact).toEqual({
        totalRegistros: 2,
        totalUnidades: 3,
        montoTotal: 1500,
        ticketPromedio: 750,
      });
      expect(star.dimensions.cliente.totalUnicos).toBe(2);
      expect(star.dimensions.cliente.zonas).toBe(2);
      expect(star.dimensions.producto.totalUnicos).toBe(1);
      expect(star.dimensions.tiempo.totalPeriodos).toBe(2);
      expect(star.dimensions.contexto.temperaturaPromedio).toBe(26);
    });
  });

  describe('obtenerRecomendacionesPrescriptivas', () => {
    it('should query aggregate scoped strictly to userId and return AI recommendations', async () => {
      prismaMock.fact_Ventas.aggregate.mockResolvedValue({
        _count: { id: 15 },
        _sum: { monto_total: 45000, cantidad: 90 },
        _avg: { monto_total: 3000, tiempo_entrega_minutos: 45 },
      });

      const mockRecommendations = [
        {
          titulo: 'Paquetes Cross-Selling',
          kpi_objetivo: 'Ticket Promedio',
          nivel_impacto: 'Alto',
          instruccion_paso_a_paso: 'Crear combos de licencias con soporte incluido.',
        },
        {
          titulo: 'Optimización de Envíos',
          kpi_objetivo: 'Lead Time',
          nivel_impacto: 'Medio',
          instruccion_paso_a_paso: 'Centralizar distribución en Zona Norte.',
        },
        {
          titulo: 'Descuento por Volumen',
          kpi_objetivo: 'Unidades Vendidas',
          nivel_impacto: 'Alto',
          instruccion_paso_a_paso: 'Ofrecer 5% adicional por órdenes superiores a 5 unidades.',
        },
      ];

      aiProcessorMock.obtenerRecomendacionesPrescriptivas.mockResolvedValue(
        mockRecommendations,
      );

      const result = await service.obtenerRecomendacionesPrescriptivas(88);

      expect(prismaMock.fact_Ventas.aggregate).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { user_id: 88 },
        }),
      );
      expect(
        aiProcessorMock.obtenerRecomendacionesPrescriptivas,
      ).toHaveBeenCalledWith(
        {
          ventas_totales: 45000,
          total_pedidos: 15,
          unidades_totales: 90,
          ticket_promedio: 3000,
          tiempo_entrega_promedio_minutos: 45,
        },
        expect.stringContaining('Eres un Consultor de Negocios Senior'),
      );
      expect(result).toEqual(mockRecommendations);
    });

    it('should return empty array if user has no sales without calling AI', async () => {
      prismaMock.fact_Ventas.aggregate.mockResolvedValue({
        _count: { id: 0 },
        _sum: { monto_total: null, cantidad: null },
        _avg: { monto_total: null, tiempo_entrega_minutos: null },
      });

      const result = await service.obtenerRecomendacionesPrescriptivas(99);

      expect(result).toEqual([]);
      expect(
        aiProcessorMock.obtenerRecomendacionesPrescriptivas,
      ).not.toHaveBeenCalled();
    });
  });
});
