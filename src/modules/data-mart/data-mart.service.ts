import {
  BadRequestException,
  HttpException,
  Injectable,
  InternalServerErrorException,
} from '@nestjs/common';
import { PrismaService } from '../../core/prisma/prisma.service';
import type { TransformedSaleRecord } from '../ai-processor/ai-processor.service';

export interface ContextoOpenDataInput {
  temperatura_promedio: number;
  clima: string;
  evento_anomalo?: string | null;
}

@Injectable()
export class DataMartService {
  constructor(private readonly prisma: PrismaService) {}

  async cargarDatosLimpios(
    userId: number,
    datosTransformados: any[],
    contexto?: ContextoOpenDataInput,
    uploadJobId?: number,
  ): Promise<{ registrosInsertados: number }> {
    if (!Number.isInteger(userId) || userId <= 0) {
      throw new BadRequestException(
        'Identificador de usuario obligatorio para aislar datos en el Data Mart.',
      );
    }

    if (!Array.isArray(datosTransformados) || datosTransformados.length === 0) {
      throw new BadRequestException(
        'No se recibieron registros transformados para cargar en el Data Mart.',
      );
    }

    try {
      const registrosInsertados = await this.prisma.$transaction(async (tx) => {
        let insertados = 0;
        const factVentasData: {
          user_id: number;
          upload_job_id: number | null;
          tiempo_id: number;
          cliente_id: number;
          producto_id: number;
          id_contexto: number;
          cantidad: number;
          monto_total: number;
          tiempo_entrega_minutos: number | null;
        }[] = [];

        for (const item of datosTransformados as TransformedSaleRecord[]) {
          if (!item?.cliente || !item?.producto || !item?.venta) {
            throw new BadRequestException(
              'Estructura de registro transformado inválida: faltan cliente, producto o venta.',
            );
          }

          const clienteNombre = String(item.cliente.nombre ?? '').trim();
          const clienteCategoria = String(item.cliente.categoria ?? '').trim();
          const clienteZona = String(item.cliente.zona ?? '').trim();

          const productoNombre = String(item.producto.nombre ?? '').trim();
          const productoCategoria = String(
            item.producto.categoria ?? '',
          ).trim();
          const precioBase = Number(item.producto.precio_base);

          const cantidad = Number(item.venta.cantidad);
          const montoTotal = Number(item.venta.monto_total);
          const tiempoEntregaRaw = item.venta.tiempo_entrega_minutos;
          const tiempoEntrega =
            tiempoEntregaRaw !== null && tiempoEntregaRaw !== undefined
              ? Number(tiempoEntregaRaw)
              : null;

          if (
            !clienteNombre ||
            !clienteCategoria ||
            !clienteZona ||
            !productoNombre ||
            !productoCategoria ||
            Number.isNaN(precioBase) ||
            !Number.isInteger(cantidad) ||
            Number.isNaN(montoTotal) ||
            (tiempoEntrega !== null && !Number.isInteger(tiempoEntrega))
          ) {
            throw new BadRequestException(
              'Datos inválidos en el registro transformado para insertar en el Data Mart.',
            );
          }

          const now = new Date();
          const fechaActual = new Date(
            Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
          );
          const anio = fechaActual.getUTCFullYear();
          const mes = fechaActual.getUTCMonth() + 1;
          const trimestre = Math.ceil(mes / 3);

          const dimTiempo = await tx.dim_Tiempo.upsert({
            where: { fecha: fechaActual },
            update: {},
            create: {
              fecha: fechaActual,
              anio,
              mes,
              trimestre,
            },
          });

          // Aislamiento estricto por user_id en Dim_Cliente
          let dimCliente = await tx.dim_Cliente.findFirst({
            where: {
              user_id: userId,
              nombre: clienteNombre,
              categoria: clienteCategoria,
              zona: clienteZona,
            },
          });

          if (!dimCliente) {
            dimCliente = await tx.dim_Cliente.create({
              data: {
                user_id: userId,
                nombre: clienteNombre,
                categoria: clienteCategoria,
                zona: clienteZona,
              },
            });
          }

          // Aislamiento estricto por user_id en Dim_Producto
          let dimProducto = await tx.dim_Producto.findFirst({
            where: {
              user_id: userId,
              nombre: productoNombre,
              categoria: productoCategoria,
            },
          });

          if (!dimProducto) {
            dimProducto = await tx.dim_Producto.create({
              data: {
                user_id: userId,
                nombre: productoNombre,
                categoria: productoCategoria,
                precio_base: precioBase,
              },
            });
          }

          const contextoData = {
            temperatura_promedio:
              contexto?.temperatura_promedio !== undefined
                ? Number(contexto.temperatura_promedio)
                : 20,
            clima: String(contexto?.clima ?? 'Desconocido').trim(),
            evento_anomalo: contexto?.evento_anomalo ?? null,
          };

          let dimContexto = await tx.dim_Contexto.findFirst({
            where: {
              temperatura_promedio: contextoData.temperatura_promedio,
              clima: contextoData.clima,
              evento_anomalo: contextoData.evento_anomalo,
            },
          });

          if (!dimContexto) {
            dimContexto = await tx.dim_Contexto.create({
              data: contextoData,
            });
          }

          factVentasData.push({
            user_id: userId,
            upload_job_id: uploadJobId ?? null,
            tiempo_id: dimTiempo.id,
            cliente_id: dimCliente.id,
            producto_id: dimProducto.id,
            id_contexto: dimContexto.id_contexto,
            cantidad,
            monto_total: montoTotal,
            tiempo_entrega_minutos: tiempoEntrega,
          });
        }

        if (factVentasData.length > 0) {
          if (typeof tx.fact_Ventas?.createMany === 'function') {
            const bulkResult = await tx.fact_Ventas.createMany({
              data: factVentasData,
            });
            insertados = bulkResult.count;
          } else {
            for (const row of factVentasData) {
              await tx.fact_Ventas.create({ data: row });
              insertados += 1;
            }
          }
        }

        return insertados;
      });

      return { registrosInsertados };
    } catch (error) {
      if (error instanceof HttpException) {
        throw error;
      }

      throw new InternalServerErrorException(
        `Error al cargar datos en el Data Mart (rollback ejecutado): ${
          error instanceof Error ? error.message : 'Error desconocido'
        }`,
      );
    }
  }
}
