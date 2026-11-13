import 'dotenv/config';
import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import helmet from 'helmet';
import { AppModule } from './app.module';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);

  app.useGlobalPipes(new ValidationPipe({ whitelist: true }));
  app.setGlobalPrefix('api/v1');
  const rawCors = process.env.CORS_ORIGIN?.trim();
  const allowedOrigins = rawCors
    ? rawCors.split(',').map((o) => o.trim())
    : ['http://localhost:5173', 'http://127.0.0.1:5173'];

  app.enableCors({
    origin: allowedOrigins.includes('*') ? '*' : allowedOrigins,
    credentials: true,
  });
  app.use(helmet());

  await app.listen(process.env.PORT ?? 3000);
}
void bootstrap();
