import { WeatherContextService } from './weather-context.service';

describe('WeatherContextService', () => {
  let service: WeatherContextService;
  const originalFetch = global.fetch;

  beforeEach(() => {
    service = new WeatherContextService();
  });

  afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  it('should map open-meteo.com current weather and storm anomaly correctly', async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: jest.fn().mockResolvedValue({
        current: {
          temperature_2m: 23.64,
          weather_code: 95,
        },
      }),
    });

    const context = await service.obtenerClimaActual('Centro');

    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(context).toEqual({
      temperatura_promedio: 23.6,
      clima: 'Tormenta',
      evento_anomalo: 'Alerta de tormenta eléctrica',
    });
  });

  it('should fallback cleanly to simulated Piura Open Data when open-meteo.com fails', async () => {
    global.fetch = jest.fn().mockRejectedValue(new Error('Network offline'));

    const context = await service.obtenerClimaActual('Este');

    expect(context).toEqual({
      temperatura_promedio: 30.6,
      clima: 'Lluvia',
      evento_anomalo: 'Lluvia estacional en Alto Piura',
    });
  });
});
