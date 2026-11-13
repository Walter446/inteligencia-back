import {
  BadRequestException,
  InternalServerErrorException,
} from '@nestjs/common';
import { AiProcessorService } from './ai-processor.service';

describe('AiProcessorService', () => {
  const originalApiKey = process.env.GEMINI_API_KEY;

  afterEach(() => {
    process.env.GEMINI_API_KEY = originalApiKey;
  });

  it('should throw BadRequestException if filasExcel is empty', async () => {
    process.env.GEMINI_API_KEY = 'test-key';
    const service = new AiProcessorService();

    await expect(service.transformarDatosExcel([])).rejects.toThrow(
      BadRequestException,
    );
  });

  it('should throw InternalServerErrorException if GEMINI_API_KEY is not set', async () => {
    delete process.env.GEMINI_API_KEY;
    const service = new AiProcessorService();

    await expect(
      service.transformarDatosExcel([{ cliente: 'Test' }]),
    ).rejects.toThrow(InternalServerErrorException);
  });

  it('should clean markdown fences and parse valid JSON array from Gemini', async () => {
    process.env.GEMINI_API_KEY = 'test-key';
    const service = new AiProcessorService();

    const expected = [
      {
        cliente: { nombre: 'ACME', categoria: 'Corporativo', zona: 'Norte' },
        producto: {
          nombre: 'Laptop',
          categoria: 'Tecnología',
          precio_base: 1200,
        },
        venta: { cantidad: 2, monto_total: 2400, tiempo_entrega_minutos: 45 },
      },
    ];

    const mockGenerateContent = jest.fn().mockResolvedValue({
      response: {
        text: () => '```json\n' + JSON.stringify(expected) + '\n```',
      },
    });

    (service as unknown as { model: { generateContent: jest.Mock } }).model = {
      generateContent: mockGenerateContent,
    };

    const result = await service.transformarDatosExcel([{ raw: 'row1' }]);
    expect(mockGenerateContent).toHaveBeenCalledTimes(1);
    expect(result).toEqual(expected);
  });

  it('should throw InternalServerErrorException if Gemini returns non-array JSON', async () => {
    process.env.GEMINI_API_KEY = 'test-key';
    const service = new AiProcessorService();

    (service as unknown as { model: { generateContent: jest.Mock } }).model = {
      generateContent: jest.fn().mockResolvedValue({
        response: {
          text: () => '{"error": "not an array"}',
        },
      }),
    };

    await expect(
      service.transformarDatosExcel([{ raw: 'row1' }]),
    ).rejects.toThrow(InternalServerErrorException);
  });

  it('should map large Excel datasets (>35 rows) using a single AI column mapping plan', async () => {
    process.env.GEMINI_API_KEY = 'test-key';
    const service = new AiProcessorService();

    const mockGenerateContent = jest.fn().mockResolvedValue({
      response: {
        text: () =>
          JSON.stringify({
            cliente: {
              nombreCol: 'Customer',
              nombreDefault: 'Cliente General',
              categoriaCol: 'Channel',
              categoriaDefault: 'Retail',
              zonaCol: 'Region',
              zonaDefault: 'Norte',
            },
            producto: {
              nombreCol: 'Product',
              nombreDefault: 'Producto',
              categoriaCol: 'Category',
              categoriaDefault: 'General',
              precioBaseCol: 'Unit Price',
              precioBaseDefault: 10,
            },
            venta: {
              cantidadCol: 'Units',
              cantidadDefault: 1,
              montoTotalCol: 'Total Revenue',
              tiempoEntregaCol: null,
            },
          }),
      },
    });

    (
      service as unknown as {
        genAI: { getGenerativeModel: jest.Mock };
      }
    ).genAI = {
      getGenerativeModel: jest.fn().mockReturnValue({
        generateContent: mockGenerateContent,
      }),
    };

    const largeRows = Array.from({ length: 60 }, (_, idx) => ({
      Customer: `Client ${idx + 1}`,
      Channel: 'Online',
      Region: 'Norte',
      Product: 'Laptop Pro',
      Category: 'Tech',
      'Unit Price': '$1,000.00',
      Units: 2,
      'Total Revenue': '$2,000.00',
    }));

    const result = await service.transformarDatosExcel(largeRows);
    expect(mockGenerateContent).toHaveBeenCalledTimes(1);
    expect(result).toHaveLength(60);
    expect(result[0]).toEqual({
      cliente: { nombre: 'Client 1', categoria: 'Online', zona: 'Norte' },
      producto: { nombre: 'Laptop Pro', categoria: 'Tech', precio_base: 1000 },
      venta: { cantidad: 2, monto_total: 2000, tiempo_entrega_minutos: null },
    });
  });

  it('should parse valid prescriptive recommendations from Gemini JSON', async () => {
    process.env.GEMINI_API_KEY = 'test-key';
    const service = new AiProcessorService();

    const expectedRecs = [
      {
        titulo: 'Aumentar Ticket Promedio',
        kpi_objetivo: 'Ticket Promedio',
        nivel_impacto: 'Alto',
        instruccion_paso_a_paso: 'Crear promociones cruzadas.',
      },
      {
        titulo: 'Reducir Tiempo de Entrega',
        kpi_objetivo: 'Lead Time',
        nivel_impacto: 'Medio',
        instruccion_paso_a_paso: 'Revisar rutas de despacho.',
      },
      {
        titulo: 'Fidelización de Clientes Top',
        kpi_objetivo: 'Ventas Totales',
        nivel_impacto: 'Alto',
        instruccion_paso_a_paso: 'Programa de recompensas.',
      },
    ];

    const mockGenerateContent = jest.fn().mockResolvedValue({
      response: {
        text: () => JSON.stringify(expectedRecs),
      },
    });

    (
      service as unknown as {
        genAI: { getGenerativeModel: jest.Mock };
      }
    ).genAI = {
      getGenerativeModel: jest.fn().mockReturnValue({
        generateContent: mockGenerateContent,
      }),
    };

    const result = await service.obtenerRecomendacionesPrescriptivas(
      { ventas_totales: 50000, ticket_promedio: 250 },
      'Test System Prompt',
    );

    expect(mockGenerateContent).toHaveBeenCalledTimes(1);
    expect(result).toHaveLength(3);
    expect(result[0].titulo).toBe('Aumentar Ticket Promedio');
    expect(result[0].nivel_impacto).toBe('Alto');
  });
});
