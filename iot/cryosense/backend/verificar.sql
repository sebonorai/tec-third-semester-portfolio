USE cryosense;

SELECT id, nodo, distancia_cm, carga_presente, pir, recibido_en
FROM telemetria ORDER BY id DESC LIMIT 10;

SELECT id, nodo, tipo, distancia_cm, recibido_en
FROM eventos ORDER BY id DESC LIMIT 10;

SELECT nodo, estado, actualizado_en FROM estado_nodo;
