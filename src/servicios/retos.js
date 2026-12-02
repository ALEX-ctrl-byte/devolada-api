// Retos de De Volada: camino de niveles para conductores (moto/auto) y comercios.
//
// El avance se CALCULA con los registros que ya existen (viajes finalizados, pedidos y envíos
// entregados y las horas en línea) a partir de `retos_inicio`; no se toca el flujo de cobros.
// Un reto se reclama una sola vez por usuario y los niveles se desbloquean en orden.

export const OFFSET_BOLIVIA_HORAS = 4; // Bolivia es UTC-4 todo el año (sin horario de verano)
export const LATIDO_MAX_S = 180;       // un hueco mayor entre ubicaciones no cuenta como tiempo en línea

// ---------------------------------------------------------------------------------------------
// Lógica pura (se prueba sin base de datos)
// ---------------------------------------------------------------------------------------------

/** Valor actual del usuario para la métrica de un reto. Las horas se devuelven con 1 decimal. */
export function valorMetrica(reto, progreso) {
  if (reto.metrica === 'horas_en_linea') return Math.floor((Number(progreso.segundos_en_linea ?? 0) / 3600) * 10) / 10;
  return Math.floor(Number(progreso.servicios ?? 0));
}

export function cumpleReto(reto, progreso) {
  const meta = Number(reto.meta);
  const dias = Number(progreso.dias_activos ?? 0);
  return valorMetrica(reto, progreso) >= meta && dias >= Number(reto.min_dias_activos ?? 0);
}

/**
 * Estado de cada nivel del camino. Reglas:
 *  - reclamado: ya tiene premio registrado.
 *  - listo / en_progreso: es el primer nivel no reclamado.
 *  - bloqueado: está después del primer nivel no reclamado.
 */
export function armarCamino(retos, progreso, reclamados = new Map()) {
  const ordenados = [...retos].sort((a, b) => Number(a.nivel) - Number(b.nivel));
  let actualAsignado = false;
  return ordenados.map((r) => {
    const reclamo = reclamados.get(String(r.id)) ?? null;
    const valor = valorMetrica(r, progreso);
    const porcentajeMeta = Math.min(100, Math.floor((valor / Number(r.meta)) * 100));
    const faltanDias = Math.max(0, Number(r.min_dias_activos ?? 0) - Number(progreso.dias_activos ?? 0));
    let estado;
    if (reclamo) estado = 'reclamado';
    else if (actualAsignado) estado = 'bloqueado';
    else { estado = cumpleReto(r, progreso) ? 'listo' : 'en_progreso'; actualAsignado = true; }
    return {
      id: Number(r.id),
      nivel: Number(r.nivel),
      titulo: r.titulo,
      descripcion: r.descripcion,
      metrica: r.metrica,
      meta: Number(r.meta),
      actual: estado === 'bloqueado' ? 0 : Math.min(valor, Number(r.meta)),
      porcentaje: estado === 'bloqueado' ? 0 : (reclamo ? 100 : porcentajeMeta),
      min_dias_activos: Number(r.min_dias_activos ?? 0),
      dias_activos: estado === 'bloqueado' ? 0 : Number(progreso.dias_activos ?? 0),
      faltan_dias_activos: estado === 'en_progreso' || estado === 'listo' ? faltanDias : 0,
      premio_operaciones: Number(r.premio_operaciones ?? 0),
      premio_descripcion: r.premio_descripcion ?? null,
      estado,
      premio_estado: reclamo?.estado ?? null,
      reclamado_en: reclamo?.reclamado_en ?? null,
    };
  });
}

export function resumenCamino(camino) {
  const reclamados = camino.filter((n) => n.estado === 'reclamado').length;
  const actual = camino.find((n) => n.estado === 'listo' || n.estado === 'en_progreso') ?? null;
  return { niveles_total: camino.length, niveles_completados: reclamados, nivel_actual: actual?.nivel ?? null, completo: camino.length > 0 && reclamados === camino.length };
}

// ---------------------------------------------------------------------------------------------
// Acceso a datos
// ---------------------------------------------------------------------------------------------

export async function inicioRetos(cx) {
  const [f] = await cx.execute("SELECT valor FROM configuracion WHERE clave='retos_inicio' LIMIT 1");
  return f[0]?.valor ?? '2000-01-01 00:00:00';
}

/** Suma tiempo en línea cuando llega la ubicación del conductor. Nunca debe romper el flujo principal. */
export async function registrarPresencia(cx, conductorId) {
  await cx.execute(
    `INSERT INTO conductor_presencia (conductor_id, dia, segundos, ultimo_latido)
     VALUES (?, DATE(DATE_SUB(UTC_TIMESTAMP(), INTERVAL ${OFFSET_BOLIVIA_HORAS} HOUR)), 0, UTC_TIMESTAMP(3))
     ON DUPLICATE KEY UPDATE
       segundos = segundos + IF(TIMESTAMPDIFF(SECOND, ultimo_latido, UTC_TIMESTAMP(3)) BETWEEN 1 AND ${LATIDO_MAX_S},
                                TIMESTAMPDIFF(SECOND, ultimo_latido, UTC_TIMESTAMP(3)), 0),
       ultimo_latido = UTC_TIMESTAMP(3)`,
    [conductorId],
  );
}

let ultimoAvisoPresencia = 0;
/** Igual que registrarPresencia, pero nunca lanza error y avisa como máximo cada 10 minutos (sin llenar el log). */
export async function registrarPresenciaSegura(cx, conductorId) {
  try {
    await registrarPresencia(cx, conductorId);
  } catch (e) {
    const ahora = Date.now();
    if (ahora - ultimoAvisoPresencia > 600_000) {
      ultimoAvisoPresencia = ahora;
      console.error(`[retos] no se pudo registrar el tiempo en línea (¿falta aplicar la migración de retos?): ${e?.code ?? e?.message}`);
    }
  }
}

/** Datos del participante según su rol; null si todavía no puede participar. */
export async function datosParticipante(cx, usuario) {
  if (usuario.rol === 'conductor') {
    const [f] = await cx.execute(
      `SELECT c.id AS conductor_id, c.estado_aprobacion, COALESCE(m.tipo_vehiculo,'moto') AS vehiculo
         FROM conductores c LEFT JOIN motos m ON m.conductor_id = c.id
        WHERE c.usuario_id = ? LIMIT 1`, [usuario.id]);
    return f[0] ? { rol: 'conductor', conductor_id: Number(f[0].conductor_id), vehiculo: f[0].vehiculo, aprobado: f[0].estado_aprobacion === 'aprobado' } : null;
  }
  if (usuario.rol === 'comercio') {
    const [f] = await cx.execute('SELECT id AS empresa_id FROM empresas WHERE usuario_id = ? LIMIT 1', [usuario.id]);
    return f[0] ? { rol: 'comercio', empresa_id: Number(f[0].empresa_id), vehiculo: 'todos', aprobado: true } : null;
  }
  return null;
}

export async function progresoDe(cx, usuario, participante) {
  const desde = await inicioRetos(cx);
  if (participante.rol === 'conductor') {
    const [s] = await cx.execute(
      `SELECT COUNT(*) AS servicios, COUNT(DISTINCT dia) AS dias FROM (
         SELECT DATE(DATE_SUB(v.finalizado_en, INTERVAL ${OFFSET_BOLIVIA_HORAS} HOUR)) AS dia
           FROM viajes v WHERE v.conductor_id = ? AND v.estado = 'finalizado' AND v.finalizado_en >= ? AND v.pasajero_id <> ?
         UNION ALL
         SELECT DATE(DATE_SUB(p.entregado_en, INTERVAL ${OFFSET_BOLIVIA_HORAS} HOUR))
           FROM pedidos p WHERE p.conductor_id = ? AND p.estado = 'entregado' AND p.entregado_en >= ?
         UNION ALL
         SELECT DATE(DATE_SUB(e.entregado_en, INTERVAL ${OFFSET_BOLIVIA_HORAS} HOUR))
           FROM envios e WHERE e.conductor_id = ? AND e.estado = 'entregado' AND e.entregado_en >= ?
       ) t`,
      [participante.conductor_id, desde, usuario.id, participante.conductor_id, desde, participante.conductor_id, desde]);
    const [h] = await cx.execute(
      `SELECT COALESCE(SUM(segundos),0) AS segundos FROM conductor_presencia
        WHERE conductor_id = ? AND dia >= DATE(DATE_SUB(?, INTERVAL ${OFFSET_BOLIVIA_HORAS} HOUR))`,
      [participante.conductor_id, desde]);
    return { servicios: Number(s[0].servicios), dias_activos: Number(s[0].dias), segundos_en_linea: Number(h[0].segundos) };
  }
  const [s] = await cx.execute(
    `SELECT COUNT(*) AS servicios, COUNT(DISTINCT DATE(DATE_SUB(entregado_en, INTERVAL ${OFFSET_BOLIVIA_HORAS} HOUR))) AS dias
       FROM pedidos WHERE empresa_id = ? AND estado = 'entregado' AND entregado_en >= ?`,
    [participante.empresa_id, desde]);
  return { servicios: Number(s[0].servicios), dias_activos: Number(s[0].dias), segundos_en_linea: 0 };
}

async function retosDelParticipante(cx, participante) {
  const [f] = await cx.execute(
    `SELECT * FROM retos WHERE activo = 1 AND rol = ? AND vehiculo IN ('todos', ?) ORDER BY nivel ASC`,
    [participante.rol, participante.vehiculo]);
  return f;
}

async function reclamadosDe(cx, usuarioId) {
  const [f] = await cx.execute('SELECT reto_id, estado, reclamado_en FROM retos_premios WHERE usuario_id = ?', [usuarioId]);
  return new Map(f.map((r) => [String(r.reto_id), { estado: r.estado, reclamado_en: r.reclamado_en }]));
}

export async function cargarCamino(cx, usuario) {
  const participante = await datosParticipante(cx, usuario);
  if (!participante) return { participante: null };
  const retos = await retosDelParticipante(cx, participante);
  const progreso = await progresoDe(cx, usuario, participante);
  const camino = armarCamino(retos, progreso, await reclamadosDe(cx, usuario.id));
  return { participante, progreso, camino, resumen: resumenCamino(camino) };
}

/**
 * Reclama el premio de un nivel. Debe ejecutarse dentro de una transacción.
 * Devuelve { e: [estado, codigo, mensaje] } si no se puede, o el resultado del reclamo.
 */
export async function reclamarReto(cx, usuario, retoId) {
  const participante = await datosParticipante(cx, usuario);
  if (!participante) return { e: [409, 'RETOS_NO_DISPONIBLES', 'Completa tu registro para participar en los retos.'] };
  if (!participante.aprobado) return { e: [409, 'CUENTA_NO_APROBADA', 'Tu cuenta debe estar aprobada para reclamar premios.'] };

  // Bloquea la cuenta de operaciones: así dos reclamos simultáneos no pueden acreditar dos veces.
  let cuenta;
  if (participante.rol === 'conductor') {
    const [b] = await cx.execute(
      'SELECT id, saldo_prepago, estado FROM billeteras WHERE conductor_id = ? LIMIT 1 FOR UPDATE', [participante.conductor_id]);
    cuenta = b[0];
    if (!cuenta || cuenta.estado !== 'activa') return { e: [409, 'OPERACIONES_NO_ACTIVADAS', 'Tu cuenta de operaciones aún no está activa.'] };
  } else {
    const [b] = await cx.execute('SELECT id, saldo_comision AS saldo_prepago FROM empresas WHERE id = ? LIMIT 1 FOR UPDATE', [participante.empresa_id]);
    cuenta = b[0];
    if (!cuenta) return { e: [409, 'COMERCIO_INCOMPLETO', 'Completa el perfil de tu comercio para reclamar premios.'] };
  }

  const retos = await retosDelParticipante(cx, participante);
  const progreso = await progresoDe(cx, usuario, participante);
  const camino = armarCamino(retos, progreso, await reclamadosDe(cx, usuario.id));
  const nivel = camino.find((n) => n.id === Number(retoId));
  if (!nivel) return { e: [404, 'RETO_NO_ENCONTRADO', 'Ese reto no está disponible para tu cuenta.'] };
  if (nivel.estado === 'reclamado') return { e: [409, 'RETO_YA_RECLAMADO', 'Ya reclamaste el premio de este nivel.'] };
  if (nivel.estado === 'bloqueado') return { e: [409, 'RETO_BLOQUEADO', 'Primero completa y reclama el nivel anterior.'] };
  if (nivel.estado !== 'listo') return { e: [409, 'RETO_INCOMPLETO', 'Todavía no cumples la meta de este nivel.', { actual: nivel.actual, meta: nivel.meta }] };

  const operaciones = Number(nivel.premio_operaciones);
  const estadoPremio = nivel.premio_descripcion ? 'pendiente_entrega' : 'acreditado';
  await cx.execute(
    `INSERT INTO retos_premios (reto_id, usuario_id, operaciones_acreditadas, premio_descripcion, estado)
     VALUES (?, ?, ?, ?, ?)`, [nivel.id, usuario.id, operaciones, nivel.premio_descripcion, estadoPremio]);

  let saldoDespues = null;
  if (operaciones > 0) {
    const antes = Number(cuenta.saldo_prepago); // el libro exige saldo_despues = saldo_antes + monto
    saldoDespues = antes + operaciones;
    const descripcion = `Premio del reto "${nivel.titulo}": +${operaciones} operaciones`;
    const clave = `reto:${nivel.id}:${usuario.id}`;
    if (participante.rol === 'conductor') {
      await cx.execute('UPDATE billeteras SET saldo_prepago = ? WHERE id = ?', [saldoDespues, cuenta.id]);
      await cx.execute(
        `INSERT INTO movimientos_billetera (billetera_id, cuenta, tipo, monto, saldo_antes, saldo_despues, descripcion, idempotency_key)
         VALUES (?, 'prepago', 'premio_reto', ?, ?, ?, ?, ?)`, [cuenta.id, operaciones, antes, saldoDespues, descripcion, clave]);
    } else {
      await cx.execute('UPDATE empresas SET saldo_comision = ? WHERE id = ?', [saldoDespues, cuenta.id]);
      await cx.execute(
        `INSERT INTO movimientos_comision_comercio (empresa_id, tipo, monto, saldo_antes, saldo_despues, descripcion, idempotency_key)
         VALUES (?, 'premio_reto', ?, ?, ?, ?, ?)`, [cuenta.id, operaciones, antes, saldoDespues, descripcion, clave]);
    }
  }
  return {
    reto_id: nivel.id, nivel: nivel.nivel, titulo: nivel.titulo,
    operaciones_acreditadas: operaciones, operaciones_total: saldoDespues,
    premio_descripcion: nivel.premio_descripcion, estado: estadoPremio,
    mensaje: nivel.premio_descripcion
      ? `¡Nivel completado! Tu premio: ${nivel.premio_descripcion}.${operaciones > 0 ? ` Además se acreditaron ${operaciones} operaciones.` : ''} Administración coordinará la entrega contigo.`
      : `¡Nivel completado! Se acreditaron ${operaciones} operaciones a tu cuenta.`,
  };
}
