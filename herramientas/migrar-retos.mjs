// Aplica a mano la migración de retos (usa la misma conexión que la API: .env o variables de Railway).
//   npm run migrar:retos
import { aplicarMigracionRetos } from '../src/servicios/esquema.js';
import { db } from '../src/db.js';

try {
  const r = await aplicarMigracionRetos();
  console.log('Migración de retos:', r.estado, r.sentencias ? `(${r.sentencias} sentencias)` : '');
} catch (e) {
  console.error('No se pudo aplicar la migración de retos:', e.message);
  process.exitCode = 1;
} finally {
  await db.end().catch(() => {});
}
