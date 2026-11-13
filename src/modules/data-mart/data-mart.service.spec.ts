import { BadRequestException } from '@nestjs/common';
import { PrismaService } from '../../core/prisma/prisma.service';
import { DataMartService } from './data-mart.service';

describe('DataMartService', () => {
  it('should throw BadRequestException if datosTransformados is empty', async () => {
    const mockPrisma = {} as PrismaService;
    const service = new DataMartService(mockPrisma);

    await expect(service.cargarDatosLimpios(1, [])).rejects.toThrow(
      BadRequestException,
    );
  });

  it('should throw BadRequestException if userId is invalid', async () => {
    const mockPrisma = {} as PrismaService;
    const service = new DataMartService(mockPrisma);

    await expect(service.cargarDatosLimpios(0, [{}])).rejects.toThrow(
      BadRequestException,
    );
  });

  it('should execute sequential transaction and isolate dimensions and Fact_Ventas by userId', async () => {
    const tx = {
      dim_Tiempo: {
        upsert: jest.fn().mockResolvedValue({ id: 10 }),
      },
      dim_Cliente: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({ id: 20 }),
      },
      dim_Producto: {
        findFirst: jest.fn().mockResolvedValue({ id: 30 }),
        create: jest.fn(),
      },
      dim_Contexto: {
        findFirst: jest.fn().mockResolvedValue({ id_contexto: 50 }),
        create: jest.fn(),
      },
      fact_Ventas: {
        create: jest.fn().mockResolvedValue({ id: 40 }),
        createMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
    };

    const mockPrisma = {
      $transaction: jest.fn(
        async (callback: (client: typeof tx) => Promise<number>) =>
          await callback(tx),
      ),
    } as unknown as PrismaService;

    const service = new DataMartService(mockPrisma);

    const result = await service.cargarDatosLimpios(
      99,
      [
        {
          cliente: { nombre: 'Cliente A', categoria: 'VIP', zona: 'Centro' },
          producto: {
            nombre: 'Monitor',
            categoria: 'Hardware',
            precio_base: 300,
          },
          venta: {
            cantidad: 3,
            monto_total: 900,
            tiempo_entrega_minutos: null,
          },
        },
      ],
      undefined,
      15,
    );

    expect(result).toEqual({ registrosInsertados: 1 });
    expect(tx.dim_Cliente.findFirst).toHaveBeenCalledWith({
      where: {
        user_id: 99,
        nombre: 'Cliente A',
        categoria: 'VIP',
        zona: 'Centro',
      },
    });
    expect(tx.dim_Cliente.create).toHaveBeenCalledWith({
      data: {
        user_id: 99,
        nombre: 'Cliente A',
        categoria: 'VIP',
        zona: 'Centro',
      },
    });
    expect(tx.fact_Ventas.createMany).toHaveBeenCalledWith({
      data: [
        {
          user_id: 99,
          upload_job_id: 15,
          tiempo_id: 10,
          cliente_id: 20,
          producto_id: 30,
          id_contexto: 50,
          cantidad: 3,
          monto_total: 900,
          tiempo_entrega_minutos: null,
        },
      ],
    });
  });
});
