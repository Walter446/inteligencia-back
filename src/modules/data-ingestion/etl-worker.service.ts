import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { PrismaService } from '../../core/prisma/prisma.service';
import { Prisma } from '../../generated/prisma/client.js';
import {
  AiProcessorService,
  type TransformedSaleRecord,
} from '../ai-processor/ai-processor.service';
import { DataMartService } from '../data-mart/data-mart.service';
import {
  WeatherContextService,
  type WeatherContextData,
} from './weather-context.service';

export interface ExcelProcessEventPayload {
  userId: number;
  jobId: number;
  filas: Record<string, unknown>[];
}

@Injectable()
export class EtlWorkerService {
  private readonly logger = new Logger(EtlWorkerService.name);

  constructor(
    private readonly aiProcessorService: AiProcessorService,
    private readonly dataMartService: DataMartService,
    private readonly prisma: PrismaService,
    private readonly weatherContextService: WeatherContextService,
  ) {}

  @OnEvent('excel.procesar', { async: true })
  async handleExcelProcessing(
    payload: ExcelProcessEventPayload,
  ): Promise<void> {
    const userId = payload?.userId;
    const jobId = payload?.jobId;
    const filas = payload?.filas;

    if (!userId || !Array.isArray(filas) || filas.length === 0) {
      this.logger.warn(
        'Evento excel.procesar recibido sin userId o filas válidas.',
      );
      return;
    }

    const aiStart = Date.now();
    let datosTransformados: TransformedSaleRecord[];
    try {
      datosTransformados =
        await this.aiProcessorService.transformarDatosExcel(filas);

      await this.prisma.usage_Log.create({
        data: {
          user_id: userId,
          event_type: 'AI_ETL_TRANSFORM',
          path: '/data-ingestion/upload-excel',
          metadata: {
            jobId,
            rows: filas.length,
            latencyMs: Date.now() - aiStart,
            success: true,
          },
        },
      });
    } catch (error) {
      const motivoError =
        error instanceof Error
          ? error.message
          : 'Error desconocido en AiProcessorService';
      this.logger.error(`Fallo en transformación IA: ${motivoError}`);

      await this.prisma.usage_Log
        .create({
          data: {
            user_id: userId,
            event_type: 'AI_ETL_TRANSFORM',
            path: '/data-ingestion/upload-excel',
            metadata: {
              jobId,
              rows: filas.length,
              latencyMs: Date.now() - aiStart,
              success: false,
            },
          },
        })
        .catch(() => undefined);

      await this.registrarRechazo(
        userId,
        jobId,
        filas,
        `Error en IA: ${motivoError}`,
      );
      await this.finalizeJob(
        jobId,
        'failed',
        0,
        filas.length,
        'No se pudo completar la organización automática del archivo. Verifica las columnas e inténtalo nuevamente.',
      );
      return;
    }

    let insertados = 0;
    let rechazados = 0;
    const weatherCache = new Map<string, WeatherContextData>();

    // 1. Filtrar y validar calidad de cada registro individualmente
    const registrosValidos: {
      registro: TransformedSaleRecord;
      original: unknown;
    }[] = [];

    for (let index = 0; index < datosTransformados.length; index++) {
      const registro = datosTransformados[index];
      const datosOriginales = filas[index] ?? registro;
      const motivoError = this.validateRecordQuality(registro);

      if (motivoError) {
        rechazados += 1;
        await this.registrarRechazo(userId, jobId, datosOriginales, motivoError);
      } else {
        registrosValidos.push({ registro, original: datosOriginales });
      }
    }

    // 2. Agrupar registros válidos por zona para consolidar clima y transacciones
    const gruposPorZona = new Map<
      string,
      { registro: TransformedSaleRecord; original: unknown }[]
    >();
    for (const item of registrosValidos) {
      const zoneKey = String(item.registro.cliente.zona ?? 'General').trim();
      const list = gruposPorZona.get(zoneKey) ?? [];
      list.push(item);
      gruposPorZona.set(zoneKey, list);
    }

    // 3. Procesamiento en lotes masivos (batching de 250 filas con createMany)
    const BATCH_SIZE = 250;
    for (const [zone, items] of gruposPorZona.entries()) {
      const zoneKeyLower = zone.toLowerCase();
      let contexto = weatherCache.get(zoneKeyLower);
      if (!contexto) {
        contexto = await this.weatherContextService.obtenerClimaActual(zone);
        weatherCache.set(zoneKeyLower, contexto);
      }

      for (let i = 0; i < items.length; i += BATCH_SIZE) {
        const slice = items.slice(i, i + BATCH_SIZE);
        const batchRegistros = slice.map((s) => s.registro);

        try {
          const { registrosInsertados } =
            await this.dataMartService.cargarDatosLimpios(
              userId,
              batchRegistros,
              contexto,
              jobId,
            );
          insertados += registrosInsertados;
        } catch (error) {
          // Si el lote completo falla, procesar fila por fila para aislar errores individuales
          this.logger.warn(
            `Fallo en lote de zona "${zone}". Procesando fila por fila como respaldo granular...`,
          );
          for (const item of slice) {
            try {
              const res = await this.dataMartService.cargarDatosLimpios(
                userId,
                [item.registro],
                contexto,
                jobId,
              );
              insertados += res.registrosInsertados;
            } catch (indivErr) {
              rechazados += 1;
              const errMsg =
                indivErr instanceof Error
                  ? indivErr.message
                  : 'Error transaccional en DataMart';
              await this.registrarRechazo(
                userId,
                jobId,
                item.original,
                errMsg,
              );
            }
          }
        }
      }
    }

    await this.finalizeJob(
      jobId,
      insertados > 0 ? 'completed' : 'failed',
      insertados,
      rechazados,
      insertados === 0
        ? 'Ningún registro superó las validaciones de calidad.'
        : null,
    );

    if (insertados > 0) {
      this.logger.log(
        `ETL en segundo plano completado (usuario #${userId}). Insertados: ${insertados}, Rechazados: ${rechazados}`,
      );
    } else {
      this.logger.warn(
        `Ningún registro superó las validaciones de calidad o carga (usuario #${userId}). Rechazados: ${rechazados}`,
      );
    }
  }

  private async finalizeJob(
    jobId: number | undefined,
    status: string,
    insertedRows: number,
    rejectedRows: number,
    errorMessage: string | null,
  ): Promise<void> {
    if (!jobId) return;
    try {
      await this.prisma.upload_Job.update({
        where: { id: jobId },
        data: {
          status,
          inserted_rows: insertedRows,
          rejected_rows: rejectedRows,
          error_message: errorMessage,
          completed_at: new Date(),
        },
      });
    } catch (err) {
      this.logger.error(
        `No se pudo actualizar Upload_Job #${jobId}: ${
          err instanceof Error ? err.message : 'Error desconocido'
        }`,
      );
    }
  }

  private validateRecordQuality(item: unknown): string | null {
    if (!item || typeof item !== 'object') {
      return 'El registro transformado no es un objeto válido.';
    }

    const record = item as Partial<TransformedSaleRecord>;
    if (!record.cliente || !record.producto || !record.venta) {
      return 'Faltan bloques obligatorios (cliente, producto o venta).';
    }

    const clienteNombre = String(record.cliente.nombre ?? '').trim();
    const clienteCategoria = String(record.cliente.categoria ?? '').trim();
    const clienteZona = String(record.cliente.zona ?? '').trim();

    if (!clienteNombre || !clienteCategoria || !clienteZona) {
      return 'Datos de cliente incompletos (nombre, categoria o zona vacíos).';
    }

    const productoNombre = String(record.producto.nombre ?? '').trim();
    const productoCategoria = String(record.producto.categoria ?? '').trim();
    const precioBase = Number(record.producto.precio_base);

    if (
      !productoNombre ||
      !productoCategoria ||
      !Number.isFinite(precioBase) ||
      precioBase <= 0
    ) {
      return 'Datos de producto inválidos (nombre, categoria o precio_base <= 0).';
    }

    const cantidad = Number(record.venta.cantidad);
    const montoTotal = Number(record.venta.monto_total);
    const tiempoRaw = record.venta.tiempo_entrega_minutos;
    const tiempoEntrega =
      tiempoRaw !== null && tiempoRaw !== undefined ? Number(tiempoRaw) : null;

    if (!Number.isInteger(cantidad) || cantidad <= 0) {
      return 'Cantidad de venta inválida (debe ser un entero positivo).';
    }

    if (!Number.isFinite(montoTotal) || montoTotal < 0) {
      return 'Monto total inválido (debe ser un número mayor o igual a 0).';
    }

    if (
      tiempoEntrega !== null &&
      (!Number.isInteger(tiempoEntrega) || tiempoEntrega < 0)
    ) {
      return 'Tiempo de entrega inválido (debe ser un entero no negativo o null).';
    }

    return null;
  }

  private async registrarRechazo(
    userId: number,
    uploadJobId: number | undefined,
    datosOriginales: unknown,
    motivoError: string,
  ): Promise<void> {
    try {
      await this.prisma.staging_Rechazos.create({
        data: {
          user_id: userId,
          upload_job_id: uploadJobId ?? null,
          datos_originales: datosOriginales as Prisma.InputJsonValue,
          motivo_error: motivoError,
        },
      });
    } catch (auditError) {
      this.logger.error(
        `No se pudo registrar rechazo en Staging_Rechazos: ${
          auditError instanceof Error ? auditError.message : 'Error desconocido'
        }`,
      );
    }
  }
}
