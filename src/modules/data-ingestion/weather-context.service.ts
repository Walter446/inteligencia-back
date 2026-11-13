import { Injectable, Logger } from '@nestjs/common';

export interface WeatherContextData {
  temperatura_promedio: number;
  clima: string;
  evento_anomalo: string | null;
}

interface Coordinates {
  latitude: number;
  longitude: number;
}

interface OpenMeteoResponse {
  current?: {
    temperature_2m?: number;
    weather_code?: number;
  };
}

const PIURA_DEFAULT_COORDS: Coordinates = {
  latitude: -5.1945,
  longitude: -80.6328,
};

const ZONE_COORDINATES: Record<string, Coordinates> = {
  piura: { latitude: -5.1945, longitude: -80.6328 },
  centro: { latitude: -5.1945, longitude: -80.6328 },
  castilla: { latitude: -5.1833, longitude: -80.6167 },
  'veintiseis de octubre': { latitude: -5.1764, longitude: -80.6606 },
  catacaos: { latitude: -5.2667, longitude: -80.6833 },
  sullana: { latitude: -4.9039, longitude: -80.6853 },
  talara: { latitude: -4.5772, longitude: -81.2719 },
  paita: { latitude: -5.0892, longitude: -81.1144 },
  sechura: { latitude: -5.5569, longitude: -80.8222 },
  chulucanas: { latitude: -5.0925, longitude: -80.1625 },
  norte: { latitude: -4.9039, longitude: -80.6853 }, // Corredor Piura Norte (Sullana/Talara)
  sur: { latitude: -5.3667, longitude: -80.75 }, // Corredor Bajo Piura (Catacaos/Sechura)
  este: { latitude: -5.0925, longitude: -80.1625 }, // Alto Piura (Chulucanas)
  oeste: { latitude: -5.0892, longitude: -81.1144 }, // Litoral Piura (Paita)
};

@Injectable()
export class WeatherContextService {
  private readonly logger = new Logger(WeatherContextService.name);

  async obtenerClimaActual(zona: string): Promise<WeatherContextData> {
    const normalizedZone = String(zona ?? '')
      .trim()
      .toLowerCase();
    const coords = this.resolveCoordinates(normalizedZone);

    try {
      const url = `https://api.open-meteo.com/v1/forecast?latitude=${coords.latitude}&longitude=${coords.longitude}&current=temperature_2m,weather_code`;
      const response = await fetch(url, {
        signal: AbortSignal.timeout(1500),
      });

      if (!response.ok) {
        throw new Error(`HTTP ${response.status} desde open-meteo.com`);
      }

      const data = (await response.json()) as OpenMeteoResponse;
      const tempRaw = data?.current?.temperature_2m;
      const codeRaw = data?.current?.weather_code;

      if (typeof tempRaw !== 'number' || !Number.isFinite(tempRaw)) {
        throw new Error('Respuesta inválida de open-meteo.com');
      }

      const temperatura_promedio = Number(tempRaw.toFixed(1));
      const weatherCode =
        typeof codeRaw === 'number' && Number.isFinite(codeRaw) ? codeRaw : 0;

      return this.mapWeatherCode(temperatura_promedio, weatherCode);
    } catch (error) {
      this.logger.warn(
        `No se pudo consultar open-meteo.com para zona "${zona}" (${error instanceof Error ? error.message : 'Error desconocido'}). Usando respaldo Open Data simulado.`,
      );
      return this.simulateWeather(normalizedZone);
    }
  }

  private resolveCoordinates(normalizedZone: string): Coordinates {
    if (ZONE_COORDINATES[normalizedZone]) {
      return ZONE_COORDINATES[normalizedZone];
    }

    let hash = 0;
    for (let i = 0; i < normalizedZone.length; i++) {
      hash = (hash * 31 + normalizedZone.charCodeAt(i)) | 0;
    }

    const latOffset = (Math.abs(hash) % 80) / 100 - 0.4;
    const lonOffset = (Math.abs(hash >> 4) % 80) / 100 - 0.4;

    return {
      latitude: Number((PIURA_DEFAULT_COORDS.latitude + latOffset).toFixed(4)),
      longitude: Number(
        (PIURA_DEFAULT_COORDS.longitude + lonOffset).toFixed(4),
      ),
    };
  }

  private mapWeatherCode(
    temperatura_promedio: number,
    weatherCode: number,
  ): WeatherContextData {
    let clima = 'Despejado';
    let evento_anomalo: string | null = null;

    if (weatherCode >= 95) {
      clima = 'Tormenta';
      evento_anomalo = 'Alerta de tormenta eléctrica';
    } else if (weatherCode >= 71 && weatherCode <= 77) {
      clima = 'Nieve';
      evento_anomalo = 'Alerta de nevada';
    } else if (
      (weatherCode >= 61 && weatherCode <= 67) ||
      (weatherCode >= 80 && weatherCode <= 82)
    ) {
      clima = 'Lluvia';
      if (weatherCode >= 65 || weatherCode >= 82) {
        evento_anomalo = 'Lluvia intensa';
      }
    } else if (weatherCode >= 51 && weatherCode <= 57) {
      clima = 'Llovizna';
    } else if (weatherCode >= 45 && weatherCode <= 48) {
      clima = 'Niebla';
    } else if (weatherCode >= 1 && weatherCode <= 3) {
      clima = 'Parcialmente nublado';
    }

    if (!evento_anomalo && temperatura_promedio >= 35) {
      evento_anomalo = 'Onda de calor';
    } else if (!evento_anomalo && temperatura_promedio <= 2) {
      evento_anomalo = 'Helada';
    }

    return {
      temperatura_promedio,
      clima,
      evento_anomalo,
    };
  }

  private simulateWeather(normalizedZone: string): WeatherContextData {
    const presets: Record<string, WeatherContextData> = {
      piura: {
        temperatura_promedio: 29.5,
        clima: 'Despejado',
        evento_anomalo: null,
      },
      centro: {
        temperatura_promedio: 29.5,
        clima: 'Despejado',
        evento_anomalo: null,
      },
      castilla: {
        temperatura_promedio: 30.2,
        clima: 'Soleado y cálido',
        evento_anomalo: null,
      },
      catacaos: {
        temperatura_promedio: 31.0,
        clima: 'Despejado',
        evento_anomalo: null,
      },
      sullana: {
        temperatura_promedio: 32.4,
        clima: 'Soleado y seco',
        evento_anomalo: null,
      },
      talara: {
        temperatura_promedio: 27.8,
        clima: 'Ventoso costero',
        evento_anomalo: null,
      },
      paita: {
        temperatura_promedio: 26.4,
        clima: 'Parcialmente nublado',
        evento_anomalo: null,
      },
      norte: {
        temperatura_promedio: 31.8,
        clima: 'Despejado',
        evento_anomalo: null,
      },
      sur: {
        temperatura_promedio: 28.9,
        clima: 'Parcialmente nublado',
        evento_anomalo: null,
      },
      este: {
        temperatura_promedio: 30.6,
        clima: 'Lluvia',
        evento_anomalo: 'Lluvia estacional en Alto Piura',
      },
      oeste: {
        temperatura_promedio: 26.4,
        clima: 'Parcialmente nublado',
        evento_anomalo: null,
      },
    };

    if (presets[normalizedZone]) {
      return presets[normalizedZone];
    }

    return {
      temperatura_promedio: 29.0,
      clima: 'Despejado',
      evento_anomalo: null,
    };
  }
}
