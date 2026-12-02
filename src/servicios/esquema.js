// Aplica la migración de retos al arrancar la API, de forma segura:
//  - Es idempotente (solo crea o amplía lo que falta; no borra ni cambia datos existentes).
//  - Usa un bloqueo de MySQL para que dos instancias (p. ej. durante un redespliegue) no la apliquen a la vez.
//  - Si algo falla, el error se registra y la API sigue funcionando; los retos responden "en preparación".
//  - Se puede desactivar con MIGRACION_AUTOMATICA=0 y aplicar a mano con `npm run migrar:retos`.
import fs from 'node:fs';
import { dividirSql } from '../../herramientas/importar-sql.mjs';

const NOMBRE_BLOQUEO = 'devolada_migracion_retos';

/** ¿Ya está todo aplicado? Evita ejecutar el script completo en cada arranque. */
export async function retosYaAplicado(cx) {
  const [tablas] = await cx.query(
    `SELECT TABLE_NAME FROM information_schema.TABLES
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN ('retos','retos_premios','conductor_presencia')`);
  if (tablas.length < 3) return false;
  const [cfg] = await cx.query("SELECT 1 FROM configuracion WHERE clave = 'retos_inicio' LIMIT 1");
  if (!cfg.length) return false;
  const [tipos] = await cx.query(
    `SELECT TABLE_NAME, COLUMN_TYPE FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND COLUMN_NAME = 'tipo'
        AND TABLE_NAME IN ('movimientos_billetera','movimientos_comision_comercio')`);
  // Si la columna no es un ENUM (o no existe), la migración tampoco la modifica: se considera resuelta.
  return tipos.every((f) => !/^enum\(/i.test(f.COLUMN_TYPE) || /premio_reto/.test(f.COLUMN_TYPE));
}

export async function aplicarMigracionRetos({ pool, sqlTexto } = {}) {
  if (process.env.MIGRACION_AUTOMATICA === '0') return { estado: 'desactivada' };
  const origen = pool ?? (await import('../db.js')).db;
  const texto = sqlTexto ?? fs.readFileSync(new URL('../../sql/migracion_retos.sql', import.meta.url), 'utf8');
  const cx = await origen.getConnection();
  let conBloqueo = false;
  try {
    const [[b]] = await cx.query('SELECT GET_LOCK(?, 30) AS ok', [NOMBRE_BLOQUEO]);
    conBloqueo = Number(b.ok) === 1;
    if (!conBloqueo) return { estado: 'ocupada' };
    if (await retosYaAplicado(cx)) return { estado: 'ya_aplicada' };
    const sentencias = dividirSql(texto);
    for (const s of sentencias) await cx.query(s);
    return { estado: 'aplicada', sentencias: sentencias.length };
  } finally {
    await cx.query('ROLLBACK').catch(() => {});
    if (conBloqueo) await cx.query('SELECT RELEASE_LOCK(?)', [NOMBRE_BLOQUEO]).catch(() => {});
    cx.release();
  }
}
