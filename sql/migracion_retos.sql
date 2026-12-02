-- De Volada: camino de retos para conductores (moto/auto) y comercios.
-- Seguro de repetir (idempotente). MySQL 8.0. HAZ UN RESPALDO ANTES de ejecutarlo.
-- Los premios en operaciones se acreditan por el mismo libro de movimientos que las recargas
-- (tipo 'premio_reto'). Los premios físicos quedan 'pendiente_entrega' hasta que administración los entregue.

-- 1) Definición de retos (editable desde el panel de administración) ---------------------------------
CREATE TABLE IF NOT EXISTS retos (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  rol ENUM('conductor','comercio') NOT NULL,
  vehiculo ENUM('todos','moto','auto') NOT NULL DEFAULT 'todos' COMMENT 'Solo aplica a conductores',
  nivel SMALLINT UNSIGNED NOT NULL,
  titulo VARCHAR(80) NOT NULL,
  descripcion VARCHAR(255) NOT NULL,
  metrica ENUM('servicios','horas_en_linea') NOT NULL,
  meta INT UNSIGNED NOT NULL COMMENT 'Acumulado desde retos_inicio: servicios completados u horas en línea',
  min_dias_activos INT UNSIGNED NOT NULL DEFAULT 0 COMMENT 'Condición extra: días distintos con al menos un servicio completado',
  premio_operaciones INT UNSIGNED NOT NULL DEFAULT 0,
  premio_descripcion VARCHAR(255) NULL COMMENT 'Premio físico o beneficio: se entrega manualmente',
  activo TINYINT(1) NOT NULL DEFAULT 1,
  creado_en DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  actualizado_en DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_retos_camino (rol, vehiculo, nivel),
  CONSTRAINT chk_retos_meta CHECK (meta > 0),
  CONSTRAINT chk_retos_premio CHECK (premio_operaciones > 0 OR premio_descripcion IS NOT NULL)
) ENGINE=InnoDB;

-- 2) Premios reclamados (un reto se reclama una sola vez por usuario) --------------------------------
CREATE TABLE IF NOT EXISTS retos_premios (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  reto_id BIGINT UNSIGNED NOT NULL,
  usuario_id BIGINT UNSIGNED NOT NULL,
  operaciones_acreditadas INT UNSIGNED NOT NULL DEFAULT 0,
  premio_descripcion VARCHAR(255) NULL COMMENT 'Copia del premio al reclamar',
  estado ENUM('acreditado','pendiente_entrega','entregado','cancelado') NOT NULL,
  notas_admin VARCHAR(255) NULL,
  reclamado_en DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  entregado_en DATETIME NULL,
  entregado_por BIGINT UNSIGNED NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_retos_premios_usuario (reto_id, usuario_id),
  KEY idx_retos_premios_estado (estado, reclamado_en),
  CONSTRAINT fk_retos_premios_reto FOREIGN KEY (reto_id) REFERENCES retos(id),
  CONSTRAINT fk_retos_premios_usuario FOREIGN KEY (usuario_id) REFERENCES usuarios(id),
  CONSTRAINT fk_retos_premios_admin FOREIGN KEY (entregado_por) REFERENCES usuarios(id)
) ENGINE=InnoDB;

-- 3) Horas en línea: segundos acumulados por día (hora de Bolivia, UTC-4) ----------------------------
CREATE TABLE IF NOT EXISTS conductor_presencia (
  conductor_id BIGINT UNSIGNED NOT NULL,
  dia DATE NOT NULL,
  segundos INT UNSIGNED NOT NULL DEFAULT 0,
  ultimo_latido DATETIME(3) NOT NULL,
  PRIMARY KEY (conductor_id, dia),
  CONSTRAINT fk_presencia_conductor FOREIGN KEY (conductor_id) REFERENCES conductores(id)
) ENGINE=InnoDB;

-- 4) Fecha desde la que cuenta el avance (UTC). Cambia este valor si quieres reiniciar el conteo. ---
INSERT INTO configuracion (clave, valor, descripcion)
VALUES ('retos_inicio', DATE_FORMAT(UTC_TIMESTAMP(), '%Y-%m-%d %H:%i:%s'), 'Inicio (UTC) del conteo de retos; solo cuenta trabajo posterior')
ON DUPLICATE KEY UPDATE clave = clave;

-- 5) Permitir el tipo de movimiento 'premio_reto' en ambos libros (sin perder los valores actuales) --
SET @t := (SELECT COLUMN_TYPE FROM information_schema.COLUMNS
            WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'movimientos_billetera' AND COLUMN_NAME = 'tipo');
SET @sql := IF(@t IS NULL OR @t NOT LIKE 'enum(%' OR @t LIKE '%premio_reto%',
  'SELECT ''movimientos_billetera.tipo: sin cambios'' AS resultado',
  CONCAT('ALTER TABLE movimientos_billetera MODIFY COLUMN tipo ', SUBSTRING(@t, 1, LENGTH(@t) - 1), ',''premio_reto'') NOT NULL'));
PREPARE deuna_stmt FROM @sql; EXECUTE deuna_stmt; DEALLOCATE PREPARE deuna_stmt;

SET @t := (SELECT COLUMN_TYPE FROM information_schema.COLUMNS
            WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'movimientos_comision_comercio' AND COLUMN_NAME = 'tipo');
SET @sql := IF(@t IS NULL OR @t NOT LIKE 'enum(%' OR @t LIKE '%premio_reto%',
  'SELECT ''movimientos_comision_comercio.tipo: sin cambios'' AS resultado',
  CONCAT('ALTER TABLE movimientos_comision_comercio MODIFY COLUMN tipo ', SUBSTRING(@t, 1, LENGTH(@t) - 1), ',''premio_reto'') NOT NULL'));
PREPARE deuna_stmt FROM @sql; EXECUTE deuna_stmt; DEALLOCATE PREPARE deuna_stmt;

-- 6) Niveles iniciales, pensados para una flota pequeña (5 a 15 vehículos). Ajusta todo desde el panel.
-- Conductores de moto
INSERT IGNORE INTO retos (rol, vehiculo, nivel, titulo, descripcion, metrica, meta, min_dias_activos, premio_operaciones, premio_descripcion) VALUES
('conductor','moto',1,'Arranque','Acumula 10 horas en línea trabajando (no tienen que ser seguidas).','horas_en_linea',10,0,10,NULL),
('conductor','moto',2,'En ruta','Completa 25 servicios (viajes, envíos o deliveries).','servicios',25,0,15,NULL),
('conductor','moto',3,'Constancia','Completa 50 servicios y llévate tus guantes de trabajo.','servicios',50,0,0,'Guantes de trabajo para moto'),
('conductor','moto',4,'Profesional','Completa 100 servicios.','servicios',100,0,30,NULL),
('conductor','moto',5,'Élite','Completa 200 servicios y recibe tu casco.','servicios',200,0,40,'Casco de moto'),
('conductor','moto',6,'Maestro','Completa 300 servicios en al menos 30 días distintos: ganas revisión gratuita de tu moto cada 6 meses.','servicios',300,30,0,'Revisión mecánica gratuita de tu moto cada 6 meses en taller aliado (mientras sigas activo)');
-- Conductores de auto
INSERT IGNORE INTO retos (rol, vehiculo, nivel, titulo, descripcion, metrica, meta, min_dias_activos, premio_operaciones, premio_descripcion) VALUES
('conductor','auto',1,'Arranque','Acumula 10 horas en línea trabajando (no tienen que ser seguidas).','horas_en_linea',10,0,10,NULL),
('conductor','auto',2,'En ruta','Completa 25 servicios (viajes, envíos o deliveries).','servicios',25,0,15,NULL),
('conductor','auto',3,'Constancia','Completa 50 servicios y recibe fundas para asientos y un adorno para el cinturón.','servicios',50,0,0,'Fundas para asientos y adorno para cinturón de seguridad'),
('conductor','auto',4,'Profesional','Completa 100 servicios.','servicios',100,0,30,NULL),
('conductor','auto',5,'Élite','Completa 200 servicios y recibe tu kit de limpieza para el auto.','servicios',200,0,40,'Kit de limpieza para el auto'),
('conductor','auto',6,'Maestro','Completa 300 servicios en al menos 30 días distintos: ganas revisión gratuita de tu auto cada 6 meses.','servicios',300,30,0,'Revisión mecánica gratuita de tu auto cada 6 meses en taller aliado (mientras sigas activo)');
-- Comercios
INSERT IGNORE INTO retos (rol, vehiculo, nivel, titulo, descripcion, metrica, meta, min_dias_activos, premio_operaciones, premio_descripcion) VALUES
('comercio','todos',1,'Primeros pasos','Entrega 5 pedidos y recibe stickers De Volada para tus empaques.','servicios',5,0,0,'Pack de stickers De Volada para empaques'),
('comercio','todos',2,'Tomando ritmo','Entrega 15 pedidos.','servicios',15,0,10,NULL),
('comercio','todos',3,'Cocina lista','Entrega 30 pedidos y recibe utensilios para tu cocina (cucharas, tablas de picar).','servicios',30,0,0,'Kit de utensilios de cocina (cucharas y tablas)'),
('comercio','todos',4,'Comercio de confianza','Entrega 60 pedidos.','servicios',60,0,15,NULL),
('comercio','todos',5,'Destacado','Entrega 100 pedidos: operaciones extra y una semana destacado en la app.','servicios',100,0,20,'Una semana como comercio destacado en la app'),
('comercio','todos',6,'Comercio estrella','Entrega 200 pedidos: insignia, fotos profesionales y difusión en redes.','servicios',200,0,0,'Insignia Comercio estrella, sesión de fotos de tus productos y publicación en redes de De Volada');


SELECT 'Migración de retos completada (o ya aplicada).' AS resultado;
