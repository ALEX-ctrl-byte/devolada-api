import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { aplicarMigracionRetos, retosYaAplicado } from '../src/servicios/esquema.js';
import { dividirSql } from '../herramientas/importar-sql.mjs';

const SQL = fs.readFileSync(new URL('../sql/migracion_retos.sql', import.meta.url), 'utf8');

function poolSimulado({ tablas = 0, config = false, enumConPremio = false, bloqueo = 1, falla = null } = {}) {
  const log = []; const estado = { liberada: false, conexionLiberada: false };
  const cx = {
    async query(sql) {
      const s = String(sql).replace(/\s+/g, ' ').trim();
      log.push(s);
      if (s.startsWith('SELECT GET_LOCK')) return [[{ ok: bloqueo }]];
      if (s.startsWith('SELECT RELEASE_LOCK')) { estado.liberada = true; return [[{ ok: 1 }]]; }
      if (s.includes('FROM information_schema.TABLES')) return [Array.from({ length: tablas }, (_, i) => ({ TABLE_NAME: `t${i}` }))];
      if (s.includes("FROM configuracion WHERE clave = 'retos_inicio'")) return [config ? [{ 1: 1 }] : []];
      if (s.includes('FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND COLUMN_NAME')) {
        const tipo = enumConPremio ? "enum('recarga','premio_reto')" : "enum('recarga')";
        return [[{ TABLE_NAME: 'movimientos_billetera', COLUMN_TYPE: tipo }, { TABLE_NAME: 'movimientos_comision_comercio', COLUMN_TYPE: tipo }]];
      }
      if (falla && s.includes(falla)) throw new Error('fallo simulado');
      return [[]];
    },
    release() { estado.conexionLiberada = true; },
  };
  return { pool: { async getConnection() { return cx; } }, log, estado };
}

test('La migración no usa transacciones (el DDL de MySQL confirma solo) y se divide en sentencias ejecutables', () => {
  assert.equal(/START TRANSACTION|\nCOMMIT;/i.test(SQL), false);
  const s = dividirSql(SQL);
  assert.ok(s.length >= 15);
  assert.ok(s.some((x) => x.startsWith('CREATE TABLE IF NOT EXISTS retos ')));
  assert.ok(s.some((x) => x.startsWith('CREATE TABLE IF NOT EXISTS retos_premios')));
  assert.ok(s.some((x) => x.startsWith('CREATE TABLE IF NOT EXISTS conductor_presencia')));
  assert.equal(s.filter((x) => x.startsWith('INSERT IGNORE INTO retos')).length, 3);
  assert.equal(s.filter((x) => x.startsWith('PREPARE')).length, 2);
});

test('Base sin retos: ejecuta todo el script, libera el bloqueo y la conexión', async () => {
  const { pool, log, estado } = poolSimulado();
  const r = await aplicarMigracionRetos({ pool });
  assert.equal(r.estado, 'aplicada');
  assert.equal(r.sentencias, dividirSql(SQL).length);
  assert.ok(log.some((s) => s.startsWith('CREATE TABLE IF NOT EXISTS retos ')));
  assert.ok(estado.liberada && estado.conexionLiberada);
});

test('Base ya migrada: no ejecuta nada (arranques rápidos)', async () => {
  const { pool, log } = poolSimulado({ tablas: 3, config: true, enumConPremio: true });
  const r = await aplicarMigracionRetos({ pool });
  assert.equal(r.estado, 'ya_aplicada');
  assert.equal(log.some((s) => s.startsWith('CREATE TABLE')), false);
});

test('Falta ampliar el tipo de movimiento: no se considera aplicada', async () => {
  const { pool } = poolSimulado({ tablas: 3, config: true, enumConPremio: false });
  const cx = await pool.getConnection();
  assert.equal(await retosYaAplicado(cx), false);
});

test('Otra instancia tiene el bloqueo: no aplica nada y suelta la conexión', async () => {
  const { pool, log, estado } = poolSimulado({ bloqueo: 0 });
  assert.equal((await aplicarMigracionRetos({ pool })).estado, 'ocupada');
  assert.equal(log.some((s) => s.startsWith('CREATE TABLE')), false);
  assert.equal(estado.liberada, false); assert.equal(estado.conexionLiberada, true);
});

test('Si una sentencia falla: error visible, ROLLBACK y bloqueo liberado', async () => {
  const { pool, log, estado } = poolSimulado({ falla: 'CREATE TABLE IF NOT EXISTS retos_premios' });
  await assert.rejects(aplicarMigracionRetos({ pool }), /fallo simulado/);
  assert.ok(log.includes('ROLLBACK'));
  assert.ok(estado.liberada && estado.conexionLiberada);
});

test('MIGRACION_AUTOMATICA=0 desactiva la aplicación automática', async (t) => {
  const anterior = process.env.MIGRACION_AUTOMATICA;
  t.after(() => { if (anterior === undefined) delete process.env.MIGRACION_AUTOMATICA; else process.env.MIGRACION_AUTOMATICA = anterior; });
  process.env.MIGRACION_AUTOMATICA = '0';
  const { pool, log } = poolSimulado();
  assert.equal((await aplicarMigracionRetos({ pool })).estado, 'desactivada');
  assert.equal(log.length, 0);
});
