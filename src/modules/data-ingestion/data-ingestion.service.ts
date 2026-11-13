import {
  BadRequestException,
  HttpException,
  Injectable,
  InternalServerErrorException,
} from '@nestjs/common';
import * as ExcelJS from 'exceljs';
import { AiProcessorService } from '../ai-processor/ai-processor.service';
import { DataMartService } from '../data-mart/data-mart.service';

export interface EtlResultResponse {
  message: string;
  registrosProcesados: number;
  registrosInsertados: number;
}

@Injectable()
export class DataIngestionService {
  constructor(
    private readonly aiProcessorService: AiProcessorService,
    private readonly dataMartService: DataMartService,
  ) {}

  async extractValidRowsFromBuffer(
    buffer: Buffer,
  ): Promise<Record<string, unknown>[]> {
    if (!buffer || buffer.length === 0) {
      throw new BadRequestException('El archivo está vacío o corrupto.');
    }

    const workbook = new ExcelJS.Workbook();
    try {
      await workbook.xlsx.load(buffer as unknown as ArrayBuffer);
    } catch {
      throw new BadRequestException(
        'El archivo no es un documento Excel (.xlsx) válido o está corrupto.',
      );
    }

    const worksheet = workbook.worksheets[0];
    if (!worksheet) {
      throw new BadRequestException(
        'El archivo Excel no contiene ninguna hoja de cálculo.',
      );
    }

    const rawRows: unknown[][] = [];

    worksheet.eachRow({ includeEmpty: false }, (row) => {
      const values = Array.isArray(row.values) ? row.values.slice(1) : [];
      const normalizedRow = values.map((cell) => this.normalizeCellValue(cell));

      const hasContent = normalizedRow.some((val) => {
        if (val === null || val === undefined) {
          return false;
        }
        return typeof val === 'string' ? val.trim() !== '' : true;
      });

      if (hasContent) {
        rawRows.push(normalizedRow);
      }
    });

    if (rawRows.length === 0) {
      throw new BadRequestException(
        'El archivo Excel no contiene filas válidas para procesar.',
      );
    }

    const firstRow = rawRows[0];
    const hasHeaderRow =
      rawRows.length > 1 &&
      firstRow.every(
        (cell) =>
          cell === null ||
          cell === undefined ||
          (typeof cell === 'string' && cell.trim().length > 0),
      );

    if (hasHeaderRow) {
      const headers = firstRow.map((cell, index) =>
        typeof cell === 'string' && cell.trim()
          ? cell.trim()
          : `columna_${index + 1}`,
      );

      return rawRows.slice(1).map((row) => {
        const record: Record<string, unknown> = {};
        headers.forEach((header, index) => {
          record[header] = row[index] ?? null;
        });
        return record;
      });
    }

    return rawRows.map((row) => {
      const record: Record<string, unknown> = {};
      row.forEach((value, index) => {
        record[`columna_${index + 1}`] = value ?? null;
      });
      return record;
    });
  }

  async processExcelBuffer(
    userId: number,
    buffer: Buffer,
  ): Promise<EtlResultResponse> {
    if (!Number.isInteger(userId) || userId <= 0) {
      throw new BadRequestException(
        'Identificador de usuario obligatorio para procesar el archivo Excel.',
      );
    }

    try {
      const filasValidas = await this.extractValidRowsFromBuffer(buffer);
      const datosTransformados =
        await this.aiProcessorService.transformarDatosExcel(filasValidas);
      const { registrosInsertados } =
        await this.dataMartService.cargarDatosLimpios(
          userId,
          datosTransformados,
        );

      return {
        message:
          'Proceso ETL completado exitosamente con Inteligencia Artificial',
        registrosProcesados: filasValidas.length,
        registrosInsertados,
      };
    } catch (error) {
      if (error instanceof HttpException) {
        throw error;
      }

      throw new InternalServerErrorException(
        `Error en la orquestación del proceso ETL: ${
          error instanceof Error ? error.message : 'Error desconocido'
        }`,
      );
    }
  }

  private normalizeCellValue(value: ExcelJS.CellValue): unknown {
    if (value === null || value === undefined) {
      return null;
    }

    if (value instanceof Date) {
      return value.toISOString();
    }

    if (typeof value === 'object') {
      if ('result' in value) {
        return value.result ?? null;
      }
      if ('richText' in value && Array.isArray(value.richText)) {
        return value.richText.map((part) => part.text).join('');
      }
      if ('text' in value) {
        return value.text;
      }
    }

    return value;
  }
}
