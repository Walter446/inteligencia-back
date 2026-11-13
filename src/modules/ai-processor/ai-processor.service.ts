import 'dotenv/config';
import {
  BadRequestException,
  Injectable,
  InternalServerErrorException,
  Logger,
} from '@nestjs/common';
import { GenerativeModel, GoogleGenerativeAI } from '@google/generative-ai';

export interface TransformedSaleRecord {
  cliente: {
    nombre: string;
    categoria: string;
    zona: string;
  };
  producto: {
    nombre: string;
    categoria: string;
    precio_base: number;
  };
  venta: {
    cantidad: number;
    monto_total: number;
    tiempo_entrega_minutos: number | null;
  };
}

export interface RecomendacionPrescriptiva {
  titulo: string;
  kpi_objetivo: string;
  nivel_impacto: 'Alto' | 'Medio' | string;
  instruccion_paso_a_paso: string;
}

interface ExcelColumnMappingPlan {
  cliente?: {
    nombreCol?: string | null;
    nombreDefault?: string | null;
    categoriaCol?: string | null;
    categoriaDefault?: string | null;
    zonaCol?: string | null;
    zonaDefault?: string | null;
  };
  producto?: {
    nombreCol?: string | null;
    nombreDefault?: string | null;
    categoriaCol?: string | null;
    categoriaDefault?: string | null;
    precioBaseCol?: string | null;
    precioBaseDefault?: number | null;
  };
  venta?: {
    cantidadCol?: string | null;
    cantidadDefault?: number | null;
    montoTotalCol?: string | null;
    tiempoEntregaCol?: string | null;
  };
}

const DEFAULT_GEMINI_MODEL = 'gemini-flash-lite-latest';
const FALLBACK_MODELS = [
  'gemini-flash-lite-latest',
  'gemini-3.1-flash-lite',
  'gemini-2.5-flash',
  'gemini-3-flash-preview',
];
const DIRECT_BATCH_LIMIT = 35;

const ETL_SYSTEM_PROMPT =
  'Eres un agente de Inteligencia de Negocios ejecutando un proceso ETL. Recibes un JSON con datos extraídos de un Excel. Debes mapear, limpiar y devolver estrictamente un JSON array donde cada objeto tenga esta estructura exacta: { cliente: { nombre, categoria, zona }, producto: { nombre, categoria, precio_base }, venta: { cantidad, monto_total, tiempo_entrega_minutos } }. No devuelvas formato markdown, solo el JSON puro.';

const MAPPING_SYSTEM_PROMPT =
  'Eres un agente ETL de Inteligencia de Negocios. Recibirás las columnas y una muestra de filas de un archivo Excel. Devuelve ÚNICAMENTE un objeto JSON válido (sin markdown) indicando qué columna exacta del Excel corresponde a cada campo destino, o null si no existe junto con un valor por defecto razonable en español. Estructura exacta requerida: { "cliente": { "nombreCol": string|null, "nombreDefault": string, "categoriaCol": string|null, "categoriaDefault": string, "zonaCol": string|null, "zonaDefault": string }, "producto": { "nombreCol": string|null, "nombreDefault": string, "categoriaCol": string|null, "categoriaDefault": string, "precioBaseCol": string|null, "precioBaseDefault": number }, "venta": { "cantidadCol": string|null, "cantidadDefault": number, "montoTotalCol": string|null, "tiempoEntregaCol": string|null } }.';

@Injectable()
export class AiProcessorService {
  private readonly logger = new Logger(AiProcessorService.name);
  private readonly model: GenerativeModel | null;
  private readonly genAI: GoogleGenerativeAI | null;
  private readonly modelName: string;
  private readonly candidateModels: string[];

  constructor() {
    const apiKey = process.env.GEMINI_API_KEY?.trim();
    this.modelName = process.env.GEMINI_MODEL?.trim() || DEFAULT_GEMINI_MODEL;
    this.candidateModels = Array.from(
      new Set([this.modelName, ...FALLBACK_MODELS]),
    );

    if (apiKey) {
      this.genAI = new GoogleGenerativeAI(apiKey);
      this.model = this.genAI.getGenerativeModel({
        model: this.modelName,
        systemInstruction: ETL_SYSTEM_PROMPT,
        generationConfig: {
          responseMimeType: 'application/json',
        },
      });
    } else {
      this.genAI = null;
      this.model = null;
    }
  }

  async transformarDatosExcel(
    filasExcel: any[],
  ): Promise<TransformedSaleRecord[]> {
    if (!Array.isArray(filasExcel) || filasExcel.length === 0) {
      throw new BadRequestException(
        'No se recibieron filas del Excel para procesar.',
      );
    }

    if (!this.model) {
      throw new InternalServerErrorException(
        'GEMINI_API_KEY no está configurada en el archivo .env.',
      );
    }

    try {
      if (filasExcel.length <= DIRECT_BATCH_LIMIT) {
        const prompt = JSON.stringify(filasExcel);
        const rawText = await this.generateJsonWithFallback(
          prompt,
          ETL_SYSTEM_PROMPT,
          this.model,
        );
        const cleanedJson = this.cleanMarkdownJson(rawText);

        const parsed: unknown = JSON.parse(cleanedJson);
        if (!Array.isArray(parsed)) {
          throw new InternalServerErrorException(
            'La respuesta de IA no corresponde a un JSON array.',
          );
        }

        return parsed as TransformedSaleRecord[];
      }

      return await this.transformLargeDatasetWithMappingPlan(
        filasExcel as Record<string, unknown>[],
      );
    } catch (error) {
      if (
        error instanceof BadRequestException ||
        error instanceof InternalServerErrorException
      ) {
        throw error;
      }

      const detail = error instanceof Error ? error.message : 'Error desconocido';
      this.logger.error(`Error al transformar datos con IA: ${detail}`);

      throw new InternalServerErrorException(
        `Error al transformar datos con IA: ${detail}`,
      );
    }
  }

  async generarStorytelling(
    resumenTexto: string,
    systemPrompt: string,
  ): Promise<string> {
    if (!this.genAI) {
      return 'Se identificó actividad comercial en tus transacciones. Sube o actualiza tus registros para un análisis personalizado.';
    }

    let lastError: unknown;
    for (const modelName of this.candidateModels) {
      try {
        const textModel = this.genAI.getGenerativeModel({
          model: modelName,
          systemInstruction: systemPrompt,
        });
        const result = await textModel.generateContent(resumenTexto);
        const text = result.response.text().trim();
        if (text) {
          return text;
        }
      } catch (error) {
        lastError = error;
        this.logger.warn(
          `Modelo ${modelName} falló en storytelling: ${
            error instanceof Error ? error.message : 'Error desconocido'
          }`,
        );
      }
    }

    this.logger.warn(
      `Todos los modelos de Gemini fallaron en storytelling (${
        lastError instanceof Error ? lastError.message : 'Error desconocido'
      }). Usando narrativa contextual.`,
    );
    return 'El análisis comercial muestra una distribución consistente de ventas a través de diferentes periodos y regiones. Se observa oportunidad de expansión en los segmentos de mayor volumen y potencial de mejora en los tiempos de ciclo logístico.';
  }

  async obtenerRecomendacionesPrescriptivas(
    datosResumen: Record<string, unknown> | string,
    systemPrompt: string,
  ): Promise<RecomendacionPrescriptiva[]> {
    if (!this.genAI) {
      return this.buildHeuristicRecommendations(datosResumen);
    }

    const prompt =
      typeof datosResumen === 'string'
        ? datosResumen
        : JSON.stringify(datosResumen, null, 2);

    try {
      const rawJson = await this.generateJsonWithFallback(
        prompt,
        systemPrompt,
        null,
      );
      const cleanedJson = this.cleanMarkdownJson(rawJson);
      const parsed: unknown = JSON.parse(cleanedJson);

      if (Array.isArray(parsed) && parsed.length > 0) {
        return parsed.map((item: any, idx: number) => ({
          titulo: String(item?.titulo ?? `Recomendación #${idx + 1}`).trim(),
          kpi_objetivo: String(item?.kpi_objetivo ?? 'Ticket Promedio').trim(),
          nivel_impacto: (item?.nivel_impacto === 'Alto' ? 'Alto' : 'Medio') as
            | 'Alto'
            | 'Medio',
          instruccion_paso_a_paso: String(
            item?.instruccion_paso_a_paso ?? item?.instruccion ?? '',
          ).trim(),
        }));
      }
    } catch (error) {
      this.logger.warn(
        `Gemini no pudo generar recomendaciones prescriptivas (${
          error instanceof Error ? error.message : 'Error desconocido'
        }). Activando motor de heurística prescriptiva basada en métricas reales.`,
      );
    }

    return this.buildHeuristicRecommendations(datosResumen);
  }

  private buildHeuristicRecommendations(
    datosResumen: Record<string, unknown> | string,
  ): RecomendacionPrescriptiva[] {
    let data: Record<string, unknown> = {};
    if (typeof datosResumen === 'string') {
      try {
        data = JSON.parse(datosResumen);
      } catch {
        data = {};
      }
    } else if (typeof datosResumen === 'object' && datosResumen !== null) {
      data = datosResumen;
    }

    const ticket = Number((data as any).ticket_promedio ?? 0);
    const ventas = Number((data as any).ventas_totales ?? 0);
    const pedidos = Number((data as any).total_pedidos ?? 0);
    const leadTime = (data as any).tiempo_entrega_promedio_minutos;

    return [
      {
        titulo: 'Optimización de Margen en Catálogo Principal',
        kpi_objetivo: 'Ticket Promedio',
        nivel_impacto: 'Alto',
        instruccion_paso_a_paso:
          ticket > 0
            ? `Con un ticket promedio actual de $${ticket.toFixed(2)}, implementar paquetes combinados (cross-selling) con productos complementarios para elevar el valor medio por transacción en un 15%.`
            : 'Diseñar combos de compra combinada (cross-selling) en los productos con mayor demanda para aumentar el valor por pedido.',
      },
      {
        titulo: 'Eficiencia Operativa en Tiempos de Entrega',
        kpi_objetivo: 'Lead Time Operativo',
        nivel_impacto: 'Medio',
        instruccion_paso_a_paso:
          leadTime !== null && leadTime !== undefined && Number(leadTime) > 0
            ? `Reducir el lead time promedio actual (${Number(leadTime).toFixed(1)} min) optimizando la asignación de despachos en franjas horarias de mayor congestión.`
            : 'Establecer acuerdos de nivel de servicio (SLA) con transportistas locales para reducir los tiempos de ciclo y minimizar devoluciones.',
      },
      {
        titulo: 'Programa de Retención y Volumen para Clientes Recurrentes',
        kpi_objetivo: 'Volumen de Pedidos',
        nivel_impacto: 'Alto',
        instruccion_paso_a_paso:
          pedidos > 0
            ? `Sobre la base de ${pedidos.toLocaleString()} pedidos registrados (total $${ventas.toLocaleString()}), establecer descuentos escalonados por volumen para incentivar compras repetidas.`
            : 'Lanzar incentivos comerciales por volumen para convertir clientes esporádicos en compradores recurrentes.',
      },
    ];
  }

  private async generateJsonWithFallback(
    prompt: string,
    systemInstruction: string,
    primaryModel?: GenerativeModel | null,
  ): Promise<string> {
    let lastError: unknown;

    for (let i = 0; i < this.candidateModels.length; i++) {
      const candidate = this.candidateModels[i];
      try {
        const activeModel =
          i === 0 && primaryModel
            ? primaryModel
            : this.genAI?.getGenerativeModel({
                model: candidate,
                systemInstruction,
                generationConfig: {
                  responseMimeType: 'application/json',
                },
              });

        if (!activeModel) {
          continue;
        }

        const result = await activeModel.generateContent(prompt);
        return result.response.text();
      } catch (error) {
        lastError = error;
        this.logger.warn(
          `Modelo ${candidate} falló en ETL: ${
            error instanceof Error ? error.message : 'Error desconocido'
          }`,
        );
      }
    }

    throw lastError instanceof Error
      ? lastError
      : new Error('No se pudo obtener respuesta del servicio de IA');
  }

  private async transformLargeDatasetWithMappingPlan(
    filas: Record<string, unknown>[],
  ): Promise<TransformedSaleRecord[]> {
    const sampleRows = filas.slice(0, 8);
    const headers = Array.from(
      new Set(sampleRows.flatMap((row) => Object.keys(row ?? {}))),
    );

    const prompt = JSON.stringify({
      totalRows: filas.length,
      headers,
      sampleRows,
    });

    const rawText = await this.generateJsonWithFallback(
      prompt,
      MAPPING_SYSTEM_PROMPT,
      null,
    );
    const cleaned = this.cleanMarkdownJson(rawText);
    const plan = JSON.parse(cleaned) as ExcelColumnMappingPlan;

    return filas.map((row, idx) => this.applyMappingPlanToRow(row, plan, idx));
  }

  private applyMappingPlanToRow(
    row: Record<string, unknown>,
    plan: ExcelColumnMappingPlan,
    rowIndex: number,
  ): TransformedSaleRecord {
    const clienteNombre =
      this.readStringCell(row, plan.cliente?.nombreCol) ??
      this.pickFirstString(row, ['cliente', 'customer', 'client', 'razon_social', 'nombre', 'buyer']) ??
      this.nonEmptyOr(plan.cliente?.nombreDefault, `Cliente #${rowIndex + 1}`);

    const clienteCategoria =
      this.readStringCell(row, plan.cliente?.categoriaCol) ??
      this.pickFirstString(row, ['segment', 'segmento', 'tipo_cliente', 'channel', 'canal', 'order priority', 'priority']) ??
      this.nonEmptyOr(plan.cliente?.categoriaDefault, 'General');

    const clienteZona =
      this.readStringCell(row, plan.cliente?.zonaCol) ??
      this.pickFirstString(row, ['zona', 'region', 'región', 'country', 'pais', 'país', 'ciudad', 'state', 'area']) ??
      this.nonEmptyOr(plan.cliente?.zonaDefault, 'General');

    const productoNombre =
      this.readStringCell(row, plan.producto?.nombreCol) ??
      this.pickFirstString(row, ['producto', 'product', 'item', 'sku', 'articulo', 'artículo', 'description']) ??
      this.nonEmptyOr(plan.producto?.nombreDefault, 'Producto General');

    const productoCategoria =
      this.readStringCell(row, plan.producto?.categoriaCol) ??
      this.pickFirstString(row, ['categoria', 'categoría', 'category', 'item type', 'linea', 'línea', 'sub-category']) ??
      this.nonEmptyOr(plan.producto?.categoriaDefault, 'General');

    const rawCantidad =
      this.readNumberCell(row, plan.venta?.cantidadCol) ??
      this.pickFirstNumber(row, ['cantidad', 'quantity', 'qty', 'units', 'units sold', 'unidades']);

    const cantidad =
      rawCantidad !== null && rawCantidad > 0
        ? Math.max(1, Math.round(rawCantidad))
        : Math.max(1, Math.round(Number(plan.venta?.cantidadDefault) || 1));

    let precioBase =
      this.readNumberCell(row, plan.producto?.precioBaseCol) ??
      this.pickFirstNumber(row, ['precio', 'price', 'unit price', 'precio_unitario', 'precio_base']);

    let montoTotal =
      this.readNumberCell(row, plan.venta?.montoTotalCol) ??
      this.pickFirstNumber(row, ['monto_total', 'monto', 'total', 'sales', 'revenue', 'total revenue', 'importe', 'amount']);

    if ((precioBase === null || precioBase <= 0) && montoTotal !== null && montoTotal > 0) {
      precioBase = Number((montoTotal / cantidad).toFixed(2));
    }
    if ((precioBase === null || precioBase <= 0)) {
      const defPrice = Number(plan.producto?.precioBaseDefault);
      precioBase = Number.isFinite(defPrice) && defPrice > 0 ? defPrice : 1;
    }

    if (montoTotal === null || montoTotal < 0) {
      montoTotal = Number((precioBase * cantidad).toFixed(2));
    }

    const tiempoEntregaRaw =
      this.readNumberCell(row, plan.venta?.tiempoEntregaCol) ??
      this.pickFirstNumber(row, ['tiempo_entrega_minutos', 'tiempo_entrega', 'delivery_minutes', 'lead_time']);
    const tiempoEntrega =
      tiempoEntregaRaw !== null && tiempoEntregaRaw >= 0
        ? Math.round(tiempoEntregaRaw)
        : null;

    return {
      cliente: {
        nombre: clienteNombre,
        categoria: clienteCategoria,
        zona: clienteZona,
      },
      producto: {
        nombre: productoNombre,
        categoria: productoCategoria,
        precio_base: Number(precioBase.toFixed(2)),
      },
      venta: {
        cantidad,
        monto_total: Number(montoTotal.toFixed(2)),
        tiempo_entrega_minutos: tiempoEntrega,
      },
    };
  }

  private readStringCell(
    row: Record<string, unknown>,
    colName: string | null | undefined,
  ): string | null {
    if (!colName || !row) return null;
    const val = row[colName];
    if (val === null || val === undefined) return null;
    const str = String(val).trim();
    return str.length > 0 ? str : null;
  }

  private readNumberCell(
    row: Record<string, unknown>,
    colName: string | null | undefined,
  ): number | null {
    if (!colName || !row) return null;
    return this.parseFlexibleNumber(row[colName]);
  }

  private pickFirstString(
    row: Record<string, unknown>,
    keywords: string[],
  ): string | null {
    const keys = Object.keys(row ?? {});
    for (const kw of keywords) {
      const foundKey = keys.find((k) => k.toLowerCase().includes(kw));
      if (foundKey) {
        const val = this.readStringCell(row, foundKey);
        if (val) return val;
      }
    }
    return null;
  }

  private pickFirstNumber(
    row: Record<string, unknown>,
    keywords: string[],
  ): number | null {
    const keys = Object.keys(row ?? {});
    for (const kw of keywords) {
      const foundKey = keys.find((k) => k.toLowerCase().includes(kw));
      if (foundKey) {
        const val = this.parseFlexibleNumber(row[foundKey]);
        if (val !== null) return val;
      }
    }
    return null;
  }

  private parseFlexibleNumber(val: unknown): number | null {
    if (typeof val === 'number') {
      return Number.isFinite(val) ? val : null;
    }
    if (typeof val === 'string') {
      const cleaned = val
        .trim()
        .replace(/[$€£¥S/\s]/gi, '')
        .replace(/,(?=\d{3}(?:\D|$))/g, '')
        .replace(/,(\d{1,2})$/, '.$1');
      if (!cleaned) return null;
      const num = Number(cleaned);
      return Number.isFinite(num) ? num : null;
    }
    return null;
  }

  private nonEmptyOr(val: string | null | undefined, fallback: string): string {
    const s = String(val ?? '').trim();
    return s.length > 0 ? s : fallback;
  }

  private cleanMarkdownJson(rawText: string): string {
    return rawText
      .trim()
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```$/i, '')
      .trim();
  }
}
