/*
  Warnings:

  - Added the required column `id_contexto` to the `Fact_Ventas` table without a default value. This is not possible if the table is not empty.

*/
-- AlterTable
ALTER TABLE "Fact_Ventas" ADD COLUMN     "id_contexto" INTEGER NOT NULL;

-- CreateTable
CREATE TABLE "Dim_Contexto" (
    "id_contexto" SERIAL NOT NULL,
    "temperatura_promedio" DOUBLE PRECISION NOT NULL,
    "clima" TEXT NOT NULL,
    "evento_anomalo" TEXT,

    CONSTRAINT "Dim_Contexto_pkey" PRIMARY KEY ("id_contexto")
);

-- CreateTable
CREATE TABLE "Staging_Rechazos" (
    "id" SERIAL NOT NULL,
    "datos_originales" JSONB NOT NULL,
    "motivo_error" TEXT NOT NULL,
    "fecha_intento" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Staging_Rechazos_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Fact_Ventas_id_contexto_idx" ON "Fact_Ventas"("id_contexto");

-- AddForeignKey
ALTER TABLE "Fact_Ventas" ADD CONSTRAINT "Fact_Ventas_id_contexto_fkey" FOREIGN KEY ("id_contexto") REFERENCES "Dim_Contexto"("id_contexto") ON DELETE RESTRICT ON UPDATE CASCADE;
