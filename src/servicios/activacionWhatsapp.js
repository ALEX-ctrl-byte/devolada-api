import { config } from '../config.js';

/**
 * Construye el enlace wa.me con el mensaje de solicitud de activación de cuenta.
 * Devuelve null si WHATSAPP_BUSINESS_NUMBER no está configurado.
 */
export function urlActivacionWhatsapp({ telefono, nombre, apellido, rol }) {
  if (!config.whatsappBusinessNumber) return null;
  const mensaje = `Hola, solicito activar mi cuenta De Volada. Teléfono: ${telefono} | Nombre: ${nombre} ${apellido ?? ''} | Rol: ${rol}`;
  return `https://wa.me/${config.whatsappBusinessNumber}?text=${encodeURIComponent(mensaje)}`;
}

/**
 * Enlace de WhatsApp a soporte para quien olvidó su PIN (mismo número que usa la verificación del registro).
 * El mensaje empieza con "PIN OLVIDADO" y lleva el celular para que soporte lo encuentre en segundos.
 * `telefono` es opcional (formato +591XXXXXXXX): si no viene, el usuario lo escribe en el mensaje.
 */
export function urlAyudaPinWhatsapp({ telefono = null } = {}) {
  if (!config.whatsappBusinessNumber) return null;
  const mensaje = telefono
    ? `PIN OLVIDADO: Hola De Volada, olvidé mi PIN y necesito uno nuevo. Mi celular registrado es ${telefono}.`
    : 'PIN OLVIDADO: Hola De Volada, olvidé mi PIN y necesito uno nuevo. Mi celular registrado es: ';
  return `https://wa.me/${config.whatsappBusinessNumber}?text=${encodeURIComponent(mensaje)}`;
}
