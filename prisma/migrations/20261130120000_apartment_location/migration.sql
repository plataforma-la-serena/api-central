-- Ubicación opcional del departamento en el mapa.
ALTER TABLE "apartments" ADD COLUMN "latitude" DOUBLE PRECISION;
ALTER TABLE "apartments" ADD COLUMN "longitude" DOUBLE PRECISION;

-- Latitud y longitud van juntas o no van; y respetan los rangos válidos.
ALTER TABLE "apartments"
  ADD CONSTRAINT "apartments_latitude_longitude_pair_check"
  CHECK (("latitude" IS NULL) = ("longitude" IS NULL));

ALTER TABLE "apartments"
  ADD CONSTRAINT "apartments_latitude_range_check"
  CHECK ("latitude" IS NULL OR ("latitude" >= -90 AND "latitude" <= 90));

ALTER TABLE "apartments"
  ADD CONSTRAINT "apartments_longitude_range_check"
  CHECK ("longitude" IS NULL OR ("longitude" >= -180 AND "longitude" <= 180));
