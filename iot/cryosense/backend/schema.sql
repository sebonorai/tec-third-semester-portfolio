CREATE DATABASE IF NOT EXISTS cryosense CHARACTER SET utf8mb4;
USE cryosense;

-- Una fila por mensaje de telemetria. Cada nodo llena solo sus columnas, el resto queda NULL.
CREATE TABLE IF NOT EXISTS telemetria (
  id             INT AUTO_INCREMENT PRIMARY KEY,
  nodo           TINYINT NOT NULL,
  nombre         VARCHAR(40) NULL,
  -- N5
  distancia_cm   DECIMAL(6,1) NULL,
  carga_presente BOOLEAN NULL,
  pir            BOOLEAN NULL,          -- N4 y N5
  -- N1 y N2
  temperatura_c  DECIMAL(5,2) NULL,
  humedad        DECIMAL(5,1) NULL,
  setpoint_c     DECIMAL(5,2) NULL,
  ventilador     BOOLEAN NULL,
  -- N3
  ax             DECIMAL(6,3) NULL,
  ay             DECIMAL(6,3) NULL,
  az             DECIMAL(6,3) NULL,
  golpe          BOOLEAN NULL,
  bateria_v      DECIMAL(4,2) NULL,
  -- N4
  tapa_abierta   BOOLEAN NULL,
  lux            DECIMAL(8,1) NULL,
  payload        JSON NOT NULL,
  recibido_en    DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  INDEX idx_nodo_fecha (nodo, recibido_en)
);

CREATE TABLE IF NOT EXISTS eventos (
  id           INT AUTO_INCREMENT PRIMARY KEY,
  nodo         TINYINT NOT NULL,
  tipo         VARCHAR(40) NOT NULL,
  distancia_cm DECIMAL(6,1) NULL,
  valor        DECIMAL(10,3) NULL,
  payload      JSON NOT NULL,
  recibido_en  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
);

CREATE TABLE IF NOT EXISTS estado_nodo (
  nodo           TINYINT PRIMARY KEY,
  estado         VARCHAR(20) NOT NULL,
  actualizado_en DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
);

-- Si la base ya existia de antes (solo N5), no hace falta correr nada a mano:
-- subscriber.js agrega las columnas que falten al arrancar.
