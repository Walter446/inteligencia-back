import { Injectable } from '@nestjs/common';
import { SimpleLinearRegression } from 'ml-regression-simple-linear';
import { PrismaService } from '../../core/prisma/prisma.service';
import {
  AiProcessorService,
  type RecomendacionPrescriptiva,
} from '../ai-processor/ai-processor.service';

export type { RecomendacionPrescriptiva };

const STORYTELLING_SYSTEM_PROMPT =
  'Eres un analista de datos. Basado en estos resultados, genera un párrafo ejecutivo de Data Storytelling explicando tendencias y recomendando una acción de negocio';

export const PRESCRIPTIVE_SYSTEM_PROMPT =
  'Eres un Consultor de Negocios Senior. Analiza estos datos y el contexto. Devuelve estrictamente un arreglo JSON con 3 recomendaciones accionables para mejorar la rentabilidad. Cada objeto debe tener: titulo (string corto), kpi_objetivo (string, ej. \'Ticket Promedio\'), nivel_impacto (\'Alto\', \'Medio\'), e instruccion_paso_a_paso (string detallado). No uses markdown fuera del JSON.';

export interface MonthlySalesPoint {
  anio: number;
  mes: number;
  monto_total: number;
}

export interface MonthlySalesForecastPoint {
  anio: number;
  mes: number;
  monto_proyectado: number;
}

export interface SalesForecastResponse {
  historico: MonthlySalesPoint[];
  proyecciones: MonthlySalesForecastPoint[];
}

export interface UserCategorySummary {
  name: string;
  amount: number;
  percentage: number;
  count: number;
  topSku: string;
}

export interface UserDashboardSummaryResponse {
  hasData: boolean;
  kpis: {
    totalVentas: number;
    totalPedidos: number;
    totalUnidades: number;
    ticketPromedio: number;
    leadTimePromedioMin: number | null;
  };
  categories: UserCategorySummary[];
  zones: string[];
}

export interface UserTransactionDto {
  id: string;
  client: string;
  clientCategory: string;
  product: string;
  category: string;
  quantity: number;
  amount: number;
  region: string;
  deliveryMinutes: number | null;
  date: string;
  sourceFile: string;
  weather: string;
  temperature: number;
}

export interface StarDimensionRow {
  key: string;
  pedidos: number;
  unidades: number;
  montoTotal: number;
  ticketPromedio: number;
  porcentaje: number;
}

export interface StarSchemaResponse {
  hasData: boolean;
  fact: {
    totalRegistros: number;
    totalUnidades: number;
    montoTotal: number;
    ticketPromedio: number;
  };
  dimensions: {
    cliente: {
      totalUnicos: number;
      zonas: number;
      segmentos: number;
      porZona: StarDimensionRow[];
      porSegmento: StarDimensionRow[];
    };
    producto: {
      totalUnicos: number;
      categorias: number;
      precioPromedio: number;
      porCategoria: StarDimensionRow[];
      topProductos: StarDimensionRow[];
    };
    tiempo: {
      totalPeriodos: number;
      porPeriodo: StarDimensionRow[];
    };
    contexto: {
      totalCondiciones: number;
      temperaturaPromedio: number | null;
      porClima: StarDimensionRow[];
    };
  };
}

@Injectable()
export class AnalyticsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly aiProcessorService: AiProcessorService,
  ) {}

  async generarStorytelling(userId: number): Promise<string> {
    const ventas = await this.prisma.fact_Ventas.findMany({
      where: { user_id: userId },
      select: {
        monto_total: true,
        tiempo: {
          select: {
            anio: true,
            mes: true,
          },
        },
        cliente: {
          select: {
            zona: true,
          },
        },
      },
    });

    if (ventas.length === 0) {
      return 'No existen datos de ventas registrados en tu espacio personal todavía. Sube tu primer archivo Excel (.xlsx) para generar análisis automáticos.';
    }

    const acumuladoPorMesZona = new Map<
      string,
      { anio: number; mes: number; zona: string; total: number; count: number }
    >();

    for (const venta of ventas) {
      const key = `${venta.tiempo.anio}-${venta.tiempo.mes}-${venta.cliente.zona}`;
      const existing = acumuladoPorMesZona.get(key);
      if (existing) {
        existing.total += venta.monto_total;
        existing.count += 1;
      } else {
        acumuladoPorMesZona.set(key, {
          anio: venta.tiempo.anio,
          mes: venta.tiempo.mes,
          zona: venta.cliente.zona,
          total: venta.monto_total,
          count: 1,
        });
      }
    }

    const filasOrdenadas = Array.from(acumuladoPorMesZona.values()).sort(
      (a, b) =>
        a.anio !== b.anio
          ? a.anio - b.anio
          : a.mes !== b.mes
            ? a.mes - b.mes
            : a.zona.localeCompare(b.zona),
    );

    const resumenLineas = filasOrdenadas.map(
      (item) =>
        `- Año ${item.anio}, Mes ${item.mes}, Zona ${item.zona}: $${item.total.toFixed(2)} (${item.count} ventas)`,
    );

    const resumenTexto = `Resumen de ventas totales por mes y por zona:\n${resumenLineas.join('\n')}`;

    const startedAt = Date.now();
    const narrative = await this.aiProcessorService.generarStorytelling(
      resumenTexto,
      STORYTELLING_SYSTEM_PROMPT,
    );

    await this.prisma.usage_Log
      .create({
        data: {
          user_id: userId,
          event_type: 'AI_STORYTELLING',
          path: '/analytics/storytelling',
          metadata: {
            latencyMs: Date.now() - startedAt,
            recordsAnalyzed: ventas.length,
            success: true,
          },
        },
      })
      .catch(() => undefined);

    return narrative;
  }

  async proyectarVentasFuturas(userId: number): Promise<SalesForecastResponse> {
    const ventas = await this.prisma.fact_Ventas.findMany({
      where: { user_id: userId },
      select: {
        monto_total: true,
        tiempo: {
          select: {
            anio: true,
            mes: true,
          },
        },
      },
    });

    if (ventas.length === 0) {
      return {
        historico: [],
        proyecciones: [],
      };
    }

    const acumuladoPorMes = new Map<string, MonthlySalesPoint>();

    for (const venta of ventas) {
      const key = `${venta.tiempo.anio}-${venta.tiempo.mes}`;
      const existing = acumuladoPorMes.get(key);
      if (existing) {
        existing.monto_total = Number(
          (existing.monto_total + venta.monto_total).toFixed(2),
        );
      } else {
        acumuladoPorMes.set(key, {
          anio: venta.tiempo.anio,
          mes: venta.tiempo.mes,
          monto_total: Number(venta.monto_total.toFixed(2)),
        });
      }
    }

    const historico = Array.from(acumuladoPorMes.values()).sort((a, b) =>
      a.anio !== b.anio ? a.anio - b.anio : a.mes - b.mes,
    );

    const baseAnio = historico[0].anio;
    const xValues = historico.map(
      (point) => (point.anio - baseAnio) * 12 + point.mes,
    );
    const yValues = historico.map((point) => point.monto_total);

    const lastX = xValues[xValues.length - 1];
    const proyecciones: MonthlySalesForecastPoint[] = [];

    if (historico.length === 1) {
      const baseline = yValues[0];
      for (let step = 1; step <= 3; step++) {
        const nextX = lastX + step;
        proyecciones.push({
          anio: baseAnio + Math.floor((nextX - 1) / 12),
          mes: ((nextX - 1) % 12) + 1,
          monto_proyectado: Number(baseline.toFixed(2)),
        });
      }

      return { historico, proyecciones };
    }

    const regression = new SimpleLinearRegression(xValues, yValues);

    for (let step = 1; step <= 3; step++) {
      const nextX = lastX + step;
      const predicted = Math.max(0, regression.predict(nextX));

      proyecciones.push({
        anio: baseAnio + Math.floor((nextX - 1) / 12),
        mes: ((nextX - 1) % 12) + 1,
        monto_proyectado: Number(predicted.toFixed(2)),
      });
    }

    return {
      historico,
      proyecciones,
    };
  }

  async getUserDashboardSummary(
    userId: number,
  ): Promise<UserDashboardSummaryResponse> {
    const ventas = await this.prisma.fact_Ventas.findMany({
      where: { user_id: userId },
      select: {
        cantidad: true,
        monto_total: true,
        tiempo_entrega_minutos: true,
        cliente: {
          select: { zona: true },
        },
        producto: {
          select: { nombre: true, categoria: true },
        },
      },
    });

    if (ventas.length === 0) {
      return {
        hasData: false,
        kpis: {
          totalVentas: 0,
          totalPedidos: 0,
          totalUnidades: 0,
          ticketPromedio: 0,
          leadTimePromedioMin: null,
        },
        categories: [],
        zones: [],
      };
    }

    let totalVentas = 0;
    let totalUnidades = 0;
    let deliverySum = 0;
    let deliveryCount = 0;
    const zonesSet = new Set<string>();

    const categoryMap = new Map<
      string,
      { amount: number; count: number; topSku: string; topSkuAmount: number }
    >();

    for (const v of ventas) {
      totalVentas += v.monto_total;
      totalUnidades += v.cantidad;
      zonesSet.add(v.cliente.zona);

      if (
        v.tiempo_entrega_minutos !== null &&
        v.tiempo_entrega_minutos !== undefined
      ) {
        deliverySum += v.tiempo_entrega_minutos;
        deliveryCount += 1;
      }

      const catName = v.producto.categoria;
      const existing = categoryMap.get(catName);
      if (existing) {
        existing.amount += v.monto_total;
        existing.count += 1;
        if (v.monto_total > existing.topSkuAmount) {
          existing.topSku = v.producto.nombre;
          existing.topSkuAmount = v.monto_total;
        }
      } else {
        categoryMap.set(catName, {
          amount: v.monto_total,
          count: 1,
          topSku: v.producto.nombre,
          topSkuAmount: v.monto_total,
        });
      }
    }

    const totalPedidos = ventas.length;
    const ticketPromedio = Number((totalVentas / totalPedidos).toFixed(2));
    const leadTimePromedioMin =
      deliveryCount > 0 ? Math.round(deliverySum / deliveryCount) : null;

    const categories: UserCategorySummary[] = Array.from(categoryMap.entries())
      .map(([name, stats]) => ({
        name,
        amount: Number(stats.amount.toFixed(2)),
        percentage:
          totalVentas > 0
            ? Math.round((stats.amount / totalVentas) * 100)
            : 0,
        count: stats.count,
        topSku: stats.topSku,
      }))
      .sort((a, b) => b.amount - a.amount);

    return {
      hasData: true,
      kpis: {
        totalVentas: Number(totalVentas.toFixed(2)),
        totalPedidos,
        totalUnidades,
        ticketPromedio,
        leadTimePromedioMin,
      },
      categories,
      zones: Array.from(zonesSet).sort(),
    };
  }

  async getUserTransactions(userId: number): Promise<UserTransactionDto[]> {
    const rows = await this.prisma.fact_Ventas.findMany({
      where: { user_id: userId },
      orderBy: { id: 'desc' },
      take: 100,
      include: {
        cliente: true,
        producto: true,
        tiempo: true,
        contexto: true,
        uploadJob: {
          select: { file_name: true },
        },
      },
    });

    return rows.map((row) => ({
      id: `#TRX-${row.id}`,
      client: row.cliente.nombre,
      clientCategory: row.cliente.categoria,
      product: row.producto.nombre,
      category: row.producto.categoria,
      quantity: row.cantidad,
      amount: Number(row.monto_total.toFixed(2)),
      region: row.cliente.zona,
      deliveryMinutes: row.tiempo_entrega_minutos,
      date: row.tiempo.fecha.toISOString().slice(0, 10),
      sourceFile: row.uploadJob?.file_name ?? 'Archivo Excel ETL',
      weather: row.contexto.clima,
      temperature: row.contexto.temperatura_promedio,
    }));
  }

  async getStarSchemaSummary(userId: number): Promise<StarSchemaResponse> {
    const ventas = await this.prisma.fact_Ventas.findMany({
      where: { user_id: userId },
      select: {
        cantidad: true,
        monto_total: true,
        cliente_id: true,
        producto_id: true,
        tiempo_id: true,
        id_contexto: true,
        cliente: {
          select: {
            nombre: true,
            categoria: true,
            zona: true,
          },
        },
        producto: {
          select: {
            nombre: true,
            categoria: true,
            precio_base: true,
          },
        },
        tiempo: {
          select: {
            anio: true,
            mes: true,
            trimestre: true,
          },
        },
        contexto: {
          select: {
            clima: true,
            temperatura_promedio: true,
          },
        },
      },
    });

    if (ventas.length === 0) {
      return {
        hasData: false,
        fact: {
          totalRegistros: 0,
          totalUnidades: 0,
          montoTotal: 0,
          ticketPromedio: 0,
        },
        dimensions: {
          cliente: {
            totalUnicos: 0,
            zonas: 0,
            segmentos: 0,
            porZona: [],
            porSegmento: [],
          },
          producto: {
            totalUnicos: 0,
            categorias: 0,
            precioPromedio: 0,
            porCategoria: [],
            topProductos: [],
          },
          tiempo: {
            totalPeriodos: 0,
            porPeriodo: [],
          },
          contexto: {
            totalCondiciones: 0,
            temperaturaPromedio: null,
            porClima: [],
          },
        },
      };
    }

    let totalUnidades = 0;
    let totalMonto = 0;
    let tempSum = 0;

    const clienteIds = new Set<number>();
    const productoIds = new Set<number>();
    const contextoIds = new Set<number>();
    const zonasSet = new Set<string>();
    const segmentosSet = new Set<string>();
    const categoriasSet = new Set<string>();
    const productPrices = new Map<number, number>();

    type Acc = { pedidos: number; unidades: number; monto: number };
    const zonaMap = new Map<string, Acc>();
    const segmentoMap = new Map<string, Acc>();
    const categoriaMap = new Map<string, Acc>();
    const productoMap = new Map<string, Acc>();
    const periodoMap = new Map<string, Acc & { sortKey: number }>();
    const climaMap = new Map<string, Acc>();

    const accumulate = (
      map: Map<string, Acc>,
      key: string,
      unidades: number,
      monto: number,
    ) => {
      const existing = map.get(key);
      if (existing) {
        existing.pedidos += 1;
        existing.unidades += unidades;
        existing.monto += monto;
      } else {
        map.set(key, { pedidos: 1, unidades, monto });
      }
    };

    const monthLabels = [
      'Ene',
      'Feb',
      'Mar',
      'Abr',
      'May',
      'Jun',
      'Jul',
      'Ago',
      'Sep',
      'Oct',
      'Nov',
      'Dic',
    ];

    for (const v of ventas) {
      totalUnidades += v.cantidad;
      totalMonto += v.monto_total;
      tempSum += v.contexto.temperatura_promedio;

      clienteIds.add(v.cliente_id);
      productoIds.add(v.producto_id);
      contextoIds.add(v.id_contexto);
      productPrices.set(v.producto_id, v.producto.precio_base);

      zonasSet.add(v.cliente.zona);
      segmentosSet.add(v.cliente.categoria);
      categoriasSet.add(v.producto.categoria);

      accumulate(zonaMap, v.cliente.zona, v.cantidad, v.monto_total);
      accumulate(segmentoMap, v.cliente.categoria, v.cantidad, v.monto_total);
      accumulate(categoriaMap, v.producto.categoria, v.cantidad, v.monto_total);
      accumulate(productoMap, v.producto.nombre, v.cantidad, v.monto_total);
      accumulate(climaMap, v.contexto.clima, v.cantidad, v.monto_total);

      const mLabel = monthLabels[v.tiempo.mes - 1] ?? `M${v.tiempo.mes}`;
      const periodKey = `${mLabel} ${v.tiempo.anio} (T${v.tiempo.trimestre})`;
      const sortKey = v.tiempo.anio * 100 + v.tiempo.mes;
      const existingPeriod = periodoMap.get(periodKey);
      if (existingPeriod) {
        existingPeriod.pedidos += 1;
        existingPeriod.unidades += v.cantidad;
        existingPeriod.monto += v.monto_total;
      } else {
        periodoMap.set(periodKey, {
          pedidos: 1,
          unidades: v.cantidad,
          monto: v.monto_total,
          sortKey,
        });
      }
    }

    const toSortedRows = (
      map: Map<string, Acc>,
      limit?: number,
    ): StarDimensionRow[] => {
      const rows = Array.from(map.entries())
        .map(([key, acc]) => ({
          key,
          pedidos: acc.pedidos,
          unidades: acc.unidades,
          montoTotal: Number(acc.monto.toFixed(2)),
          ticketPromedio: Number((acc.monto / acc.pedidos).toFixed(2)),
          porcentaje:
            totalMonto > 0
              ? Math.round((acc.monto / totalMonto) * 1000) / 10
              : 0,
        }))
        .sort((a, b) => b.montoTotal - a.montoTotal);
      return limit ? rows.slice(0, limit) : rows;
    };

    const porPeriodo: StarDimensionRow[] = Array.from(periodoMap.entries())
      .sort((a, b) => a[1].sortKey - b[1].sortKey)
      .map(([key, acc]) => ({
        key,
        pedidos: acc.pedidos,
        unidades: acc.unidades,
        montoTotal: Number(acc.monto.toFixed(2)),
        ticketPromedio: Number((acc.monto / acc.pedidos).toFixed(2)),
        porcentaje:
          totalMonto > 0
            ? Math.round((acc.monto / totalMonto) * 1000) / 10
            : 0,
      }));

    const pricesArr = Array.from(productPrices.values());
    const precioPromedio =
      pricesArr.length > 0
        ? Number(
            (
              pricesArr.reduce((sum, p) => sum + p, 0) / pricesArr.length
            ).toFixed(2),
          )
        : 0;

    return {
      hasData: true,
      fact: {
        totalRegistros: ventas.length,
        totalUnidades,
        montoTotal: Number(totalMonto.toFixed(2)),
        ticketPromedio: Number((totalMonto / ventas.length).toFixed(2)),
      },
      dimensions: {
        cliente: {
          totalUnicos: clienteIds.size,
          zonas: zonasSet.size,
          segmentos: segmentosSet.size,
          porZona: toSortedRows(zonaMap),
          porSegmento: toSortedRows(segmentoMap),
        },
        producto: {
          totalUnicos: productoIds.size,
          categorias: categoriasSet.size,
          precioPromedio,
          porCategoria: toSortedRows(categoriaMap),
          topProductos: toSortedRows(productoMap, 10),
        },
        tiempo: {
          totalPeriodos: porPeriodo.length,
          porPeriodo,
        },
        contexto: {
          totalCondiciones: contextoIds.size,
          temperaturaPromedio: Number((tempSum / ventas.length).toFixed(1)),
          porClima: toSortedRows(climaMap),
        },
      },
    };
  }

  async obtenerRecomendacionesPrescriptivas(
    userId: number,
  ): Promise<RecomendacionPrescriptiva[]> {
    const resumen = await this.prisma.fact_Ventas.aggregate({
      where: { user_id: userId },
      _sum: {
        monto_total: true,
        cantidad: true,
      },
      _avg: {
        monto_total: true,
        tiempo_entrega_minutos: true,
      },
      _count: {
        id: true,
      },
    });

    if (!resumen || resumen._count.id === 0) {
      return [];
    }

    const metricasClave = {
      ventas_totales: Number((resumen._sum.monto_total ?? 0).toFixed(2)),
      total_pedidos: resumen._count.id,
      unidades_totales: resumen._sum.cantidad ?? 0,
      ticket_promedio: Number((resumen._avg.monto_total ?? 0).toFixed(2)),
      tiempo_entrega_promedio_minutos:
        resumen._avg.tiempo_entrega_minutos !== null
          ? Number(resumen._avg.tiempo_entrega_minutos.toFixed(1))
          : null,
    };

    const startedAt = Date.now();
    const recomendaciones =
      await this.aiProcessorService.obtenerRecomendacionesPrescriptivas(
        metricasClave,
        PRESCRIPTIVE_SYSTEM_PROMPT,
      );

    await this.prisma.usage_Log
      .create({
        data: {
          user_id: userId,
          event_type: 'AI_PRESCRIPTIVE_RECOMMENDATIONS',
          path: '/analytics/recommendations',
          metadata: {
            latencyMs: Date.now() - startedAt,
            recordsAnalyzed: resumen._count.id,
            success: true,
          },
        },
      })
      .catch(() => undefined);

    return recomendaciones;
  }
}
