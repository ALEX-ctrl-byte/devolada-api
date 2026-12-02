import { Router } from 'express';
import { db } from '../db.js';
import { ok, error } from '../respuesta.js';
import { autenticar } from '../middleware/autenticar.js';
import { requerirRol } from '../middleware/requerirRol.js';
import { cargarCamino, reclamarReto } from '../servicios/retos.js';

const esId = (v) => /^\d{1,18}$/.test(String(v));
const sinTablas = (e) => e?.code === 'ER_NO_SUCH_TABLE';
const retosEnPreparacion = (res) => error(res, 503, 'RETOS_NO_DISPONIBLES', 'Los retos se están preparando. Intenta de nuevo en unos minutos.');

async function conTransaccion(fn) {
  const conexion = await db.getConnection();
  try {
    await conexion.beginTransaction();
    const resultado = await fn(conexion);
    if (resultado?.e) await conexion.rollback(); else await conexion.commit();
    return resultado;
  } catch (e) {
    await conexion.rollback().catch(() => {});
    throw e;
  } finally {
    conexion.release();
  }
}

// ---------------------------------------------------------------------------------------------
// Conductores y comercios
// ---------------------------------------------------------------------------------------------
export const rutaRetos = Router();
const participantes = [autenticar, requerirRol('conductor', 'comercio')];

// GET /retos — camino de niveles con el avance del usuario.
rutaRetos.get('/', ...participantes, async (req, res) => {
  let datos;
  try { datos = await cargarCamino(db, req.usuario); } catch (e) { if (sinTablas(e)) return retosEnPreparacion(res); throw e; }
  if (!datos.participante) {
    return error(res, 409, 'RETOS_NO_DISPONIBLES', req.usuario.rol === 'comercio'
      ? 'Completa el perfil de tu comercio para participar en los retos.'
      : 'Completa tu postulación como conductor para participar en los retos.');
  }
  return ok(res, {
    rol: datos.participante.rol,
    vehiculo: datos.participante.vehiculo,
    resumen: datos.resumen,
    horas_en_linea: Math.floor((datos.progreso.segundos_en_linea / 3600) * 10) / 10,
    servicios_completados: datos.progreso.servicios,
    dias_activos: datos.progreso.dias_activos,
    niveles: datos.camino,
    nota: 'El avance cuenta desde el inicio del programa de retos. Los premios físicos se coordinan con administración.',
  });
});

// POST /retos/:id/reclamar — acredita operaciones y/o registra el premio físico por entregar.
rutaRetos.post('/:id/reclamar', ...participantes, async (req, res) => {
  if (!esId(req.params.id)) return error(res, 404, 'RETO_NO_ENCONTRADO', 'Reto no encontrado.');
  try {
    const r = await conTransaccion((cx) => reclamarReto(cx, req.usuario, req.params.id));
    if (r.e) return error(res, ...r.e);
    return ok(res, r);
  } catch (e) {
    if (e?.code === 'ER_DUP_ENTRY') return error(res, 409, 'RETO_YA_RECLAMADO', 'Ya reclamaste el premio de este nivel.');
    if (sinTablas(e)) return retosEnPreparacion(res);
    throw e;
  }
});

// ---------------------------------------------------------------------------------------------
// Administración (se monta en /admin/retos antes que /admin)
// ---------------------------------------------------------------------------------------------
export const rutaRetosAdmin = Router();
const soloAdmin = [autenticar, requerirRol('admin')];

function validarReto(b) {
  const e = {};
  const rol = String(b?.rol ?? '');
  if (!['conductor', 'comercio'].includes(rol)) e.rol = 'Elige conductor o comercio.';
  const vehiculo = rol === 'comercio' ? 'todos' : String(b?.vehiculo ?? 'todos');
  if (!['todos', 'moto', 'auto'].includes(vehiculo)) e.vehiculo = 'Elige todos, moto o auto.';
  const nivel = Number(b?.nivel);
  if (!Number.isInteger(nivel) || nivel < 1 || nivel > 50) e.nivel = 'El nivel debe ser un entero de 1 a 50.';
  const titulo = String(b?.titulo ?? '').trim();
  if (titulo.length < 3 || titulo.length > 80) e.titulo = 'El título debe tener entre 3 y 80 caracteres.';
  const descripcion = String(b?.descripcion ?? '').trim();
  if (descripcion.length < 5 || descripcion.length > 255) e.descripcion = 'La descripción debe tener entre 5 y 255 caracteres.';
  const metrica = String(b?.metrica ?? '');
  if (!['servicios', 'horas_en_linea'].includes(metrica)) e.metrica = 'Elige servicios u horas en línea.';
  if (metrica === 'horas_en_linea' && rol === 'comercio') e.metrica = 'Los comercios solo pueden usar servicios.';
  const meta = Number(b?.meta);
  if (!Number.isInteger(meta) || meta < 1 || meta > 100000) e.meta = 'La meta debe ser un entero positivo.';
  const minDias = Number(b?.min_dias_activos ?? 0);
  if (!Number.isInteger(minDias) || minDias < 0 || minDias > 365) e.min_dias_activos = 'Los días activos deben ser un entero de 0 a 365.';
  const ops = Number(b?.premio_operaciones ?? 0);
  if (!Number.isInteger(ops) || ops < 0 || ops > 1000) e.premio_operaciones = 'Las operaciones deben ser un entero de 0 a 1000.';
  const premio = String(b?.premio_descripcion ?? '').trim();
  if (premio.length > 255) e.premio_descripcion = 'Máximo 255 caracteres.';
  if (!e.premio_operaciones && ops === 0 && premio.length === 0) e.premio_operaciones = 'Define operaciones, un premio físico o ambos.';
  if (Object.keys(e).length) return { e };
  return { v: { rol, vehiculo, nivel, titulo, descripcion, metrica, meta, minDias, ops, premio: premio || null, activo: b?.activo === false || b?.activo === 0 ? 0 : 1 } };
}

rutaRetosAdmin.get('/', ...soloAdmin, async (_req, res) => {
  const [retos] = await db.execute(
    `SELECT r.*, (SELECT COUNT(*) FROM retos_premios p WHERE p.reto_id = r.id) AS reclamos
       FROM retos r ORDER BY r.rol, r.vehiculo, r.nivel`);
  return ok(res, { retos });
});

rutaRetosAdmin.post('/', ...soloAdmin, async (req, res) => {
  const { e, v } = validarReto(req.body);
  if (e) return error(res, 422, 'DATOS_INVALIDOS', 'Hay datos que corregir.', e);
  try {
    const [r] = await db.execute(
      `INSERT INTO retos (rol, vehiculo, nivel, titulo, descripcion, metrica, meta, min_dias_activos, premio_operaciones, premio_descripcion, activo)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      [v.rol, v.vehiculo, v.nivel, v.titulo, v.descripcion, v.metrica, v.meta, v.minDias, v.ops, v.premio, v.activo]);
    return ok(res, { id: Number(r.insertId) }, 201);
  } catch (err) {
    if (err?.code === 'ER_DUP_ENTRY') return error(res, 409, 'NIVEL_DUPLICADO', 'Ya existe ese nivel para ese perfil y vehículo.');
    throw err;
  }
});

rutaRetosAdmin.put('/:id', ...soloAdmin, async (req, res) => {
  if (!esId(req.params.id)) return error(res, 404, 'NO_ENCONTRADO', 'Reto no encontrado.');
  const { e, v } = validarReto(req.body);
  if (e) return error(res, 422, 'DATOS_INVALIDOS', 'Hay datos que corregir.', e);
  try {
    const [r] = await db.execute(
      `UPDATE retos SET rol=?, vehiculo=?, nivel=?, titulo=?, descripcion=?, metrica=?, meta=?, min_dias_activos=?,
              premio_operaciones=?, premio_descripcion=?, activo=? WHERE id=?`,
      [v.rol, v.vehiculo, v.nivel, v.titulo, v.descripcion, v.metrica, v.meta, v.minDias, v.ops, v.premio, v.activo, req.params.id]);
    if (!r.affectedRows) return error(res, 404, 'NO_ENCONTRADO', 'Reto no encontrado.');
    return ok(res, { id: Number(req.params.id) });
  } catch (err) {
    if (err?.code === 'ER_DUP_ENTRY') return error(res, 409, 'NIVEL_DUPLICADO', 'Ya existe ese nivel para ese perfil y vehículo.');
    throw err;
  }
});

// Premios reclamados (por defecto, los pendientes de entrega).
rutaRetosAdmin.get('/premios', ...soloAdmin, async (req, res) => {
  const estado = String(req.query.estado ?? 'pendiente_entrega');
  if (!['acreditado', 'pendiente_entrega', 'entregado', 'cancelado'].includes(estado)) return error(res, 422, 'DATOS_INVALIDOS', 'Estado no válido.');
  const [premios] = await db.execute(
    `SELECT p.id, p.estado, p.premio_descripcion, p.operaciones_acreditadas, p.notas_admin, p.reclamado_en, p.entregado_en,
            r.titulo, r.nivel, r.rol, r.vehiculo, u.id AS usuario_id, u.nombre, u.apellido, u.telefono
       FROM retos_premios p JOIN retos r ON r.id = p.reto_id JOIN usuarios u ON u.id = p.usuario_id
      WHERE p.estado = ? ORDER BY p.reclamado_en ASC LIMIT 200`, [estado]);
  return ok(res, { premios });
});

rutaRetosAdmin.post('/premios/:id/entregar', ...soloAdmin, async (req, res) => {
  if (!esId(req.params.id)) return error(res, 404, 'NO_ENCONTRADO', 'Premio no encontrado.');
  const notas = String(req.body?.notas ?? '').trim().slice(0, 255) || null;
  const [r] = await db.execute(
    `UPDATE retos_premios SET estado='entregado', entregado_en=UTC_TIMESTAMP(), entregado_por=?, notas_admin=?
      WHERE id=? AND estado='pendiente_entrega'`, [req.usuario.id, notas, req.params.id]);
  if (!r.affectedRows) return error(res, 409, 'ESTADO_INVALIDO', 'El premio no existe o ya fue entregado.');
  return ok(res, { id: Number(req.params.id), estado: 'entregado' });
});
