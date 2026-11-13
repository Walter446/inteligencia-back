-- CreateTable
CREATE TABLE "Dim_Tiempo" (
    "id" SERIAL NOT NULL,
    "fecha" TIMESTAMP(3) NOT NULL,
    "anio" INTEGER NOT NULL,
    "mes" INTEGER NOT NULL,
    "trimestre" INTEGER NOT NULL,

    CONSTRAINT "Dim_Tiempo_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Dim_Cliente" (
    "id" SERIAL NOT NULL,
    "nombre" TEXT NOT NULL,
    "categoria" TEXT NOT NULL,
    "zona" TEXT NOT NULL,

    CONSTRAINT "Dim_Cliente_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Dim_Producto" (
    "id" SERIAL NOT NULL,
    "nombre" TEXT NOT NULL,
    "categoria" TEXT NOT NULL,
    "precio_base" DOUBLE PRECISION NOT NULL,

    CONSTRAINT "Dim_Producto_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Fact_Ventas" (
    "id" SERIAL NOT NULL,
    "tiempo_id" INTEGER NOT NULL,
    "cliente_id" INTEGER NOT NULL,
    "producto_id" INTEGER NOT NULL,
    "cantidad" INTEGER NOT NULL,
    "monto_total" DOUBLE PRECISION NOT NULL,
    "tiempo_entrega_minutos" INTEGER,

    CONSTRAINT "Fact_Ventas_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Dim_Tiempo_fecha_key" ON "Dim_Tiempo"("fecha");

-- CreateIndex
CREATE INDEX "Fact_Ventas_tiempo_id_idx" ON "Fact_Ventas"("tiempo_id");

-- CreateIndex
CREATE INDEX "Fact_Ventas_cliente_id_idx" ON "Fact_Ventas"("cliente_id");

-- CreateIndex
CREATE INDEX "Fact_Ventas_producto_id_idx" ON "Fact_Ventas"("producto_id");

-- AddForeignKey
ALTER TABLE "Fact_Ventas" ADD CONSTRAINT "Fact_Ventas_tiempo_id_fkey" FOREIGN KEY ("tiempo_id") REFERENCES "Dim_Tiempo"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Fact_Ventas" ADD CONSTRAINT "Fact_Ventas_cliente_id_fkey" FOREIGN KEY ("cliente_id") REFERENCES "Dim_Cliente"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Fact_Ventas" ADD CONSTRAINT "Fact_Ventas_producto_id_fkey" FOREIGN KEY ("producto_id") REFERENCES "Dim_Producto"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
