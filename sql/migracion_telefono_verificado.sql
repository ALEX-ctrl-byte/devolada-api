-- De Volada: marca como verificados los celulares de las cuentas que el administrador ya aprobó.
-- Antes, "Aprobar" activaba la cuenta pero dejaba telefono_verificado = 0.
-- Seguro de repetir. Solo toca cuentas activas con telefono_verificado = 0; no cambia nada más.
-- IMPORTANTE: ejecútalo solo si aprobaste esas cuentas después de confirmar el celular por WhatsApp.

-- Vista previa (opcional): cuántas cuentas se actualizarían.
SELECT COUNT(*) AS cuentas_a_actualizar FROM usuarios WHERE estado = 'activo' AND telefono_verificado = 0;

UPDATE usuarios SET telefono_verificado = 1 WHERE estado = 'activo' AND telefono_verificado = 0;

SELECT ROW_COUNT() AS cuentas_actualizadas;
