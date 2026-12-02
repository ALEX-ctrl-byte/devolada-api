import test from 'node:test';
import assert from 'node:assert/strict';
import { valorMetrica, cumpleReto, armarCamino, resumenCamino, reclamarReto } from '../src/servicios/retos.js';

const R = (id, nivel, metrica, meta, extra = {}) => ({ id, nivel, titulo: `Nivel ${nivel}`, descripcion: 'x', metrica, meta, min_dias_activos: 0, premio_operaciones: 10, premio_descripcion: null, ...extra });
const retos = [R(1, 1, 'horas_en_linea', 10), R(2, 2, 'servicios', 25), R(3, 3, 'servicios', 50, { premio_operaciones: 0, premio_descripcion: 'Guantes' }), R(4, 4, 'servicios', 300, { min_dias_activos: 30 })];

test('valorMetrica: horas con un decimal (sin redondear hacia arriba) y servicios enteros', () => {
  assert.equal(valorMetrica(retos[0], { segundos_en_linea: 10 * 3600 + 359 }), 10.0);
  assert.equal(valorMetrica(retos[0], { segundos_en_linea: 3 * 3600 + 1800 }), 3.5);
  assert.equal(valorMetrica(retos[1], { servicios: 24.9 }), 24);
});

test('cumpleReto: exige meta y, si aplica, días activos', () => {
  assert.equal(cumpleReto(retos[1], { servicios: 25 }), true);
  assert.equal(cumpleReto(retos[1], { servicios: 24 }), false);
  assert.equal(cumpleReto(retos[3], { servicios: 300, dias_activos: 29 }), false);
  assert.equal(cumpleReto(retos[3], { servicios: 300, dias_activos: 30 }), true);
});

test('armarCamino: solo el primer nivel sin reclamar está activo; los siguientes quedan bloqueados', () => {
  const c = armarCamino(retos, { servicios: 60, segundos_en_linea: 3600 * 4 });
  assert.deepEqual(c.map((n) => n.estado), ['en_progreso', 'bloqueado', 'bloqueado', 'bloqueado']);
  assert.equal(c[0].actual, 4); assert.equal(c[0].porcentaje, 40);
  assert.equal(c[1].actual, 0); // un nivel bloqueado no muestra avance adelantado
});

test('armarCamino: al reclamar un nivel se habilita el siguiente, que ya puede estar listo (avance acumulado)', () => {
  const reclamados = new Map([['1', { estado: 'acreditado', reclamado_en: 'x' }]]);
  const c = armarCamino(retos, { servicios: 60, segundos_en_linea: 3600 * 12 }, reclamados);
  assert.deepEqual(c.map((n) => n.estado), ['reclamado', 'listo', 'bloqueado', 'bloqueado']);
  assert.equal(c[0].porcentaje, 100);
  const resumen = resumenCamino(c);
  assert.deepEqual(resumen, { niveles_total: 4, niveles_completados: 1, nivel_actual: 2, completo: false });
});

test('armarCamino: camino completo y días faltantes del nivel final', () => {
  const todos = new Map(retos.map((r) => [String(r.id), { estado: 'acreditado' }]));
  assert.equal(resumenCamino(armarCamino(retos, { servicios: 999, dias_activos: 99 }, todos)).completo, true);
  const c = armarCamino(retos, { servicios: 300, dias_activos: 12 }, new Map([['1', {}], ['2', {}], ['3', {}]]));
  assert.equal(c[3].estado, 'en_progreso'); assert.equal(c[3].faltan_dias_activos, 18);
});

// --- reclamarReto con una base simulada ----------------------------------------------------------
function baseSimulada({ vehiculo = 'moto', servicios = 0, segundos = 0, dias = 0, saldo = 5, reclamados = [], aprobado = 'aprobado' } = {}) {
  const log = [];
  const estado = { saldo, premios: [...reclamados] };
  const cx = {
    log, estado,
    async execute(sql, params = []) {
      const s = sql.replace(/\s+/g, ' ').trim();
      log.push(s.slice(0, 60));
      if (s.startsWith('SELECT c.id AS conductor_id')) return [[{ conductor_id: 7, estado_aprobacion: aprobado, vehiculo }]];
      if (s.startsWith('SELECT id, saldo_prepago, estado FROM billeteras')) return [[{ id: 3, saldo_prepago: estado.saldo, estado: 'activa' }]];
      if (s.startsWith("SELECT valor FROM configuracion")) return [[{ valor: '2026-01-01 00:00:00' }]];
      if (s.startsWith('SELECT * FROM retos')) return [retos.filter((r) => r.metrica !== 'x')];
      if (s.startsWith('SELECT reto_id, estado, reclamado_en FROM retos_premios')) return [estado.premios.map((id) => ({ reto_id: id, estado: 'acreditado', reclamado_en: 'x' }))];
      if (s.startsWith('SELECT COUNT(*) AS servicios')) return [[{ servicios, dias }]];
      if (s.startsWith('SELECT COALESCE(SUM(segundos)')) return [[{ segundos }]];
      if (s.startsWith('INSERT INTO retos_premios')) { estado.premios.push(params[0]); estado.ultimoPremio = params; return [{}]; }
      if (s.startsWith('UPDATE billeteras SET saldo_prepago')) { estado.saldo = params[0]; return [{}]; }
      if (s.startsWith('INSERT INTO movimientos_billetera')) { estado.movimiento = params; return [{}]; }
      throw new Error('consulta no prevista: ' + s.slice(0, 80));
    },
  };
  return cx;
}
const usuario = { id: 42, rol: 'conductor' };

test('reclamar: nivel listo acredita operaciones y deja el movimiento en el libro con su clave única', async () => {
  const cx = baseSimulada({ segundos: 11 * 3600, saldo: 5 });
  const r = await reclamarReto(cx, usuario, 1);
  assert.equal(r.e, undefined);
  assert.equal(r.operaciones_acreditadas, 10); assert.equal(r.operaciones_total, 15); assert.equal(r.estado, 'acreditado');
  assert.equal(cx.estado.saldo, 15);
  assert.deepEqual(cx.estado.movimiento.slice(0, 4), [3, 10, 5, 15]);
  assert.equal(cx.estado.movimiento[5], 'reto:1:42');
});

test('reclamar: premio físico queda pendiente de entrega y no acredita si no tiene operaciones', async () => {
  const cx = baseSimulada({ servicios: 60, segundos: 20 * 3600, reclamados: [1, 2] });
  const r = await reclamarReto(cx, usuario, 3);
  assert.equal(r.estado, 'pendiente_entrega'); assert.equal(r.operaciones_acreditadas, 0); assert.equal(r.premio_descripcion, 'Guantes');
  assert.equal(cx.estado.movimiento, undefined); assert.equal(cx.estado.saldo, 5);
});

test('reclamar: rechaza nivel incompleto, bloqueado, repetido y cuenta no aprobada', async () => {
  assert.equal((await reclamarReto(baseSimulada({ segundos: 3600 }), usuario, 1)).e[1], 'RETO_INCOMPLETO');
  assert.equal((await reclamarReto(baseSimulada({ servicios: 99, segundos: 99 * 3600 }), usuario, 2)).e[1], 'RETO_BLOQUEADO');
  assert.equal((await reclamarReto(baseSimulada({ segundos: 99 * 3600, reclamados: [1] }), usuario, 1)).e[1], 'RETO_YA_RECLAMADO');
  assert.equal((await reclamarReto(baseSimulada({ segundos: 99 * 3600, aprobado: 'pendiente' }), usuario, 1)).e[1], 'CUENTA_NO_APROBADA');
  assert.equal((await reclamarReto(baseSimulada({ segundos: 99 * 3600 }), usuario, 999)).e[1], 'RETO_NO_ENCONTRADO');
});
